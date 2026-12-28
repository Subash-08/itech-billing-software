import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';import {createRequire} from 'node:module';import {performance} from 'node:perf_hooks';
const require=createRequire(import.meta.url),{transformSync}=require('next/dist/build/swc');
const exports={};vm.runInNewContext(transformSync(fs.readFileSync(new URL('../server/request-timing.ts',import.meta.url),'utf8'),{jsc:{parser:{syntax:'typescript'},target:'es2022'},module:{type:'commonjs'}}).code,{exports,require:n=>n==='server-only'?{}:require(n)});
const {withRequestTimings,timeOperation,serverTiming}=exports;
test('concurrent requests keep numeric timing spans isolated',async()=>{
 const results=await Promise.all(['auth','read'].map(name=>withRequestTimings(async()=>{await timeOperation(name,async()=>42);return serverTiming(performance.now());})));
 assert.match(results[0],/^auth;dur=\d+\.\d, total;dur=/);assert.ok(!results[0].includes('read;'));
 assert.match(results[1],/^read;dur=\d+\.\d, total;dur=/);assert.ok(!results[1].includes('auth;'));
 assert.match(serverTiming(performance.now()),/^total;dur=/);
});
test('failed operations retain timing while preserving the original error',async()=>{
 await withRequestTimings(async()=>{const error=Error('Expected');await assert.rejects(timeOperation('read',async()=>{throw error;}),e=>e===error);assert.match(serverTiming(performance.now()),/read;dur=/);});
});
