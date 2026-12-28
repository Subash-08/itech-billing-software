import fs from 'node:fs';import vm from 'node:vm';import test from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{transformSync}=require('next/dist/build/swc');
const load=file=>{const exports={};vm.runInNewContext(transformSync(fs.readFileSync(new URL('../'+file,import.meta.url),'utf8'),{jsc:{parser:{syntax:'typescript'},target:'es2022'},module:{type:'commonjs'}}).code,{exports});return exports;};
const {customerSearchQuery,customerMatchesSearch}=load('lib/customer-search.ts');
test('customer search supports names, partial phones, punctuation and country prefix',()=>{
 const c={name:'QA18 Cash buyer',phone:'9000001101'};
 for(const q of ['cash','QA18','900000','+91 90000 01101','(900) 000-1101','  '])assert.equal(customerMatchesSearch(c,q),true,q);
 assert.equal(customerMatchesSearch(c,'Wholesale'),false);assert.equal(customerSearchQuery(' +91 90000 01101 '),'9000001101');
});
test('customer save completes from canonical response without awaiting workspace refresh',async()=>{
 const source=fs.readFileSync(new URL('../components/store.tsx',import.meta.url),'utf8');const a=source.indexOf('  async function saveCustomerApi('),b=source.indexOf('  async function archiveCustomerApi(',a);
 let state={customers:[]},refreshes=0;
 const code=transformSync('(function(){'+source.slice(a,b)+';return saveCustomerApi;})()',{jsc:{parser:{syntax:'typescript'},target:'es2022'},module:{type:'commonjs'}}).code;
 const save=vm.runInNewContext(code,{isLive:true,sessionTenant:{current:'A'},companySession:{tenantId:'A'},fetch:async()=>({ok:true,json:async()=>({customer:{_id:'C1',name:'Saved',phone:'9000000000'}})}),mapCustomerFromApi:x=>({...x,id:x._id}),setState:fn=>{state=fn(state);},refreshMasterData:()=>{refreshes++;return new Promise(()=>{});},notify:()=>{},Math,Number,Error});
 const result=await Promise.race([save({name:'Saved',phone:'9000000000'}),new Promise((_,reject)=>setTimeout(()=>reject(Error('Save blocked on refresh')),100))]);
 assert.equal(result.success,true);assert.equal(state.customers[0].id,'C1');assert.equal(refreshes,1);
});
