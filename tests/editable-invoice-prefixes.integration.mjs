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
process.env.MONGODB_DB = 'itech_editable_prefix_test';
process.env.MONGODB_FALLBACK_URI = '';
let clock = '2027-03-31T06:00:00.000Z';
class ClockDate extends Date {constructor(...args){super(...(args.length ? args : [clock]));} static now(){return new Date(clock).getTime();}}
const cache = new Map();
function load(file) {
  file = path.resolve(root, file);
  if (!path.extname(file)) file += '.ts';
  if (cache.has(file)) return cache.get(file).exports;
  const module = {exports: {}};
  cache.set(file, module);
  const code = transformSync(readFileSync(file, 'utf8'), {filename: file,
    jsc: {parser: {syntax: 'typescript', tsx: file.endsWith('.tsx')}, target: 'es2022'}, module: {type: 'commonjs'}}).code;
  const context = {Date: ClockDate, module, exports: module.exports, process, console, Buffer, URL, Request, Response,
    setTimeout, clearTimeout, structuredClone, globalThis,
    require(specifier) {
      if (specifier === 'server-only') return {};
      if (specifier === '@/server/auth') return {endpoint: fn => fn(), requireIdentity: async () => identity};
      if (specifier === '@/server/db') return {...load('server/db.ts'), database: async () => db};
      if (specifier.startsWith('.')) return load(path.resolve(path.dirname(file), specifier));
      if (specifier.startsWith('@/')) return load(specifier.slice(2));
      return require(specifier);
    }};
  vm.runInNewContext(code, context, {filename: file});
  return module.exports;
}
const client=await MongoClient.connect(process.env.MONGODB_URI,{serverSelectionTimeoutMS:5000});
globalThis.itechMongo=Promise.resolve(client);
const db=client.db(process.env.MONGODB_DB);
assert.equal(db.databaseName,'itech_editable_prefix_test');
const tenantId='PREFIX-LOCAL',identity={tenantId,userId:'000000000000000000000001',sessionId:'local'};
const {ObjectId}=require('mongodb');
const results=[];async function check(name,fn){await fn();results.push(name);console.log('PASS',name);}
const numbering=load('server/invoice-number-settings.ts'),sales=load('server/sales-service.ts'),lifecycle=load('server/invoice-lifecycle.ts');
const {todayInKolkata}=load('server/purchase-schema.ts');
const row=async(type='Invoice',who=identity)=>(await numbering.getInvoiceNumberSettings(db,who)).series.find(s=>s.type===type);
async function set(type,prefix,next){const previous=await row(type);return numbering.setInvoiceStartingNumber(db,identity,{type,prefix,next,expectedNext:previous.next,expectedPrefix:previous.prefix,expectedVersion:previous.version});}
async function transaction(fn){const session=client.startSession();try{return await session.withTransaction(()=>fn(session));}finally{await session.endSession();}}
const draftInput=(key,kind='Sale',nonGst=false)=>({customerId:'C',invoiceKind:kind,businessCategory:kind==='Service'?'Service':'NewGoods',invoiceDate:todayInKolkata(),inclusive:true,taxMode:'Intra-state',placeOfSupply:'Tamil Nadu',templateId:'TPL',templateRevision:1,idempotencyKey:key,lines:[{clientLineKey:'LINE',lineType:kind==='Service'?'Service':'Charge',description:'Synthetic billing item',sac:'998713',quantity:1,unitRatePaise:50000,taxBasisPoints:nonGst?0:1800,taxTreatment:nonGst?'NonGST':'Taxable',directCostPaise:10000,directCostConfirmed:true}]});
const issue=async draft=>sales.issueInvoice(db,identity,{draftId:draft._id,expectedVersion:draft.version,idempotencyKey:'issue-'+draft._id});
try{
 for(const name of await db.listCollections().toArray())await db.collection(name.name).deleteMany({tenantId:{$in:[tenantId,'PREFIX-OPEN','PREFIX-OTHER','PREFIX-RESERVED','PREFIX-IMPORTED']}});
 await db.collection('invoiceNumberSeries').createIndex({tenantId:1,type:1},{unique:true});await db.collection('invoiceNumberSeries').createIndex({tenantId:1,prefix:1},{unique:true});await db.collection('invoiceNumberPrefixes').createIndex({tenantId:1,prefix:1},{unique:true});
 await db.collection('invoices').createIndex({tenantId:1,invoiceNumber:1},{unique:true,partialFilterExpression:{status:'Issued',invoiceNumber:{$type:'string',$gt:''}}});
 await db.collection('idempotencyOperations').createIndex({tenantId:1,idempotencyKey:1},{unique:true});
 await db.collection('companySettings').insertOne({_id:'S',tenantId,name:'Local shop',phone:'9999999999',address:'Test road',state:'Tamil Nadu',stateCode:'33',postalCode:'636001',gst:'33ABCDE1234F1Z5',phase3Migration:{status:'Completed',version:2}});
 await db.collection('openingSetups').insertOne({_id:'O',tenantId,status:'Finalized',cutoffDate:'2027-03-30',openingCashPaise:100000,openingBankPaise:100000});
 await db.collection('tenantAccountBalances').insertMany([{_id:'CASH',tenantId,account:'Cash',balancePaise:100000,version:1},{_id:'BANK',tenantId,account:'Bank',balancePaise:100000,version:1}]);
 await db.collection('customers').insertOne({_id:'C',tenantId,name:'Local buyer',status:'Active',financialVersion:1});
 await db.collection('authUsers').insertOne({_id:new ObjectId(identity.userId),tenantId,verified:true,disabled:false,invoiceCorrectionsAllowed:true});
 await db.collection('invoiceTemplates').insertOne({_id:'TPL',tenantId,status:'Active'});await db.collection('templateRevisions').insertOne({_id:'TPL-1',tenantId,templateId:'TPL',revision:1,snapshot:{fields:{taxes:true,taxSummary:true},columns:[]}});
 await db.collection('tenantCounters').insertMany([['Invoice',260],['ServiceInvoice',2305],['NonGstInvoice',2]].map(([type,currentValue])=>({_id:`CNT-${tenantId}-${type}-2026-2027`,tenantId,sequenceType:type,year:'2026-2027',currentValue})));
 const old={_id:'OLD',tenantId,status:'Issued',invoiceNumber:'INV-26-27-0260',financialYear:'2026-2027',issuedSnapshot:{invoiceNumber:'INV-26-27-0260',totalPaise:50000},totalPaise:50000};
 await db.collection('invoices').insertOne(old);
 await check('read-only preview adopts all existing counters without creating new configuration',async()=>{const data=await numbering.getInvoiceNumberSettings(db,identity);assert.equal(data.series[0].preview,'INV-26-27-0261');assert.equal(data.series[1].preview,'SRV-26-27-2306');assert.equal(data.series[2].preview,'NG-26-27-0003');await numbering.getInvoiceNumberSettings(db,identity);assert.equal(await db.collection('invoiceNumberSeries').countDocuments({tenantId}),0);assert.equal(await db.collection('invoiceNumberPrefixes').countDocuments({tenantId}),0);});
 await check('a custom prefix cannot steal another unconfigured legacy series prefix',async()=>{
  await assert.rejects(set('ServiceInvoice','INV-26-27',2306),/already uses this prefix/);
  assert.equal(await db.collection('invoiceNumberSeries').countDocuments({tenantId}),0);
 });
 await check('legacy reserved positions survive switching away before any issue',async()=>{
  const who={...identity,tenantId:'PREFIX-RESERVED'};
  await db.collection('tenantCounters').insertOne({_id:'LEGACY-RESERVE',tenantId:who.tenantId,sequenceType:'Invoice',year:'2026-2027',currentValue:999});
  let current=await row('Invoice',who);
  await numbering.setInvoiceStartingNumber(db,who,{type:'Invoice',prefix:'NEWPREFIX',next:1,expectedNext:current.next,expectedVersion:current.version});
  current=await row('Invoice',who);
  await assert.rejects(numbering.setInvoiceStartingNumber(db,who,{type:'Invoice',prefix:'INV-26-27',next:1,expectedNext:current.next,expectedVersion:current.version}),/next available number 1000/);
 });
 await check('editable prefixes preserve next sequences and normalize casing',async()=>{await set('Invoice','itech-sale',261);await set('ServiceInvoice','REPAIR',2306);await set('NonGstInvoice','CASHBILL',3);assert.equal((await row()).preview,'ITECH-SALE-0261');assert.equal((await row('ServiceInvoice')).preview,'REPAIR-2306');});
 let sale,service,ng;
 await check('saving drafts consumes no number; all three tax/category series issue correctly',async()=>{sale=await sales.createInvoiceDraft(db,identity,draftInput('draft-sale'));service=await sales.createInvoiceDraft(db,identity,draftInput('draft-service','Service'));ng=await sales.createInvoiceDraft(db,identity,draftInput('draft-ng','Service',true));assert.equal((await row()).next,261);assert.equal((await row('ServiceInvoice')).next,2306);assert.equal((await row('NonGstInvoice')).next,3);assert.equal((await issue(sale)).invoiceNumber,'ITECH-SALE-0261');assert.equal((await issue(service)).invoiceNumber,'REPAIR-2306');assert.equal((await issue(ng)).invoiceNumber,'CASHBILL-0003');});
 await check('duplicate retries do not consume another sequence',async()=>{assert.equal((await issue(sale)).invoiceNumber,'ITECH-SALE-0261');assert.equal((await row()).next,262);});
 await check('used and archived numbers are rejected when saving',async()=>{const before=await row();await assert.rejects(set('Invoice','ITECH-SALE',261),/already used/);await assert.rejects(set('Invoice','INV-26-27',260),/already used/);assert.equal((await row()).next,before.next);});
 await check('a prefix used before cannot restart below its previous reserved position',async()=>{await set('Invoice','TEMP',1);await assert.rejects(set('Invoice','ITECH-SALE',1),/next available number 262/);await set('Invoice','ITECH-SALE',262);});
 await check('stale same-next settings save is detected by version',async()=>{const before=await row();await set('Invoice',before.prefix,before.next);await assert.rejects(numbering.setInvoiceStartingNumber(db,identity,{type:'Invoice',prefix:'STALE',next:1,expectedNext:before.next,expectedVersion:before.version,expectedPrefix:before.prefix}),/numbering changed/);});
 await check('two active series cannot share one prefix',async()=>{await assert.rejects(set('ServiceInvoice','ITECH-SALE',262),/another invoice series/i);});
 await check('financial year changes without resetting or renaming any series',async()=>{const before=(await numbering.getInvoiceNumberSettings(db,identity)).series.map(r=>({type:r.type,prefix:r.prefix,next:r.next}));clock='2027-04-01T06:00:00Z';const after=await numbering.getInvoiceNumberSettings(db,identity);assert.equal(after.year,'2027-2028');assert.deepEqual(after.series.map(r=>({type:r.type,prefix:r.prefix,next:r.next})),before);const draft=await sales.createInvoiceDraft(db,identity,draftInput('new-fiscal-year'));const posted=await issue(draft);assert.equal(posted.invoiceNumber,'ITECH-SALE-0262');assert.equal((await db.collection('invoices').findOne({_id:draft._id,tenantId})).financialYear,'2027-2028');});
 await check('unconfigured legacy series keeps the previous year after rollover, including imported archived bills',async()=>{
  const who={...identity,tenantId:'PREFIX-IMPORTED'};
  await db.collection('invoices').insertOne({_id:'IMPORTED-OLD',tenantId:who.tenantId,archivedInvoiceNumber:'INV-2026-2027-0280',invoiceDate:'2027-03-31'});
  const preview=await row('Invoice',who);assert.equal(preview.preview,'INV-26-27-0281');assert.equal(await db.collection('invoiceNumberSeries').countDocuments({tenantId:who.tenantId}),0);
 });
 await check('same prefix can be used independently by another company',async()=>{const who={...identity,tenantId:'PREFIX-OTHER'};const current=await row('Invoice',who);await numbering.setInvoiceStartingNumber(db,who,{type:'Invoice',prefix:'ITECH-SALE',next:1,expectedNext:current.next,expectedVersion:current.version,expectedPrefix:current.prefix});assert.equal((await row('Invoice',who)).preview,'ITECH-SALE-0001');});
 await check('9999 continues to 10000 without wrapping',async()=>{await set('Invoice','RUN',9999);assert.equal(await transaction(s=>numbering.allocateInvoiceNumber(db,tenantId,'Invoice',s)),'RUN-9999');assert.equal(await transaction(s=>numbering.allocateInvoiceNumber(db,tenantId,'Invoice',s)),'RUN-10000');});
 await check('printed-number length limit rolls back allocation',async()=>{await set('Invoice','ABCDEFGHIJK',9999);assert.equal(await transaction(s=>numbering.allocateInvoiceNumber(db,tenantId,'Invoice',s)),'ABCDEFGHIJK-9999');await assert.rejects(transaction(s=>numbering.allocateInvoiceNumber(db,tenantId,'Invoice',s)),/limit reached/);assert.equal((await row()).next,10000);assert.equal((await row()).preview,null);});
 await check('failed issue rolls back payments and leaves the draft and sequence unchanged',async()=>{await set('Invoice','BLOCK',1);await db.collection('invoices').insertOne({_id:'BLOCKER',tenantId,archivedInvoiceNumber:'BLOCK-0001'});const draft=await sales.createInvoiceDraft(db,identity,draftInput('blocked-draft'));const before=await db.collection('tenantAccountBalances').findOne({tenantId,account:'Cash'});await assert.rejects(sales.issueInvoice(db,identity,{draftId:draft._id,expectedVersion:draft.version,idempotencyKey:'blocked-issue',paymentComponents:[{account:'Cash',method:'Cash',amountPaise:50000}]}),/already used/);assert.equal((await db.collection('invoices').findOne({_id:draft._id,tenantId})).status,'Draft');assert.equal((await db.collection('tenantAccountBalances').findOne({tenantId,account:'Cash'})).balancePaise,before.balancePaise);assert.equal((await row()).next,1);await db.collection('invoices').deleteOne({_id:'BLOCKER',tenantId});});
 await check('concurrent issues receive distinct consecutive numbers',async()=>{const a=await sales.createInvoiceDraft(db,identity,draftInput('concurrent-a')),b=await sales.createInvoiceDraft(db,identity,draftInput('concurrent-b'));const results=await Promise.all([issue(a),issue(b)]);assert.deepEqual(results.map(r=>r.invoiceNumber).sort(),['BLOCK-0001','BLOCK-0002']);assert.equal((await row()).next,3);});
 await check('cancelled custom number reuse retains the old snapshot and leaves normal next number unchanged',async()=>{
  const draft=await sales.createInvoiceDraft(db,identity,draftInput('reuse-source'));const posted=await issue(draft);let original=await db.collection('invoices').findOne({_id:draft._id,tenantId});
  // Synthetic charge fixture has its profit reviewed before cancellation.
  await db.collection('invoices').updateOne({_id:draft._id,tenantId},{$set:{manualProfitPaise:10000}});
  await lifecycle.cancelIssuedInvoice(db,identity,draft._id,{expectedVersion:original.version,goodsNotDelivered:true,reason:'Synthetic wrong item',idempotencyKey:'cancel-custom-number'});
  original=await db.collection('invoices').findOne({_id:draft._id,tenantId});const snapshot=JSON.stringify(original.issuedSnapshot);
  const replacement=await lifecycle.createReplacementDraft(db,identity,draft._id,{expectedVersion:original.version,reuseNumberConfirmed:true,idempotencyKey:'reuse-custom-number'});
  const revised=await sales.updateInvoiceDraft(db,identity,replacement.invoiceId,{expectedVersion:1,draft:draftInput('reuse-edit')});
  const before=await row();const result=await sales.issueInvoice(db,identity,{draftId:replacement.invoiceId,expectedVersion:revised.version,idempotencyKey:'reuse-issue'});assert.equal(result.invoiceNumber,posted.invoiceNumber);assert.equal((await row()).next,before.next);
  original=await db.collection('invoices').findOne({_id:draft._id,tenantId});assert.equal(original.archivedInvoiceNumber,posted.invoiceNumber);assert.equal(JSON.stringify(original.issuedSnapshot),snapshot);assert.equal(original.isCancelled,true);
 });
 await check('pre-existing issued invoice remains byte-for-byte unchanged',async()=>{assert.deepEqual(await db.collection('invoices').findOne({_id:'OLD',tenantId}),old);});
 await check('opening draft stores prefixes without consuming numbers; finalization applies all three atomically',async()=>{
  const who={tenantId:'PREFIX-OPEN',userId:identity.userId,sessionId:'opening'};await db.collection('companySettings').insertOne({_id:'OPENSET',tenantId:who.tenantId,name:'Opening shop',phone:'9999999999',address:'Test road',state:'Tamil Nadu',stateCode:'33',postalCode:'636001'});
  const masters=load('server/master-service.ts');const initial=await numbering.getInvoiceNumberSettings(db,who);const versions=Object.fromEntries(initial.series.map(r=>[r.type,r.version]));
  const payload={cutoffDate:'2027-03-31',openingCashPaise:500000,openingBankPaise:1500000,draftReceivables:[],draftPayables:[],draftStockLots:[],invoiceNumbering:{year:'2027-2028',prefixes:{Invoice:'OPENINV',ServiceInvoice:'OPENSRV',NonGstInvoice:'OPENNG'},next:{Invoice:10,ServiceInvoice:20,NonGstInvoice:30},versions}};
  const saved=await masters.saveOpeningDraft(who,payload);assert.equal(saved.invoiceNumbering.prefixes.Invoice,'OPENINV');assert.equal((await row('Invoice',who)).next,1);
  await masters.finalizeOpeningSetup(who,{expectedDraftVersion:saved.draftVersion});assert.equal((await row('Invoice',who)).preview,'OPENINV-0010');assert.equal((await row('NonGstInvoice',who)).preview,'OPENNG-0030');
  const opening=await db.collection('openingSetups').findOne({tenantId:who.tenantId});assert.equal(opening.openingCashPaise,500000);assert.equal(opening.openingBankPaise,1500000);
 });
 await check('stock-lot API shows actual supplier GST and labels opening estimates without changing costs',async()=>{
  await db.collection('products').insertOne({_id:'PRICE-PRODUCT',tenantId,name:'Synthetic cabinet',taxBasisPoints:2800});
  await db.collection('purchases').insertOne({_id:'PRICE-PURCHASE',tenantId,purchaseNumber:'PUR-LOCAL',paymentStatus:'Paid',lines:[{lineId:'PRICE-LINE',quantityOrdered:2,taxableBasePaise:200000,totalPaise:236000,taxBasisPoints:1800}]});
  const rows=[{_id:'PRICE-LOT',purchaseId:'PRICE-PURCHASE',purchaseLineId:'PRICE-LINE',costPaise:118000,costBasis:'IncludingGST',lotType:'Purchase'},
   {_id:'PRICE-OPEN',costPaise:100000,costBasis:'ExcludingRecoverableGST',lotType:'Opening'},
   {_id:'PRICE-UNKNOWN',costPaise:100000,lotType:'Adjustment'}].map(row=>({...row,tenantId,productId:'PRICE-PRODUCT',quantityReceived:2,quantitySellable:2,receivedDate:'2027-04-01'}));
  await db.collection('stockLots').insertMany(rows);const before=await db.collection('stockLots').find({tenantId,productId:'PRICE-PRODUCT'}).sort({_id:1}).toArray();
  const {GET}=load('app/api/inventory/lots/route.ts');const response=await GET(new Request('http://localhost/api/inventory/lots?productId=PRICE-PRODUCT'));
  const actual=response.records.find(row=>row._id==='PRICE-LOT').purchasePricing;assert.equal(actual.includingGstPaise,118000);assert.equal(actual.taxBasisPoints,1800);assert.equal(actual.estimated,false);
  assert.equal(response.records.find(row=>row._id==='PRICE-OPEN').purchasePricing.includingGstPaise,128000);assert.equal(response.records.find(row=>row._id==='PRICE-OPEN').purchasePricing.estimated,true);
  assert.equal(response.records.find(row=>row._id==='PRICE-UNKNOWN').purchasePricing,null);assert.deepEqual(await db.collection('stockLots').find({tenantId,productId:'PRICE-PRODUCT'}).sort({_id:1}).toArray(),before);
 });
 console.log(JSON.stringify({checks:results.length,scope:'Isolated localhost MongoDB only; clock explicitly simulated'}));
}finally{await client.close();}
