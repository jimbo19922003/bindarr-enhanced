import { ownedEntriesForSetCard, PRINTING_RANK, verifiedPrintings } from './setCardEntries.js';

// Nested completion goals for one set in one language:
//   base           every base card (numbered 1..printed total), any printing
//   base_plus      every base card in its best printing
//   base_complete  every base card in every printing
//   master         every card in the set, extras included, any printing
//   complete       every card in every printing
// Printing-based tiers only trust provider-verified printings; a card without
// them is satisfied by any copy and counted as unverified. A tier is never
// "achieved" while the loaded checklist is shorter than the set's own totals,
// so a half-cached set cannot trigger a false celebration.
export const COMPLETION_TIERS = ['base', 'base_plus', 'base_complete', 'master', 'complete'];

const rank = printing => PRINTING_RANK[printing || 'Normal'] ?? 0;
const positive = value => (Number.isSafeInteger(value) && value > 0 ? value : null);
const isBaseNumber = (number, total) => /^\d+$/.test(String(number ?? '').trim()) && Number(number) >= 1 && Number(number) <= total;

export function completionTiers(set, cards, collection, language) {
  if (!set || !Array.isArray(cards) || !cards.length) return null;
  const printedTotal = set.game === 'mtg' ? null : positive(set.printed_total);
  const fullTotal = positive(set.total);
  const owned = (collection || []).filter(entry => !language || (entry.language || 'English') === language);
  const unique = [...new Map(cards.filter(card => card?.id).map(card => [card.id, card])).values()];

  const judged = unique.map(card => {
    const entries = ownedEntriesForSetCard({ ...card, slot_printing: undefined }, owned);
    const ownedPrintings = new Set(entries.map(entry => entry.printing || 'Normal'));
    const available = verifiedPrintings(card);
    const any = entries.length > 0;
    let best = any;
    let printings = [{ printing: null, owned: any }];
    if (available) {
      const top = Math.max(...available.map(rank));
      best = entries.some(entry => rank(entry.printing) >= top);
      printings = available.map(printing => ({ printing, owned: ownedPrintings.has(printing) }));
    }
    const bestPrinting = available ? [...available].sort((a, b) => rank(b) - rank(a))[0] : null;
    return { card, base: !printedTotal || isBaseNumber(card.number, printedTotal), any, best, bestPrinting, printings, verified: Boolean(available) };
  });

  const base = judged.filter(item => item.base);
  const baseLoaded = !printedTotal || base.length >= printedTotal;
  const allLoaded = baseLoaded && (!fullTotal || judged.length >= fullTotal);

  const tier = (id, items, loaded, unitsFor) => {
    let units = 0, have = 0, unverified = 0;
    const missing = [];
    for (const item of items) {
      if (!item.verified && id !== 'base' && id !== 'master') unverified++;
      for (const unit of unitsFor(item)) {
        units++;
        if (unit.owned) have++;
        else missing.push({ card: item.card, printing: unit.printing });
      }
    }
    return {
      tier: id, owned: have, total: units, unverified, missing, complete_catalogue: loaded,
      percent: units ? Math.min(100, Math.floor(have / units * 100)) : 0,
      achieved: loaded && units > 0 && have === units,
    };
  };
  const anyUnit = item => [{ printing: null, owned: item.any }];
  return [
    tier('base', base, baseLoaded, anyUnit),
    tier('base_plus', base, baseLoaded, item => [{ printing: item.bestPrinting, owned: item.best }]),
    tier('base_complete', base, baseLoaded, item => item.printings),
    tier('master', judged, allLoaded, anyUnit),
    tier('complete', judged, allLoaded, item => item.printings),
  ];
}

// Missing units of a tier that are not on the wishlist yet. A unit with no
// specific printing is covered by a wish in any printing; a printing-specific
// unit only by a wish for that printing (`wishlisted_printings` from the server).
export function wishableMissing(missing) {
  return (missing || []).filter(({ card, printing }) => {
    if (!printing) return !card.wishlisted;
    const wished = String(card.wishlisted_printings || '').split(',').filter(Boolean);
    return !wished.includes(printing);
  });
}

// True when the printing tier counts exactly the same cards as its any-printing
// counterpart because every card has a single verified printing.
export function sameAsAnyPrinting(tiers, tierId) {
  const pair = { base_complete: 'base', complete: 'master' }[tierId];
  if (!pair || !Array.isArray(tiers)) return null;
  const printing = tiers.find(item => item.tier === tierId);
  const any = tiers.find(item => item.tier === pair);
  return printing && any && printing.unverified === 0 && printing.total === any.total ? pair : null;
}
