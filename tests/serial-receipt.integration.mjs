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
process.env.MONGODB_DB = 'itech_serial_receipt_test';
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
assert.equal(db.databaseName, 'itech_serial_receipt_test');
const identity = {userId: 'test-operator', tenantId: 'SERIAL-RECEIPT-LOCAL', sessionId: 'test-session'};
const tenantId = identity.tenantId;
const results=[];
async function check(name,task){await task();results.push(name);console.log('PASS',name);}
try {
 for(const c of await db.listCollections().toArray())await db.collection(c.name).deleteMany({tenantId});
 await db.collection('companySettings').insertOne({_id:'SETTINGS',tenantId,name:'Synthetic serial shop',phone:'9999999999',address:'Test street',state:'Tamil Nadu',stateCode:'33',postalCode:'636001'});
 const {receivePurchaseStock}=load('server/purchase-service.ts');const {todayInKolkata,ReceiveStockSchema}=load('server/purchase-schema.ts');const date=todayInKolkata();
 await db.collection('openingSetups').insertOne({_id:'OPEN-SERIAL',tenantId,status:'Finalized',cutoffDate:'2026-01-01'});
 await db.collection('idempotencyOperations').createIndex({tenantId:1,idempotencyKey:1},{unique:true});
 await db.collection('serialUnits').createIndex({tenantId:1,serialNormalized:1},{unique:true});
 await db.collection('tenantSerialGates').createIndex({tenantId:1},{unique:true});
 const purchase=(id,tracked=true,qty=3)=>db.collection('purchases').insertOne({_id:id,tenantId,purchaseNumber:id,supplierId:'SUP',billStatus:'Posted',receiptStatus:'NotReceived',documentStatus:'Confirmed',version:1,lines:[{lineId:'LINE',lineType:'Product',productId:tracked?'TRACKED':'QTY',productSnapshot:{name:id,isSerialTracked:tracked},quantityOrdered:qty,quantityReceived:0,quantityCancelled:0,taxableBasePaise:300000,totalPaise:354000,inputTaxCreditEligible:true}]});
 await purchase('SERIAL');await purchase('OTHER');await purchase('QTY',false);
 const input=(key,qty,serials)=>ReceiveStockSchema.parse({idempotencyKey:key,receiptDate:date,lines:[{lineId:'LINE',quantityReceived:qty,...(serials?{serials}:{})}]});
 const zeroStock=async()=>assert.equal(await db.collection('stockLots').countDocuments({tenantId}),0);
 await check('Missing serials blocked and stock unchanged',async()=>{await assert.rejects(receivePurchaseStock(db,identity,'SERIAL',input('missing',2)),/exactly 2 serial/);await zeroStock();});
 await check('Too few serials blocked and stock unchanged',async()=>{await assert.rejects(receivePurchaseStock(db,identity,'SERIAL',input('few',2,['S1'])),/exactly 2 serial/);await zeroStock();});
 await check('Too many serials blocked',async()=>{await assert.rejects(receivePurchaseStock(db,identity,'SERIAL',input('many',1,['S1','S2'])),/exactly 1 serial/);await zeroStock();});
 await check('Canonical duplicate serials blocked atomically',async()=>{await assert.rejects(receivePurchaseStock(db,identity,'SERIAL',input('dup',2,['ABC-01','abc01'])),/Duplicate serial/);await zeroStock();});
 await check('Over-receipt blocked',async()=>{await assert.rejects(receivePurchaseStock(db,identity,'SERIAL',input('over',4,['S1','S2','S3','S4'])),/Remaining unreceived/);await zeroStock();});
 await check('Valid partial receipt creates exact serials and stock',async()=>{await receivePurchaseStock(db,identity,'SERIAL',input('partial',2,['SN-01','SN-02']));assert.equal(await db.collection('serialUnits').countDocuments({tenantId,status:'InStock'}),2);assert.equal((await db.collection('purchases').findOne({_id:'SERIAL',tenantId})).receiptStatus,'PartlyReceived');});
 await check('Duplicate submission reuses receipt without duplicate stock',async()=>{await receivePurchaseStock(db,identity,'SERIAL',input('partial',2,['SN-01','SN-02']));assert.equal(await db.collection('stockLots').countDocuments({tenantId}),1);});
 await check('Previously received serial cannot be received on another bill',async()=>{await assert.rejects(receivePurchaseStock(db,identity,'OTHER',input('existing',1,['sn01'])));assert.equal(await db.collection('stockLots').countDocuments({tenantId}),1);});
 await check('Remaining unit requires its own serial and completes receipt',async()=>{await receivePurchaseStock(db,identity,'SERIAL',input('complete',1,['SN-03']));assert.equal((await db.collection('purchases').findOne({_id:'SERIAL',tenantId})).receiptStatus,'Received');assert.equal(await db.collection('serialUnits').countDocuments({tenantId}),3);});
 await check('Quantity-tracked receipt accepts units without serial numbers',async()=>{await receivePurchaseStock(db,identity,'QTY',input('quantity',3));assert.equal(await db.collection('serialUnits').countDocuments({tenantId}),3);assert.equal((await db.collection('purchases').findOne({_id:'QTY',tenantId})).receiptStatus,'Received');});
 console.log(JSON.stringify({tests:results.length,scope:'Isolated localhost synthetic data only'}));
}finally{await client.close();}

