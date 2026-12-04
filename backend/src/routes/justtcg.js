'use strict';
const express = require('express');

function createJusttcgKeyRouter({ connect, provider = () => require('../justtcgApi').getJusttcgApi() }) {
  const router = express.Router();
  router.get('/', async (_req, res) => {
    try { res.json(await provider().status()); }
    catch (error) {
      console.error('JustTCG key status unavailable:', error.code || 'storage_error');
      res.status(503).json({ error: 'JustTCG key storage is unavailable' });
    }
  });
  router.put('/', async (req, res) => {
    const body = req.body;
    if (!body || Array.isArray(body) || Object.keys(body).some(key => key !== 'key') || typeof body.key !== 'string'
        || !body.key.trim() || body.key.trim().length > 256 || /\s/.test(body.key.trim())) {
      return res.status(400).json({ error: 'Enter a nonempty key containing no whitespace, at most 256 characters' });
    }
    let sql, begun = false;
    try {
      sql = await connect();
      await sql.run('BEGIN IMMEDIATE'); begun = true;
      const key = body.key.trim();
      const changed = await sql.run('UPDATE app_settings SET justtcg_api_key = ? WHERE id = 1', [key]);
      const row = await sql.get('SELECT justtcg_api_key FROM app_settings WHERE id = 1');
      if (changed.changes !== 1 || row?.justtcg_api_key !== key) throw new Error('verification_failed');
      await sql.run('COMMIT'); begun = false;
      res.json({ saved: true, configured: true, savedKeyPresent: true, keySource: 'database' });
    } catch (error) {
      if (begun) await sql.run('ROLLBACK');
      console.error('JustTCG key save failed:', error.code || 'storage_error');
      res.status(503).json({ error: 'Could not persist and verify the JustTCG key' });
    } finally { if (sql) await sql.close(); }
  });
  return router;
}
module.exports = { createJusttcgKeyRouter };
