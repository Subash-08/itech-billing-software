import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
const root=fileURLToPath(new URL('..',import.meta.url)),require=createRequire(root+'/package.json');
const {transformSync}=require('next/dist/build/swc'),cache=new Map();
function load(file){file=path.resolve(root,file);if(!path.extname(file))file+=fs.existsSync(file+'.tsx')?'.tsx':'.ts';if(cache.has(file))return cache.get(file).exports;const module={exports:{}};cache.set(file,module);const code=transformSync(fs.readFileSync(file,'utf8'),{filename:file,jsc:{parser:{syntax:'typescript',tsx:file.endsWith('.tsx')},target:'es2022',transform:{react:{runtime:'automatic'}}},module:{type:'commonjs'}}).code;vm.runInNewContext(code,{module,exports:module.exports,console,process,Buffer,Intl,Date,require(id){return id.startsWith('.')?load(path.resolve(path.dirname(file),id)):id.startsWith('@/')?load(id.slice(2)):require(id);}});return module.exports;}
const {customerInvoicePrintProjection:project}=load('lib/customer-invoice-print.ts');
const {mapInvoiceFromApi:map}=load('lib/mappers.ts');
const {totals}=load('lib/domain.ts');
const originalLine={lineId:'L',description:'Mouse',productSnapshot:{name:'Mouse'},quantity:1,totalPaise:82600,taxableBasePaise:70000,taxPaise:12600,cgstPaise:6300,sgstPaise:6300,igstPaise:0,taxBasisPoints:1800,taxTreatment:'Taxable',unitRatePaise:82600,priceEntryMode:'Inclusive',discountValue:0,stockAllocations:[]};
const invoice={_id:'I',invoiceNumber:'INV-T',status:'Issued',totalPaise:82600,originalTotalPaise:82600,adjustmentTotalPaise:-10000,duePaise:72600,allocatedPaidPaise:0,lines:[originalLine],issuedSnapshot:{invoiceNumber:'INV-T',invoiceDate:'2026-12-17',totalPaise:82600,taxableBasePaise:70000,taxPaise:12600,roundOffPaise:0,inclusive:true,lines:[originalLine]}};
const commercial={_id:'C',lineId:'L',taxPolicy:'Commercial',totalPaise:-10000,taxableBasePaise:-10000,taxPaise:0,cgstPaise:0,sgstPaise:0,igstPaise:0};
const taxable={...commercial,_id:'T',taxPolicy:'Taxable',taxableBasePaise:-8475,taxPaise:-1525,cgstPaise:-762,sgstPaise:-763};
const reclass={...taxable,_id:'R',kind:'TaxReclassification',sourceAdjustmentId:'C',totalPaise:0,taxableBasePaise:1525};
test('taxable correction prints 615.25 plus 110.75 GST equals 726 without mutating original',()=>{const before=JSON.stringify(invoice);const p=project(invoice,[taxable]);assert.equal(p.totalPaise,72600);assert.equal(p.taxableBasePaise,61525);assert.equal(p.taxPaise,11075);assert.equal(p.cgstPaise,5538);assert.equal(p.sgstPaise,5537);assert.equal(JSON.stringify(invoice),before);});
test('reclassified commercial history produces the same clean copy',()=>{const p=project(invoice,[commercial,reclass]);assert.equal(p.totalPaise,72600);assert.equal(p.taxableBasePaise,61525);assert.equal(p.taxPaise,11075);});
test('unconverted financial concession keeps original plus summary instead of inventing GST',()=>assert.equal(project(invoice,[commercial]),undefined));
test('unloaded history never becomes a clean invoice',()=>assert.equal(project(invoice),undefined));
test('incomplete history is rejected',()=>assert.throws(()=>project(invoice,[{...taxable,totalPaise:-9999}]),/reconciliation/));
test('cancelled invoice retains original audit copy',()=>assert.equal(project({...invoice,isCancelled:true},[taxable]),undefined));
test('ambiguous whole-invoice change across multiple items is not silently allocated',()=>assert.equal(project({...invoice,issuedSnapshot:{...invoice.issuedSnapshot,lines:[originalLine,{...originalLine,lineId:'L2'}]}},[{...taxable,lineId:undefined}]),undefined));
test('interstate correction keeps all GST in IGST',()=>{const line={...originalLine,cgstPaise:0,sgstPaise:0,igstPaise:12600};const p=project({...invoice,issuedSnapshot:{...invoice.issuedSnapshot,lines:[line]}},[{...taxable,cgstPaise:0,sgstPaise:0,igstPaise:-1525}]);assert.equal(p.igstPaise,11075);assert.equal(p.cgstPaise,0);assert.equal(p.sgstPaise,0);});
test('non-GST financial correction needs no GST reclassification',()=>{const line={...originalLine,taxTreatment:'NonGST',taxBasisPoints:0,taxPaise:0,cgstPaise:0,sgstPaise:0,taxableBasePaise:82600};const p=project({...invoice,issuedSnapshot:{...invoice.issuedSnapshot,lines:[line]}},[commercial]);assert.equal(p.totalPaise,72600);assert.equal(p.taxableBasePaise,72600);assert.equal(p.taxPaise,0);});
test('original and customer copy remain separately available with unchanged due/payment data',()=>{const m=map({...invoice,invoiceAdjustments:[taxable]});assert.equal(m.total,826);assert.equal(m.customerPrintBill.total,726);assert.equal(m.customerPrintBill.dueAmount,726);assert.equal(m.customerPrintBill.paid,0);assert.equal(m.invoiceAdjustmentSummary.adjustments.length,1);assert.equal(m.customerPrintBill.invoiceAdjustmentSummary,undefined);assert.equal(m.customerPrintBill.discountLabel,'');});
test('multiple units retain exact recorded paise despite fractional displayed unit rate',()=>{const line={...originalLine,quantity:3};const m=map({...invoice,issuedSnapshot:{...invoice.issuedSnapshot,lines:[line]},invoiceAdjustments:[taxable]});const t=totals(m.customerPrintBill);assert.equal(Math.round(t.base*100),61525);assert.equal(Math.round(t.tax*100),11075);assert.equal(Math.round(t.total*100),72600);});
test('customer copy HTML uses same reference renderer and contains no adjustment/discount section',()=>{const React=require('react'),{renderToStaticMarkup}=require('react-dom/server');const Reference=load('components/reference-invoice.tsx').default;const bill=map({...invoice,invoiceAdjustments:[taxable]}).customerPrintBill;const template={fontSize:10,paper:'A4',orientation:'portrait',fields:{grandTotal:true,taxes:true,taxSummary:true,amountWords:true,invoiceDiscount:true},columns:[{id:'index',label:'Sl. No.',show:true},{id:'description',label:'Description of Goods',show:true},{id:'hsn',label:'HSN',show:true},{id:'qty',label:'Quantity',show:true},{id:'rateExcl',label:'Rate',show:true},{id:'amount',label:'Amount',show:true},{id:'discount',label:'Discount',show:true}],footer:''};const html=renderToStaticMarkup(React.createElement(Reference,{bill,template,shop:{name:'Test shop'}}));assert.match(html,/726\.00/);assert.match(html,/615\.25/);assert.doesNotMatch(html,/Invoice adjustment summary|Net reduction|>Discount</);assert.match(html,/Description of Goods/);});

test('a fully reduced taxable invoice prints a zero total rather than its original amount',()=>{const row={...taxable,totalPaise:-82600,taxableBasePaise:-70000,taxPaise:-12600,cgstPaise:-6300,sgstPaise:-6300};const m=map({...invoice,adjustmentTotalPaise:-82600,duePaise:0,invoiceAdjustments:[row]});assert.equal(m.customerPrintBill.total,0);assert.equal(totals(m.customerPrintBill).total,0);});


test('cancelled bill HTML clearly marks the original number and original goods', () => {
  const React = require('react');
  const {renderToStaticMarkup} = require('react-dom/server');
  const Reference = load('components/reference-invoice.tsx').default;
  const cancellation = {...taxable, kind: 'Cancellation', totalPaise: -82600,
    taxableBasePaise: -70000, taxPaise: -12600, cgstPaise: -6300, sgstPaise: -6300};
  const bill = map({...invoice, isCancelled: true, adjustmentTotalPaise: -82600,
    duePaise: 0, invoiceAdjustments: [cancellation]});
  const template = {fontSize: 10, paper: 'A4', orientation: 'portrait',
    fields: {number: true, grandTotal: true, taxes: true},
    columns: [{id: 'description', label: 'Item', show: true}, {id: 'amount', label: 'Amount', show: true}]};
  const html = renderToStaticMarkup(React.createElement(Reference, {bill, template, shop: {name: 'Test shop'}}));
  assert.equal(bill.status, 'Cancelled');
  assert.equal(bill.customerPrintBill, undefined);
  assert.match(html, /CANCELLED/);
  assert.match(html, /INV-T/);
  assert.match(html, /Mouse/);
  assert.match(html, /826\.00/);
});
