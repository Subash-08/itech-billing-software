import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{transformSync}=require('next/dist/build/swc');
for(const component of ['dashboard','attention-menu'])test(component+' cleanup ignores late reads without aborting or retaining listeners',async()=>{
 const source=fs.readFileSync(new URL('../components/'+component+'.tsx',import.meta.url),'utf8');
 const start=source.indexOf('  useEffect(() => {')+ '  useEffect(() => {'.length;
 const end=source.indexOf('\n  }, [',start);
 const events=new Map();const timers=new Map();const writes=[];let resolveFetch;
 const context={isLive:true,companySession:{tenantId:'A',user:{email:'a'},profitUnlocked:false},loadedContext:{current:''},requestInFlight:{current:false},lastLoadedAt:{current:0},summaryFrom:'2026-12-18',summaryTo:'2026-12-18',URLSearchParams,Date,Error,JSON,
 fetch:()=>new Promise(resolve=>{resolveFetch=resolve;}),AbortController:class {constructor(){throw new Error('Cleanup should not need cancellation');}},
 document:{visibilityState:'visible',addEventListener:(n,f)=>events.set(n,f),removeEventListener:n=>events.delete(n)},window:{addEventListener:(n,f)=>events.set(n,f),removeEventListener:n=>events.delete(n)},
 setInterval:(f,t)=>{timers.set(1,f);return 1;},clearInterval:id=>timers.delete(id)};
 for(const name of ['setItems','setMore','setError','setLoading','setLiveData','setRefreshing','setLoadError'])context[name]=value=>writes.push([name,value]);
 const code=transformSync('(function(){'+source.slice(start,end)+'})()',{jsc:{parser:{syntax:'typescript'},target:'es2022'},module:{type:'commonjs'}}).code;
 const cleanup=vm.runInNewContext(code,context);assert.equal(typeof cleanup,'function');cleanup();const count=writes.length;
 resolveFetch({ok:true,json:async()=>({items:[{id:'late'}],dues:{}})});
 await new Promise(r=>setImmediate(r));
 assert.equal(writes.length,count,'late response cannot update disposed screen');assert.equal(timers.size,0);assert.equal(events.size,0);assert.equal(context.requestInFlight.current,false);
});
