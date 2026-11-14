import test from 'node:test';
import assert from 'node:assert/strict';
import { completionTiers, sameAsAnyPrinting, wishableMissing } from './completionTiers.js';
import { massEntryText, shoppingCsv, shoppingItems, shoppingTotal } from './shoppingList.js';

const set = { id: 's1', game: 'pokemon', printed_total: 2, total: 3 };
const card = (number, printings, extra = {}) => ({
  id: `s1-${number}`, game: 'pokemon', set_id: 's1', number: String(number), name: `Card ${number}`,
  available_printings: printings, ...extra,
});
const cards = [card(1, ['Normal', 'Reverse Holofoil']), card(2, ['Holofoil', 'Reverse Holofoil']), card(3, null)];
const own = (number, printing, language = 'English') => ({ game: 'pokemon', set_id: 's1', number: String(number), printing, language });
const byTier = tiers => Object.fromEntries(tiers.map(tier => [tier.tier, tier]));

test('tiers nest from any printing up to every printing', () => {
  const tiers = byTier(completionTiers(set, cards, [own(1, 'Normal'), own(2, 'Reverse Holofoil')], 'English'));
  assert.equal(tiers.base.achieved, true);
  assert.deepEqual([tiers.base_plus.owned, tiers.base_plus.total], [0, 2], 'best printings are reverse #1 and holo #2');
  assert.deepEqual([tiers.base_complete.owned, tiers.base_complete.total], [2, 4]);
  assert.deepEqual([tiers.master.owned, tiers.master.total, tiers.master.achieved], [2, 3, false]);
  assert.deepEqual(tiers.master.missing.map(unit => unit.card.id), ['s1-3']);
  assert.equal(tiers.complete.unverified, 1, 'a card without verified printings is flagged');
});

test('every printing owned completes everything; another language does not count', () => {
  const all = [own(1, 'Normal'), own(1, 'Reverse Holofoil'), own(2, 'Holofoil'), own(2, 'Reverse Holofoil'), own(3, 'Normal')];
  const tiers = completionTiers(set, cards, all, 'English');
  assert.ok(tiers.every(tier => tier.achieved));
  const japanese = completionTiers(set, cards, all.map(entry => ({ ...entry, language: 'Japanese' })), 'English');
  assert.ok(japanese.every(tier => !tier.achieved && tier.owned === 0));
});

test('a partly cached checklist is never achieved', () => {
  const tiers = byTier(completionTiers(set, cards.slice(0, 1), [own(1, 'Normal'), own(1, 'Reverse Holofoil')], 'English'));
  assert.equal(tiers.base.owned, tiers.base.total);
  assert.equal(tiers.base.achieved, false);
  assert.equal(tiers.base.complete_catalogue, false);
});

test('shopping list prices, totals and exports missing units', () => {
  const items = shoppingItems([
    { card: { ...cards[0], name: 'Pika=chu [x]', price_normal: 1.5, set_name: 'Set, One' }, printing: 'Normal' },
    { card: { ...cards[1], name: 'Raichu', price_trend: 2 }, printing: 'Holofoil' },
    { card: { ...cards[2], name: 'Raichu' }, printing: null },
  ]);
  assert.deepEqual(items.map(item => [item.unit_price, item.exact_price]), [[1.5, true], [2, false], [null, false]]);
  assert.deepEqual(shoppingTotal(items), { total: 3.5, unpriced: 1 });
  assert.equal(massEntryText(items, 'PAF'), '1 Pika=chu x [PAF]\n2 Raichu [PAF]');
  assert.equal(massEntryText(items.slice(1, 2), null), '1 Raichu');
  const csv = shoppingCsv([{ ...items[0], card: { ...items[0].card, name: '=HYPERLINK("x")' } }]);
  assert.match(csv, /^Quantity,Name,Set/);
  assert.match(csv, /"'=HYPERLINK\(""x""\)","Set, One",1,Normal,1.50,USD$/);
});

test('goal wishlisting skips wished printings and single-printing sets match their any-printing tier', () => {
  const card = { id: 'x', number: '1' };
  const missing = [
    { card: { ...card, wishlisted: 1, wishlisted_printings: 'Normal' }, printing: null },
    { card: { ...card, wishlisted: 1, wishlisted_printings: 'Normal' }, printing: 'Normal' },
    { card: { ...card, wishlisted: 1, wishlisted_printings: 'Normal' }, printing: 'Holofoil' },
    { card: { ...card, wishlisted: 0 }, printing: null },
  ];
  assert.deepEqual(wishableMissing(missing).map(item => [item.card.wishlisted, item.printing]), [[1, 'Holofoil'], [0, null]]);

  const single = { id: 's', game: 'pokemon', printed_total: 1, total: 2 };
  const singleCards = [
    { id: 's-1', game: 'pokemon', set_id: 's', number: '1', available_printings: '["Normal"]' },
    { id: 's-2', game: 'pokemon', set_id: 's', number: '2', available_printings: '["Holofoil"]' },
  ];
  const tiers = completionTiers(single, singleCards, [], 'English');
  assert.equal(sameAsAnyPrinting(tiers, 'complete'), 'master');
  assert.equal(sameAsAnyPrinting(tiers, 'base_complete'), 'base');
  assert.equal(sameAsAnyPrinting(completionTiers(set, cards, [], 'English'), 'complete'), null);
});
