import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {formatConfiguredInvoiceNumber:format,defaultInvoicePrefix,normalizeInvoicePrefix}=require('../.test-build/invoice-numbering.js');
const {stockLotPurchasePricing:pricing}=require('../.test-build/stock-lot-pricing.js');
test('full printed prefix is independent of financial year, normalized and padded',()=>{
 assert.equal(format('itech-sales',261),'ITECH-SALES-0261');
 assert.equal(defaultInvoicePrefix('INV','2026-2027'),'INV-26-27');
 assert.equal(format('INV-26-27',10000),'INV-26-27-10000');
 assert.equal(normalizeInvoicePrefix(' ng/26 '),'NG/26');
});
test('invalid prefixes and sequence limits fail before issuing',()=>{
 for(const prefix of ['', 'A ', 'A.', '-A','A-', 'A B','A<script>','123456789012']){
  if(prefix==='A ')continue;
  assert.throws(()=>format(prefix,1));
 }
 for(const sequence of [0,-1,1.2,NaN,Infinity,Number.MAX_SAFE_INTEGER+1])assert.throws(()=>format('INV',sequence));
 assert.equal(format('ABCDEFGHIJK',9999),'ABCDEFGHIJK-9999');
 assert.throws(()=>format('ABCDEFGHIJK',10000));
 assert.throws(()=>format('INV-26-27',1000000));
});
test('actual purchase line supplies discounted prices and original tax rate',()=>{
 const lot={costPaise:100000,purchaseLineId:'L',costBasis:'ExcludingRecoverableGST'};
 const purchase={lines:[{lineId:'L',quantityOrdered:2,taxableBasePaise:200000,totalPaise:236000,taxBasisPoints:1800}]};
 const actual=pricing(lot,{taxBasisPoints:2800},purchase);
 assert.equal(actual.beforeGstPaise,100000);assert.equal(actual.includingGstPaise,118000);assert.equal(actual.taxBasisPoints,1800);assert.equal(actual.estimated,false);
});
test('GST already included in inventory cost is not added again',()=>{
 const actual=pricing({costPaise:118000,costBasis:'IncludingGST'}, {taxBasisPoints:1800});
 assert.equal(actual.includingGstPaise,118000);assert.equal(actual.beforeGstPaise,null);assert.equal(actual.estimated,false);
});
test('opening and adjusted stock are explicitly estimates, unknown basis stays unavailable',()=>{
 const opening=pricing({costPaise:100000,costBasis:'ExcludingRecoverableGST'}, {taxBasisPoints:1800});
 assert.equal(opening.includingGstPaise,118000);assert.equal(opening.estimated,true);
 assert.equal(pricing({costPaise:100000},{taxBasisPoints:1800}),null);
 assert.equal(pricing({costPaise:100000,costBasis:'ExcludingRecoverableGST'},{}),null);
 const zero=pricing({costPaise:0,costBasis:'ExcludingRecoverableGST'},{taxBasisPoints:0});assert.equal(zero.includingGstPaise,0);
});
