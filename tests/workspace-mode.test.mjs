import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import vm from 'node:vm';
const require = createRequire(import.meta.url);
const {transformSync} = require('next/dist/build/swc');
function load(file, context = {}, dependencies = {}) {
  const exports = {};
  vm.runInNewContext(transformSync(readFileSync(new URL('../' + file, import.meta.url),'utf8'),
    {jsc:{parser:{syntax:'typescript',tsx:file.endsWith('.tsx')},target:'es2022'},module:{type:'commonjs'}}).code,
    {exports, URL, Request, Response, Event, ...context, require:name => dependencies[name] || require(name)});
  return exports;
}
const mode = load('lib/workspace-mode.ts');
test('every demo module and record maps to its prefixed URL and back', () => {
  const routes = ['/', '/sales', '/sales/new?customer=C1', '/sales/I1', '/quotations/Q1', '/purchases/P1',
    '/customers/C1', '/suppliers/S1', '/inventory/P1', '/services/J1', '/enquiries', '/returns?reference=I1',
    '/profit?date=2026-12-22', '/register', '/reports', '/activity', '/settings?tab=opening', '/templates', '/documents',
    '/service-catalog', '/communication', '/warranty'];
  for (const route of routes) {
    const demo = mode.workspaceHref(route,true);
    assert.equal(mode.isDemoPath(demo.split('?')[0]),true,route);
    assert.equal(mode.workspacePath(demo),route);
    assert.equal(mode.workspaceHref(demo,true),demo);
    assert.equal(mode.workspaceHref(route,false),route);
  }
  for (const target of ['/account', '/api/files/F1', 'https://wa.me/1', '//external.test', '#items']) {
    assert.equal(mode.workspaceHref(target,true),target);
  }
  assert.equal(mode.isDemoPath('/demonstration'),false);
});
test('login return URLs reject external, encoded external, demo and API destinations', () => {
  for (const url of ['//evil.test','/\\evil.test','https://evil.test','/demo','/demo/sales','/api/auth/logout','/account','/sales\r\nLocation: evil']) {
    assert.equal(mode.safeLiveReturn(url),'/');
  }
  assert.equal(mode.safeLiveReturn('/sales/I1?tab=history'),'/sales/I1?tab=history');
});
test('demo blocks reads, writes, uploads and authentication before a request can use the live cookie', async () => {
  let calls = 0;
  const win = {location:{pathname:'/demo/sales',href:'https://shop.test/demo/sales'},dispatchEvent() {}};
  const fetcher = load('lib/workspace-fetch.ts', {window:win, globalThis:{fetch:async()=>{calls++;return Response.json({live:true});}}},
    {'./workspace-mode':mode}).workspaceFetch;
  for (const input of ['/api/company/bootstrap','/api/auth/me','/api/auth/logout','/api/files/F1','https://shop.test/api/sales/invoices']) {
    assert.equal((await fetcher(input,{credentials:'include'})).status,403);
  }
  assert.equal((await fetcher(new Request('https://shop.test/api/master/products',{method:'POST'}))).status,403);
  assert.equal((await fetcher('https://upload.test/file',{method:'POST'})).status,403);
  assert.equal(calls,0);
  assert.equal((await fetcher('/brand/itech-logo.png')).status,200);
  assert.equal(calls,1);
  win.location.pathname='/sales';
  await fetcher('/api/sales/invoices',{credentials:'include'});
  assert.equal(calls,2);
});
test('live 401 signals session expiry, demo denied reads do not expire a signed-in live session', async () => {
  const events=[];
  const win={location:{pathname:'/sales',href:'https://shop.test/sales'},dispatchEvent:e=>events.push(e.type)};
  const fetcher=load('lib/workspace-fetch.ts',{window:win,globalThis:{fetch:async()=>new Response('',{status:401})}},
    {'./workspace-mode':mode}).workspaceFetch;
  await fetcher('/api/sales/invoices');
  assert.deepEqual(events,['itech:session-expired']);
  win.location.pathname='/demo/sales';
  await fetcher('/api/sales/invoices');
  assert.equal(events.length,1);
});
test('demo bootstrap neither authenticates nor replaces locally edited sample records', async () => {
  const source=readFileSync(new URL('../components/store.tsx',import.meta.url),'utf8').replace(/\r\n/g,'\n');
  const start=source.indexOf('  const refreshMasterData = useCallback(');
  const end=source.indexOf('  useEffect(() => {',start);
  const code=source.slice(start,end);
  let fetches=0,loading=true;
  const compiled=transformSync('(function(){'+code+';return refreshMasterData;})()',
    {jsc:{parser:{syntax:'typescript'},target:'es2022'},module:{type:'commonjs'}}).code;
  const bootstrap=vm.runInNewContext(compiled,{useCallback:fn=>fn,demoMode:true,setIsLoading:v=>{loading=v;},
    fetch:()=>{fetches++;},notify(){},readStartupSession(){}});
  await bootstrap(true);
  assert.equal(fetches,0); assert.equal(loading,false);
});
