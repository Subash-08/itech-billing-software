import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{transformSync}=require('next/dist/build/swc');
function load(file){const exports={};vm.runInNewContext(transformSync(fs.readFileSync(new URL('../'+file,import.meta.url),'utf8'),{filename:file,jsc:{parser:{syntax:'typescript'},target:'es2022'},module:{type:'commonjs'}}).code,{exports,Error});return exports;}
const {invoiceCancellationBlockReason:block}=load('lib/invoice-cancellation-policy.ts'),{formatIssuedInvoiceNumber:number}=load('lib/invoice-numbering.ts');
const facts={allocations:[],returns:0,adjustments:0,warrantyClaims:0},invoice={status:'Issued',customerId:'C1',totalPaise:80000,duePaise:80000,lines:[{quantity:1,returnedQuantity:0}]};
test('only the explicitly linked replacement may reuse a converted quotation',()=>{
 const {isLinkedQuotationReplacement:eligible}=load('lib/invoice-cancellation-policy.ts');
 const draft={_id:'NEW',tenantId:'TENANT',customerId:'C1',sourceQuotationId:'QUO',replacesInvoiceId:'OLD'};
 const original={_id:'OLD',tenantId:'TENANT',customerId:'C1',sourceQuotationId:'QUO',status:'Issued',isCancelled:true,replacementInvoiceId:'NEW'};
 assert.equal(eligible(draft,original),true);
 for(const changed of [{isCancelled:false},{replacementInvoiceId:'OTHER'},{tenantId:'OTHER'},{customerId:'OTHER'},{sourceQuotationId:'OTHER'},{status:'Draft'}])assert.equal(eligible(draft,{...original,...changed}),false);
 assert.equal(eligible({...draft,replacesInvoiceId:undefined},original),false);
 assert.equal(eligible(draft,null),false);
});
const receipt={customerId:'C1',sourceType:'Receipt',amountPaise:30000};
for(const [name,changes,factChanges,expected] of [
 ['untouched unpaid bill',{}, {},false],['recorded return',{}, {returns:1},true],['returned quantity projection',{lines:[{quantity:1,returnedQuantity:1}]},{},true],
 ['unreconciled payment',{duePaise:50000,allocatedReceiptPaise:30000},{},true],
 ['reconciled partial payment',{duePaise:50000,allocatedPaidPaise:30000,allocatedReceiptPaise:30000},{allocations:[receipt]},false],
 ['wrong customer',{duePaise:50000,allocatedPaidPaise:30000,allocatedReceiptPaise:30000},{allocations:[{...receipt,customerId:'C2'}]},true],
 ['price correction',{adjustmentTotalPaise:10000},{adjustments:1},true],['warranty claim',{}, {warrantyClaims:1},true],
 ['service-linked bill',{serviceJobId:'JOB'},{},true],['consumed service part',{lines:[{lineType:'ConsumedPart'}]},{},true],['cancelled bill',{isCancelled:true},{},true],
 ])test('cancellation policy: '+name,()=>assert.equal(Boolean(block({...invoice,...changes},{...facts,...factChanges})),expected));
test('future invoice/service numbers use the same serial within sixteen characters',()=>{assert.equal(number('INV','2026-2027',26),'INV-26-27-0026');assert.equal(number('SRV','2026-2027',1),'SRV-26-27-0001');assert.equal(number('INV','1999-2000',1),'INV-99-00-0001');assert.equal(number('INV','2026-2027',999999).length,16);});
test('invalid and exhausted series are blocked instead of emitting invalid invoice numbers',()=>{for(const n of [0,-1,1.5,Number.MAX_SAFE_INTEGER,1000000])assert.throws(()=>number('INV','2026-2027',n));assert.throws(()=>number('INV','2026-2028',1));assert.throws(()=>number('INV','2026',1));});
