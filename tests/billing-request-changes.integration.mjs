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
process.env.MONGODB_DB = 'itech_billing_request_changes_test';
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
assert.equal(db.databaseName, 'itech_billing_request_changes_test');
const tenantId = 'BILLING-CHANGES-LOCAL';
const identity = {tenantId, userId:'local-user', sessionId:'local-session'};
const results=[];
async function check(name, fn) {await fn();results.push(name);console.log('PASS',name);}
try {
  for(const c of await db.listCollections().toArray())await db.collection(c.name).deleteMany({tenantId});
  const {todayInKolkata}=load('server/purchase-schema.ts');
  const {recordCustomerReceipt,reverseCustomerReceipt}=load('server/customer-ledger.ts');
  const {changeReceiptAccount}=load('server/receipt-account-service.ts');
  const {getAccountRegister}=load('server/money-service.ts');
  const {getInvoice,createQuotation,updateQuotation}=load('server/sales-service.ts');
  const {getClosingDashboard}=load('server/closing-service.ts');
  const {attachEnquiryQuotation,enquiryQuotations}=load('server/enquiry-quotations.ts');
  const date=todayInKolkata();
  const yesterday=new Date(new Date(date+'T00:00:00Z').getTime()-86400000).toISOString().slice(0,10);
  await db.collection('companySettings').insertOne({_id:'SETTINGS',tenantId,name:'Synthetic billing shop',phone:'9999999999',address:'Test street',state:'Tamil Nadu',stateCode:'33',postalCode:'636001',phase3Migration:{status:'Completed',version:2}});
  await db.collection('openingSetups').insertOne({_id:'OPEN',tenantId,status:'Finalized',cutoffDate:yesterday,openingCashPaise:100000,openingBankPaise:100000});
  await db.collection('customers').insertOne({_id:'C',tenantId,status:'Active',name:'Sample buyer',financialVersion:1});
  await db.collection('tenantAccountBalances').insertMany([{_id:'CASH',tenantId,account:'Cash',balancePaise:100000,version:1},{_id:'BANK',tenantId,account:'Bank',balancePaise:100000,version:1}]);
  await db.collection('idempotencyOperations').createIndex({tenantId:1,idempotencyKey:1},{unique:true});
  await db.collection('invoices').insertOne({_id:'I',tenantId,customerId:'C',customerSnapshot:{name:'Sample buyer'},status:'Issued',invoiceNumber:'NG-26-27-0002',invoiceDate:date,businessCategory:'Service',serviceJobId:'JOB-LOCAL',totalPaise:50000,duePaise:50000,allocatedReceiptPaise:0,allocatedPaidPaise:0,version:1,calculatedProfitPaise:10000,lines:[]});
  const invoice=()=>db.collection('invoices').findOne({_id:'I',tenantId});
  const balance=async account=>(await db.collection('tenantAccountBalances').findOne({tenantId,account})).balancePaise;
  const receipt=await recordCustomerReceipt(db,identity,{customerId:'C',date,components:[{account:'Cash',method:'Cash',amountPaise:50000}],allocations:[{targetType:'Invoice',targetId:'I',amountPaise:50000}],idempotencyKey:'receipt'});
  const input={receiptId:receipt._id,expectedVersion:0,componentIndex:0,account:'Bank',method:'UPI',reason:'Synthetic account correction',idempotencyKey:'account'};
  await check('Actual receipt allocation appears as Cash 500 in Cashbook without movement invoiceId',async()=>{const r=await getAccountRegister(db,identity,{date});assert.equal(r.daySummary.invoices[0].cashReceivedPaise,50000);assert.equal(r.daySummary.invoices[0].bankReceivedPaise,0);assert.equal((await invoice()).duePaise,0);});
  await check('Account correction moves 500 from Cash to Bank and preserves invoice financial fields',async()=>{const before=await invoice();await changeReceiptAccount(db,identity,input);assert.deepEqual(await invoice(),before);assert.equal(await balance('Cash'),100000);assert.equal(await balance('Bank'),150000);const detail=await getInvoice(db,identity,'I','workspace');assert.equal(detail.invoice.serviceJobId,'JOB-LOCAL');assert.equal(detail.receipts[0].components[0].method,'UPI');assert.equal(detail.receipts[0].accountEditable,true);});
  await check('Cashbook, filtered totals and daily closing count corrected receipt once',async()=>{const r=await getAccountRegister(db,identity,{date});assert.equal(r.daySummary.invoices[0].cashReceivedPaise,0);assert.equal(r.daySummary.invoices[0].bankReceivedPaise,50000);assert.equal(r.daySummary.collections.totalPaise,50000);assert.equal(r.filterSummary.totalInPaise,50000);assert.equal(r.filterSummary.totalOutPaise,0);const closing=await getClosingDashboard(db,identity,date);assert.equal(closing.summary.cashReceiptsPaise,0);assert.equal(closing.summary.bankReceiptsPaise,50000);assert.equal(closing.accounts.cash.expectedClosingPaise,100000);assert.equal(closing.accounts.bank.expectedClosingPaise,150000);});
  await check('Retry is idempotent and stale version cannot alter corrected receipt',async()=>{await changeReceiptAccount(db,identity,input);assert.equal(await db.collection('accountMovements').countDocuments({tenantId}),3);await assert.rejects(changeReceiptAccount(db,identity,{...input,idempotencyKey:'stale'}),/changed/);});
  await check('Receipt reversal after reclassification reverses the corrected account',async()=>{await reverseCustomerReceipt(db,identity,{receiptId:receipt._id,reason:'Synthetic reversal',idempotencyKey:'reverse'});assert.equal(await balance('Cash'),100000);assert.equal(await balance('Bank'),100000);assert.equal((await invoice()).duePaise,50000);const r=await getAccountRegister(db,identity,{date});assert.equal(r.daySummary.invoices[0].cashReceivedPaise,0);assert.equal(r.daySummary.invoices[0].bankReceivedPaise,0);});
  await db.collection('enquiries').insertOne({_id:'E',tenantId,customerId:'C',enquiryNumber:'ENQ-LOCAL',status:'Open',version:1});
  await db.collection('quotations').insertMany(Array.from({length:23},(_,i)=>({_id:'Q'+i,tenantId,customerId:'C',quotationNumber:'Q-'+i,status:'Draft',version:1,totalPaise:50000,createdAt:new Date(1700000000000+i)})));
  await check('Quotation picker is customer-scoped, bounded and paginated',async()=>{const a=await enquiryQuotations(db,identity,'E',new URLSearchParams({available:'1'}));assert.equal(a.items.length,20);assert.equal(a.hasMore,true);const b=await enquiryQuotations(db,identity,'E',new URLSearchParams({available:'1',page:'2'}));assert.equal(b.items.length,3);assert.equal(b.hasMore,false);});
  await check('Existing quotation links in both directions without affecting stock or money',async()=>{await attachEnquiryQuotation(db,identity,'E',{quotationId:'Q0',expectedVersion:1,idempotencyKey:'link'});const linked=await enquiryQuotations(db,identity,'E',new URLSearchParams());assert.equal(linked.items.length,1);assert.equal(linked.items[0]._id,'Q0');assert.equal((await db.collection('quotations').findOne({_id:'Q0',tenantId})).sourceEnquiryId,'E');assert.equal(await balance('Cash'),100000);assert.equal(await db.collection('inventoryMovements').countDocuments({tenantId}),0);});
  const receipt2=await recordCustomerReceipt(db,identity,{customerId:'C',date,components:[{account:'Cash',method:'Cash',amountPaise:50000}],allocations:[{targetType:'Invoice',targetId:'I',amountPaise:50000}],idempotencyKey:'receipt2'});
  await check('Creating and editing a quotation retain its source enquiry without changing inventory',async()=>{
    await db.collection('invoiceTemplates').insertOne({_id:'TEMPLATE',tenantId,status:'Active'});
    await db.collection('templateRevisions').insertOne({_id:'REV',tenantId,templateId:'TEMPLATE',revision:1,snapshot:{fields:{},columns:[]}});
    const input={customerId:'C',invoiceKind:'Service',businessCategory:'Service',quotationDate:date,validUntil:date,inclusive:true,taxMode:'Intra-state',placeOfSupply:'Tamil Nadu',templateId:'TEMPLATE',templateRevision:1,enquiryId:'E',idempotencyKey:'new-quote',lines:[{clientLineKey:'LINE',lineType:'Service',description:'Sample repair',sac:'998713',quantity:1,unitRatePaise:50000,taxBasisPoints:0,taxTreatment:'NonGST'}]};
    const quote=await createQuotation(db,identity,input);assert.equal(quote.sourceEnquiryId,'E');
    await updateQuotation(db,identity,quote._id,{expectedVersion:1,quotation:{...input,enquiryId:undefined,idempotencyKey:'edit-quote'}});
    assert.equal((await db.collection('quotations').findOne({_id:quote._id,tenantId})).sourceEnquiryId,'E');
    await assert.rejects(createQuotation(db,identity,{...input,customerId:'OTHER',idempotencyKey:'wrong-enquiry-customer'}));
    assert.equal(await db.collection('inventoryMovements').countDocuments({tenantId}),0);
  });
  await check('Failure on the second account write rolls back the first debit and receipt edit',async()=>{
    await db.collection('tenantAccountBalances').updateOne({tenantId,account:'Bank'},{$set:{balancePaise:Number.MAX_SAFE_INTEGER}});
    const beforeCash=await balance('Cash');const count=await db.collection('accountMovements').countDocuments({tenantId});
    await assert.rejects(changeReceiptAccount(db,identity,{...input,receiptId:receipt2._id,idempotencyKey:'bank-overflow'}),/Insufficient or invalid Bank/);
    assert.equal(await balance('Cash'),beforeCash);assert.equal(await db.collection('accountMovements').countDocuments({tenantId}),count);
    assert.equal((await db.collection('customerReceipts').findOne({_id:receipt2._id,tenantId})).components[0].account,'Cash');
    await db.collection('tenantAccountBalances').updateOne({tenantId,account:'Bank'},{$set:{balancePaise:100000}});
  });
  await check('Insufficient old-account balance rolls back all writes in a real MongoDB transaction',async()=>{await db.collection('tenantAccountBalances').updateOne({tenantId,account:'Cash'},{$set:{balancePaise:0}});const count=await db.collection('accountMovements').countDocuments({tenantId});await assert.rejects(changeReceiptAccount(db,identity,{...input,receiptId:receipt2._id,idempotencyKey:'no-cash'}),/Insufficient/);assert.equal(await db.collection('accountMovements').countDocuments({tenantId}),count);assert.equal((await db.collection('customerReceipts').findOne({_id:receipt2._id,tenantId})).components[0].account,'Cash');});
  await check('Closed business day blocks changes and hides the edit action',async()=>{await db.collection('businessDayGates').updateOne({_id:'DAY-'+tenantId},{$set:{closedThrough:date}});await assert.rejects(changeReceiptAccount(db,identity,{...input,receiptId:receipt2._id,idempotencyKey:'closed'}),/closed/);const detail=await getInvoice(db,identity,'I','workspace');assert.equal(detail.receipts.find(row=>row._id===receipt2._id).accountEditable,false);});
  console.log(JSON.stringify({checks:results.length,scope:'Isolated localhost MongoDB transaction tests only'}));
} finally {await client.close();}
