import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';import path from 'node:path';import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{transformSync}=require('next/dist/build/swc');const root=path.resolve(new URL('..',import.meta.url).pathname.replace(/^\/(\w:)/,'$1'));
function load(file){const exports={};vm.runInNewContext(transformSync(fs.readFileSync(new URL('../'+file,import.meta.url),'utf8'),{jsc:{parser:{syntax:'typescript'},target:'es2022'},module:{type:'commonjs'}}).code,{exports,require:n=>n==='./invoice-liability'?load('lib/invoice-liability.ts'):require(n)});return exports;}
const {invoiceSettlementPresentation:present}=load('lib/invoice-settlement.ts');
const {manualReturnProfit}=load('lib/return-profit-review.ts');
test('full return reverses saved manual profit exactly',()=>{assert.equal(manualReturnProfit(10000,true,[]),-10000);});
test('partial manual return needs explicit review',()=>{assert.equal(manualReturnProfit(10000,false,[]),null);});
test('final manual return reverses only remaining profit',()=>{assert.equal(manualReturnProfit(10000,true,[{signedAdjustmentPaise:-3000}]),-7000);});
test('final manual return includes prior price correction and waits on pending review',()=>{assert.equal(manualReturnProfit(10000,true,[{signedAdjustmentPaise:2000}]),-12000);assert.equal(manualReturnProfit(10000,true,[{signedAdjustmentPaise:null}]),null);});
const base={totalPaise:82600,originalTotalPaise:82600,adjustmentTotalPaise:10000,duePaise:0,allocatedReceiptPaise:0,allocatedPaidPaise:0,allocatedAdvancePaise:0,allocatedCreditPaise:92600,lines:[{quantity:1,returnedQuantity:1}]};
for(const [name,patch,label,receipt]of [
 ['actual invoice 0022 full-return credit',{},'Settled by credit',0],
 ['no receipt and outstanding balance',{duePaise:92600,allocatedCreditPaise:0,lines:[{quantity:1}]},'Unpaid',0],
 ['paid by cash or bank',{allocatedReceiptPaise:92600,allocatedPaidPaise:92600,allocatedCreditPaise:0},'Paid',92600],
 ['advance applied only',{allocatedAdvancePaise:92600,allocatedPaidPaise:92600,allocatedCreditPaise:0},'Settled by advance',0],
 ['receipt plus credit',{allocatedReceiptPaise:30000,allocatedPaidPaise:30000,allocatedCreditPaise:62600},'Settled',30000],
 ['part receipt leaves due',{allocatedReceiptPaise:30000,allocatedPaidPaise:30000,allocatedCreditPaise:0,duePaise:62600},'Partly paid',30000],
 ['part credit leaves due',{allocatedCreditPaise:30000,duePaise:62600},'Partly settled',0],
 ['full return with remaining price difference',{allocatedCreditPaise:82600,duePaise:10000},'Partly settled',0],
 ['cancellation',{isCancelled:true,adjustmentTotalPaise:-82600,allocatedCreditPaise:0},'Cancelled',0],
 ['legacy cancellation flag',{cancelledAt:'2026-12-18',allocatedCreditPaise:0},'Cancelled',0],
 ['zero value is not cash paid',{adjustmentTotalPaise:-82600,allocatedCreditPaise:0},'No amount due',0],
 ['unclassified old settlement does not invent money',{allocatedCreditPaise:0},'Settled · review details',0],
 ['legacy allocated payment excludes advances',{allocatedReceiptPaise:undefined,allocatedPaidPaise:92600,allocatedAdvancePaise:20000,allocatedCreditPaise:0},'Settled',72600],
 ])test(name,()=>{const invoice={...base,...patch},before=JSON.stringify(invoice),r=present(invoice);assert.equal(r.settlementLabel,label);assert.equal(r.receiptPaise,receipt);assert.equal(JSON.stringify(invoice),before);});
test('partial returns remain distinct from payment settlement',()=>{assert.equal(present({...base,lines:[{quantity:2,returnedQuantity:1}]}).returnStatus,'Partly returned');assert.equal(present(base).returnStatus,'Fully returned');assert.equal(present({...base,lines:[{quantity:1,returnedQuantity:0}]}).returnStatus,null);});
