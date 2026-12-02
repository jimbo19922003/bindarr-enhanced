'use strict';

const axios = require('axios');
const languages = require('./languages');

const client = axios.create({
  baseURL: 'https://graph.rarecandy.com',
  timeout: 15000,
  maxRedirects: 0,
  maxContentLength: 2 * 1024 * 1024,
  headers: { Accept: 'application/json', app: 'pokemart' },
});
const QUERY = `query BindarrProfile($input: UserProfileV2Input!, $filter: PortfolioProductsFilter) {
  userProfile: userProfileV2(input: $input) {
    isPublic
    portfolio {
      products(filter: $filter) {
        results {
          __typename name isOwned quantityOwned
          language { iso639Code name }
          ... on CardProductV2 { number set { name brand { slug } } }
        }
        paginationInfo { totalCount lastKey }
      }
    }
  }
}`;

function usernameFromUrl(input) {
  let url;
  try { url = new URL(input); } catch { throw new TypeError('Enter a valid Rare Candy profile URL.'); }
  const match = url.pathname.match(/^\/profile\/([a-zA-Z0-9_-]{1,64})\/?$/);
  if (url.protocol !== 'https:' || !['rarecandy.com', 'www.rarecandy.com'].includes(url.hostname)
      || url.username || url.password || url.port || !match) {
    throw new TypeError('Enter a valid Rare Candy profile URL.');
  }
  return match[1];
}

async function loadProfile(url) {
  const username = usernameFromUrl(url);
  const results = [];
  const seen = new Set();
  const signal = AbortSignal.timeout(60000);
  let lastKey = null;
  let totalCount;
  for (;;) {
    const { data } = await client.post('/graphql', {
      query: QUERY, variables: { input: { username }, filter: { pageSize: 25, searchTerm: '', lastKey } },
    }, { signal });
    if (data?.errors?.length) throw new Error('Rare Candy could not read this profile.');
    const profile = data?.data?.userProfile;
    if (!profile || profile.isPublic !== true) throw new Error('The Rare Candy profile is unavailable or private.');
    const page = profile.portfolio?.products;
    if (!Array.isArray(page?.results) || !page.paginationInfo || !Number.isSafeInteger(page.paginationInfo.totalCount)) {
      throw new Error('Rare Candy returned an unexpected profile response.');
    }
    if (page.paginationInfo.totalCount > 5000 || results.length + page.results.length > 5000) {
      throw new Error('This profile exceeds the 5000-row import limit.');
    }
    if (totalCount !== undefined && totalCount !== page.paginationInfo.totalCount) throw new Error('Rare Candy changed during the import. Please try again.');
    totalCount = page.paginationInfo.totalCount;
    results.push(...page.results);
    const next = page.paginationInfo.lastKey;
    if (!next) {
      if (results.length !== totalCount) throw new Error('Rare Candy returned an incomplete profile. Please try again.');
      break;
    }
    if (typeof next !== 'string' || seen.has(next) || !page.results.length) throw new Error('Rare Candy returned invalid pagination.');
    seen.add(next);
    lastKey = next;
  }

  const items = [], skipped = [];
  for (const product of results) {
    if (!product || typeof product.isOwned !== 'boolean') throw new Error('Rare Candy returned an unexpected profile response.');
    if (!product.isOwned) continue;
    const language = languages.LANGUAGES.find(row => row.code === String(product.language?.iso639Code || '').toLowerCase());
    const number = String(product.number || '').trim().replace(/^#/, '').split('/')[0];
    const quantity = product.quantityOwned;
    const name = String(product.name || '').trim().replace(/\s+#\S+$/, '');
    const set = String(product.set?.name || '').trim();
    if (product.__typename !== 'CardProductV2' || product.set?.brand?.slug !== 'pokemon'
        || !language || !number || !set || !name || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 5000) {
      skipped.push({ name: String(product.name || ''), set, number: product.number || '' });
      continue;
    }
    items.push({ name, set_name: set, collector_number: number, quantity, language: language.name, game: 'pokemon', purchase_price: null, strict_name: true });
  }
  if (items.reduce((sum, item) => sum + item.quantity, 0) > 5000) throw new Error('This profile exceeds the 5000-copy import limit.');
  return { items, skipped };
}

module.exports = { client, usernameFromUrl, loadProfile };
