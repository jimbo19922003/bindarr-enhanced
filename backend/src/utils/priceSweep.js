'use strict';

// The compatibility sweepers handle other Pokémon identities and languages.
// CardDex and its per-card PokéWallet fallback run after those writers.

const PRICE_SWEEP_ORDER = [
  'pokemon',
  'mtg',
  'lorcana',
  'tcgdex',
  'pokemontcgapi',
  'tcgcsv',
  'carddex',
  'justtcg',
  'sealed',
];

const SECRET_ENV = ['CARDDEX_API_KEY', 'POKEWALLET_API_KEY', 'POKEMONTCGAPI_KEY', 'POKEMON_TCG_API_KEY', 'JUSTTCG_API_KEY'];

function safeErrorMessage(err) {
  let message = err && err.message ? String(err.message) : 'price sweep failed';
  for (const name of SECRET_ENV) {
    const secret = String(process.env[name] || '').trim();
    if (secret && message.includes(secret)) message = message.split(secret).join('[redacted]');
  }
  return message.slice(0, 300);
}

let running = false;

async function runSequential(steps) {
  if (running) return { skipped: true, errors: [] };
  running = true;
  const errors = [];
  try {
    for (const step of steps) {
      try {
        await step.run();
      } catch (err) {
        const message = safeErrorMessage(err);
        errors.push({ name: step.name, message });
        console.error(`Price sweep ${step.name} failed: ${message}`);
      }
    }
    return { skipped: false, errors };
  } finally {
    running = false;
  }
}

module.exports = { PRICE_SWEEP_ORDER, runSequential, safeErrorMessage };
