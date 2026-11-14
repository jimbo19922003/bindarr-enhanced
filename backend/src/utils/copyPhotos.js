'use strict';

// Owner photos of one physical copy (front and back), for documenting condition.
// Uploads are decoded and re-encoded with sharp: EXIF orientation is applied and
// every metadata block (GPS, camera, timestamps) is dropped, so a photo shared on
// a trade page carries nothing but pixels. Files live beside the database, never
// in the static web root; reads always go through an ownership check.

const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');
const sharp = require('sharp');

const SIDES = ['front', 'back'];
const MAX_EDGE = 1600;
const MAX_INPUT_PIXELS = 60_000_000;

const fail = (status, message) => Object.assign(new Error(message), { status });

async function prepare({ run }) {
  await run(`CREATE TABLE IF NOT EXISTS copy_photo (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    collection_id INTEGER NOT NULL,
    side TEXT NOT NULL CHECK(side IN ('front', 'back')),
    file_name TEXT NOT NULL,
    public_id TEXT NOT NULL UNIQUE,
    width INTEGER,
    height INTEGER,
    share_in_trades INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (collection_id, side)
  )`);
  await run('CREATE INDEX IF NOT EXISTS idx_copy_photo_user ON copy_photo(user_id, collection_id)');
}

function createCopyPhotos({ db, dir }) {
  const fileFor = name => {
    if (!/^[a-f0-9]{32}\.webp$/.test(name)) throw fail(500, 'Invalid photo file');
    return path.join(dir, name);
  };

  async function ownedCopy(userId, collectionId) {
    const copy = await db.get("SELECT id FROM collection WHERE id = ? AND user_id = ? AND list_type = 'collection'", [Number(collectionId), userId]);
    if (!copy) throw fail(404, 'Collection copy not found');
    return copy;
  }

  async function list(userId, collectionId) {
    await ownedCopy(userId, collectionId);
    const rows = await db.all(`SELECT id, side, width, height, share_in_trades, created_at FROM copy_photo
      WHERE user_id = ? AND collection_id = ? ORDER BY side`, [userId, Number(collectionId)]);
    return rows.map(row => ({ ...row, share_in_trades: Boolean(row.share_in_trades) }));
  }

  async function save(userId, collectionId, side, buffer) {
    if (!SIDES.includes(side)) throw fail(400, 'Photo side must be front or back');
    if (!Buffer.isBuffer(buffer) || !buffer.length) throw fail(400, 'An image file is required');
    await ownedCopy(userId, collectionId);
    let output;
    try {
      output = await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' })
        .rotate()
        .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 85 })
        .toBuffer({ resolveWithObject: true });
    } catch {
      throw fail(400, 'That file is not a supported image');
    }
    await fs.mkdir(dir, { recursive: true });
    const fileName = `${crypto.randomBytes(16).toString('hex')}.webp`;
    await fs.writeFile(fileFor(fileName), output.data, { mode: 0o600 });
    const previous = await db.get('SELECT file_name, share_in_trades FROM copy_photo WHERE collection_id = ? AND side = ? AND user_id = ?',
      [Number(collectionId), side, userId]);
    try {
      await db.run(`INSERT INTO copy_photo (user_id, collection_id, side, file_name, public_id, width, height, share_in_trades)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(collection_id, side) DO UPDATE SET file_name = excluded.file_name, public_id = excluded.public_id,
          width = excluded.width, height = excluded.height, created_at = CURRENT_TIMESTAMP`,
      [userId, Number(collectionId), side, fileName, crypto.randomBytes(16).toString('hex'),
        output.info.width, output.info.height, previous?.share_in_trades ? 1 : 0]);
    } catch (error) {
      await fs.rm(fileFor(fileName), { force: true });
      throw error;
    }
    if (previous) await fs.rm(fileFor(previous.file_name), { force: true }).catch(() => {});
    return list(userId, collectionId);
  }

  async function read(userId, collectionId, side) {
    if (!SIDES.includes(side)) throw fail(404, 'Photo not found');
    const row = await db.get('SELECT file_name FROM copy_photo WHERE user_id = ? AND collection_id = ? AND side = ?',
      [userId, Number(collectionId), side]);
    if (!row) throw fail(404, 'Photo not found');
    return fs.readFile(fileFor(row.file_name)).catch(() => { throw fail(404, 'Photo not found'); });
  }

  async function remove(userId, collectionId, side) {
    if (!SIDES.includes(side)) throw fail(404, 'Photo not found');
    const row = await db.get('SELECT id, file_name FROM copy_photo WHERE user_id = ? AND collection_id = ? AND side = ?',
      [userId, Number(collectionId), side]);
    if (!row) throw fail(404, 'Photo not found');
    await db.run('DELETE FROM copy_photo WHERE id = ? AND user_id = ?', [row.id, userId]);
    await fs.rm(fileFor(row.file_name), { force: true }).catch(() => {});
    return list(userId, collectionId);
  }

  async function setShared(userId, collectionId, shared) {
    if (typeof shared !== 'boolean') throw fail(400, 'Sharing must be true or false');
    await ownedCopy(userId, collectionId);
    await db.run('UPDATE copy_photo SET share_in_trades = ? WHERE user_id = ? AND collection_id = ?', [shared ? 1 : 0, userId, Number(collectionId)]);
    return list(userId, collectionId);
  }

  // Public ids of shared photos for copies currently listed for trade.
  async function sharedFor(userId, collectionIds) {
    const ids = [...new Set(collectionIds.map(Number).filter(Number.isSafeInteger))];
    if (!ids.length) return new Map();
    const rows = await db.all(`SELECT p.collection_id, p.side, p.public_id FROM copy_photo p
      JOIN collection c ON c.id = p.collection_id AND c.user_id = p.user_id
      WHERE p.user_id = ? AND p.share_in_trades = 1 AND c.list_type = 'collection' AND c.is_trade = 1
        AND p.collection_id IN (${ids.map(() => '?').join(',')}) ORDER BY p.collection_id, p.side DESC`, [userId, ...ids]);
    const byCopy = new Map();
    for (const row of rows) {
      const photos = byCopy.get(row.collection_id) || [];
      photos.push({ side: row.side, id: row.public_id });
      byCopy.set(row.collection_id, photos);
    }
    return byCopy;
  }

  async function readShared(userId, publicId, allowedCopyIds) {
    if (!/^[a-f0-9]{32}$/.test(String(publicId))) throw fail(404, 'Photo not found');
    const row = await db.get(`SELECT p.file_name, p.collection_id FROM copy_photo p
      JOIN collection c ON c.id = p.collection_id AND c.user_id = p.user_id
      WHERE p.user_id = ? AND p.public_id = ? AND p.share_in_trades = 1 AND c.list_type = 'collection' AND c.is_trade = 1`,
    [userId, publicId]);
    if (!row || (allowedCopyIds && !allowedCopyIds.has(row.collection_id))) throw fail(404, 'Photo not found');
    return fs.readFile(fileFor(row.file_name)).catch(() => { throw fail(404, 'Photo not found'); });
  }

  // Copies leave the collection through many paths (sales, trades, rips undone),
  // so photo rows of vanished copies are swept rather than chased.
  async function sweepOrphans() {
    const rows = await db.all(`SELECT p.id, p.file_name FROM copy_photo p
      LEFT JOIN collection c ON c.id = p.collection_id AND c.user_id = p.user_id
      WHERE c.id IS NULL`);
    for (const row of rows) {
      await db.run('DELETE FROM copy_photo WHERE id = ?', [row.id]);
      await fs.rm(fileFor(row.file_name), { force: true }).catch(() => {});
    }
    return rows.length;
  }

  return { list, save, read, remove, setShared, sharedFor, readShared, sweepOrphans };
}

module.exports = { prepare, createCopyPhotos, SIDES };
