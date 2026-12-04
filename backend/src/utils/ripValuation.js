'use strict';
const db = require('../db');
const { resolveCardPrice } = require('./priceHelpers');
const { createReportingValuation } = require('./reportingValuation');
const { applyConditionPrices } = require('./justtcgValuation');

async function cardForPull(userId, pull) {
  const cardId = pull.cardId || pull.card_id;
  const collectionId = pull.collectionId || pull.collection_id;
  if (collectionId) {
    const copy = await db.get(`SELECT cc.*, c.card_id, c.printing, c.condition, c.language, c.grader, c.market_value
      FROM collection c JOIN card_cache cc ON cc.id = c.card_id
      WHERE c.id = ? AND c.user_id = ?`, [collectionId, userId]);
    if (copy && (!cardId || copy.card_id === cardId)) return applyConditionPrices(copy);
  }
  if (!cardId) return null;
  const card = await db.get('SELECT * FROM card_cache WHERE id = ?', [cardId]);
  return card ? { ...card, printing: pull.printing || 'Normal' } : null;
}

// byPrinting values the pull the way the collection values the copy: the
// printing's own quote when the provider has one, otherwise the card's general
// market price as an estimate (resolveCardPrice). The rip form labels which one
// the user will get and lets them override it per line.
async function applyPullPrice(pull, card, currency, { byPrinting = false } = {}) {
  card = applyConditionPrices(card);
  if (byPrinting) {
    const price = card ? Number(resolveCardPrice(card)) : 0;
    if (!pull.currentBlank || !(price > 0) || !Number.isFinite(price)) return false;
    pull.currentUnit = Math.round((await createReportingValuation(currency).money(price, card.price_currency)) * 100);
    pull.currentBlank = false;
    return true;
  }
  if (!pull.currentBlank || !card || !(Number(resolveCardPrice(card)) > 0)) return false;
  const normalized = await createReportingValuation(currency).card(card);
  pull.currentUnit = Math.round(normalized.price_trend * 100);
  pull.currentBlank = false;
  return true;
}

// Refresh only market-tracked values. Opening snapshots and manual overrides
// are independent of today's quote.
async function refreshPullPrices(userId, openingIds) {
  if (Array.isArray(openingIds) && !openingIds.length) return 0;
  const restriction = Array.isArray(openingIds) ? ` AND sp.opening_id IN (${openingIds.map(() => '?').join(',')})` : '';
  const rows = await db.all(`SELECT sp.*, o.currency FROM sealed_pull sp
    JOIN sealed_opening o ON o.id = sp.opening_id AND o.user_id = sp.user_id
    WHERE sp.user_id = ? AND sp.card_id IS NOT NULL AND sp.card_id != ''
      AND sp.current_value_source = 'market' AND sp.current_line_cents IS NULL${restriction}`,
  [userId, ...(openingIds || [])]);
  let refreshed = 0;
  for (const row of rows) {
    const card = await cardForPull(userId, row);
    const pull = { currentBlank: true };
    if (!(await applyPullPrice(pull, card, row.currency, { byPrinting: true }))) continue;
    if (pull.currentUnit === row.current_unit_cents) continue;
    const result = await db.run(`UPDATE sealed_pull SET current_unit_cents = ?, updated_at = datetime('now')
      WHERE id = ? AND user_id = ? AND current_value_source = 'market'
        AND current_unit_cents IS ? AND current_line_cents IS NULL`,
    [pull.currentUnit, row.id, userId, row.current_unit_cents]);
    refreshed += result.changes || 0;
  }
  return refreshed;
}
module.exports = { cardForPull, applyPullPrice, refreshPullPrices };
