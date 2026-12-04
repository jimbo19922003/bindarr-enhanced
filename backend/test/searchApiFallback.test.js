'use strict';

const assert = require('node:assert/strict');
const { withLocalPokemonFallback } = require('../src/utils/searchApi');

(async () => {
  const upstream = new Error('UPSTREAM_UNAVAILABLE');
  const remote = {
    async searchCards() { throw upstream; },
    async listSets() { throw upstream; },
    marker: 'remote',
  };
  const local = {
    async searchCards() { return { cards: [{ id: 'local-card' }], total: 1 }; },
    async listSets() { return [{ id: 'local-set', name: 'Local Set' }]; },
  };
  const api = withLocalPokemonFallback(remote, local);

  assert.deepEqual(await api.searchCards({ name: 'Pikachu' }), { cards: [{ id: 'local-card' }], total: 1 });
  assert.deepEqual(await api.listSets('en'), [{ id: 'local-set', name: 'Local Set' }]);
  assert.equal(api.marker, 'remote');
  assert.equal(api.localOnly, false);

  const unavailable = withLocalPokemonFallback(remote, {
    async searchCards() { throw Object.assign(new Error('missing'), { code: 'LOCAL_CATALOG_SYNC_REQUIRED' }); },
    async listSets() { throw Object.assign(new Error('missing'), { code: 'LOCAL_CATALOG_SYNC_REQUIRED' }); },
  });
  await assert.rejects(() => unavailable.searchCards(), error => error === upstream);
  await assert.rejects(() => unavailable.listSets('en'), error => error === upstream);

  const metadata = withLocalPokemonFallback(remote, {
    async searchCards() { throw Object.assign(new Error('missing'), { code: 'LOCAL_CATALOG_SYNC_REQUIRED' }); },
  }, {
    async searchCards() { return { cards: [{ id: 'tcgdex-en-base1-4', name: 'Charizard' }], total: 1, source: 'carddex' }; },
  });
  assert.equal((await metadata.searchCards({name:'Charizard',set:'base1',number:'4'})).source, 'carddex');

  const successful = withLocalPokemonFallback({
    async searchCards() { return { cards: [{ id: 'remote-card' }], total: 1 }; },
    async listSets() { return [{ id: 'remote-set' }]; },
  }, local);
  assert.equal((await successful.searchCards()).cards[0].id, 'remote-card');
  assert.equal((await successful.listSets())[0].id, 'remote-set');

  const invalidKey = new Error('INVALID_API_KEY');
  const invalid = withLocalPokemonFallback({ async searchCards() { throw invalidKey; } }, local);
  await assert.rejects(() => invalid.searchCards(), error => error === invalidKey);

  console.log('searchApiFallback.test.js: all assertions passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
