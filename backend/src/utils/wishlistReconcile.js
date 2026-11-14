'use strict';

// When a copy enters the collection, the wishlist rows it satisfies are reduced
// (or removed) so the wishlist stops asking for cards already owned. A wish is
// satisfied by the same card, language and printing in a condition at least as
// good as the one wanted. Each consumption is recorded so a copy that is filed
// and then undone (a failed or deleted rip) can give the wish back.

const CONDITION_RANK = {
  'Near Mint': 0, 'Lightly Played': 1, 'Moderately Played': 2, 'Heavily Played': 3, Damaged: 4,
};
const conditionRank = condition => CONDITION_RANK[condition] ?? 0;

async function prepare({ run }) {
  await run(`CREATE TABLE IF NOT EXISTS wishlist_fulfillment (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    collection_id INTEGER NOT NULL,
    wishlist_id INTEGER NOT NULL,
    consumed INTEGER NOT NULL,
    wishlist_json TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  await run('CREATE INDEX IF NOT EXISTS idx_wishlist_fulfillment_copy ON wishlist_fulfillment(user_id, collection_id)');
}

const placeholders = values => values.map(() => '?').join(',');

// `onGrail(sql, userId, wish, copy)` is called for every grail wish fulfilled.
async function reconcileAcquired(sql, userId, collectionIds, { onGrail } = {}) {
  const ids = [...new Set((collectionIds || []).map(Number).filter(Number.isSafeInteger))];
  if (!ids.length) return { fulfilled: [] };
  const copies = await sql.all(`SELECT c.id, c.card_id, c.quantity, c.condition, c.printing, c.language, cc.name
    FROM collection c LEFT JOIN card_cache cc ON cc.id = c.card_id
    WHERE c.user_id = ? AND c.list_type = 'collection' AND c.id IN (${placeholders(ids)}) ORDER BY c.id`, [userId, ...ids]);
  const fulfilled = [];
  for (const copy of copies) {
    let left = Math.max(1, copy.quantity || 1);
    const wishes = await sql.all(`SELECT * FROM collection
      WHERE user_id = ? AND list_type = 'wishlist' AND card_id = ?
        AND COALESCE(printing, 'Normal') = ? AND COALESCE(language, 'English') = ? AND quantity > 0
      ORDER BY COALESCE(is_grail, 0) DESC, id`,
    [userId, copy.card_id, copy.printing || 'Normal', copy.language || 'English']);
    for (const wish of wishes) {
      if (!left) break;
      if (conditionRank(copy.condition) > conditionRank(wish.condition)) continue;
      const take = Math.min(left, wish.quantity);
      left -= take;
      if (wish.quantity > take) {
        await sql.run('UPDATE collection SET quantity = ? WHERE id = ? AND user_id = ?', [wish.quantity - take, wish.id, userId]);
      } else {
        await sql.run("DELETE FROM collection WHERE id = ? AND user_id = ? AND list_type = 'wishlist'", [wish.id, userId]);
        await sql.run('DELETE FROM trade_binder_item WHERE entry_id = ?', [wish.id]).catch(() => {});
      }
      await sql.run(`INSERT INTO wishlist_fulfillment (user_id, collection_id, wishlist_id, consumed, wishlist_json)
        VALUES (?, ?, ?, ?, ?)`, [userId, copy.id, wish.id, take, JSON.stringify(wish)]);
      const grail = Boolean(wish.is_grail);
      fulfilled.push({ wishlist_id: wish.id, collection_id: copy.id, card_id: copy.card_id, name: copy.name, quantity: take, grail });
      if (grail && onGrail) await onGrail(sql, userId, wish, copy);
    }
  }
  return { fulfilled };
}

// Gives back the wishes consumed by copies that are being removed again. A wish
// row that still exists gets its quantity back; a deleted one is re-created with
// its original id, so anything that referenced it resolves again.
async function restoreForCopies(sql, userId, collectionIds) {
  const ids = [...new Set((collectionIds || []).map(Number).filter(Number.isSafeInteger))];
  if (!ids.length) return 0;
  const records = await sql.all(`SELECT * FROM wishlist_fulfillment
    WHERE user_id = ? AND collection_id IN (${placeholders(ids)}) ORDER BY id DESC`, [userId, ...ids]);
  for (const record of records) {
    const existing = await sql.get("SELECT id FROM collection WHERE id = ? AND user_id = ? AND list_type = 'wishlist'", [record.wishlist_id, userId]);
    if (existing) {
      await sql.run('UPDATE collection SET quantity = quantity + ? WHERE id = ? AND user_id = ?', [record.consumed, record.wishlist_id, userId]);
    } else {
      let wish;
      try { wish = JSON.parse(record.wishlist_json); } catch { continue; }
      const taken = await sql.get('SELECT id FROM collection WHERE id = ?', [wish.id]);
      const columns = (await sql.all('PRAGMA table_info(collection)')).map(column => column.name)
        .filter(name => Object.prototype.hasOwnProperty.call(wish, name) && !(taken && name === 'id'));
      const row = { ...wish, quantity: record.consumed, user_id: userId, list_type: 'wishlist' };
      await sql.run(`INSERT INTO collection (${columns.join(', ')}) VALUES (${placeholders(columns)})`, columns.map(name => row[name]));
    }
  }
  await sql.run(`DELETE FROM wishlist_fulfillment WHERE user_id = ? AND collection_id IN (${placeholders(ids)})`, [userId, ...ids]);
  return records.length;
}

module.exports = { prepare, reconcileAcquired, restoreForCopies, conditionRank };
