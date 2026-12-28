import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import vm from 'node:vm';
const require = createRequire(import.meta.url);
const {transformSync} = require('next/dist/build/swc');
const exports = {};
const source = readFileSync(new URL('../lib/startup-session.ts', import.meta.url), 'utf8');
vm.runInNewContext(transformSync(source,{jsc:{parser:{syntax:'typescript'}},module:{type:'commonjs'}}).code,{exports});
const {createStartupSessionRead} = exports;

test('concurrent startup consumers share a request and can both read the response', async () => {
  let calls = 0;
  let resolve;
  const read = createStartupSessionRead(() => {
    calls++;
    return new Promise(result => {resolve = result;});
  });
  const first = read();
  const second = read();
  assert.equal(calls, 1);
  resolve(Response.json({tenantId:'test'}));
  for (const response of await Promise.all([first, second])) {
    assert.deepEqual(await response.json(), {tenantId:'test'});
  }
  const next = read();
  assert.equal(calls, 2);
  resolve(Response.json({tenantId:'other'}));
  assert.deepEqual(await (await next).json(), {tenantId:'other'});
});

test('a failed startup request can be retried', async () => {
  let calls = 0;
  const read = createStartupSessionRead(async () => {
    if (++calls === 1) throw Error('Connection failed');
    return new Response(null, {status:401});
  });
  await assert.rejects(read(), /Connection failed/);
  assert.equal((await read()).status,401);
});
