import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {readFileSync, existsSync} from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(root + '/package.json');
const {MongoClient} = require('mongodb');
const {transformSync} = require('next/dist/build/swc');
// Hard-coded local-only test destination. Never load application environment files.
process.env.MONGODB_URI = 'mongodb://127.0.0.1:27029/?replicaSet=correction-test';
process.env.MONGODB_DB = 'itech_invoice_correction_test';
process.env.MONGODB_FALLBACK_URI = '';
const cache = new Map();
function load(file) {
  file = path.resolve(root, file);
  if (!path.extname(file)) file += '.ts';
  if (cache.has(file)) return cache.get(file).exports;
  const module = {exports: {}};
  cache.set(file, module);
  const code = transformSync(readFileSync(file, 'utf8'), {filename: file,
    jsc: {parser: {syntax: 'typescript', tsx: file.endsWith('.tsx')}, target: 'es2022'}, module: {type: 'commonjs'}}).code;
  const context = {module, exports: module.exports, process, console, Buffer, URL, Request, Response,
    setTimeout, clearTimeout, structuredClone, globalThis,
    require(specifier) {
      if (specifier === 'server-only') return {};
      if (specifier.startsWith('.')) return load(path.resolve(path.dirname(file), specifier));
      if (specifier.startsWith('@/')) return load(specifier.slice(2));
      return require(specifier);
    }};
  vm.runInNewContext(code, context, {filename: file});
  return module.exports;
}
const client = await MongoClient.connect(process.env.MONGODB_URI, {serverSelectionTimeoutMS: 5000});
globalThis.itechMongo = Promise.resolve(client);
const db = client.db(process.env.MONGODB_DB);
assert.equal(db.databaseName, 'itech_invoice_correction_test');

const masters = load('server/master-service.ts');
const numbering = load('server/invoice-number-settings.ts');
const {todayInKolkata, deriveFinancialYear} = load('server/purchase-schema.ts');
const {OpeningDraftSchema} = load('server/master-schema.ts');
const year = deriveFinancialYear(todayInKolkata());
const date = new Date(todayInKolkata() + 'T12:00:00Z');
date.setUTCDate(date.getUTCDate() - 1);
const cutoffDate = date.toISOString().slice(0, 10);
const tenantId = 'OPENING-NUMBERING-LOCAL';
const identity = {tenantId, userId: 'test', sessionId: 'test'};
const counts = {Invoice: 51, ServiceInvoice: 11, NonGstInvoice: 101};
const payload = {cutoffDate, openingCashPaise: 10000, openingBankPaise: 20000,
  draftReceivables: [], draftPayables: [], draftStockLots: [{productId: 'OPENING-MOUSE', qty: 5, costPaise: 30000, batchNumber: 'OPEN-MOUSE-01', serials: [], receivedDate: cutoffDate}], invoiceNumbering: {year, next: counts}};
const getNext = async () => Object.fromEntries((await numbering.getInvoiceNumberSettings(db, identity)).series.map(row => [row.type, row.next]));
try {
  await db.collection('products').insertOne({_id: 'OPENING-MOUSE', tenantId, name: 'Opening sample mouse', status: 'Active', isSerialTracked: false});
  const aliasRow = OpeningDraftSchema.parse({...payload, draftStockLots: [{productId:'OPENING-MOUSE', quantity:5, unitCostPaise:30000, batchNumber:'OPEN-MOUSE-01', serials:[]}]}).draftStockLots[0];
  assert.equal(aliasRow.qty,5); assert.equal(aliasRow.costPaise,30000); assert.equal(aliasRow.batchNumber,'OPEN-MOUSE-01');
  console.log('PASS opening UI quantity, cost and batch aliases are preserved');
  await db.collection('companySettings').insertOne({tenantId, name: 'Test shop', phone: '1234567890', address: 'Test', state: 'Tamil Nadu', stateCode: '33', postalCode: '636001'});
  assert.throws(() => OpeningDraftSchema.parse({...payload, invoiceNumbering: {year, next: {...counts, Invoice: 0}}}));
  assert.throws(() => OpeningDraftSchema.parse({...payload, invoiceNumbering: {year, next: {...counts, ServiceInvoice: 1.5}}}));
  console.log('PASS invalid or fractional starting numbers are rejected');
  await assert.rejects(masters.saveOpeningDraft(identity, {...payload, invoiceNumbering: {year: '2020-2021', next: counts}}), /financial year/i);
  console.log('PASS stale financial year is rejected');
  const saved = await masters.saveOpeningDraft(identity, OpeningDraftSchema.parse(payload));
  assert.equal(saved.invoiceNumbering.next.Invoice, 51);
  assert.deepEqual(await getNext(), {Invoice: 1, ServiceInvoice: 1, NonGstInvoice: 1});
  const reread = await masters.getOpeningSetup(identity);
  assert.equal(reread.invoiceNumbering.next.NonGstInvoice, 101);
  assert.equal(reread.draftStockLots[0].qty,5);
  assert.equal(reread.draftStockLots[0].batchNumber,'OPEN-MOUSE-01');
  console.log('PASS opening numbering draft reloads without changing counters');
  const updated = await masters.saveOpeningDraft(identity, {...payload, invoiceNumbering: {year, next: {...counts, Invoice: 52}}});
  await assert.rejects(masters.finalizeOpeningSetup(identity, {expectedDraftVersion: saved.draftVersion}), /updated by another session/);
  assert.deepEqual(await getNext(), {Invoice: 1, ServiceInvoice: 1, NonGstInvoice: 1});
  console.log('PASS stale draft cannot finalize or reserve numbers');
  await numbering.setInvoiceStartingNumber(db, identity, {year, type: 'ServiceInvoice', next: 12, expectedNext: 1});
  await assert.rejects(masters.finalizeOpeningSetup(identity, {expectedDraftVersion: updated.draftVersion}), /next available number is 12/);
  assert.equal((await masters.getOpeningSetup(identity)).status, 'Draft');
  assert.equal(await db.collection('accountMovements').countDocuments({tenantId}), 0);
  assert.deepEqual(await getNext(), {Invoice: 1, ServiceInvoice: 12, NonGstInvoice: 1});
  console.log('PASS stale numbering rolls back all opening ledger and counter changes');
  const latest = await masters.saveOpeningDraft(identity, {...payload, invoiceNumbering: {year, next: {...counts, Invoice: 52, ServiceInvoice: 12}}});
  await masters.finalizeOpeningSetup(identity, {expectedDraftVersion: latest.draftVersion});
  assert.deepEqual(await getNext(), {Invoice: 52, ServiceInvoice: 12, NonGstInvoice: 101});
  assert.equal((await masters.getOpeningSetup(identity)).status, 'Finalized');
  assert.equal(await db.collection('accountMovements').countDocuments({tenantId}), 2);
  const lot = await db.collection('stockLots').findOne({tenantId, productId:'OPENING-MOUSE'});
  assert.equal(lot.quantityReceived,5); assert.equal(lot.quantitySellable,5);
  assert.equal(lot.costTotalPaise,150000); assert.equal(lot.lotNumber,'OPEN-MOUSE-01');
  const audit = load('server/audit.ts');
  const activity = load('server/activity.ts');
  const auditRows = await audit.listAuditHistory(db, identity, {limit:20});
  assert.ok(auditRows.records.some(row => row.action === 'Finalized opening setup'));
  assert.ok(auditRows.records.every(row => row.tenantId === tenantId));
  const feed = await activity.listActivity(db, tenantId, new URLSearchParams({limit:'20'}));
  assert.ok(feed.records.some(row => row.action === 'Finalized opening setup'));
  const otherFeed = await activity.listActivity(db,'DIFFERENT-COMPANY',new URLSearchParams());
  assert.equal(otherFeed.records.length,0);
  console.log('PASS opening stock quantity, batch and tenant-isolated audit events');
  console.log('PASS opening finalization applies all three numbers and balances together');
  await assert.rejects(masters.finalizeOpeningSetup(identity, {expectedDraftVersion: latest.draftVersion}), /finalized/);
  await assert.rejects(numbering.setInvoiceStartingNumber(db, identity, {year, type: 'Invoice', next: 51, expectedNext: 52}), /cannot be lower/);
  console.log('PASS finalized opening and previously reserved numbers cannot be reset');
  await numbering.setInvoiceStartingNumber(db, identity, {year, type: 'Invoice', next: 53, expectedNext: 52});
  assert.equal((await getNext()).Invoice, 53);
  console.log('PASS existing companies can increase their next number independently of locked opening balances');
} finally {await client.close();}
