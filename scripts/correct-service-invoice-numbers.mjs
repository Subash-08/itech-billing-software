import {createRequire} from 'node:module';
import {readFileSync, mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(path.join(root, 'package.json'));
const {MongoClient} = require('mongodb');
const {EJSON} = require('bson');
const {transformSync} = require('next/dist/build/swc');
const args = process.argv.slice(2);
const option = name => args[args.indexOf(name) + 1];
const tenantId = args.includes('--tenant') ? option('--tenant') : '';
const email = args.includes('--email') ? option('--email') : '';
const expectedDb = args.includes('--db') ? option('--db') : '';
const apply = args.includes('--apply');
if (!tenantId || !email || !expectedDb) throw new Error('Provide --tenant, --email and --db. Default is read-only; --apply also requires --backup-dir outside this repository.');
const correctionId = `SERVICE-NUMBERS-20270102-${tenantId}`;
const mapping = [
  ['INV-MYCKPXB6-PHI', 'SRV-26-27-0001', 'SRV-26-27-2304'],
  ['INV-MYCVS8DT-NYF', 'SRV-26-27-2304', 'SRV-26-27-2305'],
  ['INV-MYCXZVFF-VBY', 'SRV-26-27-2305', 'SRV-26-27-2306'],
  ['INV-MYE03MWB-U2B', 'NG-26-27-0002', 'SRV-26-27-2307'],
];
const collections = ['invoices', 'serviceJobs', 'customerReceipts', 'customerAllocations', 'customerAdvances', 'customerRefunds',
  'accountMovements', 'stockMovements', 'serialUnits', 'warranties', 'invoiceAdjustments', 'customerReturns', 'creditNotes',
  'manualProfitAdjustments', 'enquiries', 'reservations', 'quotations', 'idempotencyOperations', 'dailyClosings',
  'tenantAccountBalances', 'tenantCounters', 'invoiceNumberSeries', 'invoiceNumberPrefixes'];
const cache = new Map();
function load(file) {
  file = path.resolve(root, file); if (!path.extname(file)) file += '.ts';
  if (cache.has(file)) return cache.get(file).exports;
  const module = {exports: {}}; cache.set(file, module);
  const code = transformSync(readFileSync(file, 'utf8'), {filename: file,
    jsc: {parser: {syntax: 'typescript'}, target: 'es2022'}, module: {type: 'commonjs'}}).code;
  vm.runInNewContext(code, {Date, module, exports: module.exports, process, console, Buffer, URL, Request, Response,
    setTimeout, clearTimeout, structuredClone, globalThis, require(name) {
      if (name === 'server-only') return {};
      if (name.startsWith('@/')) return load(name.slice(2));
      if (name.startsWith('.')) return load(path.resolve(path.dirname(file), name));
      return require(name);
    }}, {filename: file});
  return module.exports;
}
function unchangedFinancials(invoice) {
  const copy = {...invoice, issuedSnapshot: {...invoice.issuedSnapshot}};
  for (const key of ['invoiceNumber', 'version', 'updatedAt', 'updatedBy', 'numberCorrectionId', 'invoiceNumberHistory']) delete copy[key];
  delete copy.issuedSnapshot.invoiceNumber;
  return JSON.stringify(copy);
}
const client = new MongoClient(process.env.MONGODB_URI, {serverSelectionTimeoutMS: 10000});
try {
  await client.connect(); globalThis.itechMongo = Promise.resolve(client);
  const db = client.db(process.env.MONGODB_DB || 'itech_dev');
  assert.equal(db.databaseName, expectedDb, 'Database name differs from --db. No changes allowed.');
  const previous = await db.collection('invoiceNumberCorrections').findOne({_id: correctionId, tenantId});
  if (previous) {
    for (const row of mapping) {
      const invoice = await db.collection('invoices').findOne({_id: row[0], tenantId});
      assert.equal(invoice?.invoiceNumber, row[2]); assert.equal(invoice?.issuedSnapshot?.invoiceNumber, row[2]);
    }
    console.log(JSON.stringify({alreadyApplied: true, correctionId, numbers: mapping.map(row => row[2])}));
  } else {
    const actor = await db.collection('authUsers').findOne({tenantId, email});
    if (!actor || !actor.verified || actor.disabled || !actor.invoiceCorrectionsAllowed) throw new Error('The specified company user must be active and have invoice correction access.');
    const identity = {tenantId, userId: actor._id.toString(), sessionId: 'explicit-owner-number-correction'};
    const current = [];
    for (const [invoiceId, from, to] of mapping) {
      const invoice = await db.collection('invoices').findOne({_id: invoiceId, tenantId});
      if (!invoice || invoice.invoiceNumber !== from || invoice.issuedSnapshot?.invoiceNumber !== from) throw new Error(`Expected original number ${from} is missing or changed. No changes allowed.`);
      current.push(invoice);
    }
    const changes = mapping.map(([invoiceId, from, to], index) => ({invoiceId, from, to, expectedVersion: current[index].version}));
    const collisions = await db.collection('invoices').countDocuments({tenantId, _id: {$nin: mapping.map(row => row[0])},
      $or: [{invoiceNumber: {$in: mapping.flatMap(row => row.slice(1))}}, {archivedInvoiceNumber: {$in: mapping.flatMap(row => row.slice(1))}}, {'numberReuse.number': {$in: mapping.flatMap(row => row.slice(1))}}]});
    if (collisions) throw new Error('A requested number is used or reserved outside these four bills. No changes allowed.');
    console.log(JSON.stringify({mode: apply ? 'apply' : 'read-only plan', database: db.databaseName, changes, serviceNext: 2308,
      amountTaxAndPaymentChanges: false, originalSnapshotsWillBeArchived: true}, null, 2));
    if (apply) {
      const directory = args.includes('--backup-dir') ? path.resolve(option('--backup-dir')) : '';
      if (!directory || directory === root || directory.startsWith(root + path.sep)) throw new Error('Choose an absolute --backup-dir outside the source repository.');
      mkdirSync(directory, {recursive: true});
      const documents = {};
      for (const name of collections) documents[name] = await db.collection(name).find({tenantId}).toArray();
      const backup = {database: db.databaseName, tenantId, correctionId, createdAt: new Date(), changes, documents};
      const backupPath = path.join(directory, 'before-number-correction.ejson');
      writeFileSync(backupPath, EJSON.stringify(backup, null, 2, {relaxed: false}), {flag: 'wx'});
      const {correctIssuedInvoiceNumbers} = load('server/invoice-number-correction.ts');
      const session = client.startSession(); let result;
      try {
        result = await session.withTransaction(() => correctIssuedInvoiceNumbers(db, identity, session, {
          correctionId, reason: 'Owner requested correction of four service invoice numbers; financial and tax entries unchanged.',
          changes, servicePrefix: 'SRV-26-27', serviceNext: 2308,
        }));
      } finally {await session.endSession();}
      for (let i = 0; i < changes.length; i++) {
        const after = await db.collection('invoices').findOne({_id: changes[i].invoiceId, tenantId});
        assert.equal(after.invoiceNumber, changes[i].to); assert.equal(after.issuedSnapshot.invoiceNumber, changes[i].to);
        assert.equal(unchangedFinancials(after), unchangedFinancials(current[i]), 'Invoice financial data changed unexpectedly.');
      }
      assert.equal(EJSON.stringify(await db.collection('dailyClosings').find({tenantId}).toArray()), EJSON.stringify(documents.dailyClosings), 'Closed days changed unexpectedly.');
      assert.equal(EJSON.stringify(await db.collection('tenantAccountBalances').find({tenantId}).toArray()), EJSON.stringify(documents.tenantAccountBalances), 'Account balances changed unexpectedly.');
      writeFileSync(path.join(directory, 'verified-result.json'), JSON.stringify({correctionId, result, financialsVerified: true, closedDaysVerified: true, accountBalancesVerified: true}, null, 2), {flag: 'wx'});
      console.log(JSON.stringify({applied: true, correctionId, corrected: result.corrected, referencesUpdated: result.referencesUpdated,
        financialsVerified: true, closedDaysVerified: true, accountBalancesVerified: true, backupPath}, null, 2));
    }
  }
} finally {await client.close();}
