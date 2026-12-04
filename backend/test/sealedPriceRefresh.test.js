'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.env.DB_PATH = path.join(os.tmpdir(), `bindarr-sealed-refresh-${process.pid}.db`);
process.env.DEFAULT_ADMIN_PASSWORD = 'test-admin-password';
const db = require('../src/db');
const { createSealedPriceRefresh } = require('../src/utils/sealedPriceRefresh');
const DAY = 86400000;
async function main() {
  await db.initDb();
  const admin = await db.get("SELECT id FROM users WHERE username = 'admin'");
  const other = await db.run("INSERT INTO users (username, password_hash, role, share_token) VALUES ('sealed-other', 'x', 'member', ?)",
    [require('crypto').randomBytes(32).toString('hex')]);
  let at = Date.now(), price = '15.00';
  const calls = [];
  const ids = {};
  for (const [name, remaining, productArchived, lotArchived, source] of [
    ['owned', 2, null, null, 'pokewallet'], ['duplicate', 1, null, null, 'pokewallet'],
    ['empty', 0, null, null, 'pokewallet'], ['archived', 1, '2020-01-01', null, 'pokewallet'],
    ['archived-lot', 1, null, '2020-01-01', 'pokewallet'], ['manual', 1, null, null, 'manual'],
    ['unpriced', 1, null, null, 'pokewallet'], ['failure', 1, null, null, 'pokewallet'],
    ['sold-during-refresh', 1, null, null, 'pokewallet'],
    ['edited-during-refresh', 1, null, null, 'pokewallet'],
  ]) {
    const userId = name === 'duplicate' ? other.lastID : admin.id;
    ids[name] = (await db.run(`INSERT INTO sealed_product (user_id, name, product_type, provider, provider_product_id,
      market_price_cents, market_currency, market_source, market_quoted_at, archived_at)
      VALUES (?, ?, 'etb', 'pokewallet', ?, 1000, 'USD', ?, '2020-01-01', ?)`,
    [userId, name, name === 'duplicate' ? 'owned' : name, source, productArchived])).lastID;
    await db.run(`INSERT INTO sealed_lot (user_id, product_id, quantity, remaining_quantity, total_cost_cents, remaining_cost_cents, currency, archived_at)
      VALUES (?, ?, 2, ?, 1000, 500, 'USD', ?)`, [userId, ids[name], remaining, lotArchived]);
  }
  const refresh = createSealedPriceRefresh({ database: db, now: () => at, catalog: { refreshOwned: async product => {
    calls.push(product.name);
    if (product.name === 'unpriced') return { market_price: null, market_currency: 'USD' };
    if (product.name === 'failure') throw Object.assign(new Error('unavailable'), { code: 'network_error' });
    if (product.name === 'sold-during-refresh') await db.run('UPDATE sealed_lot SET remaining_quantity = 0 WHERE product_id = ?', [product.id]);
    if (product.name === 'edited-during-refresh') await db.run("UPDATE sealed_product SET market_price_cents = 3000, market_source = 'manual' WHERE id = ?", [product.id]);
    return { market_price: price, market_currency: 'USD' };
  } } });
  const first = await refresh.sweep();
  assert.equal(first.updated, 2);
  assert.equal(first.failed, 1);
  assert.equal(first.unpriced, 1);
  assert.deepEqual(calls, ['owned', 'unpriced', 'failure', 'sold-during-refresh', 'edited-during-refresh'], 'one lookup serves duplicate products; only on-hand, active catalog values are requested');
  const saved = name => db.get('SELECT market_price_cents, market_quoted_at FROM sealed_product WHERE id = ?', [ids[name]]);
  assert.equal((await saved('owned')).market_price_cents, 1500);
  for (const name of ['empty', 'archived', 'archived-lot', 'manual', 'unpriced', 'failure', 'sold-during-refresh']) {
    assert.equal((await saved(name)).market_price_cents, 1000);
    assert.equal((await saved(name)).market_quoted_at, '2020-01-01');
  }
  const count = calls.length;
  assert.equal((await refresh.sweep()).updated, 0);
  assert.equal(calls.length, count, 'daily refresh and failed-quote retry windows are persistent');
  at += DAY;
  price = '18.00';
  assert.equal((await refresh.sweep()).updated, 2);
  assert.equal((await saved('owned')).market_price_cents, 1800);
  assert.equal((await saved('duplicate')).market_price_cents, 1800);
  assert.equal((await saved('manual')).market_price_cents, 1000);
  assert.equal((await saved('edited-during-refresh')).market_price_cents, 3000, 'a concurrent manual appraisal is never overwritten');
  console.log('sealedPriceRefresh.test.js: all assertions passed');
}
async function cleanup() {
  await new Promise((resolve, reject) => db.dbConnection.close(error => error ? reject(error) : resolve()));
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(process.env.DB_PATH + suffix); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}
main().then(async () => { await cleanup(); process.exit(0); }, async error => { console.error(error); await cleanup(); process.exit(1); });
