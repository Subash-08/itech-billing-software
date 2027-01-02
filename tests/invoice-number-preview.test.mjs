import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const root = fileURLToPath(new URL('..', import.meta.url)), require = createRequire(import.meta.url);
const {transformSync} = require('next/dist/build/swc');
const cache = new Map();
function load(file) {
  file = path.resolve(root, file);
  if (!path.extname(file)) file += '.ts';
  if (cache.has(file)) return cache.get(file).exports;
  const module = {exports: {}};
  cache.set(file, module);
  const code = transformSync(fs.readFileSync(file, 'utf8'), {filename: file, jsc: {parser: {syntax: 'typescript'}, target: 'es2022'}, module: {type: 'commonjs'}}).code;
  const localRequire = name => {
    if (name === 'server-only') return {};
    if (name === './db') return {AppError: Error, assertWriteIntegrity: () => {}, mongo: () => {throw Error('Preview must not start a write transaction');}};
    if (name === './purchase-service') return {col: (db, collection) => db.collection(collection)};
    if (name === './audit') return {recordAudit: () => {throw Error('Preview must not write an audit entry');}};
    if (name.startsWith('@/')) return load(name.slice(2));
    if (name.startsWith('.')) return load(path.resolve(path.dirname(file), name));
    return require(name);
  };
  new Function('module', 'exports', 'require', code)(module, module.exports, localRequire);
  return module.exports;
}
const {getInvoiceNumberSettings} = load('server/invoice-number-settings.ts');
const {todayInKolkata, deriveFinancialYear} = load('server/purchase-schema.ts');
const year = deriveFinancialYear(todayInKolkata()), first = year.slice(2, 4), second = year.slice(7, 9);
function fixture() {
  const values = {Invoice: 259, ServiceInvoice: 2303, NonGstInvoice: 0};
  const documents = [{tenantId: 'A', invoiceNumber: `SRV-${first}-${second}-0001`}, {tenantId: 'B', invoiceNumber: `NG-${first}-${second}-9999`}];
  let reads = 0;
  const db = {collection(name) {
    if (name === 'invoiceNumberSeries' || name === 'invoiceNumberPrefixes') return {findOne: async () => {reads++; return null;}};
    if (name === 'tenantCounters') return {find: filter => ({sort(){return this;},limit(){return this;},next:async()=>{reads++; assert.equal(filter.tenantId, 'A'); return {year, currentValue: values[filter.sequenceType] || 0};}})};
    if (name === 'invoices') return {aggregate: pipeline => ({next: async () => {
      reads++;
      const filter = pipeline[0].$match;
      assert.equal(filter.tenantId, 'A');
      const pattern = new RegExp(filter.$or[0].invoiceNumber.$regex);
      const numbers = documents.filter(doc => doc.tenantId === filter.tenantId).flatMap(doc => [doc.invoiceNumber, doc.archivedInvoiceNumber]).filter(number => number && pattern.test(number));
      return numbers.length ? {maximum: Math.max(...numbers.map(number => Number(number.split('-').at(-1))))} : null;
    }})};
    throw Error('Unexpected collection access: ' + name);
  }};
  return {db, values, documents, reads: () => reads};
}

test('repeated numbering GET reads all series without reserving any number or writing data', async () => {
  const f = fixture(), before = structuredClone(f.values);
  for (let i = 0; i < 5; i++) {
    const result = await getInvoiceNumberSettings(f.db, {tenantId: 'A'});
    assert.deepEqual(result.series.map(row => row.preview), [`INV-${first}-${second}-0260`, `SRV-${first}-${second}-2304`, `NG-${first}-${second}-0001`]);
  }
  assert.deepEqual(f.values, before);
  assert.ok(f.reads() > 0);
});

test('preview accounts for archived numbers, ignores other companies and leaves counters unchanged', async () => {
  const f = fixture(), before = structuredClone(f.values);
  f.documents.push({tenantId: 'A', archivedInvoiceNumber: `INV-${year}-0280`});
  const result = await getInvoiceNumberSettings(f.db, {tenantId: 'A'});
  assert.equal(result.series.find(row => row.type === 'Invoice').next, 281);
  assert.equal(result.series.find(row => row.type === 'NonGstInvoice').next, 1);
  assert.deepEqual(f.values, before);
});
