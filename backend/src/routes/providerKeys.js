'use strict';
const express=require('express');
function createProviderKeysRouter({connect,environmentKey=()=>process.env.POKEWALLET_API_KEY}){
 const router=express.Router();
 router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');return req.user?.role==='admin'?next():res.status(req.user?403:401).json({error:'Administrator access required'});});
 router.use(express.json({limit:'2kb'}));
 router.use('/justtcg',require('./justtcg').createJusttcgKeyRouter({connect}));
 router.use('/carddex',require('../utils/carddexKey').createCarddexKeyRouter({connect}));
 const describe=row=>{const saved=typeof row.pokewallet_api_key==='string'&&!!row.pokewallet_api_key.trim(),environment=!!String(environmentKey()||'').trim();return {configured:saved||environment,savedKeyPresent:saved,keySource:saved?'database':environment?'environment':'none'};};
 router.get('/pokewallet',async(_req,res)=>{let db;try{db=await connect();const row=await db.get('SELECT pokewallet_api_key FROM app_settings WHERE id=1');if(!row)throw new Error('missing settings');const requestTable=await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='pokewallet_request'"),budgetTable=await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='pokewallet_budget'");const at=Date.now();const usage=requestTable?await db.get('SELECT SUM(CASE WHEN created_at>? THEN 1 ELSE 0 END) AS minute, SUM(CASE WHEN created_at>? THEN 1 ELSE 0 END) AS day FROM pokewallet_request',[at-3600000,at-86400000]):{};const budget=budgetTable?await db.get('SELECT remaining_hour,remaining_day,paused_until FROM pokewallet_budget WHERE id=1'):null;return res.json({...describe(row),limits:{hourLimit:100,dayLimit:1000,hourUsed:Number(usage?.minute||0),dayUsed:Number(usage?.day||0),remainingHour:budget?.remaining_hour??null,remainingDay:budget?.remaining_day??null,pausedUntil:budget?.paused_until>at?new Date(budget.paused_until).toISOString():null}});}catch{return res.status(503).json({error:'Provider key storage is unavailable',code:'PROVIDER_KEY_STORE_UNAVAILABLE'});}finally{if(db)await db.close().catch(()=>{});}});
 router.put('/pokewallet',async(req,res)=>{
  const body=req.body;if(!body||Array.isArray(body)||typeof body!=='object'||Object.keys(body).some(key=>key!=='key')||typeof body.key!=='string'||!body.key.trim()||body.key.trim().length>256||/\s/.test(body.key.trim()))return res.status(400).json({error:'Enter a nonempty PokéWallet key containing no whitespace, at most 256 characters',code:'INVALID_PROVIDER_KEY'});
  const key=body.key.trim();let db,began=false;
  try{db=await connect();await db.run('BEGIN IMMEDIATE');began=true;const changed=await db.run('UPDATE app_settings SET pokewallet_api_key=? WHERE id=1',[key]);if(changed.changes!==1)throw new Error('missing settings');const row=await db.get('SELECT pokewallet_api_key FROM app_settings WHERE id=1');if(row?.pokewallet_api_key!==key)throw new Error('verification failed');const result=describe(row);await db.run('COMMIT');began=false;return res.json({saved:true,...result});}
  catch{if(began)await db.run('ROLLBACK').catch(()=>{});return res.status(503).json({error:'Could not persist and verify the provider key',code:'PROVIDER_KEY_STORE_UNAVAILABLE'});}
  finally{if(db)await db.close().catch(()=>{});}
 });
 return router;
}
module.exports={createProviderKeysRouter};
