'use strict';

const axios = require('axios');
const { normalizeVariants } = require('./utils/justtcgValuation');
const DAY = 86400000;
const LIMITS = { minuteLimit: 10, dayLimit: 30, monthLimit: 1000, batchSize: 20 };
const client = axios.create({ baseURL: 'https://api.justtcg.com/v1', timeout: 15000, maxRedirects: 0,
  headers: { Accept: 'application/json' }, validateStatus: () => true });
const fail = code => Object.assign(new Error(`JustTCG ${code}`), { code });

function createJusttcgApi({ database, connect, http = client, now = Date.now, environmentKey = () => process.env.JUSTTCG_API_KEY,
  refreshDays = () => require('./utils/priceHelpers').priceRefreshDays() }) {
  let running = false;
  async function activeKey() {
    const row = await database.get('SELECT justtcg_api_key FROM app_settings WHERE id = 1');
    const stored = String(row?.justtcg_api_key || '').trim(), environment = String(environmentKey() || '').trim();
    return { key: stored || environment, savedKeyPresent: !!stored, keySource: stored ? 'database' : environment ? 'environment' : 'none', configured: !!(stored || environment) };
  }
  async function usage(sql = database) {
    const at = now(), date = new Date(at);
    const day = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
    // Free accounts reset on their signup anniversary, not the calendar month.
    const month = at - 31 * DAY;
    const counts = await sql.get(`SELECT COUNT(CASE WHEN created_at > ? THEN 1 END) AS minuteUsed,
      COUNT(CASE WHEN created_at >= ? THEN 1 END) AS dayUsed, COUNT(*) AS monthUsed
      FROM justtcg_request WHERE created_at >= ?`, [at - 60000, day, month]);
    const budget = await sql.get('SELECT paused_until FROM justtcg_budget WHERE id = 1');
    return { ...LIMITS, ...counts, pausedUntil: budget?.paused_until > at ? budget.paused_until : null };
  }
  async function status() {
    const { key: _key, ...configuration } = await activeKey();
    return { ...configuration, limits: await usage() };
  }
  async function reserve() {
    const sql = await connect();
    let begun = false;
    try {
      await sql.run('BEGIN IMMEDIATE'); begun = true;
      const limits = await usage(sql);
      if (limits.pausedUntil || limits.minuteUsed >= LIMITS.minuteLimit || limits.dayUsed >= LIMITS.dayLimit || limits.monthUsed >= LIMITS.monthLimit) throw fail('rate_limited');
      await sql.run('INSERT INTO justtcg_request (created_at) VALUES (?)', [now()]);
      await sql.run('DELETE FROM justtcg_request WHERE created_at < ?', [now() - 62 * DAY]);
      await sql.run('COMMIT'); begun = false;
    } finally { if (begun) await sql.run('ROLLBACK'); await sql.close(); }
  }
  function identifier(card) {
    if (/^\d+$/.test(String(card.tcgplayer_product_id || ''))) return { tcgplayerId: String(card.tcgplayer_product_id) };
    if (card.game === 'mtg' && /^[a-f0-9-]{36}$/i.test(card.id)) return { scryfallId: card.id };
    return null;
  }
  async function sweep() {
    if (running) return { status: 'already_running', updated: 0 };
    running = true;
    const report = { status: 'complete', updated: 0, requests: 0, unmatched: 0 };
    try {
      const days = await refreshDays();
      if (!days) return { ...report, status: 'disabled' };
      const { key } = await activeKey();
      if (!key) return { ...report, status: 'key_missing' };
      for (let batch = 0; batch < 5; batch++) {
        const cards = await database.all(`SELECT cc.* FROM card_cache cc
          LEFT JOIN justtcg_attempt a ON a.card_id = cc.id
          WHERE (a.next_attempt_at IS NULL OR a.next_attempt_at <= ?)
            AND EXISTS (SELECT 1 FROM collection c WHERE c.card_id = cc.id AND c.list_type = 'collection'
              AND c.quantity > 0 AND COALESCE(c.grader, 'Raw') = 'Raw' AND COALESCE(c.market_value, 0) <= 0)
          ORDER BY COALESCE(a.attempted_at, 0), cc.id LIMIT 20`, [now()]);
        if (!cards.length) break;
        const mapped = [];
        for (const card of cards) {
          const id = identifier(card);
          if (id) mapped.push({ card, id });
          else {
            report.unmatched++;
            await database.run('UPDATE card_cache SET justtcg_prices = ? WHERE id = ?',
              [JSON.stringify({ fetchedAt: now(), variants: [] }), card.id]);
            await note(card.id, 'unmapped', DAY);
          }
        }
        if (!mapped.length) continue;
        await reserve();
        report.requests++;
        let response;
        const lookups = [...new Map(mapped.map(item => [JSON.stringify(item.id), item.id])).values()];
        try { response = await http.post('/cards', lookups, { headers: { 'x-api-key': key } }); }
        catch { throw fail('network_error'); }
        if (response.status === 429) {
          const retryAfter = response.headers?.['retry-after'], seconds = Number(retryAfter);
          const until = Number.isFinite(seconds) && seconds > 0 ? now() + seconds * 1000 : Date.parse(retryAfter);
          await database.run('UPDATE justtcg_budget SET paused_until = ? WHERE id = 1',
            [Number.isFinite(until) && until > now() ? until : now() + DAY]);
          throw fail('rate_limited');
        }
        if (response.status === 401 || response.status === 403) {
          await database.run('UPDATE justtcg_budget SET paused_until = ? WHERE id = 1', [now() + DAY]);
          throw fail('authentication_failed');
        }
        if (response.status !== 200 || !Array.isArray(response.data?.data)
            || response.data.data.some(row => !row || typeof row !== 'object' || Array.isArray(row))) throw fail('invalid_response');
        if (response.data._metadata?.apiRequestsRemaining === 0) {
          await database.run('UPDATE justtcg_budget SET paused_until = ? WHERE id = 1', [now() + DAY]);
        }
        for (const { card, id } of mapped) {
          const matches = response.data.data.filter(row => id.tcgplayerId
            ? String(row.tcgplayerId) === id.tcgplayerId : row.scryfallId === id.scryfallId);
          if (matches.length !== 1 || !Array.isArray(matches[0].variants)) {
            report.unmatched++;
            if (!card.justtcg_prices) await database.run('UPDATE card_cache SET justtcg_prices = ? WHERE id = ?',
              [JSON.stringify({ fetchedAt: now(), variants: [] }), card.id]);
            await note(card.id, 'unmatched', days * DAY);
            continue;
          }
          const variants = normalizeVariants(card, matches[0].variants, now());
          await database.run('UPDATE card_cache SET justtcg_prices = ? WHERE id = ?',
            [JSON.stringify({ fetchedAt: now(), variants }), card.id]);
          await note(card.id, 'matched', days * DAY);
          report.updated++;
        }
      }
      return report;
    } catch (error) {
      if (error.code === 'rate_limited') return { ...report, status: 'rate_limited' };
      throw error;
    } finally {
      running = false;
      if (report.requests) console.log(`JustTCG: ${report.requests} requests, ${report.updated} cards updated, ${report.unmatched} unmatched.`);
    }
  }
  async function note(cardId, status, delay) {
    await database.run(`INSERT INTO justtcg_attempt (card_id, attempted_at, next_attempt_at, status) VALUES (?, ?, ?, ?)
      ON CONFLICT(card_id) DO UPDATE SET attempted_at = excluded.attempted_at, next_attempt_at = excluded.next_attempt_at, status = excluded.status`,
    [cardId, now(), now() + delay, status]);
  }
  return { sweep, status };
}
let instance;
function getJusttcgApi() {
  if (!instance) {
    const database = require('./db');
    instance = createJusttcgApi({ database, connect: () => require('./utils/salesRepository').openConnection(database.dbPath) });
  }
  return instance;
}
module.exports = { createJusttcgApi, getJusttcgApi };
