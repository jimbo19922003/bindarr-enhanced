// Collection extras: wishlist reconciliation, completion milestones, duplicate
// trade suggestions and per-copy photos, against a real temp SQLite.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDb = path.join(os.tmpdir(), `bindarr-collectionextras-${process.pid}.db`);
process.env.DB_PATH = tmpDb;

const sharp = require('sharp');
const db = require('../src/db');
const reconcile = require('../src/utils/wishlistReconcile');
const milestones = require('../src/utils/milestones');
const suggestions = require('../src/utils/tradeSuggestions');
const { createCopyPhotos } = require('../src/utils/copyPhotos');

const photoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bindarr-photos-'));

async function cleanup() {
  await new Promise(resolve => { try { db.dbConnection.close(() => resolve()); } catch { resolve(); } });
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(tmpDb + suffix); } catch { /* already gone */ }
  }
  fs.rmSync(photoDir, { recursive: true, force: true });
}

const addRow = async (userId, fields) => (await db.run(
  `INSERT INTO collection (user_id, card_id, quantity, condition, printing, language, list_type, is_grail, favorite)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  [userId, fields.card_id || 'c1', fields.quantity || 1, fields.condition || 'Near Mint', fields.printing || 'Holofoil',
    fields.language || 'English', fields.list_type || 'collection', fields.is_grail ? 1 : 0, fields.favorite ? 1 : 0])).lastID;

(async () => {
  await db.initDb();
  const user = (await db.run(`INSERT INTO users (username, password_hash, role, share_token) VALUES ('owner', 'x', 'member', 'tok-a')`)).lastID;
  const other = (await db.run(`INSERT INTO users (username, password_hash, role, share_token) VALUES ('other', 'x', 'member', 'tok-b')`)).lastID;
  await db.run(`INSERT INTO card_cache (id, name, set_id, set_name, number, image_url, game, price_trend)
    VALUES ('c1', 'Pikachu', 's1', 'Set One', '1', 'https://img/1.png', 'pokemon', 5),
           ('c2', 'Raichu', 's1', 'Set One', '2', 'https://img/2.png', 'pokemon', 2)`);

  // Reconciliation: printing must match; a worse condition does not satisfy; grail wishes go first.
  const wishPlain = await addRow(user, { list_type: 'wishlist', quantity: 2 });
  const wishGrail = await addRow(user, { list_type: 'wishlist', is_grail: true });
  const wishReverse = await addRow(user, { list_type: 'wishlist', printing: 'Reverse Holofoil' });
  const othersWish = await addRow(other, { list_type: 'wishlist' });

  const played = await addRow(user, { condition: 'Heavily Played' });
  let result = await reconcile.reconcileAcquired(db, user, [played], { onGrail: milestones.recordGrail });
  assert.deepStrictEqual(result.fulfilled, [], 'a played copy does not satisfy a Near Mint wish');

  const copy = await addRow(user, {});
  result = await reconcile.reconcileAcquired(db, user, [copy], { onGrail: milestones.recordGrail });
  assert.strictEqual(result.fulfilled.length, 1);
  assert.strictEqual(result.fulfilled[0].wishlist_id, wishGrail, 'the grail wish is fulfilled first');
  assert.strictEqual(await db.get('SELECT id FROM collection WHERE id = ?', [wishGrail]), undefined);
  assert.strictEqual((await db.get('SELECT quantity FROM collection WHERE id = ?', [wishPlain])).quantity, 2);
  assert.ok(await db.get('SELECT id FROM collection WHERE id = ?', [wishReverse]), 'a different printing is untouched');
  assert.ok(await db.get('SELECT id FROM collection WHERE id = ?', [othersWish]), 'another user is untouched');
  const grail = (await milestones.pending(db, user)).find(m => m.kind === 'grail');
  assert.ok(grail && grail.card_name === 'Pikachu', 'a grail acquisition is a pending milestone');

  const second = await addRow(user, {});
  await reconcile.reconcileAcquired(db, user, [second]);
  assert.strictEqual((await db.get('SELECT quantity FROM collection WHERE id = ?', [wishPlain])).quantity, 1);

  // Undoing both copies gives the wishes back, the deleted grail with its original id.
  assert.strictEqual(await reconcile.restoreForCopies(db, user, [copy, second]), 2);
  const restored = await db.get('SELECT * FROM collection WHERE id = ?', [wishGrail]);
  assert.ok(restored && restored.is_grail === 1 && restored.list_type === 'wishlist' && restored.user_id === user);
  assert.strictEqual((await db.get('SELECT quantity FROM collection WHERE id = ?', [wishPlain])).quantity, 2);
  assert.strictEqual(await reconcile.restoreForCopies(db, user, [copy]), 0, 'restoring twice is a no-op');

  // Milestones: the first report is a quiet baseline, later new tiers are pending.
  const key = { game: 'pokemon', set_id: 's1', set_name: 'Set One', language: 'English' };
  let sync = await milestones.syncSetTiers(db, user, { ...key, tiers: [{ tier: 'base', achieved: true, owned: 2, total: 2 }] });
  assert.strictEqual(sync.baseline, true);
  assert.strictEqual(sync.created.length, 0);
  sync = await milestones.syncSetTiers(db, user, { ...key, tiers: [
    { tier: 'base', achieved: true }, { tier: 'master', achieved: true, owned: 3, total: 3 }, { tier: 'complete', achieved: false },
  ] });
  assert.deepStrictEqual(sync.created.map(m => m.tier), ['master']);
  sync = await milestones.syncSetTiers(db, user, { ...key, tiers: [{ tier: 'master', achieved: true }] });
  assert.strictEqual(sync.created.length, 0, 'a tier is only reached once');
  await assert.rejects(milestones.markCelebrated(db, other, grail.id), /not found/);
  await milestones.markCelebrated(db, user, grail.id);
  assert.ok(!(await milestones.pending(db, user)).some(m => m.id === grail.id));
  assert.deepStrictEqual(await milestones.setGoal(db, user, { ...key, goal: 'master' }), { goal: 'master' });
  assert.deepStrictEqual(await milestones.getGoal(db, user, key), { goal: 'master' });
  await assert.rejects(milestones.setGoal(db, user, { ...key, goal: 'everything' }), /Unknown/);

  // Suggestions: keep the best copy, never offer favourites, reserve deck needs.
  await db.run("DELETE FROM collection WHERE user_id = ? AND list_type = 'collection'", [user]);
  const best = await addRow(user, { card_id: 'c2' });
  const spareA = await addRow(user, { card_id: 'c2', condition: 'Lightly Played' });
  const spareB = await addRow(user, { card_id: 'c2', condition: 'Moderately Played' });
  await addRow(user, { card_id: 'c2', favorite: true, condition: 'Damaged' });
  let found = await suggestions.suggestions(db, user);
  assert.strictEqual(found.items.length, 1);
  assert.strictEqual(found.items[0].keep_entry_id, best);
  assert.deepStrictEqual(found.items[0].suggestions.map(s => s.entry_id).sort(), [spareA, spareB].sort());
  const deck = (await db.run(`INSERT INTO decks (user_id, name) VALUES (?, 'Deck')`, [user])).lastID;
  await db.run(`INSERT INTO deck_cards (deck_id, card_id, quantity) VALUES (?, 'c2', 3)`, [deck]);
  found = await suggestions.suggestions(db, user);
  assert.deepStrictEqual(found.items[0].suggestions.map(s => s.entry_id), [spareB], 'the better spare stays for the deck');
  await assert.rejects(suggestions.apply(db, user, { entry_ids: [] }), /between 1 and 1000/);
  assert.deepStrictEqual(await suggestions.apply(db, other, { entry_ids: [spareB] }), { marked: 0 });
  assert.deepStrictEqual(await suggestions.apply(db, user, { entry_ids: [spareB] }), { marked: 1 });

  // Photos: re-encoded to WebP without metadata, owner-only, shared only for listed copies.
  const photos = createCopyPhotos({ db, dir: photoDir });
  const jpeg = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#c33' } })
    .withMetadata({ exif: { IFD0: { Copyright: 'secret-location' } } }).jpeg().toBuffer();
  await assert.rejects(photos.save(other, best, 'front', jpeg), /not found/);
  await assert.rejects(photos.save(user, best, 'front', Buffer.from('not an image')), /not a supported image/);
  await assert.rejects(photos.save(user, best, 'side', jpeg), /front or back/);
  const saved = await photos.save(user, best, 'front', jpeg);
  assert.strictEqual(saved.length, 1);
  const stored = await photos.read(user, best, 'front');
  const meta = await sharp(stored).metadata();
  assert.strictEqual(meta.format, 'webp');
  assert.ok(!meta.exif, 'metadata is stripped');
  assert.ok(!stored.includes(Buffer.from('secret-location')));

  const { public_id: publicId } = await db.get('SELECT public_id FROM copy_photo WHERE collection_id = ?', [best]);
  await photos.setShared(user, best, true);
  await assert.rejects(photos.readShared(user, publicId), /not found/, 'a copy not listed for trade is private');
  await db.run('UPDATE collection SET is_trade = 1 WHERE id = ?', [best]);
  assert.ok((await photos.readShared(user, publicId)).length > 0);
  assert.deepStrictEqual((await photos.sharedFor(user, [best])).get(best), [{ side: 'front', id: publicId }]);
  await assert.rejects(photos.readShared(user, publicId, new Set([spareA])), /not found/, 'outside the binder stays private');

  await db.run('DELETE FROM collection WHERE id = ?', [best]);
  assert.strictEqual(await photos.sweepOrphans(), 1);
  assert.deepStrictEqual(fs.readdirSync(photoDir), []);

  console.log('collection extras tests passed');
})()
  .then(cleanup)
  .catch(async error => {
    console.error(error);
    await cleanup();
    process.exit(1);
  });
