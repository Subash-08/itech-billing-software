import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createRequire} from 'node:module';
const require = createRequire(import.meta.url);
const {transformSync} = require('next/dist/build/swc');
const source = fs.readFileSync(new URL('../components/store.tsx', import.meta.url), 'utf8');
const blocks = [...source.matchAll(/  const (fetch\w+) = useCallback\(async \([\s\S]*?\n  }, \[[^\n]*\]\);/g)];
const callbacks = blocks.filter(([block]) => block.endsWith('[companySession?.tenantId, companySession?.profitUnlocked, dataRevision]);')).map(([block,name]) => ({name,block}));

test('all shared read callbacks retain identity during unrelated renders and reset on company/access change', () => {
 assert.ok(callbacks.length > 0);
 assert.ok(callbacks.some(({name}) => name === 'fetchInvoicesPage'));
 assert.ok(callbacks.some(({name}) => name === 'fetchInvoiceDetailApi'));
 for(const {name,block} of callbacks) {
  let previous, deps;
  const context = vm.createContext({dataRevision:0,companySession:{tenantId:'A',profitUnlocked:false},useCallback(fn,next) {
   if(!deps || next.some((v,i)=>v!==deps[i])) {previous=fn; deps=next;}
   return previous;
  }});
  const code=transformSync(`(function(){${block}; return ${name};})()`,{jsc:{parser:{syntax:'typescript'},target:'es2020'},module:{type:'commonjs'}}).code;
  const first=vm.runInContext(code,context);
  assert.equal(vm.runInContext(code,context),first,name+' rerender');
  context.dataRevision++;
  assert.notEqual(vm.runInContext(code,context),first,name+' refresh');
  context.companySession={tenantId:'B',profitUnlocked:false};
  const other=vm.runInContext(code,context);
  assert.notEqual(other,first,name+' company');
  context.companySession.profitUnlocked=true;
  assert.notEqual(vm.runInContext(code,context),other,name+' access');
 }
});

test('shared read callbacks continue making fresh requests and propagate failed reads',async()=>{
 for(const {name,block} of callbacks) {
  const calls=[]; let ok=true;
  const context=vm.createContext({dataRevision:0,companySession:{tenantId:'A',profitUnlocked:false},useCallback:fn=>fn,URLSearchParams,
   fetch:async url=>{calls.push(url); return {ok,json:async()=>({records:[],items:[],entries:[],error:'Unavailable'})};},
   mapPurchaseFromApi:x=>x,mapInvoiceFromApi:x=>x,mapQuotationFromApi:x=>x,mapReservationFromApi:x=>x,mapEnquiryFromApi:x=>x});
  const code=transformSync(`(function(){${block}; return ${name};})()`,{jsc:{parser:{syntax:'typescript'},target:'es2020'},module:{type:'commonjs'}}).code;
  const fn=vm.runInContext(code,context);
  const arg=/Detail|Statement|Payables|Advances|ReceiptsApi|AllocationsApi|ReturnsApi|NotesApi|Profile/.test(name)?'RECORD-A':{page:2,limit:10};
  await fn(arg); await fn(arg);
  assert.equal(calls.length,2,name+' must not reuse financial data');
  assert.equal(calls[0],calls[1],name+' query');
  ok=false;
  await assert.rejects(fn(arg),/Unavailable/,name+' failure');
 }
});


test('business date schedules one Kolkata midnight timer and suspends while hidden',()=>{
 const hookSource=fs.readFileSync(new URL('../components/use-business-date.ts',import.meta.url),'utf8');
 const code=transformSync(hookSource,{jsc:{parser:{syntax:'typescript'},target:'es2020'},module:{type:'commonjs'}}).code;
 const now=new Date('2026-12-18T18:29:00Z').getTime();
 const timers=new Map(),listeners=new Map(); let next=0,cleanup;
 const document={visibilityState:'visible',addEventListener:(n,fn)=>listeners.set(n,fn),removeEventListener:n=>listeners.delete(n)};
 const context={exports:{},Date:class extends Date {static now(){return now;}},document,
 window:{addEventListener:(n,fn)=>listeners.set(n,fn),removeEventListener:n=>listeners.delete(n)},
 setTimeout:(fn,delay)=>{timers.set(++next,{fn,delay});return next;},clearTimeout:id=>timers.delete(id),
 require:name=>name==='react'?{useState:init=>[init(),()=>{}],useEffect:fn=>{cleanup=fn();}}:{businessDate:()=> '2026-12-18'}};
 vm.runInNewContext(code,context);
 assert.equal(context.exports.useBusinessDate(),'2026-12-18');
 assert.equal(timers.size,1);
 assert.equal([...timers.values()][0].delay,60050);
 document.visibilityState='hidden';listeners.get('visibilitychange')();
 assert.equal(timers.size,0);
 document.visibilityState='visible';listeners.get('visibilitychange')();
 assert.equal(timers.size,1);
 cleanup(); assert.equal(timers.size,0);assert.equal(listeners.size,0);
});
