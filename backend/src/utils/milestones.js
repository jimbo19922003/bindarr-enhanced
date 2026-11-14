'use strict';

// Completion milestones: set tiers reached and grails acquired. Set tiers are
// computed by the client from the set's checklist and reported here; the server
// keeps the first time each tier was reached. The first report for a set is a
// baseline — tiers already complete then are recorded quietly, so installing the
// feature does not celebrate every set finished years ago.

const TIERS = ['base', 'base_plus', 'base_complete', 'master', 'complete'];
const GAMES = ['pokemon', 'mtg', 'lorcana'];

async function prepare({ run }) {
  await run(`CREATE TABLE IF NOT EXISTS set_goal (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    game TEXT NOT NULL,
    set_id TEXT NOT NULL,
    language TEXT NOT NULL,
    goal TEXT NOT NULL CHECK(goal IN ('base', 'base_plus', 'base_complete', 'master', 'complete')),
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, game, set_id, language)
  )`);
  await run(`CREATE TABLE IF NOT EXISTS set_milestone_tracking (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    game TEXT NOT NULL,
    set_id TEXT NOT NULL,
    language TEXT NOT NULL,
    first_seen_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, game, set_id, language)
  )`);
  await run(`CREATE TABLE IF NOT EXISTS collection_milestone (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('set_tier', 'grail')),
    game TEXT,
    set_id TEXT,
    set_name TEXT,
    language TEXT,
    tier TEXT,
    card_id TEXT,
    card_name TEXT,
    image_url TEXT,
    owned INTEGER,
    total INTEGER,
    baseline INTEGER NOT NULL DEFAULT 0,
    celebrated INTEGER NOT NULL DEFAULT 0,
    achieved_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  await run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_milestone_set_tier
    ON collection_milestone(user_id, game, set_id, language, tier) WHERE kind = 'set_tier'`);
  await run('CREATE INDEX IF NOT EXISTS idx_milestone_pending ON collection_milestone(user_id, celebrated)');
}

const fail = (status, message) => Object.assign(new Error(message), { status });
const text = (value, max) => {
  const out = String(value ?? '').trim();
  return out && out.length <= max ? out : null;
};

function setKey(body) {
  const game = String(body.game || '');
  const setId = text(body.set_id, 120);
  const language = text(body.language || 'English', 40);
  if (!GAMES.includes(game) || !setId || !language) throw fail(400, 'A game, set and language are required');
  return { game, setId, language };
}

async function getGoal(sql, userId, query) {
  const { game, setId, language } = setKey(query);
  const row = await sql.get('SELECT goal FROM set_goal WHERE user_id = ? AND game = ? AND set_id = ? AND language = ?',
    [userId, game, setId, language]);
  return { goal: row?.goal || null };
}

async function setGoal(sql, userId, body) {
  const { game, setId, language } = setKey(body);
  if (body.goal == null || body.goal === '') {
    await sql.run('DELETE FROM set_goal WHERE user_id = ? AND game = ? AND set_id = ? AND language = ?', [userId, game, setId, language]);
    return { goal: null };
  }
  if (!TIERS.includes(body.goal)) throw fail(400, 'Unknown completion goal');
  await sql.run(`INSERT INTO set_goal (user_id, game, set_id, language, goal) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id, game, set_id, language) DO UPDATE SET goal = excluded.goal, updated_at = CURRENT_TIMESTAMP`,
  [userId, game, setId, language, body.goal]);
  return { goal: body.goal };
}

const present = row => ({
  id: row.id, kind: row.kind, game: row.game, set_id: row.set_id, set_name: row.set_name, language: row.language,
  tier: row.tier, card_id: row.card_id, card_name: row.card_name, image_url: row.image_url,
  owned: row.owned, total: row.total, baseline: Boolean(row.baseline), celebrated: Boolean(row.celebrated),
  achieved_at: row.achieved_at,
});

async function syncSetTiers(sql, userId, body) {
  const { game, setId, language } = setKey(body);
  const setName = text(body.set_name, 200) || setId;
  const reported = Array.isArray(body.tiers) ? body.tiers : [];
  const achieved = reported.filter(tier => tier && tier.achieved === true && TIERS.includes(tier.tier));
  const tracked = await sql.get(`SELECT 1 AS ok FROM set_milestone_tracking
    WHERE user_id = ? AND game = ? AND set_id = ? AND language = ?`, [userId, game, setId, language]);
  const baseline = !tracked;
  if (baseline) {
    await sql.run('INSERT OR IGNORE INTO set_milestone_tracking (user_id, game, set_id, language) VALUES (?, ?, ?, ?)',
      [userId, game, setId, language]);
  }
  const created = [];
  for (const tier of achieved) {
    const owned = Number.isSafeInteger(tier.owned) ? tier.owned : null;
    const total = Number.isSafeInteger(tier.total) ? tier.total : null;
    const result = await sql.run(`INSERT OR IGNORE INTO collection_milestone
      (user_id, kind, game, set_id, set_name, language, tier, owned, total, baseline, celebrated)
      VALUES (?, 'set_tier', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [userId, game, setId, setName, language, tier.tier, owned, total, baseline ? 1 : 0, baseline ? 1 : 0]);
    if (result.changes && !baseline) created.push(result.lastID);
  }
  if (!created.length) return { baseline, created: [] };
  const rows = await sql.all(`SELECT * FROM collection_milestone WHERE user_id = ? AND id IN (${created.map(() => '?').join(',')})`,
    [userId, ...created]);
  return { baseline, created: rows.map(present) };
}

async function recordGrail(sql, userId, wish, copy) {
  const card = await sql.get('SELECT name, set_id, set_name, image_url, game FROM card_cache WHERE id = ?', [copy.card_id]);
  await sql.run(`INSERT INTO collection_milestone (user_id, kind, game, set_id, set_name, language, card_id, card_name, image_url)
    VALUES (?, 'grail', ?, ?, ?, ?, ?, ?, ?)`,
  [userId, card?.game || wish.game || 'pokemon', card?.set_id || null, card?.set_name || null, copy.language || 'English',
    copy.card_id, card?.name || copy.name || copy.card_id, card?.image_url || null]);
}

async function list(sql, userId) {
  return (await sql.all(`SELECT * FROM collection_milestone WHERE user_id = ? ORDER BY achieved_at DESC, id DESC LIMIT 500`, [userId])).map(present);
}

async function pending(sql, userId) {
  return (await sql.all(`SELECT * FROM collection_milestone WHERE user_id = ? AND celebrated = 0 ORDER BY id LIMIT 20`, [userId])).map(present);
}

async function markCelebrated(sql, userId, id) {
  const result = await sql.run('UPDATE collection_milestone SET celebrated = 1 WHERE id = ? AND user_id = ?', [Number(id), userId]);
  if (!result.changes) throw fail(404, 'Milestone not found');
  return { ok: true };
}

module.exports = { TIERS, prepare, getGoal, setGoal, syncSetTiers, recordGrail, list, pending, markCelebrated };
