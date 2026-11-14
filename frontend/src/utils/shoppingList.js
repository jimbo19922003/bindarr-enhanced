import { exactPrintingPrice, preferredPrinting } from './availablePrintings.js';

// Shopping list for a completion tier's missing units. TCGplayer has no public
// add-to-cart API, so the hand-off is its Mass Entry text: one "qty Name [SET]"
// line per card name. Mass Entry cannot pick a printing, so the list keeps the
// printing (and price) for the buyer to check against.
const price = (card, printing) => {
  const exact = exactPrintingPrice(card, printing || preferredPrinting(card));
  if (exact) return { value: exact, exact: true };
  const trend = Number(card?.price_trend);
  return trend > 0 && Number.isFinite(trend) ? { value: trend, exact: false } : { value: null, exact: false };
};

export function shoppingItems(missing) {
  const byKey = new Map();
  for (const { card, printing } of missing || []) {
    const key = `${card.id}|${printing || ''}`;
    const item = byKey.get(key);
    if (item) { item.quantity++; continue; }
    const unit = price(card, printing);
    byKey.set(key, { card, printing: printing || null, quantity: 1, unit_price: unit.value, exact_price: unit.exact });
  }
  return [...byKey.values()];
}

// `convert(amount, currency)` maps a quote into the reporting currency; null
// (no exchange rate) counts the item as unpriced rather than mixing currencies.
export function shoppingTotal(items, convert = amount => amount) {
  let total = 0, unpriced = 0;
  for (const item of items) {
    const value = item.unit_price == null ? null : convert(item.unit_price * item.quantity, item.card.price_currency || 'USD');
    if (value == null) unpriced += item.quantity;
    else total += value;
  }
  return { total: Math.round(total * 100) / 100, unpriced };
}

const massName = name => String(name || '').replace(/[[\]\r\n]/g, ' ').replace(/\s+/g, ' ').trim();

export function massEntryText(items, setCode) {
  const lines = new Map();
  for (const item of items) {
    const name = massName(item.card.name);
    if (!name) continue;
    lines.set(name, (lines.get(name) || 0) + item.quantity);
  }
  const code = String(setCode || '').replace(/[^A-Za-z0-9-]/g, '');
  return [...lines].map(([name, quantity]) => `${quantity} ${name}${code ? ` [${code}]` : ''}`).join('\n');
}

const csvCell = value => {
  const text = String(value ?? '');
  // A leading formula character would run as a formula in a spreadsheet.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function shoppingCsv(items) {
  const rows = [['Quantity', 'Name', 'Set', 'Number', 'Printing', 'Unit price', 'Price currency']];
  for (const item of items) {
    rows.push([item.quantity, item.card.name, item.card.set_name, item.card.number, item.printing || '',
      item.unit_price == null ? '' : item.unit_price.toFixed(2), item.card.price_currency || 'USD']);
  }
  return rows.map(row => row.map(csvCell).join(',')).join('\r\n');
}
