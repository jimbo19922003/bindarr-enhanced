'use strict';
const assert = require('assert');
const os = require('os');
const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');
process.env.DB_PATH = path.join(os.tmpdir(), `bindarr-rip-fx-${process.pid}.db`);
process.env.DEFAULT_ADMIN_PASSWORD = 'test-admin-password';
const db = require('../src/db');
require('../src/utils/cardApi').hydrate = async () => {};
require('../src/pokemonPrices').getPokemonPrices = () => ({ refreshCard: async () => {} });
let available = true;
require('../src/utils/currencyConversion').convertCents = async (amount, from, to) => ({
  convertedCents: !available && from !== to ? null : Math.round(amount * (from === to ? 1 : 1.25)), stale: false,
});
const { pickCatalogSet } = require('../src/utils/sealedOpening');

async function main() {
  assert.strictEqual(pickCatalogSet({ code: '30C', name: '30th Celebration', cached: [{ set_id: '30th', set_name: '30th Celebration' }], sets: [] }).set_id, '30th');
  await db.initDb();
  const admin = await db.get("SELECT id FROM users WHERE username = 'admin'");
  const other = await db.run("INSERT INTO users (username, password_hash, role, share_token) VALUES ('other-rip-user', 'x', 'member', ?)", [require('crypto').randomBytes(32).toString('hex')]);
  await db.run(`INSERT INTO card_cache (id, name, game, language, set_id, set_name, number, price_trend, price_normal, price_currency) VALUES
    ('tcgdex-en-rip-usd', 'Dollar card', 'pokemon', 'English', '30th', '30th Celebration', '1', 10, 10, 'USD'),
    ('tcgdex-en-rip-eur', 'Euro card', 'pokemon', 'English', '30th-classic', '30th Classic', '2', 54.85, 54.85, 'EUR')`);
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: Number(req.headers['x-test-user'] || admin.id) }; next(); });
  app.use('/api', require('../src/routes/sealed'));
  app.use('/api', require('../src/routes/sealedOpenings'));
  app.use('/api', require('../src/routes/collection'));
  app.use('/api', require('../src/routes/stats'));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const send = async (method, url, body, userId = admin.id, headers = {}) => {
    const response = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'x-test-user': String(userId), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() };
  };
  try {
    const identity = await send('GET', '/api/scan-queue/identity');
    assert.strictEqual(identity.status, 200);
    const spoofedFields = [{ openingPull: true }, { opening_pull: true }, { acquisition_source: 'opening' }, { context: { openingPull: true } }];
    for (const [index, fields] of spoofedFields.entries()) {
      for (const [url, cardFields, headers] of [
        ['/api/collection', { card_id: 'tcgdex-en-rip-usd' }, {}],
        ['/api/scan-queue/add', { card_id: 'tcgdex-en-rip-usd' }, { 'Idempotency-Key': `zero-cost-test-${index}`, 'X-Scan-Instance': identity.body.instance_id }],
        ['/api/collection/bulk-add', { card_ids: ['tcgdex-en-rip-usd'] }, {}],
      ]) {
        const rejected = await send('POST', url, { ...cardFields, purchase_price: 0, ...fields }, admin.id, headers);
        assert.strictEqual(rejected.status, 409, JSON.stringify(rejected.body));
        assert.strictEqual(rejected.body.code, 'ZERO_COST_CONFIRMATION_REQUIRED');
      }
    }
    assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM collection WHERE user_id = ?', [admin.id])).n, 0);
    const created = await send('POST', '/api/sealed/products', { name: 'Mixed-set box', product_type: 'etb', set_name: '30th Celebration', lot: { quantity: 2, total_cost: '100.00', currency: 'USD' } });
    assert.strictEqual(created.status, 201, JSON.stringify(created.body));
    const productId = created.body.product.id, lotId = created.body.product.lots[0].id;
    const opened = await send('POST', `/api/sealed/lots/${lotId}/openings`, { pulls: [
      { card_id: 'tcgdex-en-rip-usd', quantity: 1 }, { card_id: 'tcgdex-en-rip-eur', quantity: 1 },
    ] });
    assert.strictEqual(opened.status, 201, JSON.stringify(opened.body));
    const opening = opened.body.opening;
    const openingCopies = await db.all('SELECT id, purchase_price, zero_cost_confirmed FROM collection WHERE user_id = ? ORDER BY id', [admin.id]);
    assert.strictEqual(openingCopies.length, 2);
    for (const copy of openingCopies) {
      assert.strictEqual(copy.purchase_price, null);
      assert.strictEqual(copy.zero_cost_confirmed, 0);
      assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM card_acquisition_lot WHERE collection_id = ?', [copy.id])).n, 0);
    }
    const euro = opening.pulls.find(pull => pull.card_id === 'tcgdex-en-rip-eur');
    assert.strictEqual(euro.current_value, '68.56'); assert.strictEqual(euro.value_at_opening, '68.56');
    assert.strictEqual(euro.set_name, '30th Classic');
    assert.strictEqual(opening.analytics.known_value, '78.56');
    assert.strictEqual(opening.analytics.unpriced_quantity, 0);
    const stored = await db.get('SELECT current_unit_cents, opened_unit_cents FROM sealed_pull WHERE id = ?', [euro.id]);
    assert.strictEqual(stored.current_unit_cents, 6856); assert.strictEqual(stored.opened_unit_cents, 6856);
    await db.run(require('../../shared/investmentLedgerSchema.json').dailySchema);
    const timeZone = await require('../src/utils/portfolioTimeZone').readTimeZone(db);
    await db.run(`INSERT INTO portfolio_daily_performance
      (user_id,game,currency,time_zone,day,recorded_at,value_cents,cards_cents,sealed_cents,invested_cents,gain_cents,return_pct,ledger_id,stale_rates,unpriced_cards,unpriced_sealed)
      VALUES (?, '', 'USD', ?, '2000-01-01', 946684800000, 6000, 6000, 0, 0, 6000, NULL, 0, 0, 0, 0)`, [admin.id, timeZone]);
    const stats = await send('GET', '/api/stats');
    assert.strictEqual(stats.body.summary.totalValue, 78.56);
    assert.deepStrictEqual(stats.body.summary.dayChange, { amount: 18.56, since: '2000-01-01', timeZone, incomplete: false });
    assert.strictEqual(stats.body.openingPerformance.reports.find(row => row.currency === 'USD').overall.knownValue, 78.56);

    await db.run("UPDATE card_cache SET price_trend = 60, price_normal = 60 WHERE id = 'tcgdex-en-rip-eur'");
    const otherStats = await send('GET', '/api/stats', null, other.lastID);
    assert.deepStrictEqual(otherStats.body.openingPerformance.reports, []);
    assert.strictEqual((await db.get('SELECT current_unit_cents FROM sealed_pull WHERE id = ?', [euro.id])).current_unit_cents, 6856);
    const increased = await send('GET', '/api/stats');
    const increasedReport = increased.body.openingPerformance.reports[0].overall;
    assert.strictEqual(increasedReport.knownValue, 85);
    assert.strictEqual(increasedReport.openedValue, 78.56);
    assert.strictEqual(increasedReport.sinceOpen, 6.44);
    const liveOpening = await send('GET', `/api/sealed/openings/${opening.id}`);
    assert.strictEqual(liveOpening.body.opening.pulls.find(pull => pull.id === euro.id).current_value, '75.00');
    assert.strictEqual(liveOpening.body.opening.pulls.find(pull => pull.id === euro.id).value_at_opening, '68.56');
    await db.run("UPDATE card_cache SET price_trend = 50, price_normal = 50 WHERE id = 'tcgdex-en-rip-eur'");
    const decreased = await send('GET', '/api/stats');
    assert.strictEqual(decreased.body.openingPerformance.reports[0].overall.sinceOpen, -6.06);
    assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM collection WHERE user_id = ?', [admin.id])).n, 2);
    await db.run("UPDATE card_cache SET price_trend = 54.85, price_normal = 54.85 WHERE id = 'tcgdex-en-rip-eur'");

    await db.run('UPDATE sealed_pull SET current_unit_cents = NULL, opened_unit_cents = NULL WHERE id = ?', [euro.id]);
    const repaired = await send('GET', `/api/sealed/products/${productId}/openings`);
    assert.strictEqual(repaired.body.openings[0].analytics.known_value, '78.56');
    const legacy = await db.get('SELECT current_unit_cents, opened_unit_cents FROM sealed_pull WHERE id = ?', [euro.id]);
    assert.strictEqual(legacy.current_unit_cents, 6856); assert.strictEqual(legacy.opened_unit_cents, null);
    const manualEdit = await send('PUT', `/api/sealed/openings/${opening.id}/pulls/${euro.id}`,
      { card_id: euro.card_id, collection_id: euro.collection_id, quantity: 1, current_value: '12.34', value_at_opening: '11.00' });
    assert.strictEqual(manualEdit.status, 200, JSON.stringify(manualEdit.body));
    await send('GET', `/api/sealed/openings/${opening.id}`);
    const manual = await db.get('SELECT current_unit_cents, opened_unit_cents FROM sealed_pull WHERE id = ?', [euro.id]);
    assert.strictEqual(manual.current_unit_cents, 1234); assert.strictEqual(manual.opened_unit_cents, 1100);
    assert.strictEqual((await send('GET', `/api/sealed/openings/${opening.id}`, null, other.lastID)).status, 404);
    assert.strictEqual((await send('DELETE', `/api/sealed/openings/${opening.id}`, null, other.lastID)).status, 404);
    const copiesBefore = (await db.get('SELECT COUNT(*) AS n FROM collection WHERE user_id = ?', [admin.id])).n;
    available = false;
    const failed = await send('POST', `/api/sealed/lots/${lotId}/openings`, { pulls: [{ card_id: 'tcgdex-en-rip-eur', quantity: 1 }] });
    assert.strictEqual(failed.status, 503);
    assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM collection WHERE user_id = ?', [admin.id])).n, copiesBefore);
    const stock = await db.get('SELECT remaining_quantity FROM sealed_lot WHERE id = ?', [lotId]);
    assert.strictEqual(stock.remaining_quantity, 1);
    available = true;
    const invalid = await send('POST', `/api/sealed/openings/${opening.id}/pulls`, { name: 'Wrong currency', quantity: 1, current_value: '2.00', currency: 'EUR' });
    assert.strictEqual(invalid.status, 400);
    assert.strictEqual((await send('PUT', `/api/sealed/openings/${opening.id}`, { entry_complete: true })).body.opening.entry_complete, true);
    assert.strictEqual((await send('DELETE', `/api/sealed/openings/${opening.id}`)).status, 200);
    assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM collection WHERE user_id = ?', [admin.id])).n, 0);
    assert.strictEqual((await db.get('SELECT remaining_quantity FROM sealed_lot WHERE id = ?', [lotId])).remaining_quantity, 2);
    await db.run(`UPDATE card_cache SET available_printings = '["Holofoil","Reverse Holofoil"]', price_holofoil = 8, price_reverse_holofoil = NULL WHERE id = 'tcgdex-en-rip-eur'`);
    const invalidPrinting = await send('POST', `/api/sealed/lots/${lotId}/openings`, { pulls: [{ card_id: 'tcgdex-en-rip-eur', quantity: 1, printing: 'Normal' }] });
    assert.strictEqual(invalidPrinting.status, 400);
    const finishes = await send('POST', `/api/sealed/lots/${lotId}/openings`, { pulls: [
      { card_id: 'tcgdex-en-rip-eur', quantity: 2, printing: 'Holofoil' },
      { card_id: 'tcgdex-en-rip-eur', quantity: 1, printing: 'Reverse Holofoil' },
      { name: 'Bulk cards', quantity: 20, line_value: '4.00' },
    ] });
    assert.strictEqual(finishes.status, 201, JSON.stringify(finishes.body));
    const finishPulls = finishes.body.opening.pulls;
    assert.strictEqual(finishPulls[0].current_value, '10.00');
    // No Reverse Holofoil quote: valued from the card's market price as an estimate.
    assert.strictEqual(finishPulls[1].current_value, '68.56');
    assert.strictEqual(finishPulls[1].value_at_opening, '68.56');
    const copies = await db.all('SELECT printing FROM collection WHERE user_id = ? ORDER BY id', [admin.id]);
    assert.deepStrictEqual(copies.map(row => row.printing), ['Holofoil', 'Holofoil', 'Reverse Holofoil']);

    // Simulate pre-tracking rows: recover only a genuinely untouched saved quote.
    await db.run(`UPDATE sealed_pull SET opened_unit_cents = NULL, created_at = '2020-01-01', updated_at = '2020-01-01' WHERE id = ?`, [finishPulls[0].id]);
    await db.run(`UPDATE sealed_pull SET opened_unit_cents = NULL, created_at = '2020-01-01', updated_at = '2020-01-02' WHERE id = ?`, [finishPulls[1].id]);
    await db.run('ALTER TABLE sealed_pull DROP COLUMN current_value_source');
    await db.run('ALTER TABLE sealed_pull DROP COLUMN printing');
    await db.initDb();
    const migrated = await db.get('SELECT * FROM sealed_pull WHERE id = ?', [finishPulls[0].id]);
    assert.strictEqual(migrated.current_value_source, 'market');
    assert.strictEqual(migrated.printing, 'Holofoil');
    assert.strictEqual(migrated.opened_unit_cents, 1000);
    assert.strictEqual((await db.get('SELECT current_value_source FROM sealed_pull WHERE id = ?', [finishPulls[2].id])).current_value_source, 'manual');
    assert.strictEqual((await db.get('SELECT opened_unit_cents FROM sealed_pull WHERE id = ?', [finishPulls[1].id])).opened_unit_cents, null);
    await db.run("UPDATE card_cache SET price_holofoil = 12 WHERE id = 'tcgdex-en-rip-eur'");
    const migratedReport = await send('GET', '/api/stats');
    assert.strictEqual(migratedReport.body.openingPerformance.reports[0].overall.sinceOpen, 10);
    assert.strictEqual(migratedReport.body.openingPerformance.reports[0].overall.missingSnapshots, 1);
    await db.initDb();
    assert.strictEqual((await db.get('SELECT opened_unit_cents FROM sealed_pull WHERE id = ?', [finishPulls[0].id])).opened_unit_cents, 1000);
    await db.run("UPDATE card_cache SET price_holofoil = 8 WHERE id = 'tcgdex-en-rip-eur'");

    await send('GET', `/api/sealed/products/${productId}/openings`);
    assert.strictEqual((await db.get('SELECT current_unit_cents FROM sealed_pull WHERE id = ?', [finishPulls[1].id])).current_unit_cents, 6856);
    const override = await send('POST', `/api/sealed/lots/${lotId}/openings`, { pulls: [
      { card_id: 'tcgdex-en-rip-eur', quantity: 1, printing: 'Reverse Holofoil', current_value: '3.00' },
    ] });
    assert.strictEqual(override.status, 201, JSON.stringify(override.body));
    assert.strictEqual(override.body.opening.pulls[0].current_value, '3.00');
    assert.strictEqual(override.body.opening.pulls[0].value_at_opening, '3.00');
    await db.run("UPDATE card_cache SET price_trend = 100 WHERE id = 'tcgdex-en-rip-eur'");
    const manualReport = await send('GET', '/api/stats');
    assert.strictEqual(manualReport.body.openingPerformance.reports[0].overall.knownValue, 152);
    assert.strictEqual((await db.get('SELECT current_line_cents FROM sealed_pull WHERE id = ?', [finishPulls[2].id])).current_line_cents, 400);
    assert.strictEqual((await db.get('SELECT current_unit_cents FROM sealed_pull WHERE id = ?', [override.body.opening.pulls[0].id])).current_unit_cents, 300);
    await db.run("UPDATE card_cache SET price_trend = 54.85 WHERE id = 'tcgdex-en-rip-eur'");
    assert.strictEqual((await send('DELETE', `/api/sealed/openings/${override.body.opening.id}`)).status, 200);
    const gift = await send('POST', '/api/collection', { card_id: 'tcgdex-en-rip-usd', purchase_price: 0, zero_cost_confirmed: true });
    assert.strictEqual(gift.status, 200, JSON.stringify(gift.body));
    const giftCopy = await db.get('SELECT purchase_price, zero_cost_confirmed FROM collection WHERE id = ?', [gift.body.id]);
    assert.strictEqual(giftCopy.purchase_price, 0);
    assert.strictEqual(giftCopy.zero_cost_confirmed, 1);
    assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM card_acquisition_lot WHERE collection_id = ?', [gift.body.id])).n, 1);

    const { createPokemonLocalCatalog } = require('../src/utils/pokemonLocalCatalog');
    const { openConnection } = require('../src/utils/salesRepository');
    const catalog = createPokemonLocalCatalog({ connect: () => openConnection(process.env.DB_PATH) });
    await catalog.importSnapshot({ language: 'en', commit: 'b'.repeat(40),
      sets: [{ id: 'local30', name: '30th Celebration', serie: { id: 'test', name: 'Test' } }],
      cards: [{ id: 'local30-001', localId: '001', name: 'Test Card', category: 'Pokemon', set: { id: 'local30' } }] });
    await db.run('UPDATE app_settings SET pokemon_local_catalog_enabled = 1 WHERE id = 1');
    let remoteCalls = 0;
    require('../src/tcgdexApi').client.defaults.adapter = async () => { remoteCalls++; throw new Error('certificate has expired'); };
    const localSet = await send('GET', '/api/sealed/card-set?code=30C&name=30th%20Celebration&lang=en');
    assert.strictEqual(localSet.status, 200);
    assert.strictEqual(localSet.body.set_id, 'local30');
    const missingSet = await send('GET', '/api/sealed/card-set?name=30th%20Celebration&lang=ja');
    assert.strictEqual(missingSet.status, 503);
    assert.strictEqual(missingSet.body.code, 'LOCAL_CATALOG_SYNC_REQUIRED');
    await catalog.importSnapshot({ language: 'ja', commit: 'c'.repeat(40),
      sets: [{ id: 'jaonly', name: 'Japanese Test', serie: { id: 'test', name: 'Test' } }],
      cards: [{ id: 'jaonly-001', localId: '001', name: 'Japanese Card', category: 'Pokemon', set: { id: 'jaonly' } }] });
    const jaProduct = await send('POST', '/api/sealed/products', { name: 'Japanese box', product_type: 'etb', set_name: 'Japanese Test', language: 'Japanese', lot: { quantity: 1, total_cost: '5.00', currency: 'USD' } });
    assert.strictEqual(jaProduct.status, 201, JSON.stringify(jaProduct.body));
    const jaOpening = await send('POST', `/api/sealed/lots/${jaProduct.body.product.lots[0].id}/openings`, {
      pulls: [{ card_id: 'tcgdex-ja-jaonly-001', quantity: 1 }],
    });
    assert.strictEqual(jaOpening.status, 201, JSON.stringify(jaOpening.body));
    assert.strictEqual(jaOpening.body.opening.pulls[0].card_id, 'tcgdex-ja-jaonly-001');
    assert.strictEqual(remoteCalls, 0);
  } finally { await new Promise(resolve => server.close(resolve)); }
  console.log('sealedOpening.test.js: all assertions passed');
}
async function cleanup() {
  await new Promise((resolve, reject) => db.dbConnection.close(error => error ? reject(error) : resolve()));
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(process.env.DB_PATH + suffix); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}
main().then(async () => { await cleanup(); process.exit(0); }, async error => { console.error(error); await cleanup(); process.exit(1); });
