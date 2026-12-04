'use strict';
const DAY = 86400000;
const HOUR = 3600000;

function createSealedPriceRefresh({ database, catalog, now = Date.now }) {
  let running = false;
  async function sweep() {
    if (running) return { status: 'already_running', updated: 0 };
    running = true;
    const report = { status: 'complete', updated: 0, failed: 0, unpriced: 0 };
    const quotes = new Map();
    try {
      const products = await database.all(`SELECT p.* FROM sealed_product p
        LEFT JOIN sealed_price_attempt a ON a.product_id = p.id
        WHERE p.archived_at IS NULL AND p.provider IN ('pokewallet', 'tcgcsv') AND p.provider_product_id != ''
          AND p.market_source != 'manual' AND COALESCE(a.next_attempt_at, 0) <= ?
          AND COALESCE(CAST(strftime('%s', p.market_quoted_at) AS INTEGER) * 1000, 0) <= ?
          AND EXISTS (SELECT 1 FROM sealed_lot l WHERE l.product_id = p.id AND l.user_id = p.user_id
            AND l.archived_at IS NULL AND l.remaining_quantity > 0)
        ORDER BY COALESCE(a.attempted_at, 0), p.id LIMIT 25`, [now(), now() - DAY]);
      for (const product of products) {
        let delay = DAY;
        try {
          const key = `${product.provider}:${product.provider_product_id}`;
          if (!quotes.has(key)) quotes.set(key, await catalog.refreshOwned(product));
          const quote = quotes.get(key);
          if (!quote || !(Number(quote.market_price) > 0) || !Number.isFinite(Number(quote.market_price))
              || !['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY'].includes(quote.market_currency)) {
            report.unpriced++; delay = HOUR;
            console.warn(`Sealed quote unavailable for product ${product.id}; retaining its saved value.`);
          } else {
            const result = await database.run(`UPDATE sealed_product SET market_price_cents = ?, market_currency = ?,
              market_quoted_at = ?, market_source = ?, updated_at = datetime('now')
              WHERE id = ? AND user_id = ? AND provider = ? AND provider_product_id = ?
                AND archived_at IS NULL AND market_source IS ? AND market_price_cents IS ? AND market_quoted_at IS ?
                AND EXISTS (SELECT 1 FROM sealed_lot l WHERE l.product_id = sealed_product.id
                  AND l.user_id = sealed_product.user_id AND l.archived_at IS NULL AND l.remaining_quantity > 0)`,
            [Math.round(Number(quote.market_price) * 100), quote.market_currency, new Date(now()).toISOString(), product.provider,
              product.id, product.user_id, product.provider, product.provider_product_id, product.market_source,
              product.market_price_cents, product.market_quoted_at]);
            report.updated += result.changes;
          }
        } catch (error) {
          report.failed++; delay = HOUR;
          console.warn(`Sealed price refresh failed for product ${product.id}: ${error.code || 'upstream_error'}`);
          if (['rate_limited', 'key_missing'].includes(error.code)) report.status = error.code;
        }
        await database.run(`INSERT INTO sealed_price_attempt (product_id, attempted_at, next_attempt_at) VALUES (?, ?, ?)
          ON CONFLICT(product_id) DO UPDATE SET attempted_at = excluded.attempted_at, next_attempt_at = excluded.next_attempt_at`,
        [product.id, now(), now() + delay]);
        if (report.status !== 'complete') break;
      }
      if (products.length) console.log(`Sealed prices: ${report.updated} updated, ${report.failed} failed, ${report.unpriced} unpriced.`);
      return report;
    } finally { running = false; }
  }
  return { sweep };
}
let instance;
function getSealedPriceRefresh() {
  if (!instance) instance = createSealedPriceRefresh({ database: require('../db'), catalog: require('./sealedCatalog') });
  return instance;
}
module.exports = { createSealedPriceRefresh, getSealedPriceRefresh };
