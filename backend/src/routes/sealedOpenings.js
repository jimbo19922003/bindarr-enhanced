'use strict';
const express = require('express');
const db = require('../db');
const accounting = require('../utils/openingAccounting');
const openings = require('../utils/sealedOpening');
const pokemonProvider = require('../utils/pokemonProvider');
const { pokemonApiFor } = require('../utils/searchApi');
const collection = require('./collection');
const { cardForPull, applyPullPrice, refreshPullPrices } = require('../utils/ripValuation');
const { validatePrinting } = require('../utils/cardPrintings');
const conversion = require('../utils/sealedConversion');
const { createHash } = require('crypto');
const wishlistReconcile = require('../utils/wishlistReconcile');
const router = express.Router();
const MAX_PULLS = 100;
const fail = (res, status, error) => res.status(status).json({ error });
const statusOf = error => Number.isInteger(error?.status) ? error.status : error instanceof TypeError || error instanceof RangeError ? 400 : 500;
function respondError(res, error, fallback) {
  const status = statusOf(error);
  if (status >= 500) console.error(error.code || fallback);
  return fail(res, status, status === 500 ? fallback : error.message);
}
const likeTerm = value => `%${String(value).replace(/[\\%_]/g, ch => `\\${ch}`)}%`;
async function pullsFor(userId, ids) {
  const grouped = new Map(); if (!ids.length) return grouped;
  await refreshPullPrices(userId, ids);
  const rows = await db.all(`SELECT * FROM sealed_pull WHERE user_id = ? AND opening_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`, [userId, ...ids]);
  for (const row of rows) { const list = grouped.get(row.opening_id) || []; list.push(row); grouped.set(row.opening_id, list); }
  return grouped;
}
async function presentOwned(userId, id) {
  const row = await db.get('SELECT * FROM sealed_opening WHERE id = ? AND user_id = ?', [id, userId]);
  if (!row) return null;
  const grouped = await pullsFor(userId, [row.id]); return openings.presentOpening(row, grouped.get(row.id) || []);
}
const cardFor = cardId => cardId ? db.get('SELECT * FROM card_cache WHERE id = ?', [cardId]) : null;
async function forgetFiled(userId, ids) {
  if (!ids?.length) return;
  // A pulled card may have fulfilled a wishlist entry; un-filing it wants that card again.
  await wishlistReconcile.restoreForCopies(db, userId, ids);
  await db.run(`DELETE FROM collection WHERE user_id = ? AND id IN (${ids.map(() => '?').join(',')})`, [userId, ...ids]);
}
async function filePull(user, pull, currency, verifyPrinting) {
  if (!pull.cardId || pull.collectionId) return;
  const known = await cardFor(pull.cardId);
  const added = await collection.addCardToCollection(user, { card_id: pull.cardId, quantity: pull.quantity, printing: pull.printing, language: known?.language || 'English', purchase_price: 0, game: known?.game || 'pokemon', location_id: null }, { openingPull: true });
  pull.filedIds = added.ids?.length ? added.ids : [added.id]; pull.collectionId = added.id;
  const owned = await db.get('SELECT card_id FROM collection WHERE id = ? AND user_id = ?', [added.id, user.id]);
  if (owned?.card_id) pull.cardId = owned.card_id;
  const priced = await cardForPull(user.id, pull);
  if (verifyPrinting) validatePrinting(priced, pull.printing);
  openings.fillFromCard(pull, priced); await applyPullPrice(pull, priced, currency, { byPrinting: true });
}
async function resolvePull(user, raw, currency, fillPrice) {
  const pull = openings.normalizePull(raw, currency); pull.filedIds = [];
  try {
    if (pull.collectionId) {
      const copy = await db.get(`SELECT cc.*, c.card_id, c.printing, c.condition, c.language, c.grader, c.market_value FROM collection c JOIN card_cache cc ON cc.id = c.card_id WHERE c.id = ? AND c.user_id = ?`, [pull.collectionId, user.id]);
      if (!copy) throw new TypeError('Collection card not found');
      if (pull.cardId && pull.cardId !== copy.card_id) throw new TypeError('Card does not match the collection copy');
      pull.printing = copy.printing;
      openings.fillFromCard(pull, copy); if (fillPrice) await applyPullPrice(pull, copy, currency);
    } else if (pull.cardId) {
      const card = await cardFor(pull.cardId); if (!card) throw new TypeError('Card not found');
      if (fillPrice && raw.printing != null) validatePrinting(card, pull.printing);
      openings.fillFromCard(pull, card); if (fillPrice) await filePull(user, pull, currency, raw.printing != null);
    }
    if (fillPrice) openings.snapshotOpeningValue(pull);
    if (!pull.name) throw new TypeError('Pull name is required');
    return pull;
  } catch (error) { await forgetFiled(user.id, pull.filedIds); throw error; }
}
const filedIdsOf = row => String(row?.filed_ids || '').split(',').map(Number).filter(id => Number.isSafeInteger(id) && id > 0);
async function releaseFiled(userId, rows) { await forgetFiled(userId, rows.flatMap(filedIdsOf)); }
async function insertPull(userId, openingId, pull) {
  const filed = (pull.filedIds || []).filter(id => Number.isSafeInteger(id) && id > 0);
  await db.run(`INSERT INTO sealed_pull (user_id, opening_id, card_id, collection_id, name, set_name, number, image_url, quantity, current_unit_cents, current_line_cents, opened_unit_cents, opened_line_cents, filed_ids, current_value_source, printing) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [userId, openingId, pull.cardId || null, pull.collectionId, pull.name, pull.setName, pull.number, pull.imageUrl, pull.quantity, pull.currentUnit, pull.currentLine, pull.openedUnit, pull.openedLine, filed.join(','), pull.currentSource, pull.printing]);
}
async function catalogSets(lang) {
  const api = await pokemonApiFor(lang);
  if (api.localOnly) return { sets: await api.listSets(lang), localOnly: true };
  const provider = await pokemonProvider.providerFor(lang);
  if (provider !== pokemonProvider.POKEMONTCG) {
    try { if (typeof api.listSets === 'function') { const sets = await api.listSets(lang); if (sets?.length) return { sets, localOnly: false }; } } catch (error) { console.error('Card set list unavailable for an opening', error.message); }
  }
  return { sets: await db.all("SELECT id, name FROM sets WHERE game = 'pokemon'"), localOnly: false };
}
router.get('/sealed/card-set', async (req, res) => {
  try {
    const code = String(req.query.code || '').slice(0, 40), name = String(req.query.name || '').slice(0, 120);
    const { sets, localOnly } = await catalogSets(String(req.query.lang || 'en').slice(0, 12));
    const cached = !localOnly && name ? await db.all("SELECT DISTINCT set_id, set_name FROM card_cache WHERE game = 'pokemon' AND set_name = ? COLLATE NOCASE", [name]) : [];
    res.json(openings.pickCatalogSet({ code, name, cached, sets }));
  } catch (error) {
    if (error.code === 'LOCAL_CATALOG_SYNC_REQUIRED') return res.status(503).json({ error: 'Synchronize the local Pokémon catalog for this language before searching.', code: error.code });
    respondError(res, error, 'Could not find the card set.');
  }
});
router.get('/sealed/cards', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim(); if (q.length < 2) return res.json({ cards: [] });
    const cards = await db.all(`SELECT id, name, set_name, number, image_url, price_trend, price_currency FROM card_cache WHERE name LIKE ? ESCAPE '\\' ORDER BY name LIMIT 8`, [likeTerm(q.slice(0, 80))]);
    res.json({ cards: cards.map(card => ({ id: card.id, name: card.name, set_name: card.set_name || '', number: card.number || '', image_url: card.image_url || '', price: card.price_trend == null ? null : Number(card.price_trend), currency: card.price_currency || null })) });
  } catch (error) { respondError(res, error, 'Could not look up cards.'); }
});
router.get('/sealed/products/:id/openings', async (req, res) => {
  try {
    const product = await db.get('SELECT id FROM sealed_product WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    if (!product) return fail(res, 404, 'Sealed product not found');
    const conversions = await conversion.listConversions(req.user.id, product.id);
    const rows = await db.all(`SELECT o.* FROM sealed_opening o WHERE o.user_id = ? AND (o.product_id = ?
      OR o.lot_id IN (SELECT p.lot_id FROM sealed_pack_lot p JOIN sealed_opening parent ON parent.id = p.opening_id WHERE parent.product_id = ? AND parent.user_id = ?)) ORDER BY o.id`, [req.user.id, product.id, product.id, req.user.id]);
    const grouped = await pullsFor(req.user.id, rows.map(row => row.id));
    const presented = rows.map(row => openings.presentOpening(row, grouped.get(row.id) || []));
    for (const item of conversions) for (const pack of item.packs) pack.openings = presented.filter(row => row.lot_id === pack.id);
    res.json({ openings: presented.filter(row => row.product_id === product.id && !conversions.some(item => item.packs.some(pack => pack.id === row.lot_id))), conversions });
  } catch (error) { respondError(res, error, 'Could not list openings.'); }
});
router.get('/sealed/openings/:id', async (req, res) => {
  try { const opening = await presentOwned(req.user.id, req.params.id); if (!opening) return fail(res, 404, 'Opening not found'); res.json({ opening }); } catch (error) { respondError(res, error, 'Could not read that opening.'); }
});
router.post('/sealed/lots/:id/openings', async (req, res) => {
  try {
    const body = req.body || {}; if (body.quantity != null && Number(body.quantity) !== 1) return fail(res, 400, 'Open one unit at a time so each box stays its own opening.');
    const packs = body.packs === undefined ? null : conversion.normalizePacks(body.packs);
    let hash;
    if (packs) {
      if (!/^[A-Za-z0-9-]{8,128}$/.test(body.request_id || '')) return fail(res, 400, 'A valid conversion request ID is required');
      hash = createHash('sha256').update(JSON.stringify({ lot_id: String(req.params.id), body })).digest('hex');
      const prior = await conversion.conversionFor(req.user.id, body.request_id, hash);
      if (prior) return res.status(200).json({ opening: await presentOwned(req.user.id, prior.opening_id) });
    }
    const raw = body.pulls == null ? [] : body.pulls; if (!Array.isArray(raw) || raw.length > MAX_PULLS) return fail(res, 400, 'An opening can record at most 100 pulls.');
    const preview = await db.get('SELECT currency FROM sealed_lot WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]); if (!preview) return fail(res, 404, 'Sealed lot not found');
    const prepared = [];
    try { for (const pull of raw) prepared.push(await resolvePull(req.user, pull, preview.currency, true)); } catch (error) { await forgetFiled(req.user.id, prepared.flatMap(pull => pull.filedIds)); throw error; }
    let result;
    try { result = await db.withTransaction(async () => {
      if (packs) {
        const prior = await conversion.conversionFor(req.user.id, body.request_id, hash);
        if (prior) return { id: prior.opening_id, replayed: true };
      }
      const lot = await db.get('SELECT * FROM sealed_lot WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
      if (!lot || lot.archived_at) { const error = new Error('Sealed lot not found'); error.status = 404; throw error; }
      const product = await db.get('SELECT id, archived_at FROM sealed_product WHERE id = ? AND user_id = ?', [lot.product_id, req.user.id]);
      if (!product || product.archived_at) { const error = new Error('Sealed product not found'); error.status = 404; throw error; }
      if (packs && await db.get('SELECT lot_id FROM sealed_pack_lot WHERE lot_id = ?', [lot.id])) throw new TypeError('A converted pack must be opened directly, not converted again.');
      if (lot.remaining_quantity < 1) throw new RangeError('Insufficient sealed quantity');
      const allocated = accounting.allocateOpening({ remainingQuantity: lot.remaining_quantity, remainingCostCents: lot.remaining_cost_cents, quantity: 1 });
      await db.run(`UPDATE sealed_lot SET remaining_quantity = ?, remaining_cost_cents = ?, updated_at = datetime('now') WHERE id = ? AND user_id = ?`, [allocated.remainingQuantity, allocated.remainingCostCents, lot.id, req.user.id]);
      const costPending = packs || await conversion.pendingLot(db, req.user.id, lot.id);
      const inserted = await db.run(`INSERT INTO sealed_opening (user_id, product_id, lot_id, quantity, cost_cents, currency, opened_at, notes, entry_complete, cost_pending) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`, [req.user.id, lot.product_id, lot.id, allocated.costCents, lot.currency, openings.openedOn(body.opened_at, lot.currency), openings.notesOf(body.notes), body.entry_complete === true ? 1 : 0, costPending ? 1 : 0]);
      if (packs) {
        await db.run('INSERT INTO sealed_product_conversion (opening_id, user_id, source_cost_cents, request_id, payload_hash) VALUES (?, ?, ?, ?, ?)', [inserted.lastID, req.user.id, allocated.costCents, body.request_id, hash]);
        await conversion.createPacks(req.user.id, inserted.lastID, lot, packs);
      }
      for (const pull of prepared) await insertPull(req.user.id, inserted.lastID, pull);
      if (packs) await conversion.finalizeAllocation(req.user.id, inserted.lastID);
      return { id: inserted.lastID, replayed: false };
    }); } catch (error) { await forgetFiled(req.user.id, prepared.flatMap(pull => pull.filedIds)); throw error; }
    if (result.replayed) await forgetFiled(req.user.id, prepared.flatMap(pull => pull.filedIds));
    res.status(result.replayed ? 200 : 201).json({ opening: await presentOwned(req.user.id, result.id) });
  } catch (error) { if (error.message === 'Insufficient sealed quantity') error.message = 'Not enough sealed units left in that lot.'; respondError(res, error, 'Could not open that product.'); }
});
router.put('/sealed/openings/:id/conversion-values', async (req, res) => {
  try {
    const status = await db.withTransaction(async () => {
      const row = await db.get('SELECT * FROM sealed_product_conversion WHERE opening_id = ? AND user_id = ?', [req.params.id, req.user.id]);
      if (!row) { const error = new Error('Conversion not found'); error.status = 404; throw error; }
      if (row.allocation_status === 'finalized') { const error = new Error('Market-value allocation is already finalized. Its opening-time values are frozen.'); error.status = 409; throw error; }
      const body = req.body || {};
      if (!Array.isArray(body.packs) || body.packs.length > 500 || !Array.isArray(body.promos) || body.promos.length > MAX_PULLS) throw new TypeError('Provide pack and promo market values');
      const sealed = require('../utils/sealedInventory');
      const seen = new Set();
      for (const pack of body.packs) {
        const id = Number(pack.lot_id);
        if (!Number.isSafeInteger(id) || seen.has(id)) throw new TypeError('Pack IDs must be unique integers');
        seen.add(id);
        const value = pack.market_value == null || pack.market_value === '' ? null : sealed.moneyToCents(pack.market_value, 'Pack market value');
        const result = await db.run('UPDATE sealed_pack_lot SET market_unit_cents = ? WHERE lot_id = ? AND opening_id = ?', [value, id, row.opening_id]);
        if (!result.changes) throw new TypeError('Pack does not belong to this conversion');
      }
      seen.clear();
      for (const promo of body.promos) {
        const id = Number(promo.pull_id);
        if (!Number.isSafeInteger(id) || seen.has(id)) throw new TypeError('Promo IDs must be unique integers');
        seen.add(id);
        const value = promo.market_value == null || promo.market_value === '' ? null : sealed.moneyToCents(promo.market_value, 'Promo line market value');
        const result = await db.run(`UPDATE sealed_pull SET opened_line_cents = ?, opened_unit_cents = NULL, updated_at = datetime('now')
          WHERE id = ? AND opening_id = ? AND user_id = ?`, [value, id, row.opening_id, req.user.id]);
        if (!result.changes) throw new TypeError('Promo does not belong to this conversion');
      }
      return conversion.finalizeAllocation(req.user.id, row.opening_id);
    });
    res.json({ allocation_status: status });
  } catch (error) { respondError(res, error, 'Could not save conversion market values.'); }
});
router.put('/sealed/openings/:id', async (req, res) => {
  try {
    const existing = await db.get('SELECT * FROM sealed_opening WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]); if (!existing) return fail(res, 404, 'Opening not found');
    const body = req.body || {}, has = field => Object.prototype.hasOwnProperty.call(body, field);
    await db.run(`UPDATE sealed_opening SET notes = ?, opened_at = ?, entry_complete = ?, updated_at = datetime('now') WHERE id = ? AND user_id = ?`, [has('notes') ? openings.notesOf(body.notes) : existing.notes, has('opened_at') ? openings.openedOn(body.opened_at, existing.currency) : existing.opened_at, has('entry_complete') ? body.entry_complete === true ? 1 : 0 : existing.entry_complete, existing.id, req.user.id]);
    res.json({ opening: await presentOwned(req.user.id, existing.id) });
  } catch (error) { respondError(res, error, 'Could not update that opening.'); }
});
router.delete('/sealed/openings/:id', async (req, res) => {
  try {
    await db.withTransaction(async () => {
      const opening = await db.get('SELECT * FROM sealed_opening WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]); if (!opening) { const error = new Error('Opening not found'); error.status = 404; throw error; }
      const lot = await db.get('SELECT * FROM sealed_lot WHERE id = ? AND user_id = ?', [opening.lot_id, req.user.id]); if (!lot) { const error = new Error('Sealed lot not found'); error.status = 404; throw error; }
      const convertedCost = await conversion.removePacks(req.user.id, opening.id);
      const quantity = lot.remaining_quantity + opening.quantity, cost = lot.remaining_cost_cents + (convertedCost ?? opening.cost_cents);
      if (quantity > lot.quantity || cost > lot.total_cost_cents) { const error = new Error('This opening cannot be removed because the lot was changed after it was opened.'); error.status = 409; throw error; }
      await releaseFiled(req.user.id, await db.all('SELECT filed_ids FROM sealed_pull WHERE opening_id = ? AND user_id = ?', [opening.id, req.user.id]));
      await db.run(`UPDATE sealed_lot SET remaining_quantity = ?, remaining_cost_cents = ?, updated_at = datetime('now') WHERE id = ? AND user_id = ?`, [quantity, cost, lot.id, req.user.id]);
      await db.run('DELETE FROM sealed_opening WHERE id = ? AND user_id = ?', [opening.id, req.user.id]);
    }); res.json({ ok: true });
  } catch (error) { respondError(res, error, 'Could not remove that opening.'); }
});
router.post('/sealed/openings/:id/pulls', async (req, res) => {
  try {
    const opening = await db.get('SELECT * FROM sealed_opening WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]); if (!opening) return fail(res, 404, 'Opening not found');
    const count = await db.get('SELECT COUNT(*) AS n FROM sealed_pull WHERE opening_id = ? AND user_id = ?', [opening.id, req.user.id]); if (count.n >= MAX_PULLS) return fail(res, 400, 'An opening can record at most 100 pulls.');
    const pull = await resolvePull(req.user, req.body || {}, opening.currency, true);
    try { await insertPull(req.user.id, opening.id, pull); } catch (error) { await forgetFiled(req.user.id, pull.filedIds); throw error; }
    res.status(201).json({ opening: await presentOwned(req.user.id, opening.id) });
  } catch (error) { respondError(res, error, 'Could not add that pull.'); }
});
router.put('/sealed/openings/:id/pulls/:pullId', async (req, res) => {
  try {
    const opening = await db.get('SELECT * FROM sealed_opening WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]); if (!opening) return fail(res, 404, 'Opening not found');
    const existing = await db.get('SELECT * FROM sealed_pull WHERE id = ? AND opening_id = ? AND user_id = ?', [req.params.pullId, opening.id, req.user.id]); if (!existing) return fail(res, 404, 'Pull not found');
    const pull = await resolvePull(req.user, req.body || {}, opening.currency, false);
    if (pull.cardId === existing.card_id) {
      if (req.body?.printing == null && !pull.collectionId) pull.printing = existing.printing;
      if (pull.currentUnit === existing.current_unit_cents && pull.currentLine === existing.current_line_cents) {
        pull.currentSource = existing.current_value_source;
      }
    }
    await db.run(`UPDATE sealed_pull SET card_id = ?, collection_id = ?, name = ?, set_name = ?, number = ?, image_url = ?, quantity = ?, current_unit_cents = ?, current_line_cents = ?, opened_unit_cents = ?, opened_line_cents = ?, current_value_source = ?, printing = ?, updated_at = datetime('now') WHERE id = ? AND user_id = ?`, [pull.cardId || null, pull.collectionId, pull.name, pull.setName, pull.number, pull.imageUrl, pull.quantity, pull.currentUnit, pull.currentLine, pull.openedUnit, pull.openedLine, pull.currentSource, pull.printing, existing.id, req.user.id]);
    res.json({ opening: await presentOwned(req.user.id, opening.id) });
  } catch (error) { respondError(res, error, 'Could not update that pull.'); }
});
router.delete('/sealed/openings/:id/pulls/:pullId', async (req, res) => {
  try {
    const existing = await db.get('SELECT id, filed_ids FROM sealed_pull WHERE id = ? AND opening_id = ? AND user_id = ?', [req.params.pullId, req.params.id, req.user.id]); if (!existing) return fail(res, 404, 'Pull not found');
    await db.withTransaction(async () => { await releaseFiled(req.user.id, [existing]); await db.run('DELETE FROM sealed_pull WHERE id = ? AND opening_id = ? AND user_id = ?', [existing.id, req.params.id, req.user.id]); });
    const opening = await presentOwned(req.user.id, req.params.id); if (!opening) return fail(res, 404, 'Opening not found'); res.json({ opening });
  } catch (error) { respondError(res, error, 'Could not remove that pull.'); }
});
router.use(require('./openingBasisStatus'));
router.use(require('./openingEdit'));
module.exports = router;
