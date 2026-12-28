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
process.env.MONGODB_DB = 'itech_customer_credit_profile_test';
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
assert.equal(db.databaseName, 'itech_customer_credit_profile_test');
const identity = {userId: 'test-operator', tenantId: 'CREDIT-PROFILE-LOCAL', sessionId: 'test-session'};
const tenantId = identity.tenantId;
const results=[];async function check(name,task){await task();results.push(name);console.log('PASS',name);}
try {
 for(const c of await db.listCollections().toArray())await db.collection(c.name).deleteMany({tenantId});
 const {allocateCustomerAdvance,refundCustomerAdvance}=load('server/customer-ledger.ts'),{todayInKolkata}=load('server/purchase-schema.ts');const date=todayInKolkata();
 await db.collection('companySettings').insertOne({_id:'SETTINGS',tenantId,name:'Synthetic credit shop',phone:'9999999999',address:'Test street',state:'Tamil Nadu',stateCode:'33',postalCode:'636001',phase3Migration:{status:'Completed',version:2}});
 await db.collection('openingSetups').insertOne({_id:'OPEN',tenantId,status:'Finalized',cutoffDate:'2026-01-01'});
 await db.collection('customers').insertOne({_id:'C',tenantId,status:'Active',name:'Credit customer',financialVersion:1});
 await db.collection('tenantAccountBalances').insertMany([{_id:'CASH',tenantId,account:'Cash',balancePaise:100000,version:1},{_id:'BANK',tenantId,account:'Bank',balancePaise:50000,version:1}]);
 await db.collection('idempotencyOperations').createIndex({tenantId:1,idempotencyKey:1},{unique:true});
 await db.collection('customerAdvances').insertMany([{_id:'A',tenantId,customerId:'C',advanceNumber:'ADV-TEST',status:'Available',originalAmountPaise:60000,remainingAmountPaise:60000,version:1,sourceType:'ReturnCredit'},{_id:'BIG',tenantId,customerId:'C',advanceNumber:'ADV-BIG',status:'Available',originalAmountPaise:60000,remainingAmountPaise:60000,version:1,sourceType:'ReturnCredit'}]);
 await db.collection('invoices').insertMany([{_id:'I',tenantId,customerId:'C',status:'Issued',invoiceNumber:'I',invoiceDate:date,totalPaise:100000,originalTotalPaise:100000,duePaise:50000,allocatedPaidPaise:50000,allocatedReceiptPaise:50000,allocatedAdvancePaise:0,allocatedCreditPaise:0,version:1},{_id:'OTHER',tenantId,customerId:'OTHER-C',status:'Issued',duePaise:50000}]);
 const balance=async(account)=>(await db.collection('tenantAccountBalances').findOne({tenantId,account})).balancePaise;
 const advance=()=>db.collection('customerAdvances').findOne({_id:'A',tenantId});
 const apply=(key,amountPaise=20000,expectedVersion=1,targetId='I')=>({advanceId:'A',expectedVersion,allocations:[{targetType:'Invoice',targetId,amountPaise}],effectiveDate:date,idempotencyKey:key});
 const refund={advanceId:'A',expectedVersion:2,amountPaise:10000,account:'Cash',reason:'Test refund',refundDate:date,idempotencyKey:'refund'};
 await check('Applying return credit reduces due without moving cash or bank',async()=>{await allocateCustomerAdvance(db,identity,apply('apply'));assert.equal((await db.collection('invoices').findOne({_id:'I',tenantId})).duePaise,30000);assert.equal((await advance()).remainingAmountPaise,40000);assert.equal(await balance('Cash'),100000);assert.equal(await db.collection('accountMovements').countDocuments({tenantId}),0);});
 await check('Refund reduces only available balance and selected account',async()=>{await refundCustomerAdvance(db,identity,refund);assert.equal((await advance()).remainingAmountPaise,30000);assert.equal(await balance('Cash'),90000);assert.equal((await db.collection('invoices').findOne({_id:'I',tenantId})).duePaise,30000);});
 await check('Retrying refund is idempotent',async()=>{await refundCustomerAdvance(db,identity,refund);assert.equal(await balance('Cash'),90000);assert.equal(await db.collection('customerRefunds').countDocuments({tenantId}),1);});
 await check('Stale version rejects another refund',async()=>{await assert.rejects(refundCustomerAdvance(db,identity,{...refund,idempotencyKey:'stale'}),/version mismatch/);assert.equal(await balance('Cash'),90000);});
 await check('Credit cannot exceed available balance or settle another customer bill',async()=>{await assert.rejects(allocateCustomerAdvance(db,identity,apply('excess',40000,3)),/exceed/);await assert.rejects(allocateCustomerAdvance(db,identity,apply('wrong',1000,3,'OTHER')),/does not belong/);assert.equal((await advance()).remainingAmountPaise,30000);});
 await check('Insufficient bank funds roll back both refund and credit deduction',async()=>{await assert.rejects(refundCustomerAdvance(db,identity,{...refund,advanceId:'BIG',expectedVersion:1,amountPaise:60000,account:'Bank',idempotencyKey:'overdraft'}),/Insufficient funds/);assert.equal((await db.collection('customerAdvances').findOne({_id:'BIG',tenantId})).remainingAmountPaise,60000);assert.equal(await balance('Bank'),50000);});
 await check('Backdated refund is rejected',async()=>{const yesterday=new Date(new Date(date+'T00:00:00Z').getTime()-86400000).toISOString().slice(0,10);await assert.rejects(refundCustomerAdvance(db,identity,{...refund,expectedVersion:3,refundDate:yesterday,idempotencyKey:'backdated'}),/current business date/);assert.equal(await balance('Cash'),90000);});
 await check('Closed current day prevents refunds and preserves all balances',async()=>{await db.collection('businessDayGates').updateOne({_id:'DAY-'+tenantId},{$set:{closedThrough:date}});await assert.rejects(refundCustomerAdvance(db,identity,{...refund,expectedVersion:3,idempotencyKey:'closed'}),/closed/);assert.equal(await balance('Cash'),90000);assert.equal((await advance()).remainingAmountPaise,30000);});
 console.log(JSON.stringify({tests:results.length,scope:'Isolated localhost synthetic data only'}));
}finally{await client.close();}
