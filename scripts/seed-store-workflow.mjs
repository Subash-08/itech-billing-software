import {createRequire} from 'node:module';
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(root + '/package.json');
const {MongoClient, BSON} = require('mongodb');
const {transformSync} = require('next/dist/build/swc');
const args = process.argv.slice(2);
const option = name => args[args.indexOf(name) + 1];
const trial = args.includes('--trial');
if (!args.includes('--apply') || !args.includes('--confirmed-test-history') || !args.includes('--backup')) {
  throw new Error('Requires --apply --confirmed-test-history --backup <tenant backup directory>; use --trial for localhost rehearsal.');
}
const backup = path.resolve(option('--backup'));
const manifest = BSON.EJSON.parse(readFileSync(path.join(backup, 'manifest.json'), 'utf8'), {relaxed:false});
if (manifest.email !== 'subashm0812@gmail.com' || manifest.database !== 'itech_dev') throw new Error('Unexpected backup identity.');
if (trial) {
  process.env.MONGODB_URI = 'mongodb://127.0.0.1:27029/?replicaSet=seed-validation';
  process.env.MONGODB_DB = 'itech_seed_rehearsal';
  process.env.MONGODB_FALLBACK_URI = '';
} else {
  process.loadEnvFile(path.join(root, '.env.local'));
  if (option('--confirm-tenant') !== manifest.tenantId) throw new Error('Explicit target tenant confirmation required.');
  if ((process.env.MONGODB_DB || 'itech_dev') !== manifest.database) throw new Error('Database differs from reviewed backup.');
}
const runId = 'STORE-SEED-DEC26-V1';
const scenarioRevision = 2;
const tag = 'SEED DEC26';
const tenantId = manifest.tenantId;
const client = await MongoClient.connect(process.env.MONGODB_URI, {serverSelectionTimeoutMS:10000});
globalThis.itechMongo = Promise.resolve(client);
const db = client.db(process.env.MONGODB_DB || 'itech_dev');
let clock = null;
const NativeDate = Date;
class ScenarioDate extends NativeDate {
  constructor(...values) {super(...(values.length ? values : [clock ?? NativeDate.now()]));}
  static now() {return clock ?? NativeDate.now();}
}
const onDate = date => {clock = NativeDate.parse(date + 'T12:00:00+05:30');};
const cache = new Map();
function load(file) {
  file = path.resolve(root, file); if (!path.extname(file)) file += '.ts';
  if (cache.has(file)) return cache.get(file).exports;
  const module = {exports:{}}; cache.set(file,module);
  const code = transformSync(readFileSync(file,'utf8'), {filename:file,jsc:{parser:{syntax:'typescript'},target:'es2022'},module:{type:'commonjs'}}).code;
  vm.runInNewContext(code, {module,exports:module.exports,process,console,Buffer,URL,Request,Response,Date:ScenarioDate,
    setTimeout,clearTimeout,structuredClone,globalThis,require(specifier) {
      if (specifier==='server-only') return {};
      if (specifier.startsWith('.')) return load(path.resolve(path.dirname(file),specifier));
      if (specifier.startsWith('@/')) return load(specifier.slice(2));
      return require(specifier);
    }}, {filename:file});
  return module.exports;
}
const identity = {userId:manifest.userId,tenantId,sessionId:'operator-authorized-seed',profitUntil:new NativeDate('2027-12-31')};
const key = name => `${runId}:${name}`;
const references = {};
const resultDir = path.dirname(backup);
mkdirSync(resultDir,{recursive:true});
async function step(name, task) {
  const _id = key(name);
  const prior = await db.collection('seedRunSteps').findOne({_id,tenantId});
  if (prior) return prior.result;
  const result = await task();
  await db.collection('seedRunSteps').insertOne({_id,tenantId,runId,name,result:result ?? null,createdAt:new NativeDate()});
  console.log('DONE',name);
  return result;
}
try {
  if (trial && !(await db.collection('tenants').findOne({_id:tenantId}))) {
    for (const name of Object.keys(manifest.collections)) {
      const rows = BSON.EJSON.parse(readFileSync(path.join(backup,name+'.json'),'utf8'),{relaxed:false});
      if (rows.length) await db.collection(name).insertMany(rows);
    }
    await db.collection('authUsers').insertOne(manifest.account);
  }
  const existingRun = await db.collection('seedRuns').findOne({_id:runId,tenantId});
  if (existingRun?.status === 'Complete' && existingRun.scenarioRevision === scenarioRevision) {console.log('Seed already completed; no duplicate records added.'); process.exitCode=0;}
  else {
  if (!existingRun) {
    const gate = await db.collection('businessDayGates').findOne({tenantId});
    if (gate?.closedThrough !== '2026-10-15' || gate.version !== 101) throw new Error('Company changed since review. Re-audit before seeding.');
    const originalClosings = await db.collection('dailyClosings').find({tenantId}).sort({date:1}).toArray();
    await db.collection('seedRuns').insertOne({_id:runId,tenantId,status:'Running',createdAt:new NativeDate(),
      backupPath:backup,originalClosingIds:originalClosings.map(row=>row._id),originalClosingJson:BSON.EJSON.stringify(originalClosings)});
  }
  const master = load('server/master-service.ts'), ms = load('server/master-schema.ts');
  const purchase = load('server/purchase-service.ts'), ps = load('server/purchase-schema.ts');
  const sales = load('server/sales-service.ts'), ledger = load('server/customer-ledger.ts');
  const closing = load('server/closing-service.ts'), money = load('server/money-service.ts');
  const correction = load('server/invoice-corrections.ts'), lifecycle = load('server/invoice-lifecycle.ts');
  const returns = load('server/sales-returns.ts'), jobs = load('server/service-job-service.ts');
  const enquiries = load('server/enquiry-service.ts'), warranty = load('server/warranties.ts');
  const template = await db.collection('invoiceTemplates').findOne({tenantId,status:'Active',name:'Tally'});
  if (!template) throw new Error('Reviewed active template unavailable.');
  const templateId=template._id, templateRevision=template.currentRevision;
  const get = (collection,id) => db.collection(collection).findOne({_id:id,tenantId});
  async function closeDay(date) {
    if (await db.collection('dailyClosings').findOne({tenantId,date})) return;
    const activity = await closing.checkDayActivity(db,tenantId,date);
    const review = await closing.getClosingDashboard(db,identity,date);
    if (review.pendingProfitCount) throw new Error(`Unreviewed profit on ${date}`);
    await step('close-'+date,()=>closing.closeBusinessDay(db,identity,date,{holiday:!activity.hasActivity,
      cashCountPaise:review.accounts.cash.expectedClosingPaise,bankCountPaise:review.accounts.bank.expectedClosingPaise,
      reviewVersion:review.gateVersion,note:`${tag}: calculated test reconciliation; not a verified physical count.`,idempotencyKey:key('close-'+date)}));
  }
  // Only the explicitly approved unresolved historical test profit is supplied.
  onDate('2026-10-16');
  await step('historical-service-profit',()=>closing.saveProfitEntries(db,identity,'2026-10-16',{
    entries:[{id:'INV-MVAH5FS3-3EB',type:'Invoice',profitPaise:332203}]}));
  // Reconcile every gap in chronological order. No activity date is a holiday.
  for (let date='2026-10-16';date<'2026-12-10';date=closing.nextCalendarDay(date)) {
    onDate(date); await closeDay(date);
  }
  onDate('2026-12-10');
  const customer = async (suffix,phone) => step('customer-'+suffix, async()=>await db.collection('customers').findOne({tenantId,name:`${tag} ${suffix}`}) || master.createCustomer(identity,ms.CustomerInputSchema.parse({name:`${tag} ${suffix}`,phone,address:'Sample address, Salem',details:{state:'Tamil Nadu',stateCode:'33',postalCode:'636001'}})));
  const retail=await customer('Retail customer','9000000101'), wholesale=await customer('Wholesale customer','9000000102'), repair=await customer('Service customer','9000000103');
  const supplier = async suffix => step('supplier-'+suffix,async()=>await db.collection('suppliers').findOne({tenantId,name:`${tag} ${suffix}`}) || master.createSupplier(identity,ms.SupplierInputSchema.parse({name:`${tag} ${suffix}`,phone:suffix==='Alpha supplier'?'9000000201':'9000000202',terms:7,address:'Sample supplier, Salem'})));
  const alpha=await supplier('Alpha supplier'), beta=await supplier('Beta supplier');
  const product = async (name,category,cost,sell,tracked,condition='New',tax=1800) => step('product-'+name,async()=>await db.collection('products').findOne({tenantId,name:`${tag} ${name}`}) || master.createProduct(identity,ms.ProductInputSchema.parse({name:`${tag} ${name}`,description:'Synthetic store workflow sample',category,brand:'Sample',model:name,condition,hsn:'84713010',costPaise:cost,sellingPricePaise:sell,taxBasisPoints:tax,isSerialTracked:tracked,low:1,warranty:12})));
  const laptop=await product('Laptop','Laptops',3000000,5000000,true);
  const mouse=await product('Mouse','Mouse',50000,80000,false);
  const ssd=await product('SSD','Storage',200000,350000,true);
  const used=await product('Used laptop','Laptops',1800000,2500000,true,'Used',0);
  const printer=await product('Printer','Printers',700000,1000000,true);
  const makePurchase = async(name,sup,lines,inclusive=false,receive=true)=>step('purchase-'+name,async()=>{
    const doc=await purchase.createPurchase(db,identity,ps.CreatePurchaseSchema.parse({supplierId:sup._id,orderDate:ps.todayInKolkata(),dueDate:ps.todayInKolkata()>'2026-12-16'?'2026-12-24':'2026-12-16',supplierInvoiceNumber:`SEED-DEC26-${name}`,supplierInvoiceDate:ps.todayInKolkata(),inclusive,postImmediately:true,notes:tag,lines}));
    return doc;
  });
  const p1=await makePurchase('A',alpha,[{productId:laptop._id,quantityOrdered:5,unitCostPaise:3000000},{productId:mouse._id,quantityOrdered:20,unitCostPaise:50000}]);
  const p2=await makePurchase('B',beta,[{productId:ssd._id,quantityOrdered:4,unitCostPaise:236000},{productId:used._id,quantityOrdered:2,unitCostPaise:1800000,taxBasisPoints:0}],true);
  const p3=await makePurchase('PENDING',alpha,[{productId:printer._id,quantityOrdered:1,unitCostPaise:700000}]);
  await step('receive-A',()=>purchase.receivePurchaseStock(db,identity,p1._id,ps.ReceiveStockSchema.parse({receiptDate:'2026-12-10',idempotencyKey:key('receive-A'),notes:tag,lines:p1.lines.map(line=>({lineId:line.lineId,quantityReceived:line.quantityOrdered,serials:line.productId===laptop._id?[1,2,3,4,5].map(n=>`SEED-LAP-${n}`):[]}))})));
  await step('receive-B',()=>purchase.receivePurchaseStock(db,identity,p2._id,ps.ReceiveStockSchema.parse({receiptDate:'2026-12-10',idempotencyKey:key('receive-B'),notes:tag,lines:p2.lines.map(line=>({lineId:line.lineId,quantityReceived:line.quantityOrdered,serials:line.productId===ssd._id?[1,2,3,4].map(n=>`SEED-SSD-${n}`):[1,2].map(n=>`SEED-USED-${n}`)}))})));
  const lots={}; for(const prod of [laptop,mouse,ssd,used]) lots[prod._id]=await db.collection('stockLots').findOne({tenantId,productId:prod._id,purchaseId:{$in:[p1._id,p2._id]}});
  const line = (prod,quantity,rate,serials=[],tax=prod.taxBasisPoints)=>({lineType:'Product',clientLineKey:'seed-'+prod._id,description:prod.name,productId:prod._id,hsn:prod.hsn,quantity,unitRatePaise:rate,taxBasisPoints:tax,taxTreatment:tax?'Taxable':'NonGST',warrantyMonths:12,stockAllocations:[{lotId:lots[prod._id]._id,quantity,serials}]});
  const base = (cust,lines,extra={})=>({customerId:cust._id,invoiceKind:'Sale',businessCategory:'NewGoods',invoiceDate:ps.todayInKolkata(),inclusive:true,taxMode:'Intra-state',placeOfSupply:'Tamil Nadu',templateId,templateRevision,notes:tag,lines,...extra});
  const issue = async(name,cust,lines,payments=[],extra={})=>step('invoice-'+name,async()=>{
    const draft=await sales.createInvoiceDraft(db,identity,base(cust,lines,{...extra,idempotencyKey:key('draft-'+name)}));
    await sales.issueInvoice(db,identity,{draftId:draft._id,expectedVersion:draft.version,idempotencyKey:key('issue-'+name),paymentComponents:payments});
    return get('invoices',draft._id);
  });
  const expense = (name,amount,account='Cash')=>step('expense-'+name,()=>money.recordMoneyOut(db,identity,{date:ps.todayInKolkata(),account,method:account==='Cash'?'Cash':'UPI',amountPaise:amount,category:'Expense',subCategory:name==='internet'?'InternetAndPhone':'TeaAndRefreshments',reason:`${tag} ${name}`,idempotencyKey:key('expense-'+name)}));
  await expense('refreshments',15000);
  await closeDay('2026-12-10');

  onDate('2026-12-11');
  const a=await issue('A',retail,[line(laptop,1,5000000,['SEED-LAP-1'])]);
  const receipt = (name,bill,amount,account='Cash')=>step('receipt-'+name,()=>ledger.recordCustomerReceipt(db,identity,{customerId:bill.customerId,date:ps.todayInKolkata(),components:[{account,method:account==='Cash'?'Cash':'UPI',amountPaise:amount}],allocations:[{targetType:'Invoice',targetId:bill._id,amountPaise:amount}],notes:tag,idempotencyKey:key('receipt-'+name)}));
  await receipt('A-cash',a,3000000);await receipt('A-bank',a,1800000,'Bank');
  const m=await issue('MOUSE',retail,[line(mouse,2,80000)],[{account:'Cash',method:'Cash',amountPaise:160000}]);
  const paySupplier=(name,sup,amount)=>step('supplier-payment-'+name,async()=>{
    const bills=await load('server/supplier-payment-plan.ts').getSupplierPaymentBills(db,tenantId,sup._id);
    const plan=load('lib/supplier-payment-plan.ts').planSupplierPayment(bills,amount);
    return purchase.recordSupplierPayment(db,identity,ps.RecordSupplierPaymentSchema.parse({supplierId:sup._id,date:ps.todayInKolkata(),allocationMode:'OldestFirst',allocations:plan.allocations,components:[{account:'Bank',method:'UPI',amountPaise:amount}],notes:tag,idempotencyKey:key('supplier-pay-'+name)}));
  });
  await paySupplier('alpha-part',alpha,1000000);
  await closeDay('2026-12-11');

  onDate('2026-12-12');
  await step('discount-A',async()=>{const bill=await get('invoices',a._id);return correction.correctInvoice(db,identity,a._id,{action:'apply',expectedVersion:bill.version,amountAdjustmentPaise:-200000,taxPolicy:'Commercial',lineId:bill.lines[0].lineId,reason:tag+' agreed reduction after partial payment',idempotencyKey:key('discount-A')});});
  const u=await issue('USED',retail,[line(used,1,2500000,['SEED-USED-1'],0)],[{account:'Bank',method:'UPI',amountPaise:1000000}],{businessCategory:'UsedGoods'});
  for(const [i,source] of ['Walk-in','Facebook','WhatsApp','Instagram','Referral','Website'].entries()) await step('enquiry-'+i,async()=>await db.collection('enquiries').findOne({tenantId,requirement:`${tag} enquiry ${i}`}) || enquiries.createEnquiry(db,identity,{customerId:(i%2?wholesale:retail)._id,source,category:i===5?'Custom PC build':'New laptop',requirement:`${tag} enquiry ${i}`,budgetPaise:6000000,followUpDate:i===0?'2026-12-16':'2026-12-20',notes:tag}));
  const quote=await step('quotation-sent',()=>sales.createQuotation(db,identity,{...base(wholesale,[line(laptop,1,5500000)]),quotationDate:ps.todayInKolkata(),validUntil:'2026-12-24',idempotencyKey:key('quote-sent')}));
  await step('quotation-share',()=>sales.shareQuotation(db,identity,quote._id,{expectedVersion:quote.version,channel:'Manual',idempotencyKey:key('quote-share')}));
  const job=await step('service-job',()=>jobs.createServiceJob(db,identity,{customerId:repair._id,device:{type:'Laptop',brand:'Sample Dell',model:'Service demonstration',serialNumber:'SEED-SERVICE-1',accessories:'Adapter, bag',conditionNotes:tag},reportedProblem:'Slow performance and faulty SSD',initialEstimatePaise:600000,idempotencyKey:key('job-create')}));
  await step('job-diagnose',async()=>{const j=await get('serviceJobs',job._id);return jobs.updateServiceJobStatus(db,identity,j._id,{status:'Diagnosing',expectedVersion:j.version,notes:tag});});
  await closeDay('2026-12-12');

  onDate('2026-12-13');
  const mouseReturn=await step('customer-return-mouse',()=>returns.createCustomerReturn(db,identity,{invoiceId:m._id,invoiceLineId:m.lines[0].lineId,quantity:1,date:ps.todayInKolkata(),reason:tag+' unused mouse returned',stockDisposition:'RestockSellable',settlement:'CustomerCredit',idempotencyKey:key('return-mouse')}));
  await step('apply-return-credit',async()=>{const ret=await db.collection('customerReturns').findOne({tenantId,invoiceId:m._id});const adv=await db.collection('customerAdvances').findOne({tenantId,sourceId:ret._id});assert.equal(adv.remainingAmountPaise,ret.refundPaise);return ledger.allocateCustomerAdvance(db,identity,{advanceId:adv._id,expectedVersion:adv.version,allocations:[{targetType:'Invoice',targetId:u._id,amountPaise:adv.remainingAmountPaise}],effectiveDate:ps.todayInKolkata(),idempotencyKey:key('credit-used')});});
  const supplierReturn=await step('supplier-return',()=>purchase.recordSupplierReturn(db,identity,ps.SupplierReturnSchema.parse({purchaseId:p2._id,purchaseLineId:p2.lines.find(l=>l.productId===ssd._id).lineId,lotId:lots[ssd._id]._id,quantity:1,serials:['SEED-SSD-4'],reason:tag+' supplier packaging defect',idempotencyKey:key('supplier-return')})));
  await step('supplier-credit',async()=>{const ret=await db.collection('supplierReturns').findOne({tenantId,purchaseId:p2._id});return purchase.acceptReturnCreditNote(db,identity,ret._id,ps.AcceptReturnCreditNoteSchema.parse({date:ps.todayInKolkata(),acceptedCreditPaise:236000,supplierCreditNoteNumber:'SEED-CN-DEC26',allocateToBillDue:true,idempotencyKey:key('supplier-credit')}));});
  await closeDay('2026-12-13');

  onDate('2026-12-14');
  await step('job-estimate',async()=>{const j=await get('serviceJobs',job._id);return jobs.updateEstimate(db,identity,j._id,{estimatedCostPaise:600000,status:'Approved',expectedVersion:j.version,notes:tag});});
  await step('job-work',async()=>{const j=await get('serviceJobs',job._id);return jobs.updateServiceJobStatus(db,identity,j._id,{status:'WorkInProgress',expectedVersion:j.version,notes:tag});});
  await step('job-part',async()=>{const j=await get('serviceJobs',job._id);return jobs.issueServicePart(db,identity,j._id,{productId:ssd._id,lotId:lots[ssd._id]._id,quantity:1,serials:['SEED-SSD-3'],billingRatePaise:350000,taxBasisPoints:1800,expectedVersion:j.version,idempotencyKey:key('job-part')});});
  const currentJob=await get('serviceJobs',job._id), part=currentJob.parts.find(p=>!p.reversed);
  const serviceInvoice=await issue('SERVICE',repair,[{lineType:'Service',clientLineKey:'seed-labour',description:'SEED repair labour',quantity:1,unitRatePaise:250000,taxBasisPoints:1800,sac:'998713',serviceJobId:job._id,directCostPaise:50000,directCostConfirmed:true},
    {lineType:'ConsumedPart',clientLineKey:'seed-part',description:ssd.name,quantity:1,unitRatePaise:350000,taxBasisPoints:1800,productId:ssd._id,serviceJobId:job._id,partId:part.partId,lotId:part.lotId,serials:part.serials,hsn:'84733099',warrantyMonths:12}],
    [{account:'Cash',method:'Cash',amountPaise:200000},{account:'Bank',method:'UPI',amountPaise:400000}],{invoiceKind:'Service',businessCategory:'Service',serviceJobId:job._id});
  for(const status of ['ReadyForDelivery','Delivered']) await step('job-'+status,async()=>{const j=await get('serviceJobs',job._id);return jobs.updateServiceJobStatus(db,identity,j._id,{status,expectedVersion:j.version,notes:tag});});
  await paySupplier('beta-part',beta,1000000);
  await step('cash-bank-transfer',()=>money.recordTransfer(db,identity,{date:ps.todayInKolkata(),fromAccount:'Cash',toAccount:'Bank',amountPaise:500000,reason:tag+' bank deposit',idempotencyKey:key('transfer')}));
  await closeDay('2026-12-14');

  onDate('2026-12-15');
  const b=await issue('B',wholesale,[line(laptop,1,5000000,['SEED-LAP-2'])]);
  await step('increase-B',async()=>{const bill=await get('invoices',b._id);return correction.correctInvoice(db,identity,b._id,{action:'apply',expectedVersion:bill.version,amountAdjustmentPaise:500000,taxPolicy:'Taxable',lineId:bill.lines[0].lineId,reason:tag+' agreed upgraded configuration price',idempotencyKey:key('increase-B')});});
  await receipt('B-part',b,2000000);
  const cancelled=await issue('CANCELLED',retail,[line(used,1,2400000,['SEED-USED-2'],0)],[],{businessCategory:'UsedGoods'});
  await step('cancel-mistake',async()=>{const bill=await get('invoices',cancelled._id);return lifecycle.cancelIssuedInvoice(db,identity,bill._id,{expectedVersion:bill.version,reason:tag+' undelivered wrong order',goodsNotDelivered:true,idempotencyKey:key('cancel')});});
  const warrantySale=await issue('WARRANTY',retail,[line(ssd,1,350000,['SEED-SSD-1'])],[{account:'Bank',method:'UPI',amountPaise:350000}]);
  await expense('internet',70000,'Bank');
  await closeDay('2026-12-15');

  onDate('2026-12-16');
  const returnedA=await step('return-laptop-A',async()=>{const bill=await get('invoices',a._id);return returns.createCustomerReturn(db,identity,{invoiceId:a._id,invoiceLineId:bill.lines[0].lineId,quantity:1,serials:['SEED-LAP-1'],date:ps.todayInKolkata(),reason:tag+' customer requested replacement',stockDisposition:'RestockSellable',settlement:'CustomerCredit',idempotencyKey:key('return-A')});});
  const exchange=await step('exchange-draft',async()=>{const bill=await get('invoices',a._id);const ret=await db.collection('customerReturns').findOne({tenantId,invoiceId:a._id});return lifecycle.createFollowUpDraft(db,identity,a._id,{expectedVersion:bill.version,purpose:'Exchange',returnId:ret._id,reason:tag+' upgraded replacement',idempotencyKey:key('exchange-draft')});});
  await step('exchange-issue',async()=>{const draft=await get('invoices',exchange.invoiceId);const updated=await sales.updateInvoiceDraft(db,identity,draft._id,{expectedVersion:draft.version,draft:base(retail,[line(laptop,1,5500000,['SEED-LAP-5'])],{notes:tag+' replaces '+a.invoiceNumber,idempotencyKey:key('exchange-update')})});return sales.issueInvoice(db,identity,{draftId:draft._id,expectedVersion:updated.version,idempotencyKey:key('exchange-issue'),applyCustomerAdvancePaise:4800000,paymentComponents:[{account:'Bank',method:'UPI',amountPaise:700000}]});});
  await step('replacement-draft',async()=>{const bill=await get('invoices',cancelled._id);return lifecycle.createReplacementDraft(db,identity,bill._id,{expectedVersion:bill.version,idempotencyKey:key('replacement-draft')});});
  await step('warranty-repaired',async()=>{const item=await db.collection('warranties').findOne({tenantId,invoiceId:warrantySale._id,status:'Active'});return warranty.claimWarranty(db,identity,item._id,{action:'Repaired',reason:tag+' connector issue repaired',notes:'Sample claim, unit retained by customer',expectedVersion:item.version,idempotencyKey:key('warranty')});});
  await closeDay('2026-12-16');

  // Today remains open deliberately so correction/payment testing can continue.
  onDate('2026-12-17');
  const todayBill=await issue('TODAY',retail,[line(mouse,1,82600)]);
  await step('service-catalogue',async()=>await db.collection('serviceCatalog').findOne({tenantId,name:tag+' Laptop cleaning'}) || master.createService(identity,ms.ServiceCatalogInputSchema.parse({name:tag+' Laptop cleaning',category:'Maintenance',description:'Sample service catalogue entry',ratePaise:100000,taxBasisPoints:1800,sac:'998713',active:true})));
  const cancelReady=await issue('CANCEL-READY',wholesale,[line(laptop,1,4500000,['SEED-LAP-3'])]);
  const draft=await step('editable-draft',()=>sales.createInvoiceDraft(db,identity,base(retail,[line(mouse,2,80000)],{invoiceDiscountPaise:10000,discountLabel:'SEED festival offer',idempotencyKey:key('editable-draft')})));
  for(const status of ['Received','WaitingForParts']) await step('open-job-'+status,async()=>{
    const j=await jobs.createServiceJob(db,identity,{customerId:repair._id,device:{type:'Laptop',brand:'Sample HP',model:'Open '+status,serialNumber:'SEED-JOB-'+status,accessories:'Adapter'},reportedProblem:tag+' pending repair '+status,idempotencyKey:key('open-job-'+status)});
    if(status!=='Received')await jobs.updateServiceJobStatus(db,identity,j._id,{status,expectedVersion:j.version,notes:tag}); return j;
  });
  await step('supplier-advance',()=>purchase.recordSupplierPayment(db,identity,ps.RecordSupplierPaymentSchema.parse({supplierId:beta._id,date:ps.todayInKolkata(),components:[{account:'Bank',method:'UPI',amountPaise:500000}],allocations:[],recordExcessAsAdvance:true,notes:tag+' advance retained for future purchase',idempotencyKey:key('supplier-advance')})));
  await step('customer-advance',()=>ledger.recordCustomerReceipt(db,identity,{customerId:wholesale._id,date:ps.todayInKolkata(),components:[{account:'Cash',method:'Cash',amountPaise:200000}],allocations:[],recordExcessAsCustomerAdvance:true,notes:tag+' deposit retained for a later sale',idempotencyKey:key('customer-advance')}));
  await step('customer-refund',async()=>{const adv=await db.collection('customerAdvances').findOne({tenantId,customerId:wholesale._id,sourceType:'ReceiptExcess',remainingAmountPaise:200000});if(!adv)throw new Error('Expected deposit unavailable');return ledger.refundCustomerAdvance(db,identity,{advanceId:adv._id,expectedVersion:adv.version,account:'Cash',amountPaise:100000,refundDate:ps.todayInKolkata(),reason:tag+' partial deposit refunded',idempotencyKey:key('customer-refund')});});
  await step('supplier-refund',async()=>{const adv=await db.collection('supplierAdvances').findOne({tenantId,supplierId:beta._id,remainingAmountPaise:500000});if(!adv)throw new Error('Expected supplier advance unavailable');return purchase.recordSupplierRefund(db,identity,ps.RecordSupplierRefundSchema.parse({advanceId:adv._id,amountPaise:100000,account:'Bank',date:ps.todayInKolkata(),reference:tag+' partial supplier advance refunded',idempotencyKey:key('supplier-refund')}));});
  const partial=await makePurchase('PARTIAL',alpha,[{productId:mouse._id,quantityOrdered:5,unitCostPaise:45000}]);
  await step('partial-receipt',()=>purchase.receivePurchaseStock(db,identity,partial._id,ps.ReceiveStockSchema.parse({receiptDate:ps.todayInKolkata(),notes:tag,idempotencyKey:key('partial-receipt'),lines:[{lineId:partial.lines[0].lineId,quantityReceived:2}]})));
  await step('purchase-draft',()=>purchase.createPurchase(db,identity,ps.CreatePurchaseSchema.parse({supplierId:beta._id,orderDate:ps.todayInKolkata(),postImmediately:false,notes:tag+' unposted draft — no stock or supplier due',lines:[{productId:printer._id,quantityOrdered:1,unitCostPaise:700000}]})));
  const cable=await product('USB cable','Accessories',10000,20000,false);
  await step('stock-adjustment',()=>master.adjustProductStock(identity,cable._id,ms.StockAdjustmentInputSchema.parse({delta:5,unitCostPaise:10000,reason:tag+' missed counted stock; no supplier payment',idempotencyKey:key('stock-adjustment')})));
  await step('quarantine-mice',()=>purchase.quarantineStockLot(db,identity,ps.QuarantineStockSchema.parse({lotId:lots[mouse._id]._id,quantity:2,reason:tag+' inspection found damaged packaging',idempotencyKey:key('quarantine')})));
  await step('supplier-return-awaiting-credit',()=>purchase.recordSupplierReturn(db,identity,ps.SupplierReturnSchema.parse({purchaseId:p1._id,purchaseLineId:p1.lines.find(l=>l.productId===mouse._id).lineId,lotId:lots[mouse._id]._id,quantity:1,condition:'Defective',reason:tag+' defective mouse; awaiting supplier credit',idempotencyKey:key('pending-return')})));
  await step('quotation-converted',async()=>{
    const enquiry=await db.collection('enquiries').findOne({tenantId,customerId:wholesale._id,requirement:tag+' enquiry 1'});
    const q=await sales.createQuotation(db,identity,{...base(wholesale,[line(mouse,1,90000)],{enquiryId:enquiry._id}),quotationDate:ps.todayInKolkata(),validUntil:'2026-12-24',idempotencyKey:key('quote-convert-create')});
    const converted=await sales.convertQuotationToDraft(db,identity,{quotationId:q._id,expectedVersion:q.version,invoiceDate:ps.todayInKolkata(),idempotencyKey:key('quote-convert')});
    const draftId=converted._id||converted.invoiceId||converted.draftId||converted.draft?._id;
    if(!draftId)throw new Error('Conversion draft reference missing');
    const latest=await get('invoices',draftId);
    await sales.issueInvoice(db,identity,{draftId,expectedVersion:latest.version,idempotencyKey:key('quote-convert-issue'),paymentComponents:[{account:'Cash',method:'Cash',amountPaise:90000}]});
    return {quotationId:q._id,invoiceId:draftId};
  });
  await step('synchronize-seed-stock-projections',()=>purchase.executeIdempotentTransaction(db,identity,key('stock-projections'),'SeedStockProjection',runId,{runId},async session=>{
    await load('server/business-day.ts').lockBusinessDay(db,session,tenantId);
    const products=await db.collection('products').find({tenantId,name:{$regex:'^SEED DEC26'}},{session,projection:{_id:1}}).toArray();
    const seedLots=await db.collection('stockLots').find({tenantId,productId:{$in:products.map(p=>p._id)}},{session}).toArray();
    const updated=[];
    for(const lot of seedLots){if(lot.quantityRemaining===lot.quantitySellable)continue;assert.ok(Number.isSafeInteger(lot.quantitySellable)&&lot.quantitySellable>=0);await db.collection('stockLots').updateOne({_id:lot._id,tenantId,quantitySellable:lot.quantitySellable},{$set:{quantityRemaining:lot.quantitySellable,updatedAt:new ScenarioDate()},$inc:{version:1}},{session});updated.push(lot._id);}
    if(updated.length)await load('server/audit.ts').recordAudit(db,{identity,action:'Synchronize seed stock projection',entityType:'stockLot',entityId:runId,detail:tag+' synchronized compatibility quantity with canonical sellable stock; no physical stock or money change',after:{lotIds:updated}},session);
    return {updated};
  }));
  references.customer=retail._id;references.supplier=alpha._id;references.originalCorrectedInvoice=a._id;references.increasedInvoice=b._id;
  references.exchangeInvoice=exchange.invoiceId;references.cancelledInvoice=cancelled._id;references.todayInvoice=todayBill._id;
  references.cancelReadyInvoice=cancelReady._id;references.editableDraft=draft._id;references.serviceInvoice=serviceInvoice._id;references.serviceJob=job._id;
  const originalRun=await db.collection('seedRuns').findOne({_id:runId,tenantId});
  const oldClosings=await db.collection('dailyClosings').find({tenantId,_id:{$in:originalRun.originalClosingIds}}).sort({date:1}).toArray();
  assert.equal(BSON.EJSON.stringify(oldClosings),originalRun.originalClosingJson,'An original closed snapshot changed.');
  const gate=await db.collection('businessDayGates').findOne({tenantId});assert.equal(gate.closedThrough,'2026-12-16');
  const balances=await db.collection('tenantAccountBalances').find({tenantId}).toArray();
  const sums={Cash:0,Bank:0};for(const movement of await db.collection('accountMovements').find({tenantId}).toArray())sums[movement.account]+=load('server/account-initialization.ts').signedAccountMovementPaise(movement);
  for(const account of balances)assert.equal(account.balancePaise,sums[account.account]);
  const summary={runId,mode:trial?'rehearsal':'applied',database:db.databaseName,tenantId,references,closedThrough:gate.closedThrough,balances:sums};
  writeFileSync(path.join(resultDir,trial?'rehearsal-result.json':'seed-result.json'),JSON.stringify(summary,null,2));
  await db.collection('seedRuns').updateOne({_id:runId,tenantId},{$set:{status:'Complete',scenarioRevision,completedAt:new NativeDate(),summary}});
  console.log(JSON.stringify(summary,null,2));
  }
} catch(error) {
  console.error('Seed stopped safely:',error.message);
  process.exitCode=1;
} finally {await client.close();}
