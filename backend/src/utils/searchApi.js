// The provider a card search goes to for a game and language. Shared by the
// search route and custom-set syncing so both follow the same Pokémon decision
// (local catalogue mode first, then pokemonProvider).
const scryfallApi = require('../scryfallApi');
const lorcastApi = require('../lorcastApi');
const pokemonProvider = require('./pokemonProvider');

function fallbackAllowed(error) {
  return error?.message === 'UPSTREAM_UNAVAILABLE'
    || ['CERT_HAS_EXPIRED', 'ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH', 'ENOTFOUND', 'ETIMEDOUT'].includes(error?.code)
    || [408, 429].includes(error?.response?.status)
    || Number(error?.response?.status) >= 500;
}

function withLocalPokemonFallback(remote, local, metadata = null) {
  return new Proxy(remote, {
    get(target, property) {
      if (property === 'localOnly') return false;
      const member = Reflect.get(target, property);
      if (!['searchCards', 'listSets'].includes(property) || typeof member !== 'function') {
        return typeof member === 'function' ? member.bind(target) : member;
      }
      return async (...args) => {
        try {
          return await Reflect.apply(member, target, args);
        } catch (error) {
          if (!fallbackAllowed(error)) throw error;
          let fallbackResult;
          try {
            const fallback = local[property];
            if (typeof fallback === 'function') fallbackResult = await Reflect.apply(fallback, local, args);
          } catch { /* A missing or unavailable local snapshot can still use exact metadata fallback. */ }
          if (fallbackResult && !(property === 'searchCards' && !fallbackResult.cards?.length)) return fallbackResult;
          if (property === 'searchCards' && metadata && typeof metadata.searchCards === 'function') {
            try {
              const result = await metadata.searchCards(args[0] || {});
              if (result.cards?.length) return result;
            } catch { /* Preserve the original provider error. */ }
          }
          throw error;
        }
      };
    },
  });
}

async function pokemonApiFor(lang) {
  if (await require('./pokemonLocalMode').isPokemonLocalModeEnabled()) return require('./localPokemonSearch').getLocalPokemonSearch();
  const remote = await pokemonProvider.apiFor(lang);
  const local = require('./localPokemonSearch').getLocalPokemonSearch();
  const connect = () => require('./salesRepository').openConnection(require('../db').dbPath);
  const metadata = require('./pokemonMetadataFallback').createPokemonMetadataFallback({connect});
  return withLocalPokemonFallback(remote, local, metadata);
}

async function searchApiFor(game, lang) {
  if (game === 'mtg') return scryfallApi;
  if (game === 'lorcana') return lorcastApi;
  return pokemonApiFor(lang);
}

module.exports = { pokemonApiFor, searchApiFor, withLocalPokemonFallback };
