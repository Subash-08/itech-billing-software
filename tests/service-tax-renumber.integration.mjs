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
process.env.MONGODB_DB = 'itech_service_tax_renumber_test';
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
  const context = {Date, module, exports: module.exports, process, console, Buffer, URL, Request, Response,
    setTimeout, clearTimeout, structuredClone, globalThis,
    require(specifier) {
      if (specifier === 'server-only') return {};
      if (specifier === '@/server/auth') return {endpoint:fn=>fn(),requireIdentity:async()=>identity,requireProfit:async()=>identity};
      if (specifier === '@/server/db') return {...load('server/db.ts'),database:async()=>db};
      if (specifier.startsWith('.')) return load(path.resolve(path.dirname(file), specifier));
      if (specifier.startsWith('@/')) return load(specifier.slice(2));
      return require(specifier);
    }};
  vm.runInNewContext(code, context, {filename: file});
  return module.exports;
}
const client=await MongoClient.connect(process.env.MONGODB_URI,{serverSelectionTimeoutMS:5000});globalThis.itechMongo=Promise.resolve(client);
const db=client.db(process.env.MONGODB_DB);assert.equal(db.databaseName,'itech_service_tax_renumber_test');
const {ObjectId}=require('mongodb'),JSZip=require('jszip');
const tenantId='SERVICE-TAX-LOCAL',identity={tenantId,userId:'000000000000000000000002',sessionId:'local',profitUntil:new Date('2099-01-01')};
const {correctIssuedInvoiceNumbers}=load('server/invoice-number-correction.ts'),sales=load('server/sales-service.ts'),numbering=load('server/invoice-number-settings.ts');
const {getClosingDashboard}=load('server/closing-service.ts');
const {todayInKolkata}=load('server/purchase-schema.ts'),date=todayInKolkata();
const {extensionSeed,nonGstInvoiceTemplate}=load('lib/extensions.ts');
const gst={...structuredClone(extensionSeed.templates[0]),id:'GST',name:'GST Sales Invoice',fields:{...extensionSeed.templates[0].fields,logo:false,taxes:true,taxSummary:true}};
const service={...structuredClone(gst),id:'SERVICE',name:'Service Invoice',title:'SERVICE INVOICE',fields:{...gst.fields,taxes:false,taxSummary:false,taxWords:false}};
const ng={...nonGstInvoiceTemplate(),id:'NG',name:'Non-GST Sales Invoice'};
const mappings=[['I1','SRV-26-27-0001','SRV-26-27-2304',550000,83898,'Taxable','2027-01-01'],['I2','SRV-26-27-2304','SRV-26-27-2305',75000,11441,'Taxable','2027-01-01'],['I3','SRV-26-27-2305','SRV-26-27-2306',150000,0,'Taxable','2027-01-01'],['I4','NG-26-27-0002','SRV-26-27-2307',50000,0,'NonGST','2027-01-02']];
const input={correctionId:'LOCAL-RENUMBER',reason:'Synthetic number-only correction',servicePrefix:'SRV-26-27',serviceNext:2308,changes:mappings.map(([invoiceId,from,to])=>({invoiceId,from,to,expectedVersion:3}))};
const results=[];async function check(name,fn){await fn();results.push(name);console.log('PASS',name);}
async function transaction(fn){const session=client.startSession();try{return await session.withTransaction(()=>fn(session));}finally{await session.endSession();}}
function financial(invoice){const result={...invoice,issuedSnapshot:{...invoice.issuedSnapshot}};for(const key of ['invoiceNumber','version','updatedAt','updatedBy','invoiceNumberHistory','numberCorrectionId'])delete result[key];delete result.issuedSnapshot.invoiceNumber;return result;}
try{
 for(const collection of await db.listCollections().toArray())await db.collection(collection.name).deleteMany({tenantId});
 await db.collection('invoices').createIndex({tenantId:1,invoiceNumber:1},{unique:true,partialFilterExpression:{status:'Issued',invoiceNumber:{$type:'string',$gt:''}}});
 await db.collection('invoiceNumberSeries').createIndex({tenantId:1,prefix:1},{unique:true});await db.collection('idempotencyOperations').createIndex({tenantId:1,idempotencyKey:1},{unique:true});
 await db.collection('authUsers').insertOne({_id:new ObjectId(identity.userId),tenantId,verified:true,disabled:false,invoiceCorrectionsAllowed:true});
 const seller={name:'Local service shop',phone:'9999999999',address:'Test road',state:'Tamil Nadu',stateCode:'33',postalCode:'636001',gst:'33ABCDE1234F1Z5'};
 await db.collection('companySettings').insertOne({_id:'SET',tenantId,...seller,phase3Migration:{status:'Completed',version:2}});
 await db.collection('openingSetups').insertOne({_id:'OPEN',tenantId,status:'Finalized',cutoffDate:'2026-12-31',openingCashPaise:100000,openingBankPaise:100000});
 await db.collection('businessDayGates').insertOne({_id:'DAY-'+tenantId,tenantId,version:1,closedThrough:'2027-01-01'});
 await db.collection('dailyClosings').insertOne({_id:'CLOSED',tenantId,date:'2027-01-01',status:'Closed',snapshot:{salesTotalPaise:3745000,cashClosingPaise:3850000,bankClosingPaise:1895000,tradingProfitPaise:120000,netShopProfitPaise:120000}});
 await db.collection('tenantAccountBalances').insertMany([{_id:'CASH',tenantId,account:'Cash',balancePaise:3900000,version:1},{_id:'BANK',tenantId,account:'Bank',balancePaise:1895000,version:1}]);
 await db.collection('customers').insertOne({_id:'C',tenantId,name:'Synthetic service buyer',status:'Active',financialVersion:1});
 for(const template of [gst,service,ng]){await db.collection('invoiceTemplates').insertOne({_id:template.id,tenantId,status:'Active',isDefault:template.id==='GST',...template});await db.collection('templateRevisions').insertOne({_id:template.id+'-1',tenantId,templateId:template.id,revision:1,snapshot:template});}
 await db.collection('tenantCounters').insertMany([['ServiceInvoice',2305],['NonGstInvoice',2],['Invoice',260]].map(([sequenceType,currentValue])=>({_id:`CNT-${tenantId}-${sequenceType}-2026-2027`,tenantId,sequenceType,currentValue,year:'2026-2027'})));
 const old=[];
 for(const [id,number,,total,tax,treatment,invoiceDate] of mappings){
  const chosen=treatment==='NonGST'?ng:service;const base=total-tax;const line={lineId:id+'-LINE',clientLineKey:id+'-KEY',lineType:'Service',description:'Synthetic repair',quantity:1,unitRatePaise:total,taxBasisPoints:tax?1800:0,taxTreatment:treatment,priceEntryMode:'Inclusive',discountType:'Percentage',discountValue:0,taxableBasePaise:base,taxPaise:tax,cgstPaise:Math.round(tax/2),sgstPaise:tax-Math.round(tax/2),igstPaise:0,totalPaise:total,sac:'998713'};
  const snapshot={invoiceNumber:number,invoiceDate,invoiceKind:'Service',businessCategory:'Service',seller,customer:{name:'Synthetic service buyer'},billTo:{name:'Synthetic service buyer',state:'Tamil Nadu'},templateId:chosen.id,templateRevision:1,template:chosen,lines:[line],totalPaise:total,taxableBasePaise:base,taxPaise:tax,cgstPaise:line.cgstPaise,sgstPaise:line.sgstPaise,igstPaise:0};
  const invoice={_id:id,tenantId,invoiceNumber:number,status:'Issued',invoiceKind:'Service',businessCategory:'Service',invoiceDate,financialYear:'2026-2027',customerId:'C',customerSnapshot:{name:'Synthetic service buyer'},totalPaise:total,originalTotalPaise:total,taxableBasePaise:base,taxPaise:tax,cgstPaise:line.cgstPaise,sgstPaise:line.sgstPaise,igstPaise:0,roundOffPaise:0,allocatedPaidPaise:total,allocatedReceiptPaise:total,allocatedAdvancePaise:0,allocatedCreditPaise:0,duePaise:0,version:3,templateId:chosen.id,templateRevision:1,inclusive:true,taxMode:'Intra-state',lines:[line],issuedSnapshot:snapshot,calculatedProfitPaise:10000,createdAt:new Date('2027-01-01T06:00:00Z')};
  await db.collection('invoices').insertOne(invoice);old.push(invoice);
  await db.collection('idempotencyOperations').insertOne({_id:'CACHE-'+id,tenantId,idempotencyKey:'cache-'+id,requestFingerprint:'unchanged',operationType:'invoice.issue',responseBody:{invoiceId:id,invoiceNumber:number,totalPaise:total},createdAt:new Date('2027-01-01T06:00:00Z')});
  await db.collection('customerReceipts').insertOne({_id:'R-'+id,tenantId,customerId:'C',date:invoiceDate,receiptNumber:'RECEIPT-'+id,totalAmountPaise:total,components:[{account:'Cash',method:'Cash',amountPaise:total}],allocations:[{targetType:'Invoice',targetId:id,amountPaise:total}],isReversed:false});
  await db.collection('accountMovements').insertOne({_id:'M-'+id,tenantId,invoiceId:id,reference:number,sourceType:'CustomerReceipt',sourceId:'R-'+id,date:invoiceDate,account:'Cash',qty:total,createdAt:new Date('2027-01-01T06:00:00Z')});
 }
 await db.collection('serviceJobs').insertOne({_id:'J',tenantId,invoiceId:'I1',invoiceNumber:mappings[0][1],jobNumber:'JOB-2027-0001',status:'Delivered',createdAt:new Date('2027-01-01T06:00:00Z')});
 await db.collection('serialUnits').insertOne({_id:'SERIAL',tenantId,invoiceId:'I1',invoiceNumber:mappings[0][1],status:'Sold',version:99,legacyObjectId:new ObjectId(),createdAt:new Date('2027-01-01T06:00:00Z')});
 await db.collection('auditHistory').insertOne({_id:'ORIGINAL-AUDIT',tenantId,detail:'Issued SRV-26-27-0001',timestamp:new Date('2027-01-01T06:00:00Z')});
 const closedBefore=await db.collection('dailyClosings').findOne({_id:'CLOSED',tenantId});const balancesBefore=await db.collection('tenantAccountBalances').find({tenantId}).toArray();
 await check('conflicting third-party number aborts the entire correction',async()=>{await db.collection('invoices').insertOne({_id:'CONFLICT',tenantId,archivedInvoiceNumber:'SRV-26-27-2307'});await assert.rejects(transaction(session=>correctIssuedInvoiceNumbers(db,identity,session,input)),/another bill/);assert.equal((await db.collection('invoices').findOne({_id:'I1',tenantId})).invoiceNumber,mappings[0][1]);await db.collection('invoices').deleteOne({_id:'CONFLICT',tenantId});});
 await check('stale bill version is rejected without updating references',async()=>{await assert.rejects(transaction(session=>correctIssuedInvoiceNumbers(db,identity,session,{...input,changes:input.changes.map((row,i)=>i===0?{...row,expectedVersion:99}:row)})),/bill changed/i);assert.equal((await db.collection('serviceJobs').findOne({_id:'J',tenantId})).invoiceNumber,mappings[0][1]);});
 await check('a failure at the final archive insert rolls back numbers, references, counters and audit entries',async()=>{
  const failingDb={databaseName:db.databaseName,collection(name){const collection=db.collection(name);return name==='invoiceNumberCorrections'?new Proxy(collection,{get(target,key){if(key==='insertOne')return async()=>{throw Error('Injected archive failure');};const value=target[key];return typeof value==='function'?value.bind(target):value;}}):collection;}};
  await assert.rejects(transaction(session=>correctIssuedInvoiceNumbers(failingDb,identity,session,input)),/Injected archive failure/);
  assert.equal((await db.collection('invoices').findOne({_id:'I1',tenantId})).invoiceNumber,mappings[0][1]);assert.equal((await db.collection('tenantCounters').findOne({tenantId,sequenceType:'ServiceInvoice'})).currentValue,2305);assert.equal(await db.collection('auditHistory').countDocuments({tenantId}),1);
 });
 await check('all four colliding numbers are corrected atomically; financials and original snapshots are preserved',async()=>{
  await transaction(session=>correctIssuedInvoiceNumbers(db,identity,session,input));
  for(let i=0;i<mappings.length;i++){const after=await db.collection('invoices').findOne({_id:mappings[i][0],tenantId});assert.equal(after.invoiceNumber,mappings[i][2]);assert.equal(after.issuedSnapshot.invoiceNumber,mappings[i][2]);assert.equal(JSON.stringify(financial(after)),JSON.stringify(financial(old[i])));}
  const archive=await db.collection('invoiceNumberCorrections').findOne({_id:input.correctionId,tenantId});assert.equal(archive.originals[0].issuedSnapshot.invoiceNumber,mappings[0][1]);assert.equal(archive.originals[3].lines[0].taxTreatment,'NonGST');assert.ok(archive.referenceBackups.length>0);
 });
 await check('copied references, cached issue responses, dates, ObjectIds and serial status remain correct',async()=>{
  const job=await db.collection('serviceJobs').findOne({_id:'J',tenantId});assert.equal(job.invoiceNumber,mappings[0][2]);assert.equal(job.jobNumber,'JOB-2027-0001');assert.ok(job.createdAt instanceof Date);
  const serial=await db.collection('serialUnits').findOne({_id:'SERIAL',tenantId});assert.equal(serial.invoiceNumber,mappings[0][2]);assert.equal(serial.version,99);assert.equal(serial.status,'Sold');assert.ok(serial.legacyObjectId instanceof ObjectId);assert.ok(serial.createdAt instanceof Date);
  const cache=await db.collection('idempotencyOperations').findOne({_id:'CACHE-I1',tenantId});assert.equal(cache.responseBody.invoiceNumber,mappings[0][2]);assert.equal(cache.requestFingerprint,'unchanged');assert.ok(cache.createdAt instanceof Date);assert.equal((await db.collection('auditHistory').findOne({_id:'ORIGINAL-AUDIT',tenantId})).detail,'Issued SRV-26-27-0001');
 });
 await check('closed day, cash/bank, stock and financial adjustment counts are unchanged',async()=>{assert.deepEqual(await db.collection('dailyClosings').findOne({_id:'CLOSED',tenantId}),closedBefore);assert.deepEqual(await db.collection('tenantAccountBalances').find({tenantId}).toArray(),balancesBefore);assert.equal(await db.collection('stockMovements').countDocuments({tenantId}),0);assert.equal(await db.collection('invoiceAdjustments').countDocuments({tenantId}),0);});
 await check('repeat correction is idempotent and service next is 2308 while NG and INV retain their own positions',async()=>{const before=(await db.collection('invoices').findOne({_id:'I1',tenantId})).version;assert.equal((await transaction(s=>correctIssuedInvoiceNumbers(db,identity,s,input))).alreadyApplied,true);assert.equal((await db.collection('invoices').findOne({_id:'I1',tenantId})).version,before);const rows=(await numbering.getInvoiceNumberSettings(db,identity)).series;assert.equal(rows.find(row=>row.type==='ServiceInvoice').next,2308);assert.equal(rows.find(row=>row.type==='Invoice').next,261);assert.equal(rows.find(row=>row.type==='NonGstInvoice').next,3);});
 const reports=load('app/api/company/reports/route.ts');
 await check('reports list corrected numbers and filter Non-GST by tax treatment rather than prefix',async()=>{const all=await reports.GET(new Request('http://localhost/api/company/reports?report=Sales&from=2027-01-01&to=2027-01-02&category=Service'));assert.equal(all.rows.length,4);assert.deepEqual(all.rows.map(row=>row[0]).sort(),mappings.map(row=>row[2]).sort());const nonGst=await reports.GET(new Request('http://localhost/api/company/reports?report=Sales&from=2027-01-01&to=2027-01-02&category=Non-GST%20invoices'));assert.equal(nonGst.rows.length,1);assert.equal(nonGst.rows[0][0],'SRV-26-27-2307');const tax=await reports.GET(new Request('http://localhost/api/company/reports?report=Tax%20summary&from=2027-01-01&to=2027-01-02&category=Tax%20invoices'));assert.equal(tax.rows.length,2);assert.equal(Math.round(tax.rows.reduce((sum,row)=>sum+row[4]+row[5]+row[6],0)*100),83898+11441);});
 const inputFor=(key,nonGst=true,inclusive=false,templateId=nonGst?'SERVICE':'GST')=>({customerId:'C',invoiceKind:'Service',businessCategory:'Service',invoiceDate:date,inclusive,taxMode:'Intra-state',placeOfSupply:'Tamil Nadu',templateId,templateRevision:1,idempotencyKey:key,lines:[{lineType:'Service',clientLineKey:key,description:'Synthetic labour',sac:'998713',quantity:1,unitRatePaise:50000,taxBasisPoints:nonGst?0:1800,taxTreatment:nonGst?'NonGST':'Taxable',directCostPaise:10000,directCostConfirmed:true}]});
 const issue=async draft=>sales.issueInvoice(db,identity,{draftId:draft._id,expectedVersion:draft.version,idempotencyKey:'issue-'+draft._id});
 let gstIssued,normalIssued;
 await check('normal service 500 uses SRV2308, Service layout and no GST; draft consumes no number',async()=>{const draft=await sales.createInvoiceDraft(db,identity,inputFor('normal-service'));assert.equal((await numbering.getInvoiceNumberSettings(db,identity)).series.find(row=>row.type==='ServiceInvoice').next,2308);normalIssued=await issue(draft);assert.equal(normalIssued.invoiceNumber,'SRV-26-27-2308');assert.equal(normalIssued.totalPaise,50000);const saved=await db.collection('invoices').findOne({_id:draft._id,tenantId});assert.equal(saved.taxPaise,0);assert.equal(saved.templateId,'SERVICE');assert.equal(saved.businessCategory,'Service');});
 await check('GST exclusive 500 totals590 and uses INV261 with GST Sales layout',async()=>{const draft=await sales.createInvoiceDraft(db,identity,inputFor('gst-service',false,false));gstIssued=await issue(draft);assert.equal(gstIssued.invoiceNumber,'INV-26-27-0261');assert.equal(gstIssued.totalPaise,59000);const saved=await db.collection('invoices').findOne({_id:draft._id,tenantId});assert.equal(saved.taxPaise,9000);assert.equal(saved.templateId,'GST');assert.equal(saved.invoiceKind,'Service');assert.equal(saved.businessCategory,'Service');assert.equal(saved.issuedSnapshot.template.fields.taxes,true);});
 await check('GST inclusive 500 stays500 with correct tax and next INV262',async()=>{const draft=await sales.createInvoiceDraft(db,identity,inputFor('gst-inclusive',false,true));const result=await issue(draft);assert.equal(result.invoiceNumber,'INV-26-27-0262');assert.equal(result.totalPaise,50000);assert.equal((await db.collection('invoices').findOne({_id:draft._id,tenantId})).taxPaise,7627);});
 await check('GST service cannot issue with hidden-GST Service or Non-GST-only layouts',async()=>{await assert.rejects(sales.createInvoiceDraft(db,identity,inputFor('bad-layout',false,false,'SERVICE')),/GST-capable/);await assert.rejects(sales.createInvoiceDraft(db,identity,inputFor('bad-ng-layout',false,false,'NG')),/GST-capable/);});
 await check('GST mode and amount update in a saved draft without consuming a second number',async()=>{const draft=await sales.createInvoiceDraft(db,identity,inputFor('edit-tax-draft'));const before=(await numbering.getInvoiceNumberSettings(db,identity)).series;const changed=await sales.updateInvoiceDraft(db,identity,draft._id,{expectedVersion:draft.version,draft:inputFor('edit-tax-draft-2',false,false)});assert.equal(changed.totalPaise,59000);assert.deepEqual((await numbering.getInvoiceNumberSettings(db,identity)).series.map(row=>row.next),before.map(row=>row.next));});
 await check('mixed service keeps each line treatment and uses INV',async()=>{const input=inputFor('mixed-service');input.lines.push({...inputFor('mixed-tax',false,false).lines[0],clientLineKey:'tax-part',unitRatePaise:10000});const draft=await sales.createInvoiceDraft(db,identity,{...input,templateId:'GST'});const issued=await issue(draft);assert.ok(issued.invoiceNumber.startsWith('INV-'));assert.equal(issued.totalPaise,61800);});
 await check('new GST and Non-GST services remain in Service reports and each tax filter includes the correct rows',async()=>{const all=await reports.GET(new Request('http://localhost/api/company/reports?report=Sales&from=2027-01-01&to='+date+'&category=Service'));assert.ok(all.rows.some(row=>row[0]===gstIssued.invoiceNumber));assert.ok(all.rows.some(row=>row[0]===normalIssued.invoiceNumber));const ngRows=await reports.GET(new Request('http://localhost/api/company/reports?report=Sales&from=2027-01-01&to='+date+'&category=Non-GST%20invoices'));assert.ok(ngRows.rows.some(row=>row[0]===normalIssued.invoiceNumber));assert.ok(!ngRows.rows.some(row=>row[0]===gstIssued.invoiceNumber));});
 await check('batch ZIP filenames and manifest use corrected current numbers and preserve the selected snapshot amounts',async()=>{const {GET}=load('app/api/sales/invoices/export-zip/route.ts');const response=await GET(new Request('http://localhost/api/sales/invoices/export-zip?dateFrom=2027-01-01&dateTo='+date));assert.equal(response.status,200,response.status===200?'ZIP export failed':await response.clone().text());const zip=await JSZip.loadAsync(await response.arrayBuffer());const manifest=JSON.parse(await zip.file('manifest.json').async('string'));for(const row of mappings){const item=manifest.invoices.find(invoice=>invoice.id===row[0]);assert.equal(item.invoiceNumber,row[2]);assert.equal(item.totalPaise,row[3]);assert.ok(Object.keys(zip.files).some(name=>name.includes(row[2])&&name.endsWith('.pdf')));}assert.ok(Object.keys(zip.files).some(name=>name.includes(gstIssued.invoiceNumber)));});
 console.log(JSON.stringify({checks:results.length,scope:'Isolated localhost test database only; no live mutations'}));
}finally{await client.close();}
