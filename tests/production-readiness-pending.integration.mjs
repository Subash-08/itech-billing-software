import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(root + '/package.json');
const {MongoClient} = require('mongodb');
const {transformSync} = require('next/dist/build/swc');
process.env.MONGODB_URI = 'mongodb://127.0.0.1:27029/?replicaSet=correction-test';
process.env.MONGODB_DB = 'itech_pending_readiness_test';
process.env.MONGODB_FALLBACK_URI = '';
const cache = new Map();
function load(file) {
  file = path.resolve(root, file);
  if (!path.extname(file)) file += '.ts';
  if (cache.has(file)) return cache.get(file).exports;
  const module = {exports: {}};
  cache.set(file, module);
  const code = transformSync(readFileSync(file, 'utf8'), {filename: file,
    jsc: {parser: {syntax: 'typescript'}, target: 'es2022'}, module: {type: 'commonjs'}}).code;
  vm.runInNewContext(code, {module, exports: module.exports, process, console, Buffer, URL, Request, Response,
    setTimeout, clearTimeout, structuredClone, globalThis,
    require(name) {
      if (name === 'server-only') return {};
      if (name.startsWith('.')) return load(path.resolve(path.dirname(file), name));
      if (name.startsWith('@/')) return load(name.slice(2));
      return require(name);
    }}, {filename: file});
  return module.exports;
}
const client = await MongoClient.connect(process.env.MONGODB_URI, {serverSelectionTimeoutMS: 5000});
globalThis.itechMongo = Promise.resolve(client);
const db = client.db(process.env.MONGODB_DB);
assert.equal(db.databaseName, 'itech_pending_readiness_test');
const tenantId = 'PENDING-QA';
const identity = {tenantId, userId: 'operator', sessionId: 'local-qa'};
const date = load('server/purchase-schema').todayInKolkata();
try {
  for (const collection of await db.listCollections().toArray()) await db.collection(collection.name).deleteMany({tenantId});
  const scope = {tenantId};
  await db.collection('companySettings').insertOne({_id: 'SETTINGS', tenantId, name: 'QA', phone: '9999999999', address: 'Test street', state: 'Tamil Nadu', stateCode: '33', postalCode: '636001', phase3Migration: {status: 'Completed', version: 2}});
  await db.collection('openingSetups').insertOne({_id: 'OPENING', tenantId, status: 'Finalized', cutoffDate: '2026-01-01', openingCashPaise: 0, openingBankPaise: 0});
  await db.collection('serviceJobs').insertOne({_id: 'JOB', tenantId, version: 1, status: 'Received', jobNumber: 'JOB-QA',
    customerSnapshot: {name: 'Sample buyer'}, device: {brand: 'Sample HP', photos: []}, parts: [],
    estimate: {status: 'Pending', estimatedCostPaise: 120000,
      revisionHistory: [{revision: 1, status: 'Pending', estimatedCostPaise: 120000}]}});
  const jobs = load('server/service-job-service');
  let version = 1;
  for (const [status, expected, historyLength] of [
    ['EstimateApproved', 'Approved', 2], ['EstimateApproved', 'Approved', 2],
    ['WorkInProgress', 'Approved', 2], ['EstimateRejected', 'Rejected', 3], ['EstimatePending', 'Pending', 4],
  ]) {
    const result = await jobs.updateServiceJobStatus(db, identity, 'JOB', {expectedVersion: version, status});
    version = result.version;
    const saved = await db.collection('serviceJobs').findOne({tenantId, _id: 'JOB'});
    assert.equal(saved.estimate.status, expected);
    assert.equal(saved.estimate.revisionHistory.length, historyLength);
    assert.equal(saved.estimate.estimatedCostPaise, 120000);
    assert.equal(saved.device.brand, 'Sample HP');
  }
  await assert.rejects(jobs.updateServiceJobStatus(db, identity, 'JOB', {expectedVersion: 1, status: 'EstimateApproved'}), e=>e.status===409);
  console.log('PASS estimate decision status/history, repeated choice, later progress, stale version, brand and price retention');
  await db.collection('invoices').insertMany([
    {_id:'SALE',tenantId, status:'Issued',invoiceDate:date,totalPaise:47200,allocatedPaidPaise:20000,duePaise:27200},
    {_id:'OLD',tenantId,status:'Issued',isCancelled:true,cancelledAt:new Date(),invoiceDate:date,totalPaise:47200,allocatedPaidPaise:0,duePaise:0},
    {_id:'REUSE',tenantId,status:'Issued',invoiceDate:date,totalPaise:59000,allocatedPaidPaise:47200,duePaise:11800},
    {_id:'DRAFT',tenantId,status:'Draft',invoiceDate:date,totalPaise:30000},
    {_id:'DISCARDED',tenantId,status:'Cancelled',invoiceDate:date,totalPaise:30000},
  ]);
  const sales = load('server/sales-service');
  const result = await sales.getSalesSummary(db, identity, {}, true);
  assert.equal(result.invoices.issuedCount, 2);
  assert.equal(result.invoices.cancelledCount, 1);
  assert.equal(result.invoices.draftCount, 1);
  assert.equal(result.invoices.grossTotalPaise, 153400);
  assert.equal(result.invoices.paidPaise, 67200);
  assert.equal(result.invoices.duePaise, 39000);
  const cancelled = await sales.getSalesSummary(db, identity, {status:'Cancelled'}, true);
  assert.equal(cancelled.invoices.issuedCount, 0);
  assert.equal(cancelled.invoices.cancelledCount, 1);
  console.log('PASS active/cancelled/draft counts and allocated payments, gross amounts and outstanding dues');
} finally { await client.close(); }



