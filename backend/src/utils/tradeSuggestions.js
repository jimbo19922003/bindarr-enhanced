'use strict';

// Duplicate-to-trade suggestions. Identical copies (same card, language,
// printing and grade) beyond the one you keep are offered for the trade list.
// Copies a deck needs are reserved first, favourites and copies already listed
// are never suggested, and nothing is marked until the owner confirms.

const { resolveCardPrice } = require('./priceHelpers');
const { conditionRank } = require('./wishlistReconcile');
const { applyConditionPrices } = require('./justtcgValuation');

const fail = (status, message) => Object.assign(new Error(message), { status });

async function suggestions(sql, userId) {
  const rows = await sql.all(`SELECT c.id, c.card_id, c.quantity, c.condition, c.printing, c.language, c.grader, c.grade,
      c.is_trade, c.favorite, c.location_id, c.market_value,
      cc.name, cc.set_name, cc.number, cc.image_url, cc.game, cc.rarity,
      cc.price_trend, cc.price_normal, cc.price_holofoil, cc.price_reverse_holofoil, cc.price_1st_edition, cc.price_currency, cc.justtcg_prices
    FROM collection c JOIN card_cache cc ON cc.id = c.card_id
    WHERE c.user_id = ? AND c.list_type = 'collection' AND c.quantity > 0`, [userId]);
  const deckRows = await sql.all(`SELECT dc.card_id, SUM(dc.quantity) AS quantity FROM deck_cards dc
    JOIN decks d ON d.id = dc.deck_id WHERE d.user_id = ? GROUP BY dc.card_id`, [userId]);
  const deckNeed = new Map(deckRows.map(row => [row.card_id, Number(row.quantity) || 0]));

  const byCard = new Map();
  for (const source of rows) {
    const row = applyConditionPrices(source);
    const key = JSON.stringify([row.printing || 'Normal', row.language || 'English', row.grader || 'Raw', row.grade ?? null]);
    const groups = byCard.get(row.card_id) || new Map();
    const group = groups.get(key) || [];
    group.push(row);
    groups.set(key, group);
    byCard.set(row.card_id, groups);
  }

  // The kept copy is the best one; favourites are kept as well, never offered.
  const better = (a, b) => (a.is_trade - b.is_trade)
    || (conditionRank(a.condition) - conditionRank(b.condition)) || ((b.location_id ? 1 : 0) - (a.location_id ? 1 : 0)) || (a.id - b.id);
  const result = [];
  for (const [cardId, groups] of byCard) {
    const keptByGroup = new Map();
    const spare = [];
    let kept = 0;
    for (const [key, copies] of groups) {
      copies.sort(better);
      const listed = copies.filter(copy => copy.is_trade);
      const free = copies.filter(copy => !copy.is_trade);
      if (!free.length) continue;
      const [keep, ...rest] = free;
      kept += (keep.quantity || 1) + rest.filter(copy => copy.favorite).reduce((sum, copy) => sum + (copy.quantity || 1), 0);
      keptByGroup.set(key, { keep, listed: listed.length, rest });
      spare.push(...rest.filter(copy => !copy.favorite));
    }
    let reserve = Math.max(0, (deckNeed.get(cardId) || 0) - kept);
    spare.sort(better);
    const reserved = new Set();
    for (const copy of spare) {
      if (!reserve) break;
      reserved.add(copy.id);
      reserve = Math.max(0, reserve - (copy.quantity || 1));
    }
    for (const [, group] of keptByGroup) {
      const offered = group.rest.filter(copy => !reserved.has(copy.id) && !copy.favorite && (copy.quantity || 1) === 1);
      if (!offered.length) continue;
      const sample = group.keep;
      const price = Number(resolveCardPrice(sample));
      result.push({
        card_id: cardId, name: sample.name, set_name: sample.set_name, number: sample.number, image_url: sample.image_url,
        game: sample.game, rarity: sample.rarity, printing: sample.printing || 'Normal', language: sample.language || 'English',
        grader: sample.grader || 'Raw', grade: sample.grade ?? null,
        owned: 1 + group.rest.length + group.listed, already_listed: group.listed,
        deck_reserved: group.rest.filter(copy => reserved.has(copy.id)).length,
        keep_entry_id: sample.id, keep_condition: sample.condition,
        unit_price: Number.isFinite(price) && price > 0 ? price : null, price_currency: sample.price_currency || 'USD',
        suggestions: offered.map(copy => ({ entry_id: copy.id, condition: copy.condition, placed: Boolean(copy.location_id) })),
      });
    }
  }
  result.sort((a, b) => (b.unit_price || 0) - (a.unit_price || 0) || String(a.name).localeCompare(String(b.name)));
  return { items: result, total_copies: result.reduce((sum, item) => sum + item.suggestions.length, 0) };
}

async function apply(sql, userId, body) {
  const ids = Array.isArray(body.entry_ids) ? [...new Set(body.entry_ids.map(Number))] : [];
  if (!ids.length || ids.length > 1000 || !ids.every(Number.isSafeInteger)) throw fail(400, 'Choose between 1 and 1000 copies');
  const result = await sql.run(`UPDATE collection SET is_trade = 1
    WHERE user_id = ? AND list_type = 'collection' AND id IN (${ids.map(() => '?').join(',')})`, [userId, ...ids]);
  return { marked: result.changes || 0 };
}

module.exports = { suggestions, apply };
