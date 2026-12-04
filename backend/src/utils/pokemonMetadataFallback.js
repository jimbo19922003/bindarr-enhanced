'use strict';
const {foldName,collectorNumber,matchSearchResults}=require('./pokewalletMatch');
const {chooseCarddexArtwork}=require('./carddexArtwork');
const {imageUrl}=require('./carddexArtwork');

function baseCard({id,name,set,number,image=''}) {
  return {
    id, name, printed_name: name, supertype: '', subtypes: [], types: [], rarity: '',
    set_id: set, set_name: set, number, image_url: image, game: 'pokemon', language: 'English',
    available_printings: [], price_trend: null, price_normal: null, price_holofoil: null,
    price_reverse_holofoil: null, price_1st_edition: null, price_currency: null,
    price_source: null, cmc: null, color_identity: [],
  };
}

function completeCarddexSearch(options, body) {
  if (options.lang !== 'en' && options.lang !== 'English') return [];
  const name = String(options.name || '').trim();
  const number = String(options.number || '').trim().replace(/^#/, '').split('/')[0];
  const set = String(options.set || '').trim();
  if (!name || !number || !set || !Array.isArray(body?.data) || !Number.isSafeInteger(body?.meta?.total) || body.meta.total !== body.data.length) return [];
  const expectedNumber = collectorNumber(number);
  const matches = body.data.filter(row => row
    && row.set_id === set
    && foldName(row.name) === foldName(name)
    && collectorNumber(row.number) === expectedNumber
    && (row.language == null || ['en','eng','English'].includes(row.language))
    && (row.lang == null || ['en','eng','English'].includes(row.lang))
    && (row.id === `${set}-${number}` || row.id === `${set}-${row.number}`));
  if (matches.length !== 1) return [];
  const row = matches[0];
  const id = `tcgdex-en-${row.id}`;
  const image = imageUrl(row.image_url) || chooseCarddexArtwork({id,name,set_id:set,set_name:row.set_name || set,number,game:'pokemon',language:'English'}, body)?.imageUrl || '';
  return [{...baseCard({id,name:row.name,set,number:String(row.number),image}),set_name:row.set_name || set}];
}

function completePokewalletSearch(options, body) {
  if (options.lang !== 'en' && options.lang !== 'English') return [];
  const name = String(options.name || '').trim();
  const number = String(options.number || '').trim().replace(/^#/, '').split('/')[0];
  const set = String(options.set || '').trim();
  if (!name || !number || !set || !Array.isArray(body?.results) || !Number.isSafeInteger(body?.pagination?.total) || body.pagination.total !== body.results.length) return [];
  const identity = {name,number,set_id:set,set_name:set};
  const decision = matchSearchResults(identity, body.results, body.pagination.total);
  if (decision.status !== 'matched' || decision.matches.length !== 1) return [];
  const info = decision.matches[0].card_info || {};
  if (String(info.set_code || '') !== set) return [];
  const id = `tcgdex-en-${set}-${number}`;
  return [{...baseCard({id,name:info.name || name,set,number}),set_name:info.set_name || set}];
}

function createPokemonMetadataFallback({connect,carddexFactory, pokewallet=require('../pokewalletApi')}={}) {
  const carddex = carddexFactory || require('./carddexArtwork').createCarddexArtworkClient({connect});
  return {
    async searchCards(options) {
      if (!['en','English'].includes(options.lang || 'en') || !options.name || !options.number || !options.set) return {cards:[],total:0};
      try {
        const body = await carddex.search({name:options.name,set:options.set,page:1,pageSize:250,include:'images'});
        const cards = completeCarddexSearch(options, body);
        if (cards.length) return {cards,total:cards.length,source:'carddex'};
      } catch { /* Try the final exact-match provider. */ }
      try {
        const query = `${options.name} ${options.set}`.replace(/\s+/g,' ').trim();
        const response = await pokewallet.searchCatalog(query);
        const cards = completePokewalletSearch(options, response.body || response);
        return {cards,total:cards.length,source:cards.length?'pokewallet':null};
      } catch {
        return {cards:[],total:0,source:null};
      }
    },
  };
}

module.exports={createPokemonMetadataFallback,completeCarddexSearch,completePokewalletSearch};
