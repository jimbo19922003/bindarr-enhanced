'use strict';

const DAY = 86400000;
const FINISHES = { Normal: 'price_normal', Holofoil: 'price_holofoil', 'Reverse Holofoil': 'price_reverse_holofoil', '1st Edition': 'price_1st_edition' };

function medianQuote(variant, now) {
  const days = new Map();
  for (const point of [...(Array.isArray(variant.priceHistory) ? variant.priceHistory : []), { p: variant.price, t: variant.lastUpdated }]) {
    const time = Number(point?.t) * 1000, price = Number(point?.p);
    if (!(price > 0) || !Number.isFinite(price) || !Number.isFinite(time) || time > now + 300000 || time < now - 7 * DAY) continue;
    const day = new Date(time).toISOString().slice(0, 10);
    if (!days.has(day) || days.get(day).time <= time) days.set(day, { time, price });
  }
  const prices = [...days.values()].map(point => point.price).sort((a, b) => a - b);
  if (prices.length < 3) return { amount: Number(variant.price), basis: 'current', observations: prices.length };
  const middle = Math.floor(prices.length / 2);
  return { amount: prices.length % 2 ? prices[middle] : (prices[middle - 1] + prices[middle]) / 2, basis: '7d-daily-median', observations: prices.length };
}

function normalizeVariants(card, variants, now = Date.now()) {
  return variants.flatMap(variant => {
    if (!variant || typeof variant !== 'object' || Array.isArray(variant)) throw new TypeError('Invalid JustTCG variant');
    const printing = variant.printing === 'Foil' && card.game !== 'pokemon' ? 'Holofoil' : variant.printing;
    const time = Number(variant.lastUpdated) * 1000;
    const date = new Date(time);
    if (!FINISHES[printing] || typeof variant.condition !== 'string'
        || !['current', 'expired', 'unpriced'].includes(variant.priceStatus)) return [];
    const valid = variant.priceStatus === 'current' && Number(variant.price) > 0 && Number.isFinite(Number(variant.price))
      && Number.isFinite(time) && time <= now + 300000 && time >= now - 2 * DAY;
    const estimate = valid ? medianQuote(variant, now) : { amount: null, basis: null, observations: 0 };
    return [{ condition: variant.condition, printing, language: variant.language || 'English',
      ...estimate, asOf: Number.isFinite(date.getTime()) ? date.toISOString() : null, status: valid ? 'current' : 'unavailable' }];
  });
}

function applyConditionPrices(card, now = Date.now()) {
  if (!card || card.condition_price_applied || !card.condition || card.market_value > 0 || (card.grader && card.grader !== 'Raw')) return card;
  if (!card.justtcg_prices) return card;
  const fallback = { ...card, valuation_estimate: true, valuation_basis: 'general-reference' };
  let cache;
  try { cache = typeof card.justtcg_prices === 'string' ? JSON.parse(card.justtcg_prices) : card.justtcg_prices; }
  catch { throw new Error('Invalid saved JustTCG quotes'); }
  const matches = (cache.variants || []).filter(quote => quote.condition === card.condition
    && quote.language === (card.language || 'English') && quote.status === 'current' && quote.amount > 0
    && Date.parse(quote.asOf) <= now + 300000 && Date.parse(quote.asOf) >= now - 2 * DAY);
  const selected = matches.filter(quote => quote.printing === (card.printing || 'Normal'));
  if (selected.length !== 1) return fallback;
  const quote = selected[0];
  const normalized = { ...card, condition_price_applied: true, price_currency: 'USD', price_source: 'justtcg',
    price_as_of: quote.asOf, price_trend: quote.amount, price_avg1: null, price_avg7: null, price_avg30: null,
    price_base_finish: quote.printing, valuation_estimate: false, valuation_basis: quote.basis,
    valuation_observations: quote.observations };
  for (const [finish, column] of Object.entries(FINISHES)) {
    const quotes = matches.filter(item => item.printing === finish);
    normalized[column] = quotes.length === 1 ? quotes[0].amount : null;
  }
  return normalized;
}

module.exports = { applyConditionPrices, normalizeVariants };
