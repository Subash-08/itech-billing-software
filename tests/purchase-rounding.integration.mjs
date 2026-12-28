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
process.env.MONGODB_DB = 'itech_purchase_rounding_test';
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
assert.equal(db.databaseName, 'itech_purchase_rounding_test');
const identity = {userId: 'test-operator', tenantId: 'PURCHASE-ROUNDING-LOCAL', sessionId: 'test-session'};
const {tenantId} = identity;
try {
  for (const collection of await db.listCollections().toArray()) {
    await db.collection(collection.name).deleteMany({tenantId});
  }
  const schema = load('server/purchase-schema.ts');
  const service = load('server/purchase-service.ts');
  const date = schema.todayInKolkata();
  await db.collection('companySettings').insertOne({_id: 'SETTINGS', tenantId, name: 'Synthetic shop',
    phone: '9999999999', address: 'Test street', state: 'Tamil Nadu', stateCode: '33', postalCode: '636001',
    phase3Migration: {status: 'Completed', version: 2}});
  await db.collection('openingSetups').insertOne({_id: 'OPEN', tenantId, status: 'Finalized', cutoffDate: '2026-01-01'});
  await db.collection('suppliers').insertOne({_id: 'SUP', tenantId, name: 'Synthetic supplier', status: 'Active'});
  await db.collection('products').insertOne({_id: 'PRODUCT', tenantId, name: 'Synthetic product', status: 'Active'});
  await db.collection('tenantAccountBalances').insertMany([
    {_id: 'CASH', tenantId, account: 'Cash', balancePaise: 100000},
    {_id: 'BANK', tenantId, account: 'Bank', balancePaise: 0},
  ]);
  await db.collection('idempotencyOperations').createIndex({tenantId: 1, idempotencyKey: 1}, {unique: true});
  const makePurchaseInput = (amount, number, taxBasisPoints = 1800, quantityOrdered = 3) =>
    schema.CreatePurchaseSchema.parse({
      supplierId: 'SUP', supplierInvoiceNumber: number, supplierInvoiceDate: date, postImmediately: true,
      lines: [{lineId: 'LINE', productId: 'PRODUCT', quantityOrdered, unitCostPaise: amount, taxBasisPoints}],
    });
  const purchase = await service.createPurchase(db, identity, makePurchaseInput(3349, 'ROUNDING-1'));
  const line = purchase.lines[0];
  assert.equal(line.taxableBasePaise, 10047);
  assert.equal(purchase.taxTotalPaise, line.taxAmountPaise);
  assert.equal(purchase.totalPaise, 11900);
  assert.equal(purchase.duePaise, purchase.totalPaise);
  assert.equal(line.totalPaise + purchase.roundOffPaise, purchase.totalPaise);

  await service.receivePurchaseStock(db, identity, purchase._id, schema.ReceiveStockSchema.parse({
    receiptDate: date, idempotencyKey: 'RECEIVE', lines: [{lineId: line.lineId, quantityReceived: 3}],
  }));
  const lot = await db.collection('stockLots').findOne({tenantId, purchaseId: purchase._id});
  assert.equal(lot.costTotalPaise, line.taxableBasePaise);

  const paymentAmount = 2101;
  await service.recordSupplierPayment(db, identity, schema.RecordSupplierPaymentSchema.parse({
    supplierId: 'SUP', date, idempotencyKey: 'PAY',
    components: [{account: 'Cash', amountPaise: paymentAmount}],
    allocations: [{targetType: 'PurchaseLine', targetId: purchase._id, purchaseLineId: line.lineId, amountPaise: paymentAmount}],
  }));
  const lookup = () => db.collection('purchases').findOne({_id: purchase._id, tenantId});
  const partPaid = await lookup();
  assert.equal(partPaid.duePaise, purchase.totalPaise - paymentAmount);
  assert.equal(partPaid.lines[0].remainingDuePaise, partPaid.duePaise);
  assert.equal(partPaid.paymentStatus, 'PartlyPaid');
  assert.equal((await db.collection('tenantAccountBalances').findOne({_id: 'CASH', tenantId})).balancePaise, 100000 - paymentAmount);

  const returns = [];
  for (let index = 0; index < 3; index++) {
    const stockReturn = await service.recordSupplierReturn(db, identity, schema.SupplierReturnSchema.parse({
      purchaseId: purchase._id, purchaseLineId: line.lineId, lotId: lot._id,
      quantity: 1, reason: 'Synthetic return', idempotencyKey: 'RETURN-' + index,
    }));
    returns.push(stockReturn);
    await service.acceptReturnCreditNote(db, identity, stockReturn._id, schema.AcceptReturnCreditNoteSchema.parse({
      date, acceptedCreditPaise: stockReturn.totalReturnCreditPaise, idempotencyKey: 'CREDIT-' + index,
    }));
  }
  assert.equal(returns.reduce((sum, item) => sum + item.totalReturnCreditPaise, 0), purchase.totalPaise);
  assert.equal(returns.reduce((sum, item) => sum + item.taxableBasePaise, 0), purchase.subtotalPaise);
  assert.equal(returns.reduce((sum, item) => sum + item.cgstPaise + item.sgstPaise + item.igstPaise, 0), purchase.taxTotalPaise);
  const settled = await lookup();
  assert.equal(settled.totalPaise, purchase.totalPaise);
  assert.equal(settled.duePaise, 0);
  assert.equal(settled.lines[0].remainingDuePaise, 0);
  assert.equal(settled.creditedLiabilityPaise + settled.allocatedPaidPaise, settled.totalPaise);
  const advance = await db.collection('supplierAdvances').findOne({tenantId, supplierId: 'SUP'});
  assert.equal(advance.remainingAmountPaise, paymentAmount);

  const zero = await service.createPurchase(db, identity, makePurchaseInput(49, 'ROUNDING-ZERO', 0, 1));
  assert.equal(zero.duePaise, 0);
  assert.equal(zero.paymentStatus, 'Paid');
  await service.receivePurchaseStock(db, identity, zero._id, schema.ReceiveStockSchema.parse({
    receiptDate: date, idempotencyKey: 'RECEIVE-ZERO', lines: [{lineId: 'LINE', quantityReceived: 1}],
  }));
  const zeroLot = await db.collection('stockLots').findOne({tenantId, purchaseId: zero._id});
  const zeroReturn = await service.recordSupplierReturn(db, identity, schema.SupplierReturnSchema.parse({
    purchaseId: zero._id, purchaseLineId: 'LINE', lotId: zeroLot._id,
    quantity: 1, reason: 'Synthetic return', idempotencyKey: 'RETURN-ZERO',
  }));
  assert.equal(zeroLot.costTotalPaise, 49);
  assert.equal(zeroReturn.totalReturnCreditPaise, 0);
  assert.equal(zeroReturn.status, 'Completed');

  const instant = await service.recordReceiveAndPayShortcut(db, identity, schema.RecordReceiveAndPaySchema.parse({
    purchase: makePurchaseInput(10051, 'ROUNDING-SHORTCUT', 0, 1),
    receipt: {receiptDate: date, lines: [{lineId: 'LINE', quantityReceived: 1}]},
    payment: {components: [{account: 'Cash', amountPaise: 10100}]},
    idempotencyKey: 'RECEIVE-AND-PAY',
  }));
  assert.equal(instant.purchase.totalPaise, 10100);
  assert.equal(instant.purchase.duePaise, 0);
  assert.equal(instant.purchase.paymentStatus, 'Paid');

  const draft = await service.createPurchase(db, identity, {
    ...makePurchaseInput(10049, 'ROUNDING-LEGACY', 0, 1), postImmediately: false,
  });
  await db.collection('purchases').updateOne({_id: draft._id, tenantId}, {
    $unset: {roundingPolicy: '', roundOffPaise: '', 'lines.0.liabilityRoundOffPaise': ''},
    $set: {totalPaise: 10049, duePaise: 10049, 'lines.0.remainingDuePaise': 10049},
  });
  const edited = await service.updatePurchaseDraft(db, identity, draft._id, schema.UpdatePurchaseDraftSchema.parse({
    ...makePurchaseInput(10051, 'ROUNDING-LEGACY', 0, 1), version: draft.version,
  }));
  const posted = await service.postPurchaseBill(db, identity, draft._id, schema.PostPurchaseBillSchema.parse({
    supplierInvoiceNumber: 'ROUNDING-LEGACY', supplierInvoiceDate: date, expectedVersion: edited.version,
  }));
  assert.equal(posted.totalPaise, 10051);
  assert.equal(posted.lines[0].remainingDuePaise, 10051);
  console.log('PASS rounded purchases, exact payments and costs, split returns, zero balances, and legacy draft posting');
} finally {
  await client.close();
}
