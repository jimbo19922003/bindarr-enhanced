import test from 'node:test';
import assert from 'node:assert/strict';
import {saveProviderKeys} from '../src/utils/saveProviderKeys.mjs';
import {saveInstanceCredential} from '../src/utils/saveInstanceCredential.mjs';
const personal={tcg_api_key:'',psa_api_token:'',graded_price_api_key:''};
const ok=body=>({ok:true,status:200,json:async()=>body});
test('key-only save does not depend on personal settings or an earlier status load',async()=>{const calls=[];const result=await saveProviderKeys({isAdmin:true,pokewalletKey:'private-test-key',personal,previous:personal,request:async(url,options)=>{calls.push({url,options});return ok(options.method==='PUT'?{saved:true,savedKeyPresent:true}:{savedKeyPresent:true,keySource:'database'});}});assert.equal(calls.length,2);assert.equal(calls[0].options.method,'PUT');assert.equal(result.pokewalletSaved,true);assert.equal(result.personalSaved,false);assert.equal(JSON.stringify(result).includes('private-test-key'),false);});
test('a failed key write cannot report success or continue to a personal save',async()=>{let calls=0;await assert.rejects(saveProviderKeys({isAdmin:true,pokewalletKey:'private-test-key',personal:{tcg_api_key:'changed'},request:async()=>{calls++;return {ok:false,status:503};}}),error=>!error.pokewalletSaved&&error.message.includes('503'));assert.equal(calls,1);});
test('read-back must confirm the saved database key',async()=>{let calls=0;await assert.rejects(saveProviderKeys({isAdmin:true,pokewalletKey:'private-test-key',request:async()=>++calls===1?ok({saved:true,savedKeyPresent:true}):ok({savedKeyPresent:false,keySource:'none'})}),error=>error.pokewalletSaved&&error.message.includes('read-back'));assert.equal(calls,2);});
test('personal save failure explicitly preserves the successful provider save',async()=>{let calls=0;await assert.rejects(saveProviderKeys({isAdmin:true,pokewalletKey:'private-test-key',personal:{tcg_api_key:'changed'},request:async()=>{calls++;if(calls===1)return ok({saved:true,savedKeyPresent:true});if(calls===2)return ok({savedKeyPresent:true,keySource:'database'});return {ok:false,status:400};}}),error=>error.pokewalletSaved&&error.message.includes('was saved'));assert.equal(calls,3);});
test('blank and unchanged fields do not clear keys or send requests',async()=>{const result=await saveProviderKeys({isAdmin:true,pokewalletKey:' ',personal,previous:personal,request:async()=>{throw new Error('unexpected request');}});assert.equal(result.pokewalletSaved,false);assert.equal(result.personalSaved,false);});
test('members and malformed keys fail without sending secrets',async()=>{for(const options of [{isAdmin:false,pokewalletKey:'private-test-key'},{isAdmin:true,pokewalletKey:'has whitespace'}])await assert.rejects(saveProviderKeys({...options,request:async()=>{assert.fail('unexpected request');}}));});
test('JustTCG saves independently, verifies persistence and retains only public budget status',async()=>{
  const calls=[],limits={minuteUsed:1,dayUsed:2,monthUsed:3};
  const result=await saveInstanceCredential('justtcg','private-test-key',async(url,options)=>{
    calls.push({url,options});
    return ok(options.method==='PUT'?{saved:true,savedKeyPresent:true}:{configured:true,savedKeyPresent:true,keySource:'database',limits});
  });
  assert.equal(calls.length,2);
  assert.equal(calls[0].url,'/api/settings/provider-keys/justtcg');
  assert.deepEqual(result.limits,limits);
  assert.equal(JSON.stringify(result).includes('private-test-key'),false);
});
