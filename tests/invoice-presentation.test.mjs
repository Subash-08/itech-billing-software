import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '');
const require=createRequire(root+'/package.json');
const {transformSync}=require('next/dist/build/swc');
function load(file){const exports={};vm.runInNewContext(transformSync(fs.readFileSync(root+'/'+file,'utf8'),{filename:file,jsc:{parser:{syntax:'typescript'},target:'es2022'},module:{type:'commonjs'}}).code,{exports,require,console,Promise,Error});return exports;}
const {invoicePaymentStatus:status,invoiceAdjustmentSummary:summary}=load('lib/invoice-liability.ts');
const {appendInvoiceAdjustmentPages:append}=load('lib/invoice-adjustment-pdf.ts');
const base={totalPaise:82600,originalTotalPaise:82600,adjustmentTotalPaise:-10000,duePaise:72600,allocatedPaidPaise:0,allocatedReceiptPaise:0,allocatedAdvancePaise:0,allocatedCreditPaise:0};
for(const [label,patch,expected] of [
 ['reduction with no payment',{},'Unpaid'],
 ['partial receipt',{duePaise:42600,allocatedPaidPaise:30000,allocatedReceiptPaise:30000},'PartlyPaid'],
 ['fully settled',{duePaise:0,allocatedPaidPaise:72600},'Paid'],
 ['increase after full payment',{adjustmentTotalPaise:10000,duePaise:10000,allocatedPaidPaise:82600},'PartlyPaid'],
 ['credit allocation',{duePaise:62600,allocatedCreditPaise:10000},'PartlyPaid'],
 ['advance allocation',{duePaise:62600,allocatedAdvancePaise:10000},'PartlyPaid'],
 ['cancelled invoice',{isCancelled:true,duePaise:0},'Cancelled'],
 ['reduction exceeding due leaves zero due',{duePaise:0,allocatedPaidPaise:82600},'Paid'],
 ])test(label,()=>assert.equal(status({...base,...patch}),expected));
test('legacy invoice without allocation counters still uses adjusted liability',()=>assert.equal(status({totalPaise:82600,adjustmentTotalPaise:-10000,duePaise:72600}),'Unpaid'));
const row={_id:'ADJ',adjustmentNumber:'ADJ-TEST',date:'2026-12-17',reason:'Agreed reduction',totalPaise:-10000,taxPaise:0,taxPolicy:'Commercial',profitAdjustmentPaise:-10000};
test('public summary retains original and omits private profit without mutating input',()=>{const before=JSON.stringify(base);const result=summary({...base,invoiceNumber:'INV-TEST'},[row]);assert.equal(result.originalTotalPaise,82600);assert.equal(result.effectiveTotalPaise,72600);assert.equal(result.adjustments[0].taxPaise,0);assert.equal(result.adjustments[0].profitAdjustmentPaise,undefined);assert.equal(JSON.stringify(base),before);});
test('zero net correction still retains both records',()=>{const result=summary({...base,adjustmentTotalPaise:0},[row,{...row,_id:'ADJ2',totalPaise:10000}]);assert.equal(result.hasAdjustments,true);assert.equal(result.adjustments.length,2);});
test('incomplete adjustment history is blocked',()=>assert.throws(()=>summary(base,[]),/do not match/));
test('unloaded corrected invoice cannot silently export original only',async()=>{const {jsPDF}=require('jspdf');await assert.rejects(append(new jsPDF(),summary(base)),/Load the invoice/);});
test('uncorrected invoice gets no extra PDF page',async()=>{const {jsPDF}=require('jspdf');const doc=new jsPDF();await append(doc,summary({totalPaise:82600},[]));assert.equal(doc.getNumberOfPages(),1);});
test('actual corrected invoice adds one summary page and keeps first page',async()=>{const {jsPDF}=require('jspdf');const doc=new jsPDF({unit:'pt'});doc.text('Original invoice preserved',20,20);const actual=summary({...base,invoiceNumber:'INV-TEST'},[row]);await append(doc,actual);assert.equal(doc.getNumberOfPages(),2);assert.ok(doc.output('arraybuffer').byteLength > 1000);});
test('long adjustment history wraps and continues to additional pages',async()=>{const {jsPDF}=require('jspdf');const doc=new jsPDF();const rows=Array.from({length:50},(_,i)=>({...row,_id:'A'+i,totalPaise:i%2?10000:-10000,reason:'Detailed correction reason '.repeat(16)}));await append(doc,summary({...base,adjustmentTotalPaise:0},rows));assert.ok(doc.getNumberOfPages()>3);});
