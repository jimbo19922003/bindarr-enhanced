'use strict';

const assert = require('assert');
const rareCandy = require('../src/utils/rareCandy');

const card = (name, quantity = 1) => ({
  __typename: 'CardProductV2', name, isOwned: true, quantityOwned: quantity,
  number: '20/82', set: { name: 'Team Rocket', brand: { slug: 'pokemon' } },
  language: { iso639Code: 'en', name: 'English' },
});
const page = (results, totalCount, lastKey = null) => ({
  data: { userProfile: { isPublic: true, portfolio: { products: { results, paginationInfo: { totalCount, lastKey } } } } },
});
const response = (data, config) => ({ data, status: 200, statusText: 'OK', headers: {}, config });

async function main() {
  assert.strictEqual(rareCandy.usernameFromUrl('https://www.rarecandy.com/profile/Test_1?utm_source=link'), 'Test_1');
  for (const url of ['http://rarecandy.com/profile/a', 'https://rarecandy.com.evil.test/profile/a',
    'https://rarecandy.com@evil.test/profile/a', 'https://rarecandy.com/profile/a/extra',
    'https://rarecandy.com:444/profile/a', 'not a url']) {
    assert.throws(() => rareCandy.usernameFromUrl(url), TypeError);
  }
  const calls = [];
  rareCandy.client.defaults.adapter = async config => {
    const body = JSON.parse(config.data);
    calls.push(body.variables);
    const data = body.variables.filter.lastKey
      ? page([{ ...card('Unsupported'), set: { name: 'Other', brand: { slug: 'other' } } }, { ...card('Wanted'), isOwned: false }], 3)
      : page([card('Dark Blastoise #20/82', 2)], 3, 'page-2');
    return response(data, config);
  };
  const result = await rareCandy.loadProfile('https://rarecandy.com/profile/test');
  assert.deepStrictEqual(result.items, [{ name: 'Dark Blastoise', set_name: 'Team Rocket', collector_number: '20',
    quantity: 2, language: 'English', game: 'pokemon', purchase_price: null, strict_name: true }]);
  assert.strictEqual(result.skipped.length, 1);
  assert.strictEqual(calls[1].filter.lastKey, 'page-2');

  rareCandy.client.defaults.adapter = async config => response(page([card('Card')], 2), config);
  await assert.rejects(rareCandy.loadProfile('https://rarecandy.com/profile/test'), /incomplete/);
  rareCandy.client.defaults.adapter = async config => response(page([card('Card')], 3, 'same'), config);
  await assert.rejects(rareCandy.loadProfile('https://rarecandy.com/profile/test'), /pagination/);
  rareCandy.client.defaults.adapter = async config => response({ data: { userProfile: { isPublic: false } } }, config);
  await assert.rejects(rareCandy.loadProfile('https://rarecandy.com/profile/test'), /private/);
  console.log('Rare Candy profile import self-check passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
