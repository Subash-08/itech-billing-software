import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const {MongoClient} = require('mongodb');
const {transformSync} = require('next/dist/build/swc');
if (process.argv[2] !== '--apply' || !process.argv[3]) throw new Error('Pass --apply and an invoice ID in the approved company.');
process.loadEnvFile(path.join(root, '.env.local'));
const dbName = process.env.MONGODB_DB || 'itech_dev';
const client = await MongoClient.connect(process.env.MONGODB_URI, {serverSelectionTimeoutMS: 10000});
globalThis.itechMongo = Promise.resolve(client);
const db = client.db(dbName);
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

try {
  const anchor = await db.collection('invoices').findOne({_id: process.argv[3]}, {projection: {tenantId: 1}});
  assert.ok(anchor?.tenantId, 'Approved company anchor invoice is missing.');
  const {tenantId} = anchor;
  const supplier = await db.collection('suppliers').findOne({tenantId, name: 'SEED DEC26 Alpha supplier', status: 'Active'});
  assert.ok(supplier, 'Approved sample company supplier is missing.');
  const users = await db.collection('authUsers').find({tenantId, verified: true, disabled: false, invoiceCorrectionsAllowed: true},
    {projection: {_id: 1}}).limit(2).toArray();
  assert.equal(users.length, 1, 'Expected one approved correction user for this sample company.');
  const identity = {tenantId, userId: String(users[0]._id), sessionId: 'approved-qa-cancel-seed'};
  const master = load('server/master-service');
  const schemas = load('server/master-schema');
  const purchase = load('server/purchase-service');
  const ps = load('server/purchase-schema');
  const sales = load('server/sales-service');
  const lifecycle = load('server/invoice-lifecycle');
  const {assertSalePostingDay} = load('server/sales-posting');
  const date = ps.todayInKolkata();
  const template = await db.collection('invoiceTemplates').findOne({tenantId, name: 'Tally', status: 'Active'});
  assert.ok(template, 'Active sample invoice template is missing.');
  const tag = 'QA CANCEL 20261221';
  const key = step => tag + ':' + step;
  const collection = name => db.collection(name);
  const find = (name, _id) => collection(name).findOne({tenantId, _id});
  const recorded = await collection('seedRuns').findOne({tenantId, _id: key('run'), status: 'Complete'});
  if (recorded) {
    console.log(JSON.stringify(recorded.result, null, 2));
  } else {
    // Validate the posting date without committing a separate closing-gate update.
    await client.withSession(async session => {
      session.startTransaction();
      try { await assertSalePostingDay(db, tenantId, date, session); }
      finally { await session.abortTransaction(); }
    });
    const productName = tag + ' Serial mouse';
    const product = await collection('products').findOne({tenantId, name: productName}) ||
      await master.createProduct(identity, schemas.ProductInputSchema.parse({name: productName, category: 'Mouse', condition: 'New',
        brand: 'Sample', model: 'QA mouse', hsn: '84713010', costPaise: 10000, sellingPricePaise: 47200, taxBasisPoints: 1800,
        isSerialTracked: true, low: 0, warranty: 0}));
    const billNumber = 'QA-CANCEL-20261221';
    const purchaseBill = await collection('purchases').findOne({tenantId, supplierId: supplier._id, supplierInvoiceNumber: billNumber}) ||
      await purchase.createPurchase(db, identity, ps.CreatePurchaseSchema.parse({supplierId: supplier._id,
        orderDate: date, dueDate: date, supplierInvoiceNumber: billNumber, supplierInvoiceDate: date, postImmediately: true,
        inclusive: false, notes: tag, lines: [{productId: product._id, quantityOrdered: 5, unitCostPaise: 10000}]}));
    const serials = Array.from({length: 5}, (_, index) => 'QA-CANCEL-261221-' + (index + 1));
    await purchase.receivePurchaseStock(db, identity, purchaseBill._id, ps.ReceiveStockSchema.parse({receiptDate: date,
      idempotencyKey: key('stock-receipt'), notes: tag,
      lines: [{lineId: purchaseBill.lines[0].lineId, quantityReceived: 5, serials}]}));
    const lot = await collection('stockLots').findOne({tenantId, productId: product._id, purchaseId: purchaseBill._id});
    assert.ok(lot, 'Sample stock lot was not created.');

    const sale = (customerId, serial, notes, amount = 47200) => ({
      customerId, invoiceKind: 'Sale', businessCategory: 'NewGoods', invoiceDate: date, inclusive: true, taxMode: 'Intra-state',
      placeOfSupply: 'Tamil Nadu', templateId: template._id, templateRevision: template.currentRevision, notes,
      lines: [{lineType: 'Product', clientLineKey: serial, description: productName, productId: product._id,
        hsn: '84713010', quantity: 1, unitRatePaise: amount, taxBasisPoints: 1800, taxTreatment: 'Taxable', warrantyMonths: 0,
        stockAllocations: [{lotId: lot._id, quantity: 1, serials: [serial]}]}],
    });
    const fixtures = [];
    for (const [index, [scenario, paidPaise]] of [['Unpaid', 0], ['Part paid', 20000], ['Paid', 47200], ['Completed reuse', 47200]].entries()) {
      const name = tag + ' ' + scenario;
      const customer = await collection('customers').findOne({tenantId, name}) ||
        await master.createCustomer(identity, schemas.CustomerInputSchema.parse({name, phone: '90000012' + (index + 10),
          address: 'Synthetic sample, Salem', details: {state: 'Tamil Nadu', stateCode: '33', postalCode: '636001'}}));
      const draft = await sales.createInvoiceDraft(db, identity, {...sale(customer._id, serials[index], name), idempotencyKey: key('create-' + index)});
      await sales.issueInvoice(db, identity, {draftId: draft._id, expectedVersion: draft.version, idempotencyKey: key('issue-' + index),
        paymentComponents: paidPaise ? [{account: 'Cash', method: 'Cash', amountPaise: paidPaise}] : []});
      const original = await find('invoices', draft._id);
      const fixture = {scenario, invoiceId: original._id, invoiceNumber: original.invoiceNumber || original.archivedInvoiceNumber,
        serial: serials[index], customerId: customer._id, totalPaise: original.totalPaise, paidPaise};
      if (scenario === 'Completed reuse') {
        await lifecycle.cancelIssuedInvoice(db, identity, original._id, {expectedVersion: draft.version + 1,
          reason: tag + ' wrong item billed; synthetic fixture', goodsNotDelivered: true, idempotencyKey: key('cancel-completed')});
        const cancelled = await find('invoices', original._id);
        const existing = cancelled.replacementInvoiceId && await find('invoices', cancelled.replacementInvoiceId);
        const replacement = existing || await lifecycle.createReplacementDraft(db, identity, original._id,
          {expectedVersion: cancelled.version, reuseNumberConfirmed: true, idempotencyKey: key('replacement')});
        const replacementId = replacement.invoiceId || replacement._id;
        if (replacement.status !== 'Issued') {
          const current = await find('invoices', replacementId);
          const saved = await sales.updateInvoiceDraft(db, identity, replacementId, {expectedVersion: current.version,
            draft: {...sale(customer._id, serials[4], name, 59000), idempotencyKey: key('replacement-items')}});
          await sales.issueInvoice(db, identity, {draftId: replacementId, expectedVersion: saved.version,
            applyCustomerAdvancePaise: 47200, idempotencyKey: key('replacement-issue')});
        }
        const issued = await find('invoices', replacementId);
        const archived = await find('invoices', original._id);
        assert.equal(archived.archivedInvoiceNumber, issued.invoiceNumber);
        assert.equal(issued.duePaise, 11800);
        fixture.replacementId = replacementId;
        fixture.replacementSerial = serials[4];
        fixture.replacementDuePaise = issued.duePaise;
      } else {
        assert.equal(original.duePaise, original.totalPaise - paidPaise);
      }
      fixtures.push(fixture);
    }
    const result = {database: dbName, date, tag, purchaseId: purchaseBill._id, purchaseTotalPaise: purchaseBill.totalPaise, fixtures};
    await collection('seedRuns').insertOne({_id: key('run'), tenantId, status: 'Complete', result, createdAt: new Date()});
    console.log(JSON.stringify(result, null, 2));
  }
} finally {
  await client.close();
}
