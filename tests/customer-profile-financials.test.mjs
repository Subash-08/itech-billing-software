import fs from 'node:fs';import vm from 'node:vm';import test from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';const require=createRequire(import.meta.url),{transformSync}=require('next/dist/build/swc');
function load(file){const exports={};vm.runInNewContext(transformSync(fs.readFileSync(new URL('../'+file,import.meta.url),'utf8'),{jsc:{parser:{syntax:'typescript'},target:'es2022'},module:{type:'commonjs'}}).code,{exports,require:n=>n.startsWith('./')?load('lib/'+n.slice(2)+'.ts'):require(n)});return exports;}
const {customerProfileFinancials:profile}=load('lib/customer-profile-financials.ts');
const invoice={_id:'I',status:'Issued',businessCategory:'NewGoods',totalPaise:100000,originalTotalPaise:100000,adjustmentTotalPaise:20000,duePaise:50000,allocatedReceiptPaise:40000,allocatedPaidPaise:40000,allocatedCreditPaise:30000,lines:[{quantity:1,returnedQuantity:1}]};
test('corrected values, returns, cash collections, refunds and available credit remain distinct',()=>{
 const r=profile([invoice],[{invoiceId:'I',refundPaise:30000}],[{totalAmountPaise:40000}],[{status:'Available',remainingAmountPaise:20000}],[],[{amountPaise:5000}]);
 assert.equal(r.invoiceRows[0].originalTotalPaise,100000);assert.equal(r.invoiceRows[0].effectiveTotalPaise,120000);assert.equal(r.invoiceRows[0].netInvoicePaise,90000);assert.equal(r.summary.outstandingDuePaise,50000);assert.equal(r.summary.availableAdvancesPaise,20000);assert.equal(r.summary.netCollectionsPaise,35000);assert.equal(r.summary.totalSalesPaise-r.summary.totalReturnsPaise,90000);
});
test('actual 0022 return credit closes its due without creating unused customer credit',()=>{
 const r=profile([{...invoice,totalPaise:82600,originalTotalPaise:82600,adjustmentTotalPaise:10000,duePaise:0,allocatedReceiptPaise:0,allocatedPaidPaise:0,allocatedCreditPaise:92600}],[{invoiceId:'I',refundPaise:92600}],[],[],[]);
 assert.equal(r.invoiceRows[0].effectiveTotalPaise,92600);assert.equal(r.invoiceRows[0].netInvoicePaise,0);assert.equal(r.invoiceRows[0].settlementLabel,'Settled by credit');assert.equal(r.summary.outstandingDuePaise,0);assert.equal(r.summary.availableAdvancesPaise,0);
});
test('cancelled bills remain in history but contribute no spending, count or due',()=>{
 const r=profile([{...invoice,isCancelled:true,duePaise:99999}],[],[],[],[]);assert.equal(r.invoiceRows.length,1);assert.equal(r.invoiceRows[0].effectiveTotalPaise,0);assert.equal(r.contributions.newGoodsInvoiceCount,0);assert.equal(r.summary.outstandingDuePaise,0);
});
test('reversed returns, receipts and refunds and spent credits are excluded',()=>{
 const r=profile([invoice],[{invoiceId:'I',refundPaise:100,isReversed:true}],[{totalAmountPaise:100,isReversed:true}],[{status:'Consumed',remainingAmountPaise:100}],[],[{amountPaise:100,isReversed:true}]);assert.equal(r.summary.totalReturnsPaise,0);assert.equal(r.summary.totalCollectionsPaise,0);assert.equal(r.summary.totalRefundsPaise,0);assert.equal(r.summary.availableAdvancesPaise,0);
});
test('multiple opening receivables are included without reviving settled or cancelled dues',()=>{
 const r=profile([],[],[],[],[{remainingAmountPaise:300},{remainingDuePaise:400},{originalAmountPaise:500,status:'Cancelled'},{remainingAmountPaise:0,originalAmountPaise:700,status:'Settled'}]);assert.equal(r.summary.outstandingDuePaise,700);
});
test('empty customer has zero balances and no invented receipt',()=>{const r=profile([],[],[],[],[]);assert.equal(r.summary.netSalesPaise,0);assert.equal(r.summary.outstandingDuePaise,0);assert.equal(r.summary.totalCollectionsPaise,0);});
const accountSource=fs.readFileSync(new URL('../server/account-initialization.ts',import.meta.url),'utf8');
function accountCheck(settings,rows){let starts=0,initializations=0;const session={withTransaction:async fn=>fn(),endSession:async()=>{}};const exports={};const db={collection:name=>name==='companySettings'?{findOne:async()=>settings}:{find:()=>({limit(){return this;},toArray:async()=>rows})}};vm.runInNewContext(transformSync(accountSource.slice(accountSource.indexOf('export async function ensureAccountBalances(')),{jsc:{parser:{syntax:'typescript'},target:'es2022'},module:{type:'commonjs'}}).code,{exports,accounts:['Cash','Bank'],mongo:async()=>({startSession:()=>{starts++;return session;}}),initializeAccountBalances:async()=>{initializations++;}});return {run:()=>exports.ensureAccountBalances(db,'T'),counts:()=>({starts,initializations})};}
test('healthy account projections do not open a read transaction',async()=>{const x=accountCheck({phase3Migration:{status:'Completed',version:2}},[{account:'Cash',balancePaise:100},{account:'Bank',balancePaise:0}]);await x.run();assert.deepEqual(x.counts(),{starts:0,initializations:0});});
test('missing or unhealthy projections retain the guarded transactional initialization path',async()=>{for(const rows of [[],[{account:'Cash',balancePaise:-1},{account:'Bank',balancePaise:0}]]){const x=accountCheck({phase3Migration:{status:'Completed',version:2}},rows);await x.run();assert.deepEqual(x.counts(),{starts:1,initializations:1});}});
