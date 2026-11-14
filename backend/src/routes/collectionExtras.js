'use strict';

const express = require('express');
const path = require('path');
const db = require('../db');
const milestones = require('../utils/milestones');
const tradeSuggestions = require('../utils/tradeSuggestions');
const { createCopyPhotos } = require('../utils/copyPhotos');

const router = express.Router();
const photos = createCopyPhotos({ db, dir: path.join(path.dirname(db.dbPath), 'card-photos') });
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/avif'];
const rawPhoto = express.raw({ type: PHOTO_TYPES, limit: '15mb' });

const handle = (label, work) => async (req, res) => {
  try {
    await work(req, res);
  } catch (error) {
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'That photo is too large (15 MB max).' });
    if (!error.status) console.error(`${label} failed:`, error.code || error.message);
    res.status(error.status || 500).json({ error: error.status ? error.message : `Could not ${label}` });
  }
};

router.get('/set-goals', handle('load the set goal', async (req, res) => {
  res.json(await milestones.getGoal(db, req.user.id, req.query));
}));
router.put('/set-goals', handle('save the set goal', async (req, res) => {
  res.json(await milestones.setGoal(db, req.user.id, req.body || {}));
}));

router.post('/milestones/sync', handle('record milestones', async (req, res) => {
  res.json(await db.withTransaction(() => milestones.syncSetTiers(db, req.user.id, req.body || {})));
}));
router.get('/milestones', handle('load milestones', async (req, res) => {
  res.json({ milestones: await milestones.list(db, req.user.id) });
}));
router.get('/milestones/pending', handle('load milestones', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ milestones: await milestones.pending(db, req.user.id) });
}));
router.post('/milestones/:id/celebrated', handle('update the milestone', async (req, res) => {
  res.json(await milestones.markCelebrated(db, req.user.id, req.params.id));
}));

router.put('/collection/:id/grail', handle('update the grail flag', async (req, res) => {
  if (typeof req.body?.is_grail !== 'boolean') return res.status(400).json({ error: 'is_grail must be true or false' });
  const result = await db.run("UPDATE collection SET is_grail = ? WHERE id = ? AND user_id = ? AND list_type = 'wishlist'",
    [req.body.is_grail ? 1 : 0, Number(req.params.id), req.user.id]);
  if (!result.changes) return res.status(404).json({ error: 'Wishlist entry not found' });
  res.json({ is_grail: req.body.is_grail });
}));

router.get('/trade-suggestions', handle('load trade suggestions', async (req, res) => {
  res.json(await tradeSuggestions.suggestions(db, req.user.id));
}));
router.post('/trade-suggestions/apply', handle('mark copies for trade', async (req, res) => {
  res.json(await tradeSuggestions.apply(db, req.user.id, req.body || {}));
}));

router.get('/collection/:id/photos', handle('load photos', async (req, res) => {
  res.json({ photos: await photos.list(req.user.id, req.params.id) });
}));
router.put('/collection/:id/photos/:side', rawPhoto, handle('save the photo', async (req, res) => {
  if (!PHOTO_TYPES.includes(String(req.get('content-type') || '').split(';')[0].trim().toLowerCase())) {
    return res.status(415).json({ error: 'Upload a JPEG, PNG, WebP, HEIC or AVIF image' });
  }
  res.json({ photos: await photos.save(req.user.id, req.params.id, req.params.side, req.body) });
}));
router.get('/collection/:id/photos/:side', handle('load the photo', async (req, res) => {
  const data = await photos.read(req.user.id, req.params.id, req.params.side);
  res.set({ 'Content-Type': 'image/webp', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
  res.send(data);
}));
router.delete('/collection/:id/photos/:side', handle('delete the photo', async (req, res) => {
  res.json({ photos: await photos.remove(req.user.id, req.params.id, req.params.side) });
}));
router.put('/collection/:id/photo-sharing', handle('update photo sharing', async (req, res) => {
  res.json({ photos: await photos.setShared(req.user.id, req.params.id, req.body?.share_in_trades) });
}));

// TCGplayer's own set abbreviation for a set name, from the TCGCSV group list
// the sealed catalogue stores. Null when the catalogue is not installed or no
// group carries that exact name — the export then omits the code.
const TCGPLAYER_CATEGORY = { pokemon: 3, mtg: 1, lorcana: 71 };
router.get('/tcgplayer/set-code', handle('look up the set code', async (req, res) => {
  const category = TCGPLAYER_CATEGORY[req.query.game];
  const name = String(req.query.set_name || '').trim();
  if (!category || !name) return res.json({ code: null });
  const row = await db.get(`SELECT abbreviation FROM sealed_catalog_group
    WHERE category_id = ? AND lower(name) = lower(?) AND abbreviation != '' LIMIT 1`, [category, name]).catch(() => null);
  res.json({ code: row?.abbreviation || null });
}));

router.photos = photos;
module.exports = router;
