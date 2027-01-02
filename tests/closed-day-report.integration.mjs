import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const root=fileURLToPath(new URL('..',import.meta.url)),require=createRequire(path.join(root,'package.json'));
const {MongoClient}=require('mongodb'),{transformSync}=require('next/dist/build/swc');
process.env.MONGODB_URI='mongodb://127.0.0.1:27029/?replicaSet=correction-test';process.env.MONGODB_DB='itech_closed_report_test';process.env.MONGODB_FALLBACK_URI='';
const cache=new Map();function load(file){file=path.resolve(root,file);if(!path.extname(file))file+='.ts';if(cache.has(file))return cache.get(file).exports;const module={exports:{}};cache.set(file,module);const code=transformSync(readFileSync(file,'utf8'),{filename:file,jsc:{parser:{syntax:'typescript'},target:'es2022'},module:{type:'commonjs'}}).code;
 vm.runInNewContext(code,{Date,module,exports:module.exports,process,console,Buffer,URL,Request,Response,setTimeout,clearTimeout,structuredClone,globalThis,require(name){if(name==='server-only')return{};if(name.startsWith('@/'))return load(name.slice(2));if(name.startsWith('.'))return load(path.resolve(path.dirname(file),name));return require(name);}}, {filename:file});return module.exports;}
const client=await MongoClient.connect(process.env.MONGODB_URI,{serverSelectionTimeoutMS:10000});globalThis.itechMongo=Promise.resolve(client);const db=client.db(process.env.MONGODB_DB);assert.equal(db.databaseName,'itech_closed_report_test');
const closing=load('server/closing-service.ts'),{todayInKolkata}=load('server/purchase-schema.ts');
const open=todayInKolkata(),date=closing.prevCalendarDay(open),holiday=closing.prevCalendarDay(date),cutoff=closing.prevCalendarDay(holiday);
const tenantId='CLOSED-REPORT-LOCAL',locked={tenantId,userId:'TEST-OWNER',sessionId:'local'},unlocked={...locked,profitUntil:new Date(Date.now()+60000)};
const snapshot={salesTotalPaise:99000,invoiceCount:1,cashReceiptsPaise:30000,bankReceiptsPaise:20000,operatingExpensesPaise:1000,otherReceiptsPaise:0,tradingProfitPaise:11300,netShopProfitPaise:10300,cashClosingPaise:39000,bankClosingPaise:40000,combinedClosingPaise:79000};
let checks=0;async function check(name,fn){await fn();checks++;console.log('PASS',name);}
const protectedNames=['invoices','manualProfitAdjustments','invoiceAdjustments','dailyClosings','tenantAccountBalances','accountMovements','businessDayGates'];
async function state(){const result={};for(const name of protectedNames)result[name]=await db.collection(name).find({tenantId}).sort({_id:1}).toArray();return JSON.stringify(result);}
try{
 for(const collection of await db.listCollections().toArray())await db.collection(collection.name).deleteMany({tenantId});
 await db.collection('companySettings').insertOne({_id:'SET',tenantId,name:'Test shop',phone:'9999999999',address:'Test address',state:'Tamil Nadu',stateCode:'33',postalCode:'636001',phase3Migration:{status:'Completed',version:2}});
 await db.collection('openingSetups').insertOne({_id:'OPEN',tenantId,status:'Finalized',cutoffDate:cutoff,openingCashPaise:10000,openingBankPaise:20000});
 await db.collection('tenantAccountBalances').insertMany([{_id:'Cash',tenantId,account:'Cash',balancePaise:39000,version:1},{_id:'Bank',tenantId,account:'Bank',balancePaise:40000,version:1}]);
 await db.collection('businessDayGates').insertOne({_id:'DAY-'+tenantId,tenantId,closedThrough:date,version:1});
 await db.collection('dailyClosings').insertMany([{_id:'CLOSED',tenantId,date,status:'Closed',snapshot,closedAt:new Date(),closedBy:'OWNER',note:'Verified cash and statement'},
 {_id:'HOLIDAY',tenantId,date:holiday,status:'Holiday',snapshot:{...snapshot,salesTotalPaise:0,invoiceCount:0,cashReceiptsPaise:0,bankReceiptsPaise:0,operatingExpensesPaise:0,tradingProfitPaise:0,netShopProfitPaise:0,cashClosingPaise:10000,bankClosingPaise:20000,combinedClosingPaise:30000}}]);
 const bill={_id:'BILL',tenantId,invoiceNumber:'INV-REPORT-0001',invoiceDate:date,status:'Issued',customerId:'C',customerSnapshot:{name:'Test buyer'},totalPaise:100000,originalTotalPaise:100000,adjustmentTotalPaise:10000,allocatedPaidPaise:50000,allocatedReceiptPaise:50000,duePaise:60000,manualProfitPaise:13751,calculatedProfitPaise:12000,profitCalculationStatus:'Automatic',lines:[{quantity:1,returnedQuantity:0}]};
 await db.collection('invoices').insertMany([bill,{...bill,_id:'LATER',invoiceDate:open,invoiceNumber:'INV-LATER'}, {...bill,_id:'FOREIGN',tenantId:'FOREIGN-REPORT-TENANT',invoiceNumber:'DO-NOT-LEAK'}]);
 await db.collection('invoiceAdjustments').insertMany([{_id:'CORRECTION',tenantId,invoiceId:'BILL',date,totalPaise:-1000},{_id:'LATER-CORRECTION',tenantId,invoiceId:'BILL',date:open,totalPaise:11000}]);
 await db.collection('manualProfitAdjustments').insertMany([{_id:'ADJ',tenantId,date,triggerType:'InvoiceCorrection',triggerReference:'CORRECTION',originalDocumentNumber:'INV-REPORT-0001',signedAdjustmentPaise:-2451,status:'Reviewed',reason:'Price correction'},{_id:'ADJ-LATER',tenantId,date:open,triggerType:'InvoiceCorrection',triggerReference:'LATER-CORRECTION',signedAdjustmentPaise:1864,status:'Reviewed'}]);
 await db.collection('accountMovements').insertMany([{_id:'CASH-IN',tenantId,date,account:'Cash',direction:'In',amountPaise:30000,category:'CustomerReceipt'},{_id:'BANK-IN',tenantId,date,account:'Bank',direction:'In',amountPaise:20000,category:'CustomerReceipt'},{_id:'EXPENSE',tenantId,date,account:'Cash',direction:'Out',amountPaise:1000,category:'Expense'}]);
 const original=await state();
 await check('closed report returns the selected day invoices and adjustments with profit protected',async()=>{
  const report=await closing.getClosingDashboard(db,locked,date);assert.equal(report.isClosed,true);assert.equal(report.status,'Closed');assert.equal(report.invoices.length,1);assert.equal(report.invoices[0]._id,'BILL');assert.equal(report.adjustments.length,1);assert.equal(report.adjustments[0]._id,'ADJ');assert.equal(report.invoices[0].profitReadOnly,true);assert.equal(report.adjustments[0].profitReadOnly,true);
  for(const key of ['manualProfitPaise','calculatedProfitPaise','effectiveProfitPaise'])assert.equal(report.invoices[0][key],null);
  assert.equal(report.adjustments[0].signedAdjustmentPaise,null);assert.equal(report.summary.tradingProfitPaise,null);assert.equal(report.summary.netShopProfitPaise,null);assert.equal(report.closing.snapshot.tradingProfitPaise,null);assert.equal(report.closing.snapshot.netShopProfitPaise,null);
 });
 await check('unlock reveals saved totals and per-row profit, including negative adjustments',async()=>{
  const report=await closing.getClosingDashboard(db,unlocked,date);assert.equal(report.summary.tradingProfitPaise,11300);assert.equal(report.summary.netShopProfitPaise,10300);assert.equal(report.invoices[0].effectiveProfitPaise,13751);assert.equal(report.adjustments[0].signedAdjustmentPaise,-2451);assert.equal(report.isClosed,true);
  const expired=await closing.getClosingDashboard(db,{...locked,profitUntil:new Date(Date.now()-1000)},date);assert.equal(expired.summary.tradingProfitPaise,null);assert.equal(expired.invoices[0].effectiveProfitPaise,null);
 });
 await check('headline totals remain the saved closing while invoice dues and adjustments show current position',async()=>{
  const report=await closing.getClosingDashboard(db,unlocked,date);assert.equal(report.summary.salesTotalPaise,99000);assert.equal(report.summary.invoiceCount,1);assert.equal(report.summary.totalMoneyInPaise,50000);assert.equal(report.summary.operatingExpensesPaise,1000);assert.equal(report.invoices[0].effectiveTotalPaise,110000);assert.equal(report.invoices[0].duePaise,60000);assert.equal(report.adjustments[0].invoiceAmountAdjustmentPaise,-1000);
  assert.equal(report.accounts.cash.openingPaise,10000);assert.equal(report.accounts.cash.netDeltaPaise,29000);assert.equal(report.accounts.cash.expectedClosingPaise,39000);assert.equal(report.accounts.bank.openingPaise,20000);assert.equal(report.accounts.bank.expectedClosingPaise,40000);assert.equal(report.accounts.combined.expectedClosingPaise,79000);
 });
 await check('holiday/empty report shows zero sales and unlocked zero profit without rows',async()=>{
  const report=await closing.getClosingDashboard(db,unlocked,holiday);assert.equal(report.isClosed,true);assert.equal(report.status,'Holiday');assert.equal(report.invoices.length,0);assert.equal(report.adjustments.length,0);assert.equal(report.summary.salesTotalPaise,0);assert.equal(report.summary.tradingProfitPaise,0);assert.equal(report.accounts.cash.openingPaise,10000);
 });
 await check('reading locked, unlocked and holiday reports changes no records',async()=>assert.equal(await state(),original));
 await check('closed days reject profit edits, reconciliation saves and closing again',async()=>{
  await assert.rejects(()=>closing.saveProfitEntries(db,locked,date,{entries:[{type:'Invoice',id:'BILL',profitPaise:99999}]}),/closed|read-only/);
  await assert.rejects(()=>closing.saveReconciliationDraft(db,locked,date,{cashCountPaise:39000,bankCountPaise:40000,note:'Forbidden'}),/closed|read-only/);
  await assert.rejects(()=>closing.closeBusinessDay(db,locked,date,{cashCountPaise:39000,bankCountPaise:40000,idempotencyKey:'cannot-close-again'}),/closed/);
  assert.equal(await db.collection('dailyClosingDrafts').countDocuments({tenantId,date}),0);assert.equal((await db.collection('invoices').findOne({_id:'BILL',tenantId})).manualProfitPaise,13751);
 });
 await check('an existing closing is protected even if its day gate is behind',async()=>{
  await db.collection('businessDayGates').updateOne({_id:'DAY-'+tenantId},{$set:{closedThrough:holiday}});
  await assert.rejects(()=>closing.saveReconciliationDraft(db,locked,date,{cashCountPaise:1,bankCountPaise:1}),/closed|read-only/);
  await db.collection('businessDayGates').updateOne({_id:'DAY-'+tenantId},{$set:{closedThrough:date}});
 });
 await check('open-day report and reconciliation drafts continue to work',async()=>{
  const report=await closing.getClosingDashboard(db,unlocked,open);assert.equal(report.isClosed,false);assert.equal(report.invoices.length,1);assert.equal(report.invoices[0]._id,'LATER');
  await closing.saveReconciliationDraft(db,locked,open,{cashCountPaise:39000,bankCountPaise:40000,note:'Open day draft'});const saved=await db.collection('dailyClosingDrafts').findOne({tenantId,date:open});assert.equal(saved.note,'Open day draft');assert.equal(saved.cashCountPaise,39000);
 });
 await check('saving counts returns the current review version so finishing an open day still succeeds',async()=>{
  const draft=await closing.saveReconciliationDraft(db,locked,open,{cashCountPaise:39000,bankCountPaise:40000,note:'Ready to close'});
  const gate=await db.collection('businessDayGates').findOne({_id:'DAY-'+tenantId});assert.equal(draft.gateVersion,gate.version);
  await closing.closeBusinessDay(db,locked,open,{cashCountPaise:39000,bankCountPaise:40000,reviewVersion:draft.gateVersion,idempotencyKey:'finish-after-saving-counts'});
  const report=await closing.getClosingDashboard(db,unlocked,open);assert.equal(report.isClosed,true);assert.equal(report.accounts.cash.expectedClosingPaise,39000);
 });
 console.log(JSON.stringify({checks,scope:'Isolated local MongoDB; live records untouched'}));
}finally{await db.collection('invoices').deleteMany({tenantId:'FOREIGN-REPORT-TENANT'});await client.close();}
