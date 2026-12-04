'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
process.env.DB_PATH = path.join(os.tmpdir(), `bindarr-justtcg-${process.pid}.db`);
process.env.DEFAULT_ADMIN_PASSWORD = 'test-admin-password';
const db = require('../src/db');
const { openConnection } = require('../src/utils/salesRepository');
const { createJusttcgApi } = require('../src/justtcgApi');
const { applyConditionPrices, normalizeVariants } = require('../src/utils/justtcgValuation');
const { createReportingValuation } = require('../src/utils/reportingValuation');
const DAY = 86400000;

async function main() {
  await db.initDb();
  await db.initDb();
  const admin = await db.get("SELECT id, share_token FROM users WHERE username = 'admin'");
  const start = Date.now();
  let at = start, requests = [], mode = 'ok', retryAfter = '300';
  const provider = () => createJusttcgApi({
    database: db, connect: () => openConnection(db.dbPath), now: () => at, environmentKey: () => 'test-private-key',
    refreshDays: async () => 1,
    http: { post: async (url, body, options) => {
      requests.push(body);
      assert.equal(url, '/cards');
      assert.equal(options.headers['x-api-key'], 'test-private-key');
      assert.ok(body.length <= 20);
      if (mode === 'network') throw new Error('test-private-key in an unsafe upstream diagnostic');
      if (mode === '429') return { status: 429, headers: { 'retry-after': retryAfter } };
      if (mode === 'auth') return { status: 401 };
      return { status: 200, data: { data: body.map(id => ({
        ...id, variants: [
          { printing: 'Normal', condition: 'Near Mint', price: 100, lastUpdated: at / 1000, priceStatus: 'current' },
          { printing: 'Normal', condition: 'Heavily Played', price: 400, lastUpdated: at / 1000, priceStatus: 'current',
            priceHistory: [30, 40, 50].map((p, index) => ({ p, t: (at - (3 - index) * DAY) / 1000 })) },
          { printing: 'Holofoil', condition: 'Heavily Played', price: 20, lastUpdated: at / 1000, priceStatus: 'current' },
          { printing: 'Normal', condition: 'Near Mint', language: 'Japanese', price: 200, lastUpdated: at / 1000, priceStatus: 'current' },
        ],
      })) } };
    } },
  });
  for (let index = 0; index < 25; index++) {
    await db.run(`INSERT INTO card_cache (id, name, game, price_trend, price_normal, price_currency, tcgplayer_product_id)
      VALUES (?, ?, 'pokemon', 100, 100, 'USD', ?)`, [`just-${index}`, `Card ${index}`, 1000 + index]);
    await db.run(`INSERT INTO collection (user_id, card_id, quantity, condition, printing, language, list_type, game)
      VALUES (?, ?, 1, 'Heavily Played', 'Normal', 'English', 'collection', 'pokemon')`, [admin.id, `just-${index}`]);
  }
  await db.run(`INSERT INTO collection (user_id, card_id, quantity, condition, printing, language, list_type, game)
    VALUES (?, 'just-0', 2, 'Near Mint', 'Normal', 'English', 'collection', 'pokemon')`, [admin.id]);
  const first = await provider().sweep();
  assert.equal(first.requests, 2, 'all conditions and duplicate copies share card-level batches');
  assert.equal(first.updated, 25);
  assert.deepEqual(requests.map(batch => batch.length), [20, 5]);
  assert.equal((await provider().sweep()).requests, 0, 'cooldowns survive a new provider instance');
  const saved = await db.get("SELECT * FROM card_cache WHERE id = 'just-0'");
  const copy = { ...saved, condition: 'Heavily Played', printing: 'Normal', language: 'English' };
  assert.equal(applyConditionPrices(copy).price_trend, 45, 'daily median resists the current outlier');
  assert.equal(applyConditionPrices({ ...copy, printing: 'Holofoil' }).price_trend, 20);
  assert.equal(applyConditionPrices({ ...copy, condition: 'Near Mint' }).price_trend, 100);
  assert.equal(applyConditionPrices({ ...copy, condition: 'Near Mint', language: 'Japanese' }).price_trend, 200);
  const fallback = applyConditionPrices({ ...copy, condition: 'Lightly Played' });
  assert.equal(fallback.price_trend, 100);
  assert.equal(fallback.valuation_estimate, true);
  assert.equal(applyConditionPrices(copy, start + 3 * DAY).valuation_estimate, true);
  assert.equal(applyConditionPrices({ ...copy, market_value: 250 }).market_value, 250);
  assert.equal(applyConditionPrices({ ...copy, grader: 'PSA', grade: 10 }).price_trend, 100);
  assert.equal(normalizeVariants(copy, [{ printing: 'Normal', condition: 'Heavily Played', price: 1, lastUpdated: at / 1000, priceStatus: 'expired' }], at)[0].amount, null);
  assert.throws(() => normalizeVariants(copy, [null]), /Invalid JustTCG variant/);
  assert.equal(normalizeVariants(copy, [{ printing: 'Normal', condition: 'Heavily Played', price: 1,
    lastUpdated: 1e100, priceStatus: 'current' }], at)[0].asOf, null);
  const eurCopy = { ...copy, price_currency: 'EUR' };
  const normalized = await createReportingValuation('USD').card(eurCopy);
  assert.equal(normalized.price_trend, 45, 'JustTCG USD is not reinterpreted as the general quote currency');
  assert.equal(normalized.source_quote.source, 'justtcg');
  assert.equal(normalized.source_quote.currency, 'USD');
  assert.equal(saved.price_trend, 100, 'general provider references are not overwritten');

  const app = require('express')();
  app.use(require('express').json());
  app.use((req, _res, next) => { req.user = { id: admin.id, role: req.headers['x-test-role'] || 'admin' }; next(); });
  app.use('/api/settings/provider-keys', require('../src/routes/providerKeys').createProviderKeysRouter({ connect: () => openConnection(db.dbPath) }));
  app.use('/api', require('../src/routes/stats'));
  app.use('/api', require('../src/routes/collection'));
  app.use('/api', require('../src/routes/importExport'));
  app.use('/api/shared', require('../src/routes/shared'));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const stats = await (await fetch(`${base}/api/stats`)).json();
    assert.equal(stats.summary.cardValue, 1325);
    assert.equal(stats.summary.conditionPricedCards, 27);
    assert.equal(stats.summary.conditionFallbackCards, 0);
    assert.equal(stats.topValuable[0].totalValue, 245, 'different-condition copies sum their own values');
    const collection = await (await fetch(`${base}/api/collection`)).json();
    const heavy = collection.find(row => row.condition === 'Heavily Played');
    assert.equal(heavy.price_trend, 45);
    assert.equal(heavy.price_source, 'justtcg');
    const exported = await (await fetch(`${base}/api/export?format=json`)).json();
    assert.equal(exported.find(row => row.condition === 'Heavily Played').market_price, 45);
    await db.run('UPDATE users SET share_enabled = 1 WHERE id = ?', [admin.id]);
    await db.run("UPDATE card_cache SET price_currency = 'EUR' WHERE id = 'just-0'");
    await db.run(`INSERT INTO collection (user_id, card_id, quantity, condition, printing, language, list_type)
      VALUES (?, 'just-0', 1, 'Lightly Played', 'Normal', 'English', 'collection')`, [admin.id]);
    const fx = require('../src/utils/currencyConversion'), convert = fx.convertCents;
    fx.convertCents = async (cents, from, to) => {
      assert.equal(from, 'EUR'); assert.equal(to, 'USD');
      return { convertedCents: Math.round(cents * 1.2), stale: false };
    };
    try {
      const shared = await (await fetch(`${base}/api/shared/${admin.share_token}`)).json();
      assert.equal(shared.collection.find(row => row.condition === 'Heavily Played').price_currency, 'USD');
      assert.equal(shared.stats.summary.totalValue, 1445, 'shared totals convert general EUR fallback alongside exact USD condition quotes');
      fx.convertCents = async () => ({ convertedCents: null });
      assert.equal((await fetch(`${base}/api/shared/${admin.share_token}`)).status, 503);
    } finally { fx.convertCents = convert; }
    const endpoint = `${base}/api/settings/provider-keys/justtcg`;
    assert.equal((await fetch(endpoint, { headers: { 'x-test-role': 'member' } })).status, 403);
    const written = await fetch(endpoint, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'saved-private-key' }) });
    assert.equal(written.status, 200);
    assert.equal((await written.text()).includes('saved-private-key'), false);
    const status = await (await fetch(endpoint)).json();
    assert.equal(status.savedKeyPresent, true);
    assert.equal(JSON.stringify(status).includes('saved-private-key'), false);
    assert.equal((await fetch(endpoint, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: '' }) })).status, 400);
    await db.run("UPDATE app_settings SET justtcg_api_key = '' WHERE id = 1");
  } finally { await new Promise(resolve => server.close(resolve)); }

  for (const [id, listType, grader, manual] of [
    ['unowned', null, 'Raw', null], ['wish', 'wishlist', 'Raw', null],
    ['manual', 'collection', 'Raw', 250], ['graded', 'collection', 'PSA', null],
  ]) {
    await db.run("INSERT INTO card_cache (id, name, game, tcgplayer_product_id) VALUES (?, ?, 'pokemon', '9999')", [id, id]);
    if (listType) await db.run(`INSERT INTO collection (user_id, card_id, quantity, list_type, grader, market_value)
      VALUES (?, ?, 1, ?, ?, ?)`, [admin.id, id, listType, grader, manual]);
  }
  assert.equal((await provider().sweep()).requests, 0, 'unowned, wishlist, manual and graded-only cards do not consume requests');
  for (const id of ['alias-a', 'alias-b']) {
    await db.run("INSERT INTO card_cache (id, name, game, tcgplayer_product_id) VALUES (?, ?, 'pokemon', '8888')", [id, id]);
    await db.run("INSERT INTO collection (user_id, card_id, quantity, list_type) VALUES (?, ?, 1, 'collection')", [admin.id, id]);
  }
  assert.equal((await provider().sweep()).updated, 2);
  assert.equal(requests.at(-1).length, 1, 'alternate catalog identities share one exact product lookup');

  await db.run('UPDATE justtcg_attempt SET next_attempt_at = 0');
  await db.run('DELETE FROM justtcg_request');
  for (let index = 0; index < 10; index++) await db.run('INSERT INTO justtcg_request VALUES (?)', [at]);
  const before = requests.length;
  assert.equal((await provider().sweep()).status, 'rate_limited');
  assert.equal(requests.length, before, 'minute cap blocks before a request is sent');
  await db.run('DELETE FROM justtcg_request');
  const today = new Date(at).setUTCHours(0, 0, 0, 0);
  for (let index = 0; index < 30; index++) await db.run('INSERT INTO justtcg_request VALUES (?)', [today]);
  assert.equal((await provider().sweep()).status, 'rate_limited');
  await db.run('DELETE FROM justtcg_request');
  await db.run(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 1000)
    INSERT INTO justtcg_request SELECT ? FROM n`, [at - 2 * DAY]);
  assert.equal((await provider().sweep()).status, 'rate_limited');
  assert.equal(requests.length, before, 'daily and rolling-month caps also block network calls');
  await db.run('DELETE FROM justtcg_request');
  mode = '429';
  assert.equal((await provider().sweep()).status, 'rate_limited');
  const after429 = requests.length;
  assert.equal((await provider().sweep()).status, 'rate_limited');
  assert.equal(requests.length, after429, 'Retry-After persists across restarts');
  at += 301000;
  mode = 'network';
  await assert.rejects(provider().sweep(), error => error.code === 'network_error' && !error.message.includes('test-private-key'));
  mode = 'auth';
  await assert.rejects(provider().sweep(), error => error.code === 'authentication_failed');
  const afterAuth = requests.length;
  assert.equal((await provider().sweep()).status, 'rate_limited');
  assert.equal(requests.length, afterAuth, 'authentication cooldown persists across restarts');
  at += DAY + 1000;
  mode = '429';
  retryAfter = new Date(at + 3 * DAY).toUTCString();
  assert.equal((await provider().sweep()).status, 'rate_limited');
  const afterDate = requests.length;
  at += 2 * DAY;
  assert.equal((await provider().sweep()).status, 'rate_limited');
  assert.equal(requests.length, afterDate, 'HTTP-date Retry-After longer than a day is honored');
  at += 2 * DAY;
  mode = 'ok';
  await db.run('DELETE FROM justtcg_request');
  for (let index = 0; index < 9; index++) await db.run('INSERT INTO justtcg_request VALUES (?)', [at]);
  const beforeConcurrent = requests.length;
  await Promise.all([provider().sweep(), provider().sweep()]);
  assert.equal(requests.length - beforeConcurrent, 1, 'independent concurrent sweep instances cannot overspend the final minute reservation');

  await db.run("UPDATE collection SET list_type = 'wishlist'");
  await db.run('DELETE FROM justtcg_request');
  await db.run('DELETE FROM justtcg_attempt');
  await db.run('UPDATE justtcg_budget SET paused_until = NULL');
  await db.run(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 866)
    INSERT INTO card_cache (id, name, game, tcgplayer_product_id)
    SELECT 'rotation-' || x, 'Rotation ' || x, 'pokemon', CAST(100000 + x AS TEXT) FROM n`);
  await db.run(`INSERT INTO collection (user_id, card_id, quantity, list_type, grader)
    SELECT ?, id, 1, 'collection', 'Raw' FROM card_cache WHERE id LIKE 'rotation-%'`, [admin.id]);
  at = Date.UTC(2026, 0, 1);
  const visits = new Map(), dailyRequests = new Map();
  for (let hour = 0; hour < 7 * 24; hour++, at += 3600000) {
    // Constructing a new instance each tick also checks that the queue survives restarts.
    const rotating = createJusttcgApi({
      database: db, connect: () => openConnection(db.dbPath), now: () => at,
      environmentKey: () => 'rotation-key', refreshDays: async () => 1,
      http: { post: async (_url, body) => {
        const day = Math.floor(at / DAY);
        dailyRequests.set(day, (dailyRequests.get(day) || 0) + 1);
        for (const id of body) {
          const history = visits.get(id.tcgplayerId) || [];
          history.push(at);
          visits.set(id.tcgplayerId, history);
        }
        return { status: 200, data: { data: body.map(id => ({ ...id, variants: [] })) } };
      } },
    });
    await rotating.sweep();
    if (hour === 23) assert.equal(visits.size, 600, 'the first UTC day respects the 30-request limit');
    if (hour === 47) assert.equal(visits.size, 866, 'all 866 eligible cards are reached by the second day');
  }
  assert.ok([...dailyRequests.values()].every(count => count <= 30), 'rotation stays within the daily budget');
  assert.ok([...visits.values()].every(history => history.length >= 4), 'every card continues to refresh over a week');
  assert.ok([...visits.values()].every(history => history.slice(1).every((time, index) => time - history[index] <= 60 * 3600000)),
    'no eligible card waits more than 60 hours between successful requests in this stable seven-day simulation');
  console.log('justtcg.test.js: all assertions passed');
}
async function cleanup() {
  await new Promise((resolve, reject) => db.dbConnection.close(error => error ? reject(error) : resolve()));
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(process.env.DB_PATH + suffix); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}
main().then(async () => { await cleanup(); process.exit(0); }, async error => { console.error(error); await cleanup(); process.exit(1); });
