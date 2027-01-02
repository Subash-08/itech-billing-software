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
const identity = {userId: 'test-operator', tenantId: 'CORRECTION-LOCAL', sessionId: 'test-session'};
const tenantId = identity.tenantId;
const results = [];
async function check(name, task) {await task(); results.push(name); console.log('PASS', name);}
try {
  // This dedicated database contains synthetic test fixtures only.
  for (const collection of await db.listCollections().toArray()) await db.collection(collection.name).deleteMany({tenantId});
  await check('activity pagination is stable, bounded, and tenant scoped', async () => {
    const {listActivity} = load('server/activity.ts');
    const audit = db.collection('auditHistory');
    const timestamp = new Date('2026-12-01T10:00:00Z');
    await audit.createIndex({tenantId: 1, timestamp: -1, _id: -1});
    await audit.insertMany(Array.from({length: 24}, (_, i) => ({
      _id: 'LOCAL-ACT-' + String(i).padStart(2, '0'), tenantId, timestamp,
      action: 'invoice.issue', entityType: 'invoice', entityId: 'LOCAL-INVOICE',
      after: {invoiceNumber: 'LOCAL-0001', privateNote: 'Do not expose'}, detail: 'Private audit detail',
    })));
    const first = await listActivity(db, tenantId, new URLSearchParams());
    assert.equal(first.records.length, 20);
    assert.equal(first.records[0].id, 'LOCAL-ACT-23');
    assert.equal(first.records[0].reference, 'LOCAL-0001');
    assert.equal('after' in first.records[0] || 'detail' in first.records[0], false);
    await audit.insertOne({_id: 'LOCAL-ACT-24', tenantId, timestamp});
    const second = await listActivity(db, tenantId, new URLSearchParams({cursor: first.nextCursor}));
    assert.equal(Array.from(second.records, row => row.id).join(','), 'LOCAL-ACT-03,LOCAL-ACT-02,LOCAL-ACT-01,LOCAL-ACT-00');
    assert.equal(second.nextCursor, null);
    assert.equal((await listActivity(db, 'UNKNOWN-TENANT', new URLSearchParams({cursor: first.nextCursor}))).records.length, 0);
    assert.equal((await listActivity(db, tenantId, new URLSearchParams({limit: '10'}))).records.length, 10);
    await audit.insertMany([
      {_id: 'ACT-BEFORE-DATE', tenantId, timestamp: new Date('2026-11-30T18:29:59.999Z')},
      {_id: 'ACT-DATE-START', tenantId, timestamp: new Date('2026-11-30T18:30:00.000Z')},
      {_id: 'ACT-DATE-END', tenantId, timestamp: new Date('2026-12-01T18:29:59.999Z')},
      {_id: 'ACT-AFTER-DATE', tenantId, timestamp: new Date('2026-12-01T18:30:00.000Z')},
    ]);
    const date = '2026-12-01';
    const day = await listActivity(db, tenantId, new URLSearchParams({date}));
    assert.equal(day.records.length, 20);
    assert.equal(day.records[0].id, 'ACT-DATE-END');
    const dayTail = await listActivity(db, tenantId, new URLSearchParams({date, cursor: day.nextCursor}));
    assert.equal(dayTail.records.length, 7);
    assert.equal(dayTail.records.at(-1).id, 'ACT-DATE-START');
    assert.equal(dayTail.nextCursor, null);
    assert.equal((await listActivity(db, tenantId, new URLSearchParams({date: '2026-12-03'}))).records.length, 0);
    await assert.rejects(listActivity(db, tenantId, new URLSearchParams({date, cursor: first.nextCursor})), error => error.status === 400);
    await assert.rejects(listActivity(db, tenantId, new URLSearchParams({date: '2026-02-30'})), error => error.status === 400);
    await assert.rejects(listActivity(db, tenantId, new URLSearchParams({limit: '1000'})), error => error.status === 400);
    await assert.rejects(listActivity(db, tenantId, new URLSearchParams({cursor: 'broken!'})), error => error.status === 400);
  });
  const correction = load('server/invoice-corrections.ts');
  const lifecycle = load('server/invoice-lifecycle.ts');
  const ledger = load('server/customer-ledger.ts');
  const {todayInKolkata} = load('server/purchase-schema.ts');
  const date = todayInKolkata();
  const yesterday = new Date(new Date(date + 'T00:00:00Z').getTime() - 86400000).toISOString().slice(0, 10);
  await db.collection('authUsers').insertOne({_id: identity.userId, tenantId, verified: true, disabled: false, invoiceCorrectionsAllowed: true});
  await db.collection('customers').insertOne({_id: 'CUSTOMER', tenantId, name: 'Synthetic customer', status: 'Active', financialVersion: 1});
  await db.collection('companySettings').insertOne({_id: 'SETTINGS', tenantId, name: 'Synthetic shop', phone: '9999999999',
    address: 'Test street', state: 'Tamil Nadu', stateCode: '33', postalCode: '636001', phase3Migration: {status: 'Completed', version: 2}});
  await db.collection('openingSetups').insertOne({_id: 'OPENING', tenantId, status: 'Finalized', cutoffDate: '2026-01-01', openingCashPaise: 0, openingBankPaise: 0});
  await db.collection('tenantAccountBalances').insertMany(['Cash', 'Bank'].map(account => ({_id: 'BAL-' + account, tenantId, account, balancePaise: 0, version: 1})));
  await db.collection('invoiceAdjustments').createIndex({tenantId: 1, invoiceId: 1, createdAt: -1});
  await db.collection('idempotencyOperations').createIndex({tenantId: 1, idempotencyKey: 1}, {unique: true});
  const line = {lineId: 'LINE', lineType: 'Product', productId: 'PRODUCT', quantity: 1, totalPaise: 5000000,
    taxableBasePaise: 4237288, taxPaise: 762712, cgstPaise: 381356, sgstPaise: 381356, igstPaise: 0,
    taxTreatment: 'Taxable', taxBasisPoints: 1800, costOfGoodsPaise: 3000000,
    productSnapshot: {name: 'Test computer', isSerialTracked: false}, stockAllocations: [{lotId: 'LOT', quantity: 1, serials: []}]};
  async function invoice(id, extra = {}) {
    await db.collection('invoices').insertOne({_id: id, tenantId, invoiceNumber: id, customerId: 'CUSTOMER', customerSnapshot: {name: 'Synthetic customer'},
      status: 'Issued', version: 1, invoiceDate: yesterday, taxMode: 'Intra-state', totalPaise: 5000000, originalTotalPaise: 5000000,
      taxableBasePaise: 4237288, taxPaise: 762712, cgstPaise: 381356, sgstPaise: 381356, igstPaise: 0,
      duePaise: 5000000, calculatedProfitPaise: 1237288, manualProfitPaise: 1237288, allocatedPaidPaise: 0,
      allocatedReceiptPaise: 0, allocatedCreditPaise: 0, allocatedAdvancePaise: 0, lines: [line], issuedSnapshot: {original: true}, ...extra});
  }
  function input(amount, key, version = 1) {return {action: 'apply', amountAdjustmentPaise: amount,
    taxPolicy: 'Commercial', reason: 'Agreed synthetic price correction', expectedVersion: version, idempotencyKey: key};}
  await check('price reduction stays unpaid with modern or legacy allocation fields', async () => {
    for (const id of ['UNPAID-CORRECTION', 'LEGACY-UNPAID']) {
      await invoice(id);
      if (id === 'LEGACY-UNPAID') await db.collection('invoices').updateOne({_id: id, tenantId}, {$unset: {allocatedPaidPaise: '', allocatedReceiptPaise: '', allocatedAdvancePaise: '', allocatedCreditPaise: ''}});
      await correction.correctInvoice(db, identity, id, input(-10000, 'unpaid-' + id));
      const after = await db.collection('invoices').findOne({_id: id, tenantId});
      assert.equal(after.paymentStatus, 'Unpaid'); assert.equal(after.duePaise, 4990000);
      assert.equal(after.totalPaise, 5000000); assert.deepEqual(after.issuedSnapshot, {original: true});
    }
  });
  await invoice('PARTIAL');
  await check('real receipts 30000 + 18000 then reduction 2000 settles without moving extra money', async () => {
    for (const [amount, key] of [[3000000, 'receipt-30000'], [1800000, 'receipt-18000']]) await ledger.recordCustomerReceipt(db, identity,
      {customerId: 'CUSTOMER', date, components: [{account: 'Cash', method: 'Cash', amountPaise: amount}],
        allocations: [{targetType: 'Invoice', targetId: 'PARTIAL', amountPaise: amount}], idempotencyKey: key});
    const before = await db.collection('invoices').findOne({_id: 'PARTIAL', tenantId});
    assert.equal(before.duePaise, 200000);
    await correction.correctInvoice(db, identity, 'PARTIAL', input(-200000, 'reduce-2000', before.version));
    const after = await db.collection('invoices').findOne({_id: 'PARTIAL', tenantId});
    assert.equal(after.duePaise, 0); assert.equal(after.totalPaise, 5000000);
    assert.equal(after.allocatedReceiptPaise, 4800000); assert.deepEqual(after.issuedSnapshot, {original: true});
    assert.equal(await db.collection('accountMovements').countDocuments({tenantId}), 2);
    assert.equal((await db.collection('tenantAccountBalances').findOne({tenantId, account: 'Cash'})).balancePaise, 4800000);
  });
  await invoice('PAID', {duePaise: 0, allocatedPaidPaise: 5000000, allocatedReceiptPaise: 5000000});
  await check('fully paid reduction creates available credit once and replay is profit-masked', async () => {
    const payload = input(-200000, 'paid-reduce');
    const first = await correction.correctInvoice(db, {...identity, profitUntil: new Date(Date.now() + 60000)}, 'PAID', payload);
    const replay = await correction.correctInvoice(db, identity, 'PAID', payload);
    assert.equal(first.adjustmentId, replay.adjustmentId); assert.equal(replay.preview.profitAdjustmentPaise, null);
    const advances = await db.collection('customerAdvances').find({tenantId, sourceId: first.adjustmentId}).toArray();
    assert.equal(advances.length, 1); assert.equal(advances[0].remainingAmountPaise, 200000);
    assert.equal(await db.collection('accountMovements').countDocuments({tenantId}), 2);
  });
  await invoice('INCREASE', {duePaise: 2000000, allocatedPaidPaise: 3000000, allocatedReceiptPaise: 3000000});
  await check('50000 to 55000 increases due by 5000 without stock or cash movement', async () => {
    await correction.correctInvoice(db, identity, 'INCREASE', input(500000, 'increase-5000'));
    const bill = await db.collection('invoices').findOne({_id: 'INCREASE', tenantId});
    assert.equal(bill.duePaise, 2500000); assert.equal(bill.adjustmentTotalPaise, 500000);
    assert.equal(await db.collection('stockMovements').countDocuments({tenantId}), 0);
  });
  await check('stale version and other tenant cannot mutate invoice', async () => {
    await assert.rejects(correction.correctInvoice(db, identity, 'INCREASE', input(100, 'stale-request')), /changed/);
    await assert.rejects(correction.correctInvoice(db, {...identity, tenantId: 'OTHER'}, 'INCREASE', input(100, 'other-tenant')), /administrator/);
  });
  await invoice('CANCEL');
  await db.collection('stockLots').insertOne({_id: 'LOT', tenantId, productId: 'PRODUCT', quantitySold: 1, quantityRemaining: 0, quantitySellable: 0, version: 1});
  await check('cancellation restores untouched stock once, retains original and creates one replacement draft', async () => {
    const payload = {expectedVersion: 1, reason: 'Wrong bill; goods not delivered', goodsNotDelivered: true, idempotencyKey: 'cancel-safe'};
    await lifecycle.cancelIssuedInvoice(db, identity, 'CANCEL', payload);
    await lifecycle.cancelIssuedInvoice(db, identity, 'CANCEL', payload);
    const lot = await db.collection('stockLots').findOne({_id: 'LOT', tenantId});
    assert.equal(lot.quantitySold, 0); assert.equal(lot.quantitySellable, 1);
    const cancelled = await db.collection('invoices').findOne({_id: 'CANCEL', tenantId});
    assert.equal(cancelled.isCancelled, true); assert.equal(cancelled.status, 'Issued'); assert.equal(cancelled.duePaise, 0);
    const replacement = {expectedVersion: cancelled.version, idempotencyKey: 'replacement-safe'};
    const draft = await lifecycle.createReplacementDraft(db, identity, 'CANCEL', replacement);
    assert.equal((await lifecycle.createReplacementDraft(db, identity, 'CANCEL', replacement)).invoiceId, draft.invoiceId);
    const record = await db.collection('invoices').findOne({_id: draft.invoiceId, tenantId});
    assert.equal(record.status, 'Draft'); assert.equal(record.invoiceNumber == null, true); assert.equal(record.replacesInvoiceId, 'CANCEL');
    assert.equal(record.lines[0].stockAllocations.length, 0);
    await assert.rejects(ledger.recordCustomerReceipt(db, identity, {customerId: 'CUSTOMER', date,
      components: [{account: 'Cash', method: 'Cash', amountPaise: 100}], allocations: [{targetType: 'Invoice', targetId: 'CANCEL', amountPaise: 100}], idempotencyKey: 'cancelled-receipt'}));
    assert.equal(await db.collection('accountMovements').countDocuments({tenantId}), 2);
  });
  await check('paid invoice with a prior correction cannot cancel or change stock', async () => {
    await assert.rejects(lifecycle.cancelIssuedInvoice(db, identity, 'PAID', {expectedVersion: 2, reason: 'Invalid cancellation', goodsNotDelivered: true, idempotencyKey: 'cancel-paid'}), /adjustment|return credit/);
    assert.equal(await db.collection('stockMovements').countDocuments({tenantId}), 1);
  });
  await invoice('RACE');
  await check('concurrent price corrections cannot both apply with the same version', async () => {
    const outcomes = await Promise.allSettled([correction.correctInvoice(db, identity, 'RACE', input(100000, 'race-one')),
      correction.correctInvoice(db, identity, 'RACE', input(200000, 'race-two'))]);
    assert.equal(outcomes.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(await db.collection('invoiceAdjustments').countDocuments({tenantId, invoiceId: 'RACE'}), 1);
  });
  await check('tax adjustment and opposite adjustment restore every odd-paise tax component', async () => {
    const oddLine = {...line, totalPaise: 10001, taxableBasePaise: 8475, taxPaise: 1526, cgstPaise: 763, sgstPaise: 763};
    await invoice('ODD', {totalPaise: 10001, originalTotalPaise: 10001, duePaise: 10001, lines: [oddLine]});
    const first = await correction.correctInvoice(db, identity, 'ODD', {...input(7, 'odd-plus'), taxPolicy: 'Taxable', lineId: 'LINE'});
    assert.equal(first.preview.taxPaise, 1); assert.equal(first.preview.cgstPaise, 1); assert.equal(first.preview.sgstPaise, 0);
    await correction.correctInvoice(db, identity, 'ODD', {...input(-7, 'odd-minus', 2), taxPolicy: 'Taxable', lineId: 'LINE'});
    const record = await db.collection('invoices').findOne({_id: 'ODD', tenantId});
    for (const key of ['adjustmentTotalPaise', 'adjustmentTaxPaise', 'adjustmentCgstPaise', 'adjustmentSgstPaise']) assert.equal(record[key], 0);
  });
  await check('return after reduction clears original due; linked replacement uses restored stock and existing credit', async () => {
    const returns = load('server/sales-returns.ts');
    const sales = load('server/sales-service.ts');
    await db.collection('products').insertOne({_id: 'PRODUCT', tenantId, status: 'Active', name: 'Synthetic laptop', hsn: '84713010', condition: 'New', isSerialTracked: false});
    await db.collection('invoiceTemplates').insertOne({_id: 'TEMPLATE', tenantId, status: 'Active'});
    await db.collection('templateRevisions').insertOne({_id: 'TEMPLATE-1', tenantId, templateId: 'TEMPLATE', revision: 1, snapshot: {columns: [], fields: {}}});
    await db.collection('stockLots').insertOne({_id: 'RETURN-LOT', tenantId, productId: 'PRODUCT', quantityReceived: 1,
      quantitySold: 1, quantityConsumed: 0, quantityRemaining: 0, quantitySellable: 0, quantityDefective: 0, costTotalPaise: 3000000, version: 1});
    await invoice('EXCHANGE', {lines: [{...line, stockAllocations: [{lotId: 'RETURN-LOT', quantity: 1, serials: []}]}],
      invoiceKind: 'Sale', businessCategory: 'NewGoods', inclusive: true, placeOfSupply: 'Tamil Nadu', templateId: 'TEMPLATE', templateRevision: 1});
    await ledger.recordCustomerReceipt(db, identity, {customerId: 'CUSTOMER', date, components: [{account: 'Cash', method: 'Cash', amountPaise: 3000000}],
      allocations: [{targetType: 'Invoice', targetId: 'EXCHANGE', amountPaise: 3000000}], idempotencyKey: 'exchange-receipt'});
    let bill = await db.collection('invoices').findOne({_id: 'EXCHANGE', tenantId});
    await correction.correctInvoice(db, identity, 'EXCHANGE', input(-200000, 'exchange-reduction', bill.version));
    const returned = await returns.createCustomerReturn(db, identity, {invoiceId: 'EXCHANGE', invoiceLineId: 'LINE', quantity: 1,
      date, reason: 'Customer upgrading laptop', stockDisposition: 'RestockSellable', settlement: 'CustomerCredit', idempotencyKey: 'exchange-return'});
    const returnRecord = await db.collection('customerReturns').findOne({tenantId, invoiceId: 'EXCHANGE'});
    assert.equal(returnRecord.refundPaise, 4800000);
    assert.equal((await db.collection('invoices').findOne({_id: 'EXCHANGE', tenantId})).duePaise, 0);
    const credit = await db.collection('customerAdvances').findOne({tenantId, sourceId: returnRecord._id});
    assert.equal(credit.remainingAmountPaise, 3000000);
    assert.equal((await db.collection('stockLots').findOne({_id: 'RETURN-LOT', tenantId})).quantitySellable, 1);
    bill = await db.collection('invoices').findOne({_id: 'EXCHANGE', tenantId});
    const follow = await lifecycle.createFollowUpDraft(db, identity, 'EXCHANGE', {expectedVersion: bill.version, purpose: 'Exchange',
      returnId: returnRecord._id, reason: 'Upgrade to current model', idempotencyKey: 'exchange-followup'});
    await assert.rejects(sales.issueInvoice(db, identity, {draftId: follow.invoiceId, expectedVersion: 1, idempotencyKey: 'exchange-empty'}), /Add|item|empty/i);
    const draftInput = {customerId: 'CUSTOMER', invoiceKind: 'Sale', businessCategory: 'NewGoods', invoiceDate: date,
      inclusive: true, taxMode: 'Intra-state', placeOfSupply: 'Tamil Nadu', templateId: 'TEMPLATE', templateRevision: 1,
      idempotencyKey: 'exchange-update', lines: [{clientLineKey: 'EXCHANGE-NEW-LINE', description: 'Replacement laptop',
        lineType: 'Product', productId: 'PRODUCT', quantity: 1, unitRatePaise: 5500000, hsn: '84713010', taxBasisPoints: 1800,
        stockAllocations: [{lotId: 'RETURN-LOT', quantity: 1, serials: []}]}]};
    const updated = await sales.updateInvoiceDraft(db, identity, follow.invoiceId, {expectedVersion: 1, draft: draftInput});
    await sales.issueInvoice(db, identity, {draftId: follow.invoiceId, expectedVersion: updated.version, idempotencyKey: 'exchange-issue',
      applyCustomerAdvancePaise: 3000000});
    const replacement = await db.collection('invoices').findOne({_id: follow.invoiceId, tenantId});
    assert.equal(replacement.totalPaise, 5500000); assert.equal(replacement.duePaise, 2500000);
    assert.equal(replacement.allocatedReceiptPaise, 0); assert.equal(replacement.allocatedAdvancePaise, 3000000);
    assert.equal(replacement.relatedInvoiceId, 'EXCHANGE');
    const lot = await db.collection('stockLots').findOne({_id: 'RETURN-LOT', tenantId});
    assert.equal(lot.quantitySellable, 0); assert.equal(lot.quantitySold, 1);
    assert.equal(await db.collection('accountMovements').countDocuments({tenantId}), 3);
  });
  await check('ambiguous multi-item adjusted return and excess reduction fail before restoring stock', async () => {
    const returns = load('server/sales-returns.ts');
    await invoice('MIXED', {totalPaise: 10000000, originalTotalPaise: 10000000, duePaise: 10000000,
      lines: [line, {...line, lineId: 'LINE2', clientLineKey: 'LINE2'}]});
    await correction.correctInvoice(db, identity, 'MIXED', input(-200000, 'mixed-reduce'));
    const count = await db.collection('stockMovements').countDocuments({tenantId});
    await assert.rejects(returns.createCustomerReturn(db, identity, {invoiceId: 'MIXED', invoiceLineId: 'LINE', quantity: 1, date,
      reason: 'Ambiguous return', stockDisposition: 'RestockSellable', settlement: 'CustomerCredit', idempotencyKey: 'mixed-return'}), /several items|reconcile/i);
    assert.equal(await db.collection('stockMovements').countDocuments({tenantId}), count);
    await assert.rejects(correction.correctInvoice(db, identity, 'MIXED', input(-10000000, 'mixed-excess', 2)), /exceeds/);
  });
  await check('Cashbook and customer statement include dated adjustments without an invented payment', async () => {
    const money = load('server/money-service.ts');
    const register = await money.getAccountRegister(db, identity, {date});
    const events = await db.collection('invoiceAdjustments').find({tenantId, date}).toArray();
    const signedTotal = events.reduce((sum, event) => sum + event.totalPaise, 0);
    const datedReturns = await db.collection('customerReturns').find({tenantId, date}).toArray();
    const returnTotal = datedReturns.reduce((sum, entry) => sum + entry.refundPaise, 0);
    const todayInvoices = await db.collection('invoices').find({tenantId, invoiceDate: date, status: 'Issued'}).toArray();
    assert.equal(register.daySummary.sales.totalPaise, signedTotal - returnTotal + todayInvoices.reduce((sum, item) => sum + item.totalPaise, 0));
    assert.equal(register.daySummary.invoiceAdjustments.length, events.length + datedReturns.length);
    const statement = await ledger.getCustomerStatement(db, identity, 'CUSTOMER', {fromDate: date, toDate: date, limit: 100});
    const adjustmentEntries = statement.entries.filter(entry => entry.type === 'Adjustment');
    assert.equal(adjustmentEntries.length, events.length);
    assert.equal(adjustmentEntries.reduce((sum, entry) => sum + entry.debitPaise - entry.creditPaise, 0), signedTotal);
    assert.equal(await db.collection('accountMovements').countDocuments({tenantId}), 3);
  });
  await check('serial cancellation restores only the exact unit and refuses another invoice ownership', async () => {
    const serialLine = {...line, productSnapshot: {...line.productSnapshot, isSerialTracked: true},
      stockAllocations: [{lotId: 'SERIAL-LOT', quantity: 1, serials: ['SN-CAN-1']}]};
    await invoice('SERIAL-CANCEL', {lines: [serialLine]});
    await db.collection('stockLots').insertOne({_id: 'SERIAL-LOT', tenantId, productId: 'PRODUCT', quantitySold: 1,
      quantityRemaining: 0, quantitySellable: 0, version: 1});
    await db.collection('serialUnits').insertOne({_id: 'SERIAL-UNIT', tenantId, productId: 'PRODUCT', lotId: 'SERIAL-LOT',
      serialOriginal: 'SN-CAN-1', serialNormalized: 'sncan1', status: 'Sold', version: 1, invoiceId: 'SERIAL-CANCEL', soldInvoiceId: 'SERIAL-CANCEL', invoiceLineId: 'LINE'});
    await lifecycle.cancelIssuedInvoice(db, identity, 'SERIAL-CANCEL', {expectedVersion: 1, reason: 'Wrong undelivered serial bill', goodsNotDelivered: true, idempotencyKey: 'cancel-serial'});
    const unit = await db.collection('serialUnits').findOne({_id: 'SERIAL-UNIT', tenantId});
    assert.equal(unit.status, 'InStock'); assert.equal(unit.invoiceId, null); assert.equal(unit.lastInvoiceId, 'SERIAL-CANCEL');
    await invoice('WRONG-OWNER', {lines: [serialLine]});
    await db.collection('serialUnits').updateOne({_id: unit._id, tenantId}, {$set: {status: 'Sold', invoiceId: 'ANOTHER-INVOICE', soldInvoiceId: 'ANOTHER-INVOICE'}});
    await db.collection('stockLots').updateOne({_id: 'SERIAL-LOT', tenantId}, {$set: {quantitySold: 1, quantityRemaining: 0, quantitySellable: 0}});
    await assert.rejects(lifecycle.cancelIssuedInvoice(db, identity, 'WRONG-OWNER', {expectedVersion: 1,
      reason: 'Must reject wrong owner', goodsNotDelivered: true, idempotencyKey: 'cancel-wrong-owner'}), /not sold|invoice/i);
    assert.equal((await db.collection('serialUnits').findOne({_id: unit._id, tenantId})).invoiceId, 'ANOTHER-INVOICE');
    assert.equal((await db.collection('stockLots').findOne({_id: 'SERIAL-LOT', tenantId})).quantitySellable, 0);
  });
  await check('missing legacy lot counters fail without silently creating balances', async () => {
    await invoice('LEGACY-CANCEL', {lines: [{...line, stockAllocations: [{lotId: 'LEGACY-LOT', quantity: 1, serials: []}]}]});
    await db.collection('stockLots').insertOne({_id: 'LEGACY-LOT', tenantId, productId: 'PRODUCT', quantitySold: 1, version: 1});
    await assert.rejects(lifecycle.cancelIssuedInvoice(db, identity, 'LEGACY-CANCEL', {expectedVersion: 1,
      reason: 'Missing legacy counters', goodsNotDelivered: true, idempotencyKey: 'cancel-legacy'}), /balances.*missing|reconcile/i);
    assert.equal((await db.collection('stockLots').findOne({_id: 'LEGACY-LOT', tenantId})).quantitySellable, undefined);
    assert.equal((await db.collection('invoices').findOne({_id: 'LEGACY-CANCEL', tenantId})).isCancelled, undefined);
  });
  await check('GST reclassification preserves original, due, payments, stock and old closings, and replays once', async () => {
    const taxReclassification = load('server/invoice-tax-reclassification.ts');
    const print = load('lib/customer-invoice-print.ts');
    const mouseLine = {...line, totalPaise: 82600, taxableBasePaise: 70000, taxPaise: 12600, cgstPaise: 6300, sgstPaise: 6300};
    await invoice('CLEAN-PRINT', {totalPaise: 82600, originalTotalPaise: 82600, duePaise: 82600,
      taxableBasePaise: 70000, taxPaise: 12600, cgstPaise: 6300, sgstPaise: 6300, lines: [mouseLine],
      issuedSnapshot: {invoiceNumber: 'CLEAN-PRINT', lines: [mouseLine], totalPaise: 82600, roundOffPaise: 0, taxMode: 'Intra-state'}});
    const source = await correction.correctInvoice(db, identity, 'CLEAN-PRINT', input(-10000, 'clean-concession'));
    const before = await db.collection('invoices').findOne({_id: 'CLEAN-PRINT', tenantId});
    const moneyBefore = await db.collection('accountMovements').countDocuments({tenantId});
    const stockBefore = await db.collection('stockMovements').countDocuments({tenantId});
    const closedBefore = JSON.stringify(await db.collection('dailyClosings').find({tenantId}).toArray());
    const payload = {sourceAdjustmentId: source.adjustmentId, lineId: 'LINE', expectedVersion: before.version,
      reason: 'Recalculate GST within agreed 726 customer price', idempotencyKey: 'clean-gst-reclassification'};
    const result = await taxReclassification.reclassifyInvoiceAdjustmentTax(db, identity, 'CLEAN-PRINT', payload);
    const repeat = await taxReclassification.reclassifyInvoiceAdjustmentTax(db, identity, 'CLEAN-PRINT', payload);
    assert.equal(result.adjustmentId, repeat.adjustmentId);
    const after = await db.collection('invoices').findOne({_id: 'CLEAN-PRINT', tenantId});
    assert.deepEqual(after.issuedSnapshot, before.issuedSnapshot); assert.equal(after.totalPaise, 82600); assert.equal(after.duePaise, 72600);
    for (const key of ['allocatedPaidPaise','allocatedReceiptPaise','allocatedCreditPaise','allocatedAdvancePaise']) assert.equal(after[key], before[key]);
    assert.equal(await db.collection('accountMovements').countDocuments({tenantId}), moneyBefore);
    assert.equal(await db.collection('stockMovements').countDocuments({tenantId}), stockBefore);
    assert.equal(JSON.stringify(await db.collection('dailyClosings').find({tenantId}).toArray()), closedBefore);
    const records = await db.collection('invoiceAdjustments').find({tenantId, invoiceId: 'CLEAN-PRINT'}).toArray();
    assert.equal(records.length, 2); const projection = print.customerInvoicePrintProjection(after, records);
    assert.equal(projection.totalPaise, 72600); assert.equal(projection.taxableBasePaise, 61525); assert.equal(projection.taxPaise, 11075);
    assert.equal(projection.cgstPaise, 5538); assert.equal(projection.sgstPaise, 5537);
    assert.equal(after.adjustmentTaxablePaise, -8475); assert.equal(after.adjustmentTaxPaise, -1525);
    const posted = records.find(row => row.kind === 'TaxReclassification');
    assert.equal(posted.date, date); assert.equal(posted.totalPaise, 0); assert.equal(posted.taxableBasePaise, 1525);
    await assert.rejects(taxReclassification.reclassifyInvoiceAdjustmentTax(db, identity, 'CLEAN-PRINT', {...payload, expectedVersion: after.version, idempotencyKey: 'clean-no-double-conversion'}), /already recalculated/);
    await correction.correctInvoice(db, identity, 'CLEAN-PRINT', {...input(118, 'clean-next-taxable', after.version), taxPolicy: 'Taxable', lineId: 'LINE'});
    const next = await db.collection('invoices').findOne({_id: 'CLEAN-PRINT', tenantId});
    const nextRows = await db.collection('invoiceAdjustments').find({tenantId, invoiceId: 'CLEAN-PRINT'}).toArray();
    const nextPrint = print.customerInvoicePrintProjection(next, nextRows);
    assert.equal(nextPrint.totalPaise, 72718); assert.equal(nextPrint.taxableBasePaise, 61625); assert.equal(nextPrint.taxPaise, 11093);
  });
  const inlineReturns = load('server/sales-returns.ts');
  const inlineLine = {...line, totalPaise: 82600, taxableBasePaise: 70000, taxPaise: 12600, cgstPaise: 6300, sgstPaise: 6300,
    costOfGoodsPaise: 50000, stockAllocations: [{lotId: 'INLINE-LOT', quantity: 1, serials: []}]};
  await check('corrected return preview uses 926 after -100 and +200, is read-only and applies due-first', async () => {
    await invoice('INLINE-RETURN', {totalPaise: 82600, originalTotalPaise: 82600, duePaise: 82600, taxableBasePaise: 70000,
      taxPaise: 12600, cgstPaise: 6300, sgstPaise: 6300, lines: [inlineLine]});
    await db.collection('stockLots').insertOne({_id: 'INLINE-LOT', tenantId, productId: 'PRODUCT', quantityReceived: 1,
      quantitySold: 1, quantityRemaining: 0, quantitySellable: 0, quantityDefective: 0, quantityReserved: 0,
      quantityConsumed: 0, quantityReturned: 0, quantityRemoved: 0, unitCostPaise: 50000, version: 1});
    await correction.correctInvoice(db, identity, 'INLINE-RETURN', {...input(-10000, 'inline-minus-100'), taxPolicy: 'Taxable', lineId: 'LINE'});
    await correction.correctInvoice(db, identity, 'INLINE-RETURN', {...input(20000, 'inline-plus-200', 2), taxPolicy: 'Taxable', lineId: 'LINE'});
    const before = await db.collection('invoices').findOne({_id: 'INLINE-RETURN', tenantId});
    const moves = await db.collection('accountMovements').countDocuments({tenantId});
    const quote = await inlineReturns.previewCustomerReturn(db, identity, {invoiceId: 'INLINE-RETURN', invoiceLineId: 'LINE', quantity: 1});
    assert.equal(quote.refundPaise, 92600); assert.equal(quote.creditToDuePaise, 92600); assert.equal(quote.remainingDuePaise, 0); assert.equal(quote.eligibleSurplusPaise, 0);
    assert.equal(quote.taxableBasePaise, 78475); assert.equal(quote.taxPaise, 14125);
    assert.equal(quote.returnedCostPaise, undefined); assert.equal(quote.profitAdjustmentPaise, undefined);
    assert.deepEqual(await db.collection('invoices').findOne({_id: 'INLINE-RETURN', tenantId}), before);
    assert.equal(await db.collection('accountMovements').countDocuments({tenantId}), moves);
    for (const [id, due, surplus] of [['QUOTE-PAID', 0, 92600], ['QUOTE-PARTIAL', 62600, 30000]]) {
      await invoice(id, {...before, _id: id, invoiceNumber: id, duePaise: due, allocatedPaidPaise: 92600 - due, allocatedReceiptPaise: 92600 - due});
      const history = await db.collection('invoiceAdjustments').find({tenantId, invoiceId: 'INLINE-RETURN'}).toArray();
      await db.collection('invoiceAdjustments').insertMany(history.map(row => ({...row, _id: id + '-' + row._id, invoiceId: id, invoiceNumber: id})));
      const q = await inlineReturns.previewCustomerReturn(db, identity, {invoiceId: id, invoiceLineId: 'LINE', quantity: 1});
      assert.equal(q.creditToDuePaise, due); assert.equal(q.eligibleSurplusPaise, surplus);
    }
    await assert.rejects(inlineReturns.previewCustomerReturn(db, {...identity, tenantId: 'ANOTHER-TENANT'}, {invoiceId: 'INLINE-RETURN', invoiceLineId: 'LINE', quantity: 1}), /not found/);
    await assert.rejects(inlineReturns.previewCustomerReturn(db, identity, {invoiceId: 'INLINE-RETURN', invoiceLineId: 'LINE', quantity: 2}), /exceeds/);
  });
  await check('stale return preview fails, refreshed 926 return restores once and exchange draft resumes', async () => {
    const stale = await inlineReturns.previewCustomerReturn(db, identity, {invoiceId: 'INLINE-RETURN', invoiceLineId: 'LINE', quantity: 1});
    await correction.correctInvoice(db, identity, 'INLINE-RETURN', {...input(118, 'inline-stale-increase', stale.invoiceVersion), taxPolicy: 'Taxable', lineId: 'LINE'});
    const payload = {invoiceId: 'INLINE-RETURN', invoiceLineId: 'LINE', quantity: 1, serials: [], date, reason: 'Inline return sample',
      stockDisposition: 'RestockSellable', settlement: 'CustomerCredit', refundComponents: [], idempotencyKey: 'inline-record-return', expectedInvoiceVersion: stale.invoiceVersion};
    await assert.rejects(inlineReturns.createCustomerReturn(db, identity, payload), /Invoice changed/);
    assert.equal((await db.collection('stockLots').findOne({_id: 'INLINE-LOT', tenantId})).quantitySellable, 0);
    let current = await db.collection('invoices').findOne({_id: 'INLINE-RETURN', tenantId});
    await correction.correctInvoice(db, identity, 'INLINE-RETURN', {...input(-118, 'inline-stale-restore', current.version), taxPolicy: 'Taxable', lineId: 'LINE'});
    const fresh = await inlineReturns.previewCustomerReturn(db, identity, {invoiceId: 'INLINE-RETURN', invoiceLineId: 'LINE', quantity: 1});
    const oldClosings = JSON.stringify(await db.collection('dailyClosings').find({tenantId}).toArray());
    const moves = await db.collection('accountMovements').countDocuments({tenantId});
    const request = {...payload, expectedInvoiceVersion: fresh.invoiceVersion};
    const returned = await inlineReturns.createCustomerReturn(db, identity, request);
    const replay = await inlineReturns.createCustomerReturn(db, identity, request); assert.equal(replay._id, returned._id);
    assert.equal(returned.refundPaise, 92600); assert.equal(returned.creditToInvoicePaise ?? returned.creditToInvoice, 92600);
    current = await db.collection('invoices').findOne({_id: 'INLINE-RETURN', tenantId});
    assert.equal(current.duePaise, 0); assert.equal(current.allocatedReceiptPaise, 0);
    assert.equal((await db.collection('stockLots').findOne({_id: 'INLINE-LOT', tenantId})).quantitySellable, 1);
    assert.equal(await db.collection('accountMovements').countDocuments({tenantId}), moves);
    assert.equal(JSON.stringify(await db.collection('dailyClosings').find({tenantId}).toArray()), oldClosings);
    const draftInput = {expectedVersion: current.version, purpose: 'Exchange', returnId: returned._id, reason: 'Inline exchange sample', idempotencyKey: 'inline-exchange-draft'};
    const draft = await lifecycle.createFollowUpDraft(db, identity, 'INLINE-RETURN', draftInput);
    current = await db.collection('invoices').findOne({_id: 'INLINE-RETURN', tenantId});
    const resumed = await lifecycle.createFollowUpDraft(db, identity, 'INLINE-RETURN', {...draftInput, expectedVersion: current.version, idempotencyKey: 'inline-exchange-resume'});
    assert.equal(resumed.invoiceId, draft.invoiceId);
    const exchangeSales = load('server/sales-service.ts');
    await exchangeSales.cancelInvoiceDraft(db, identity, draft.invoiceId, {
      expectedVersion: 1, reason: 'Discard test exchange draft', idempotencyKey: 'discard-inline-exchange'});
    const restarted = await lifecycle.createFollowUpDraft(db, identity, 'INLINE-RETURN', {
      ...draftInput, expectedVersion: current.version, idempotencyKey: 'restart-inline-exchange'});
    assert.notEqual(restarted.invoiceId, draft.invoiceId);
    assert.equal((await db.collection('customerReturns').findOne({_id: returned._id, tenantId})).followUpInvoiceId, restarted.invoiceId);
    assert.equal((await db.collection('stockLots').findOne({_id: 'INLINE-LOT', tenantId})).quantitySellable, 1);
    await assert.rejects(inlineReturns.previewCustomerReturn(db, identity, {invoiceId: 'INLINE-RETURN', invoiceLineId: 'LINE', quantity: 1}), /exceeds/);
  });
  await check('partial return quote conserves odd paise and excludes already returned serials', async () => {
    const tiny = {...inlineLine, quantity: 3, costOfGoodsPaise: 60, totalPaise: 100, taxableBasePaise: 85, taxPaise: 15, cgstPaise: 8, sgstPaise: 7};
    await invoice('QUOTE-PAISE', {totalPaise: 100, originalTotalPaise: 100, duePaise: 100, lines: [tiny]});
    let q = await inlineReturns.previewCustomerReturn(db, identity, {invoiceId: 'QUOTE-PAISE', invoiceLineId: 'LINE', quantity: 1}); assert.equal(q.refundPaise, 32);
    await db.collection('customerReturns').insertOne({_id: 'QUOTE-PRIOR', tenantId, invoiceId: 'QUOTE-PAISE', invoiceLineId: 'LINE', quantity: 1,
      taxableBasePaise: 28, cgstPaise: 2, sgstPaise: 2, refundPaise: 32, returnedCostPaise: 20});
    q = await inlineReturns.previewCustomerReturn(db, identity, {invoiceId: 'QUOTE-PAISE', invoiceLineId: 'LINE', quantity: 1}); assert.equal(q.refundPaise, 33);
    q = await inlineReturns.previewCustomerReturn(db, identity, {invoiceId: 'QUOTE-PAISE', invoiceLineId: 'LINE', quantity: 2}); assert.equal(q.refundPaise, 68);
    const serialLine = {...inlineLine, quantity: 2, stockAllocations: [{lotId:'INLINE-LOT', quantity:2, serials:['SERIAL-A','SERIAL-B']}]};
    await invoice('QUOTE-SERIAL', {totalPaise: 82600, originalTotalPaise: 82600, duePaise: 41300, lines: [serialLine]});
    await db.collection('customerReturns').insertOne({_id: 'QUOTE-SERIAL-PRIOR', tenantId, invoiceId: 'QUOTE-SERIAL', invoiceLineId: 'LINE', quantity:1,
      serials:['SERIAL-A'], returnedCostPaise:25000, taxableBasePaise:35000,cgstPaise:3150,sgstPaise:3150,refundPaise:41300});
    q = await inlineReturns.previewCustomerReturn(db, identity, {invoiceId: 'QUOTE-SERIAL', invoiceLineId:'LINE',quantity:1});
    assert.equal(q.serials.join(','),'SERIAL-B'); assert.equal(q.refundPaise,41300);
  });
  await check('issued exchange resumes as issued, returned original cannot cancel, and neither stock nor numbers change', async () => {
    const next = await db.collection('invoices').findOne({tenantId, status:'Issued', correctionPurpose:'Exchange'});
    assert.ok(next); assert.ok(next.invoiceNumber.length <= 16); assert.match(next.invoiceNumber, /^INV-\d{2}-\d{2}-\d{4,6}$/); const original = await db.collection('invoices').findOne({_id:next.relatedInvoiceId,tenantId});
    const returned = await db.collection('customerReturns').findOne({_id:next.relatedReturnId,tenantId});
    const invoiceCount = await db.collection('invoices').countDocuments({tenantId});
    const stocks = JSON.stringify(await db.collection('stockLots').find({tenantId}).sort({_id:1}).toArray());
    const sequences = JSON.stringify(await db.collection('tenantCounters').find({tenantId}).sort({_id:1}).toArray());
    const resumed = await lifecycle.createFollowUpDraft(db, identity, original._id, {expectedVersion:original.version,purpose:'Exchange',returnId:returned._id,reason:'View already issued exchange',idempotencyKey:'view-issued-exchange'});
    assert.equal(resumed.invoiceId,next._id); assert.equal(resumed.status,'Issued'); assert.equal(resumed.invoiceNumber,next.invoiceNumber);
    const info = await correction.getInvoiceCorrections(db,identity,original._id);
    assert.equal(info.canCancel,false); assert.match(info.cancelBlockedReason,/already.*return/i);
    const nextInfo = await correction.getInvoiceCorrections(db,identity,next._id);
    assert.equal(nextInfo.originalInvoice._id,original._id);
    await assert.rejects(lifecycle.cancelIssuedInvoice(db, identity, original._id, {expectedVersion:original.version,reason:'Should reject second reversal',goodsNotDelivered:true,idempotencyKey:'cancel-returned-original'}),/already.*return/i);
    assert.equal(await db.collection('invoices').countDocuments({tenantId}),invoiceCount);
    assert.equal(JSON.stringify(await db.collection('stockLots').find({tenantId}).sort({_id:1}).toArray()),stocks);
    assert.equal(JSON.stringify(await db.collection('tenantCounters').find({tenantId}).sort({_id:1}).toArray()),sequences);
    assert.equal((await db.collection('invoices').findOne({_id:original._id,tenantId})).invoiceNumber,original.invoiceNumber);
  });
  await check('exhausted invoice series rolls back sequence and stock changes together', async () => {
    const purchase = load('server/purchase-service.ts'), year = '2099-2100';
    const counterId = `CNT-${tenantId}-Invoice-${year}`;
    await db.collection('tenantCounters').insertOne({_id:counterId,tenantId,sequenceType:'Invoice',year,currentValue:999999});
    const before = await db.collection('stockLots').findOne({_id:'INLINE-LOT',tenantId});
    await assert.rejects(purchase.executeIdempotentTransaction(db,identity,'exhausted-series-check','InvoiceIssue','NUMBER-LIMIT',{},async session=>{
      await db.collection('stockLots').updateOne({_id:'INLINE-LOT',tenantId},{$inc:{quantitySellable:-1,quantitySold:1}},{session});
      return purchase.nextTenantSequence(db,tenantId,'Invoice',year,'INV',session);
    }),error => error.status === 409 && /numbering/.test(error.message));
    assert.equal((await db.collection('tenantCounters').findOne({_id:counterId,tenantId})).currentValue,999999);
    assert.deepEqual(await db.collection('stockLots').findOne({_id:'INLINE-LOT',tenantId}),before);
  });
  for (const [tag, amount] of [['FULL', 5000000], ['PARTLY', 3000000], ['MIXED', 3000000], ['BROKEN', 3000000]]) {
    await check(`paid cancellation ${tag.toLowerCase()} handles stock, dated reversal and customer funds atomically`, async () => {
      const id = 'CANCEL-' + tag;
      const lotId = 'LOT-' + id;
      await db.collection('stockLots').insertOne({_id: lotId, tenantId, productId: 'PRODUCT',
        quantitySold: 1, quantityRemaining: 0, quantitySellable: 0, version: 1});
      await invoice(id, {lines: [{...line, stockAllocations: [{lotId, quantity: 1, serials: []}]}]});
      await ledger.recordCustomerReceipt(db, identity, {customerId: 'CUSTOMER', date,
        components: tag === 'PARTLY'
          ? [{account: 'Cash', method: 'Cash', amountPaise: 1000000}, {account: 'Bank', method: 'UPI', amountPaise: amount - 1000000}]
          : [{account: 'Cash', method: 'Cash', amountPaise: amount}],
        allocations: [{targetType: 'Invoice', targetId: id, amountPaise: amount}], idempotencyKey: 'receipt-' + id});
      const usedAdvance = tag === 'MIXED' ? 1000000 : 0;
      if (usedAdvance) {
        await ledger.recordCustomerReceipt(db, identity, {customerId: 'CUSTOMER', date,
          components: [{account: 'Cash', method: 'Cash', amountPaise: usedAdvance}],
          allocations: [], recordExcessAsCustomerAdvance: true, idempotencyKey: 'advance-' + id});
        const advance = await db.collection('customerAdvances').findOne({tenantId, originalAmountPaise: usedAdvance,
          status: 'Available', remainingAmountPaise: usedAdvance}, {sort: {createdAt: -1}});
        assert.ok(advance);
        await ledger.allocateCustomerAdvance(db, identity, {advanceId: advance._id, expectedVersion: advance.version,
          allocations: [{targetType: 'Invoice', targetId: id, amountPaise: usedAdvance}],
          effectiveDate: date, idempotencyKey: 'apply-' + id});
      }
      const bill = await db.collection('invoices').findOne({_id: id, tenantId});
      const allocation = await db.collection('customerAllocations').findOne({tenantId, targetId: id, isReversal: false, sourceType: 'Receipt'});
      const before = await db.collection('accountMovements').countDocuments({tenantId});
      const fundsBefore = JSON.stringify(await db.collection('tenantAccountBalances').find({tenantId}).sort({_id: 1}).toArray());
      const oldClosingId = 'CLOSED-' + id;
      await db.collection('dailyClosings').insertOne({_id: oldClosingId, tenantId, date: yesterday, status: 'Closed', testMarker: id, snapshot: {cashClosingPaise: 0, bankClosingPaise: 0}});
      const oldClosing = await db.collection('dailyClosings').findOne({_id: oldClosingId, tenantId});
      const review = await correction.getInvoiceCorrections(db, identity, id);
      assert.equal(review.canCancel, true);
      assert.equal(review.releasableBalancePaise, amount + usedAdvance);
      const payload = {expectedVersion: bill.version, goodsNotDelivered: true,
        reason: 'Mistaken bill; goods not delivered', idempotencyKey: 'confirm-' + id};
      if (tag === 'BROKEN') {
        await db.collection('customerReceipts').updateOne({_id: allocation.sourceId, tenantId}, {$set: {isReversed: true}});
        await assert.rejects(lifecycle.cancelIssuedInvoice(db, identity, id, payload), /source receipt/i);
        assert.deepEqual(await db.collection('invoices').findOne({_id: id, tenantId}), bill);
        assert.equal((await db.collection('stockLots').findOne({_id: lotId, tenantId})).quantitySellable, 0);
        assert.equal(await db.collection('invoiceAdjustments').countDocuments({tenantId, invoiceId: id}), 0);
        return;
      }
      const result = await lifecycle.cancelIssuedInvoice(db, identity, id, payload);
      assert.equal(result.releasedBalancePaise, amount + usedAdvance);
      assert.equal((await lifecycle.cancelIssuedInvoice(db, identity, id, payload)).adjustmentNumber, result.adjustmentNumber);
      const cancelled = await db.collection('invoices').findOne({_id: id, tenantId});
      assert.equal(cancelled.invoiceNumber, bill.invoiceNumber);
      assert.equal(cancelled.invoiceDate, yesterday);
      assert.equal(cancelled.isCancelled, true);
      assert.equal(cancelled.duePaise, 0);
      assert.equal(cancelled.allocatedPaidPaise, 0);
      const reversal = await db.collection('invoiceAdjustments').findOne({tenantId, invoiceId: id});
      assert.equal(reversal.date, date);
      assert.equal(reversal.totalPaise, -bill.totalPaise);
      assert.deepEqual(await db.collection('dailyClosings').findOne({_id: oldClosingId, tenantId}), oldClosing);
      assert.equal(JSON.stringify(await db.collection('tenantAccountBalances').find({tenantId}).sort({_id: 1}).toArray()), fundsBefore);
      const {getDatedInvoiceEvents} = load('server/invoice-dated-events.ts');
      const todayEvents = await getDatedInvoiceEvents(db, tenantId, date, date);
      assert.equal(todayEvents.filter(event => event.invoiceId === id).reduce((sum, event) => sum + event.totalPaise, 0), -bill.totalPaise);
      assert.equal((await getDatedInvoiceEvents(db, tenantId, yesterday, yesterday)).filter(event => event.invoiceId === id).length, 0);
      const advances = await db.collection('customerAdvances').find({tenantId, sourceReceiptId: allocation.sourceId}).toArray();
      assert.equal(advances.length, 1);
      assert.equal(advances[0].remainingAmountPaise, amount);
      if (usedAdvance) {
        const applied = await db.collection('customerAllocations').findOne({tenantId, targetId: id, sourceType: 'Advance', amountPaise: usedAdvance});
        const restored = await db.collection('customerAdvances').findOne({_id: applied.sourceId, tenantId});
        assert.equal(restored.remainingAmountPaise, usedAdvance);
      }
      assert.equal((await db.collection('stockLots').findOne({_id: lotId, tenantId})).quantitySellable, 1);
      assert.equal(await db.collection('accountMovements').countDocuments({tenantId}), before);
      if (tag === 'FULL') {
        const refund = {advanceId: advances[0]._id, expectedVersion: advances[0].version, account: 'Cash',
          amountPaise: amount, refundDate: date, reason: 'Customer refunded after cancellation', idempotencyKey: 'cancel-refund'};
        await ledger.refundCustomerAdvance(db, identity, refund);
        await ledger.refundCustomerAdvance(db, identity, refund);
        assert.equal((await db.collection('customerAdvances').findOne({_id: advances[0]._id, tenantId})).remainingAmountPaise, 0);
        assert.equal(await db.collection('accountMovements').countDocuments({tenantId}), before + 1);
        await assert.rejects(ledger.reverseCustomerReceipt(db, identity, {receiptId: allocation.sourceId,
          reason: 'Must not refund the original receipt a second time', idempotencyKey: 'double-cancel-refund'}), /already.*consumed/i);
        assert.equal(await db.collection('accountMovements').countDocuments({tenantId}), before + 1);
      }
      if (tag === 'PARTLY') {
        await invoice('REUSE-CANCELLED-PAYMENT');
        await ledger.allocateCustomerAdvance(db, identity, {advanceId: advances[0]._id, expectedVersion: advances[0].version,
          allocations: [{targetType: 'Invoice', targetId: 'REUSE-CANCELLED-PAYMENT', amountPaise: amount}],
          effectiveDate: date, idempotencyKey: 'use-cancelled-payment'});
        assert.equal((await db.collection('invoices').findOne({_id: 'REUSE-CANCELLED-PAYMENT', tenantId})).duePaise, 5000000 - amount);
        assert.equal(await db.collection('accountMovements').countDocuments({tenantId}), before);
      }
    });
  }
  await check('cancellation permission and tenant checks leave invoice and stock untouched', async () => {
    await invoice('PERMISSION-CANCEL');
    const before = await db.collection('invoices').findOne({_id: 'PERMISSION-CANCEL', tenantId});
    const payload = {expectedVersion: before.version, goodsNotDelivered: true, reason: 'Permission test', idempotencyKey: 'permission-cancel'};
    for (const denied of [{...identity, userId: 'NO-PERMISSION'}, {...identity, tenantId: 'ANOTHER-COMPANY'}]) {
      await assert.rejects(lifecycle.cancelIssuedInvoice(db, denied, before._id, payload), error => error.status === 403);
    }
    assert.deepEqual(await db.collection('invoices').findOne({_id: before._id, tenantId}), before);
  });
  await check('two simultaneous paid cancellations release money and restore stock only once', async () => {
    await db.collection('stockLots').insertOne({_id: 'RACE-CANCEL-LOT', tenantId, productId: 'PRODUCT', quantityReceived: 1,
      quantitySold: 1, quantityConsumed: 0, quantityRemaining: 0, quantitySellable: 0, quantityDefective: 0, costTotalPaise: 3000000, version: 1});
    await invoice('RACE-CANCEL-PAID', {invoiceNumber: 'QA-CANCEL-OLD',
      lines: [{...line, stockAllocations: [{lotId: 'RACE-CANCEL-LOT', quantity: 1, serials: []}]}],
      invoiceKind: 'Sale', businessCategory: 'NewGoods', inclusive: true, placeOfSupply: 'Tamil Nadu', templateId: 'TEMPLATE', templateRevision: 1});
    await ledger.recordCustomerReceipt(db, identity, {customerId: 'CUSTOMER', date,
      components: [{account: 'Cash', method: 'Cash', amountPaise: 3000000}],
      allocations: [{targetType: 'Invoice', targetId: 'RACE-CANCEL-PAID', amountPaise: 3000000}], idempotencyKey: 'race-cancel-receipt'});
    const bill = await db.collection('invoices').findOne({_id: 'RACE-CANCEL-PAID', tenantId});
    const payload = {expectedVersion: bill.version, goodsNotDelivered: true, reason: 'Concurrent cancellation test'};
    const outcomes = await Promise.allSettled(['race-cancel-one', 'race-cancel-two'].map(idempotencyKey =>
      lifecycle.cancelIssuedInvoice(db, identity, bill._id, {...payload, idempotencyKey})));
    assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(await db.collection('invoiceAdjustments').countDocuments({tenantId, invoiceId: bill._id, kind: 'Cancellation'}), 1);
    assert.equal(await db.collection('stockMovements').countDocuments({tenantId, invoiceId: bill._id, type: 'InvoiceCancellation'}), 1);
    assert.equal((await db.collection('stockLots').findOne({_id: 'RACE-CANCEL-LOT', tenantId})).quantitySellable, 1);
    const allocation = await db.collection('customerAllocations').findOne({tenantId, targetId: bill._id, sourceType: 'Receipt', amountPaise: 3000000});
    assert.equal(await db.collection('customerAdvances').countDocuments({tenantId, sourceReceiptId: allocation.sourceId}), 1);
  });
  await check('replacement issues with the next number, uses restored stock and customer money, and resumes once', async () => {
    const sales = load('server/sales-service.ts');
    const source = await db.collection('invoices').findOne({_id: 'RACE-CANCEL-PAID', tenantId});
    const month = Number(date.slice(5, 7));
    const startYear = Number(date.slice(0, 4)) - (month < 4 ? 1 : 0);
    const financialYear = startYear + '-' + (startYear + 1);
    const counterBefore = await db.collection('tenantCounters').findOne({tenantId, sequenceType: 'Invoice', year: financialYear});
    const nextSequence = (counterBefore?.currentValue || 0) + 1;
    const {formatIssuedInvoiceNumber} = load('lib/invoice-numbering.ts');
    const payload = {expectedVersion: source.version, idempotencyKey: 'issue-replacement-next'};
    const replacement = await lifecycle.createReplacementDraft(db, identity, source._id, payload);
    const saved = await db.collection('invoices').findOne({_id: replacement.invoiceId, tenantId});
    assert.equal(saved.invoiceNumber == null, true);
    assert.equal(saved.lines[0].stockAllocations.length, 0);
    const draft = {customerId: 'CUSTOMER', invoiceKind: 'Sale', businessCategory: 'NewGoods', invoiceDate: date,
      inclusive: true, taxMode: 'Intra-state', placeOfSupply: 'Tamil Nadu', templateId: 'TEMPLATE', templateRevision: 1,
      idempotencyKey: 'replacement-update-next', invoiceNumber: source.invoiceNumber,
      lines: [{clientLineKey: 'REPLACEMENT-LINE', description: 'Replacement after mistaken bill',
        lineType: 'Product', productId: 'PRODUCT', quantity: 1, unitRatePaise: 5500000, hsn: '84713010', taxBasisPoints: 1800,
        stockAllocations: [{lotId: 'RACE-CANCEL-LOT', quantity: 1, serials: []}]}]};
    const changed = await sales.updateInvoiceDraft(db, identity, saved._id, {expectedVersion: saved.version, draft});
    const movementCount = await db.collection('accountMovements').countDocuments({tenantId});
    const issue = {draftId: saved._id, expectedVersion: changed.version, idempotencyKey: 'replacement-final-issue', applyCustomerAdvancePaise: 3000000};
    await sales.issueInvoice(db, identity, issue);
    await sales.issueInvoice(db, identity, issue);
    const issued = await db.collection('invoices').findOne({_id: saved._id, tenantId});
    assert.equal(issued.invoiceNumber, formatIssuedInvoiceNumber('INV', financialYear, nextSequence));
    assert.equal(issued.replacesInvoiceId, source._id);
    assert.equal(issued.totalPaise, 5500000);
    assert.equal(issued.duePaise, 2500000);
    assert.equal((await db.collection('invoices').findOne({_id: source._id, tenantId})).invoiceNumber, 'QA-CANCEL-OLD');
    assert.equal(await db.collection('accountMovements').countDocuments({tenantId}), movementCount);
    assert.equal((await db.collection('stockLots').findOne({_id: 'RACE-CANCEL-LOT', tenantId})).quantitySellable, 0);
    const latestSource = await db.collection('invoices').findOne({_id: source._id, tenantId});
    const resumed = await lifecycle.createReplacementDraft(db, identity, source._id, {expectedVersion: latestSource.version, idempotencyKey: 'replacement-resume-next'});
    assert.equal(resumed.invoiceId, issued._id);
    assert.equal(resumed.status, 'Issued');
  });
  await check('same-number issue transfers ownership and preserves the cancelled snapshot', async () => {
    const sales = load('server/sales-service.ts');
    const {deriveFinancialYear} = load('server/purchase-schema.ts');
    const bills = db.collection('invoices');
    await bills.createIndex({tenantId: 1, invoiceNumber: 1}, {unique: true,
      partialFilterExpression: {status: 'Issued', invoiceNumber: {$type: 'string', $gt: ''}}});
    const number = 'INV-REUSE-9000';
    const id = 'NUMBER-REUSE-ORIGINAL';
    const lotId = 'NUMBER-REUSE-LOT';
    await db.collection('stockLots').insertOne({_id: lotId, tenantId, productId: 'PRODUCT', quantityReceived: 1,
      quantitySold: 1, quantityConsumed: 0, quantityRemaining: 0, quantitySellable: 0, quantityDefective: 0, costTotalPaise: 3000000, version: 1});
    await invoice(id, {invoiceNumber: number, financialYear: deriveFinancialYear(date), issuedSnapshot: {invoiceNumber: number, totalPaise: 5000000},
      lines: [{...line, stockAllocations: [{lotId, quantity: 1, serials: []}]}], invoiceKind: 'Sale',
      businessCategory: 'NewGoods', inclusive: true, placeOfSupply: 'Tamil Nadu', templateId: 'TEMPLATE', templateRevision: 1});
    await lifecycle.cancelIssuedInvoice(db, identity, id, {expectedVersion: 1, reason: 'Synthetic wrong bill',
      goodsNotDelivered: true, idempotencyKey: 'reuse-number-cancel'});
    const before = await bills.findOne({_id: id, tenantId});
    const payload = {expectedVersion: before.version, reuseNumberConfirmed: true, idempotencyKey: 'reuse-number-create'};
    await bills.updateOne({_id: id, tenantId}, {$set: {irn: 'synthetic-registered'}});
    await assert.rejects(lifecycle.createReplacementDraft(db, identity, id, payload), error => error.status === 409);
    await bills.updateOne({_id: id, tenantId}, {$unset: {irn: ''}});
    const created = await lifecycle.createReplacementDraft(db, identity, id, payload);
    const replacement = await bills.findOne({_id: created.invoiceId, tenantId});
    assert.equal(replacement.numberReuse.number, number);
    assert.equal((await bills.findOne({_id: id, tenantId})).invoiceNumber, number);
    const changed = await sales.updateInvoiceDraft(db, identity, replacement._id, {expectedVersion: replacement.version, draft: {
      customerId: 'CUSTOMER', invoiceKind: 'Sale', businessCategory: 'NewGoods', invoiceDate: date,
      inclusive: true, taxMode: 'Intra-state', placeOfSupply: 'Tamil Nadu', templateId: 'TEMPLATE', templateRevision: 1,
      idempotencyKey: 'reuse-number-update', lines: [{clientLineKey: 'NEW-LINE', description: 'Corrected item',
        lineType: 'Product', productId: 'PRODUCT', quantity: 1, unitRatePaise: 5500000, hsn: '84713010', taxBasisPoints: 1800,
        stockAllocations: [{lotId, quantity: 1, serials: []}]}],
    }});
    const issue = {draftId: replacement._id, expectedVersion: changed.version, idempotencyKey: 'reuse-number-issue'};
    await bills.updateOne({_id: id, tenantId}, {$set: {gstFiledAt: new Date()}});
    await assert.rejects(sales.issueInvoice(db, identity, issue), error => error.status === 409);
    assert.equal((await db.collection('stockLots').findOne({_id: lotId, tenantId})).quantitySellable, 1);
    await bills.updateOne({_id: id, tenantId}, {$unset: {gstFiledAt: ''}});
    await sales.issueInvoice(db, identity, issue);
    await sales.issueInvoice(db, identity, issue);
    const archived = await bills.findOne({_id: id, tenantId});
    assert.equal(archived.invoiceNumber, undefined);
    assert.equal(archived.archivedInvoiceNumber, number);
    assert.deepEqual(archived.issuedSnapshot, before.issuedSnapshot);
    assert.equal((await sales.getInvoice(db, identity, id)).invoice.invoiceNumber, number);
    assert.equal((await bills.findOne({_id: replacement._id, tenantId})).invoiceNumber, number);
    assert.equal(await bills.countDocuments({tenantId, invoiceNumber: number}), 1);
    assert.equal(await db.collection('stockMovements').countDocuments({tenantId, invoiceId: replacement._id, type: 'Sale'}), 1);
    const first = await sales.listInvoices(db, identity, {search: number, limit: 1}, true);
    assert.equal(first.total, 2);
    assert.ok(first.nextCursor);
    const next = await sales.listInvoices(db, identity, {search: number, page: 2, limit: 1}, true, first.nextCursor);
    assert.equal(next.items.length, 1);
    assert.notEqual(first.items[0]._id, next.items[0]._id);
    assert.equal(next.nextCursor, null);
    assert.equal((await sales.listInvoices(db, {...identity, tenantId: 'ANOTHER-COMPANY'}, {limit: 1}, true, first.nextCursor)).items.length, 0);
    await assert.rejects(sales.listInvoices(db, identity, {limit: 1}, true, 'bad!cursor'), error => error.status === 400);
    const cancellation = await db.collection('invoiceAdjustments').findOne({tenantId, invoiceId: id, kind: 'Cancellation'});
    assert.equal(cancellation.totalPaise, -5000000);
    assert.equal(cancellation.profitAdjustmentPaise, -1237288);
    assert.equal(await db.collection('stockMovements').countDocuments({tenantId, invoiceId: id, type: 'InvoiceCancellation'}), 1);
    assert.equal(await db.collection('auditHistory').countDocuments({tenantId, entityId: id, action: 'InvoiceCancellation'}), 1);
    assert.equal(await db.collection('auditHistory').countDocuments({tenantId, entityId: replacement._id, action: 'invoice.issue',
      'after.reusedFromInvoiceId': id}), 1);
  });
  await check('daily closing and Cashbook agree on dated sales, cancellations, returns and money movements', async () => {
    const closing = await load('server/closing-service.ts').getClosingDashboard(db, identity, date);
    const cashbook = await load('server/money-service.ts').getAccountRegister(db, identity, {date});
    assert.equal(closing.isClosed, false);
    assert.equal(closing.summary.salesTotalPaise, cashbook.daySummary.sales.totalPaise);
    const {getDatedInvoiceEvents} = load('server/invoice-dated-events.ts');
    const events = await getDatedInvoiceEvents(db, tenantId, date, date);
    assert.equal(closing.summary.salesAdjustmentPaise, events.reduce((sum, event) => sum + event.totalPaise, 0));
    assert.ok(closing.adjustments.some(entry => entry.triggerType === 'InvoiceCancellation'));
    for (const [account, key] of [['Cash', 'cash'], ['Bank', 'bank']]) {
      const recorded = await db.collection('tenantAccountBalances').findOne({tenantId, account});
      assert.equal(closing.accounts[key].expectedClosingPaise, recorded.balancePaise);
    }
    assert.equal(closing.summary.tradingProfitPaise, null);
  });
  await check('quotation-origin cancelled sale can issue its linked replacement without reopening quotation history', async () => {
    const sales = load('server/sales-service.ts');
    await invoice('QUOTED-CANCEL', {sourceQuotationId: 'SOURCE-QUOTE', invoiceKind: 'Sale', businessCategory: 'NewGoods',
      inclusive: true, placeOfSupply: 'Tamil Nadu', templateId: 'TEMPLATE', templateRevision: 1,
      lines: [{...line, stockAllocations: [{lotId: 'QUOTE-LOT', quantity: 1, serials: []}]}]});
    await db.collection('quotations').insertOne({_id: 'SOURCE-QUOTE', tenantId, customerId: 'CUSTOMER',
      status: 'Converted', convertedToInvoiceId: 'QUOTED-CANCEL', version: 2});
    await db.collection('stockLots').insertOne({_id: 'QUOTE-LOT', tenantId, productId: 'PRODUCT', quantityReceived: 1,
      quantitySold: 1, quantityRemaining: 0, quantitySellable: 0, costTotalPaise: 3000000, version: 1});
    await lifecycle.cancelIssuedInvoice(db, identity, 'QUOTED-CANCEL', {expectedVersion: 1, goodsNotDelivered: true,
      reason: 'Correct quotation sale entry', idempotencyKey: 'quoted-cancel'});
    const cancelled = await db.collection('invoices').findOne({_id: 'QUOTED-CANCEL', tenantId});
    const follow = await lifecycle.createReplacementDraft(db, identity, cancelled._id, {
      expectedVersion: cancelled.version, idempotencyKey: 'quoted-replacement'});
    const updated = await sales.updateInvoiceDraft(db, identity, follow.invoiceId, {expectedVersion: 1, draft: {
      customerId: 'CUSTOMER', invoiceKind: 'Sale', businessCategory: 'NewGoods', invoiceDate: date,
      inclusive: true, taxMode: 'Intra-state', placeOfSupply: 'Tamil Nadu', templateId: 'TEMPLATE', templateRevision: 1,
      idempotencyKey: 'quoted-update', lines: [{clientLineKey: 'QUOTED-NEW-LINE', description: 'Replacement quotation item',
        lineType: 'Product', productId: 'PRODUCT', quantity: 1, unitRatePaise: 5000000, hsn: '84713010', taxBasisPoints: 1800,
        stockAllocations: [{lotId: 'QUOTE-LOT', quantity: 1, serials: []}]}]}});
    await sales.issueInvoice(db, identity, {draftId: follow.invoiceId, expectedVersion: updated.version, idempotencyKey: 'quoted-issue'});
    const quote = await db.collection('quotations').findOne({_id: 'SOURCE-QUOTE', tenantId});
    assert.equal(quote.status, 'Converted');
    assert.equal(quote.convertedToInvoiceId, follow.invoiceId);
    const replacement = await db.collection('invoices').findOne({_id: follow.invoiceId, tenantId});
    assert.equal(replacement.status, 'Issued');
    assert.equal(replacement.sourceQuotationId, 'SOURCE-QUOTE');
    assert.notEqual(replacement.invoiceNumber, cancelled.invoiceNumber);
    assert.equal((await db.collection('stockLots').findOne({_id: 'QUOTE-LOT', tenantId})).quantitySellable, 0);
  });
  await check('same-day return reverses reviewed profit once and reports sale value on the return row', async () => {
    const closing = load('server/closing-service.ts');
    const lotId = 'MANUAL-RETURN-LOT', invoiceId = 'MANUAL-RETURN';
    await db.collection('stockLots').insertOne({_id: lotId, tenantId, productId: 'PRODUCT', quantityReceived: 2,
      quantitySold: 2, quantityRemaining: 0, quantitySellable: 0, costTotalPaise: 3000000, version: 1});
    await invoice(invoiceId, {invoiceDate: date, manualProfitPaise: null, lines: [{
      ...line, quantity: 2, stockAllocations: [{lotId, quantity: 2, serials: []}]}]});
    await closing.saveProfitEntries(db, identity, date, {entries: [{type: 'Invoice', id: invoiceId, profitPaise: 10000}]});
    const payload = {invoiceId, invoiceLineId: 'LINE', quantity: 1, date, stockDisposition: 'RestockSellable',
      settlement: 'CustomerCredit', reason: 'Return after reviewing manual profit'};
    const first = await inlineReturns.createCustomerReturn(db, identity, {...payload, idempotencyKey: 'reviewed-return-first'});
    const adjustment = await db.collection('manualProfitAdjustments').findOne({tenantId, triggerReference: first._id});
    assert.equal(adjustment.status, 'Pending');
    await closing.saveProfitEntries(db, identity, date, {entries: [{type: 'Adjustment', id: adjustment._id, profitPaise: -3000}]});
    await assert.rejects(closing.saveProfitEntries(db, identity, date, {
      entries: [{type: 'Invoice', id: invoiceId, profitPaise: 11000}]}), /Invoice/);
    const last = await inlineReturns.createCustomerReturn(db, identity, {...payload, idempotencyKey: 'reviewed-return-last'});
    const reversal = await db.collection('manualProfitAdjustments').findOne({tenantId, triggerReference: last._id});
    assert.equal(reversal.signedAdjustmentPaise, -7000);
    assert.equal((await db.collection('invoices').findOne({_id: invoiceId, tenantId})).manualProfitPaise, 10000);
    const review = await closing.getClosingDashboard(db, {...identity, profitUntil: new Date(Date.now() + 60000)}, date);
    const row = review.adjustments.find(item => item._id === reversal._id);
    assert.equal(row.invoiceAmountAdjustmentPaise, -last.refundPaise);
    assert.equal(row.signedAdjustmentPaise, -7000);
    assert.equal(row.profitReadOnly, true);
    await assert.rejects(closing.saveProfitEntries(db, identity, date, {
      entries: [{type: 'Adjustment', id: reversal._id, profitPaise: -10000}]}), /Profit adjustment/);
  });
  await invoice('CLOSED-CANCEL', {lines: [{...line, stockAllocations: [{lotId: 'CLOSED-CANCEL-LOT', quantity: 1, serials: []}]}]});
  await db.collection('stockLots').insertOne({_id: 'CLOSED-CANCEL-LOT', tenantId, productId: 'PRODUCT', quantitySold: 1, quantityRemaining: 0, quantitySellable: 0, version: 1});
  await ledger.recordCustomerReceipt(db, identity, {customerId: 'CUSTOMER', date,
    components: [{account: 'Cash', method: 'Cash', amountPaise: 3000000}],
    allocations: [{targetType: 'Invoice', targetId: 'CLOSED-CANCEL', amountPaise: 3000000}], idempotencyKey: 'closed-cancel-receipt'});
  await check('configurable Non-GST series issues, reports, cancels and reuses without consuming the next number', async () => {
    const sales = load('server/sales-service.ts');
    const numbering = load('server/invoice-number-settings.ts');
    const {formatIssuedInvoiceNumber, invoiceSeriesFor} = load('lib/invoice-numbering.ts');
    const {invoiceReportFilter} = load('lib/report-filters.ts');
    const {nonGstInvoiceTemplate} = load('lib/extensions.ts');
    const initial = await numbering.getInvoiceNumberSettings(db, identity);
    const ng = initial.series.find(row => row.type === 'NonGstInvoice');
    assert.equal(ng.next, 1);
    const setup = {year: initial.year, type: 'NonGstInvoice', next: 25, expectedNext: ng.next};
    await numbering.setInvoiceStartingNumber(db, identity, setup);
    await assert.rejects(numbering.setInvoiceStartingNumber(db, identity, setup), error => error.status === 409);
    await assert.rejects(numbering.setInvoiceStartingNumber(db, identity, {...setup, expectedNext: 25, next: 24}), error => error.status === 400);
    const preset = nonGstInvoiceTemplate();
    assert.equal(preset.fields.taxes, false);
    assert.equal(preset.fields.taxSummary, false);
    assert.equal(preset.fields.shopGst, false);
    assert.equal(preset.fields.customerGst, false);
    assert.equal(preset.columns.some(column => column.show && ['hsn', 'tax'].includes(column.id)), false);
    await db.collection('invoiceTemplates').insertOne({_id: 'NG-TEMPLATE', tenantId, status: 'Active'});
    await db.collection('templateRevisions').insertOne({_id: 'NG-TEMPLATE-1', tenantId, templateId: 'NG-TEMPLATE', revision: 1, snapshot: preset});
    const lotId = 'NG-NUMBERING-LOT';
    await db.collection('stockLots').insertOne({_id: lotId, tenantId, productId: 'PRODUCT', quantityReceived: 2,
      quantitySellable: 2, quantityRemaining: 2, quantitySold: 0, quantityConsumed: 0, costTotalPaise: 20000, version: 1});
    const item = {clientLineKey: 'NG-ITEM', description: 'Non-GST product', lineType: 'Product', productId: 'PRODUCT', quantity: 1,
      unitRatePaise: 15000, hsn: '84713010', taxTreatment: 'NonGST', taxBasisPoints: 0, stockAllocations: [{lotId, quantity: 1, serials: []}]};
    const payload = {customerId: 'CUSTOMER', invoiceKind: 'Sale', businessCategory: 'UsedGoods', invoiceDate: date,
      inclusive: true, taxMode: 'Intra-state', placeOfSupply: 'Tamil Nadu', templateId: 'NG-TEMPLATE', templateRevision: 1,
      idempotencyKey: 'ng-number-draft', lines: [item]};
    assert.equal(invoiceSeriesFor('Service', [item]).type, 'ServiceInvoice');
    assert.equal(invoiceSeriesFor('Sale', [item, {...item, taxTreatment: 'Taxable'}]).type, 'Invoice');
    assert.equal(invoiceSeriesFor('Sale', [{taxTreatment: 'Exempt'}]).type, 'Invoice');
    await assert.rejects(sales.createInvoiceDraft(db, identity, {...payload, idempotencyKey: 'ng-bad-template', lines: [{...item, taxTreatment: 'Taxable', taxBasisPoints: 1800}]}), /GST-capable/);
    const draft = await sales.createInvoiceDraft(db, identity, payload);
    const posted = await sales.issueInvoice(db, identity, {draftId: draft._id, expectedVersion: draft.version, idempotencyKey: 'ng-number-issue'});
    assert.equal(posted.invoiceNumber, formatIssuedInvoiceNumber('NG', initial.year, 25));
    assert.equal(posted.totalPaise, 15000);
    const reportFilter = invoiceReportFilter({tenantId, category: 'Non-GST invoices'});
    assert.equal(await db.collection('invoices').countDocuments({...reportFilter, _id: draft._id}), 1);
    await lifecycle.cancelIssuedInvoice(db, identity, draft._id, {expectedVersion: draft.version + 1, goodsNotDelivered: true, reason: 'Synthetic cancellation', idempotencyKey: 'ng-number-cancel'});
    const cancelled = await db.collection('invoices').findOne({_id: draft._id, tenantId});
    assert.equal((await db.collection('stockLots').findOne({_id: lotId, tenantId})).quantitySellable, 2);
    const replacement = await lifecycle.createReplacementDraft(db, identity, draft._id, {expectedVersion: cancelled.version, reuseNumberConfirmed: true, idempotencyKey: 'ng-number-replace'});
    await assert.rejects(sales.updateInvoiceDraft(db, identity, replacement.invoiceId, {expectedVersion: 1, draft: {...payload,
      idempotencyKey: 'ng-number-change-class', templateId: 'TEMPLATE', lines: [{...item, taxTreatment: 'Taxable', taxBasisPoints: 1800}]}}), /classification/);
    const updated = await sales.updateInvoiceDraft(db, identity, replacement.invoiceId, {expectedVersion: 1, draft: {...payload, idempotencyKey: 'ng-number-update'}});
    const reused = await sales.issueInvoice(db, identity, {draftId: replacement.invoiceId, expectedVersion: updated.version, idempotencyKey: 'ng-number-reissue'});
    assert.equal(reused.invoiceNumber, posted.invoiceNumber);
    const archived = await db.collection('invoices').findOne({_id: draft._id, tenantId});
    assert.equal(archived.archivedInvoiceNumber, posted.invoiceNumber);
    assert.equal(archived.invoiceNumber, undefined);
    const after = await numbering.getInvoiceNumberSettings(db, identity);
    assert.equal(after.series.find(row => row.type === 'NonGstInvoice').next, 26);
    assert.equal(after.series.find(row => row.type === 'Invoice').next, initial.series.find(row => row.type === 'Invoice').next);
    assert.equal(after.series.find(row => row.type === 'ServiceInvoice').next, initial.series.find(row => row.type === 'ServiceInvoice').next);
  });
  await check('closed current day rejects correction with complete rollback', async () => {
    await db.collection('businessDayGates').updateOne({_id: `DAY-${tenantId}`}, {$set: {closedThrough: date}});
    const before = await db.collection('invoices').findOne({_id: 'INCREASE', tenantId});
    await assert.rejects(correction.correctInvoice(db, identity, 'INCREASE', input(10000, 'closed-day', before.version)), /closed/);
    assert.equal((await db.collection('invoices').findOne({_id: 'INCREASE', tenantId})).version, before.version);
    assert.equal(await db.collection('invoiceAdjustments').countDocuments({tenantId, invoiceId: 'INCREASE'}), 1);
  });
  await check('closed current day rejects paid cancellation before changing stock or customer funds', async () => {
    const bill = await db.collection('invoices').findOne({_id: 'CLOSED-CANCEL', tenantId});
    const funds = JSON.stringify(await db.collection('customerAdvances').find({tenantId}).sort({_id: 1}).toArray());
    await assert.rejects(lifecycle.cancelIssuedInvoice(db, identity, bill._id, {expectedVersion: bill.version, goodsNotDelivered: true,
      reason: 'Must reject closed posting day', idempotencyKey: 'closed-cancel-confirm'}), /closed/i);
    assert.deepEqual(await db.collection('invoices').findOne({_id: bill._id, tenantId}), bill);
    assert.equal((await db.collection('stockLots').findOne({_id: 'CLOSED-CANCEL-LOT', tenantId})).quantitySellable, 0);
    assert.equal(JSON.stringify(await db.collection('customerAdvances').find({tenantId}).sort({_id: 1}).toArray()), funds);
  });
  console.log(JSON.stringify({database: db.databaseName, tests: results.length, passed: results}, null, 2));
} finally {
  await client.close();
  if (globalThis.itechMongo) await (await globalThis.itechMongo).close();
}
