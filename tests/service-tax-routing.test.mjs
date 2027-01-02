import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {categoryInvoiceTaxDefaults,newServiceTaxDefaults,changeInvoicePriceMode,preferredInvoiceTemplate,invoiceTemplateAllowedForSelection,serviceGstTemplateCompatible}=require('../.test-build/invoice-tax-selection.js');
const {invoiceSeriesFor}=require('../.test-build/invoice-numbering.js');
const {lineTotal}=require('../.test-build/domain.js');
const line={productId:'',lineType:'Service',tax:18,taxTreatment:'Taxable',rate:500,qty:1,discount:0};
const templates=[{id:'SERVICE',name:'Service Invoice',title:'',fields:{taxes:false,taxSummary:false}},{id:'GST',name:'GST Sales Invoice',title:'TAX INVOICE',fields:{taxes:true,taxSummary:true}},{id:'NG',name:'Non-GST Sales Invoice',title:'',fields:{nonGstOnly:true,taxes:false,taxSummary:false}}];
test('normal service defaults to Non-GST without changing the entered amount',()=>{const [result]=newServiceTaxDefaults([line]);assert.equal(result.taxTreatment,'NonGST');assert.equal(result.tax,0);assert.equal(result.rate,500);assert.equal(line.tax,18);assert.equal(invoiceSeriesFor('Service',[result]).type,'ServiceInvoice');});
test('recorded consumed parts preserve GST, zero rate, stock and serial selections',()=>{const part={...line,productId:'P',lineType:'ConsumedPart',tax:0,lotId:'LOT',serials:['SERIAL']};const result=newServiceTaxDefaults([line,part]);assert.equal(result[0].taxTreatment,'NonGST');assert.equal(result[1].tax,0);assert.equal(result[1].taxTreatment,'Taxable');assert.equal(result[1].lotId,'LOT');assert.deepEqual(result[1].serials,['SERIAL']);assert.equal(invoiceSeriesFor('Service',result).type,'Invoice');});
test('service rate 500 is reinterpreted by inclusive/exclusive selection',()=>{const [exclusive]=changeInvoicePriceMode([line],'Service',true,false);assert.equal(exclusive.rate,500);assert.equal(lineTotal(exclusive,false).total,590);const [inclusive]=changeInvoicePriceMode([exclusive],'Service',false,true);assert.equal(inclusive.rate,500);assert.equal(lineTotal(inclusive,true).total,500);});
test('goods pricing mode keeps the existing conversion behavior',()=>{const [exclusive]=changeInvoicePriceMode([line],'Sale',true,false);assert.ok(Math.abs(exclusive.rate-500/1.18)<0.0001);assert.equal(lineTotal(exclusive,false).total,500);});
test('GST service shares Sales sequence; Non-GST goods keep NG',()=>{for(const [kind,rows,type] of [['Service',[line],'Invoice'],['Service',[{taxTreatment:'NonGST'}],'ServiceInvoice'],['Sale',[{taxTreatment:'NonGST'}],'NonGstInvoice'],['Service',[line,{taxTreatment:'NonGST'}],'Invoice'],['Service',[{taxTreatment:'Taxable'}],'Invoice']])assert.equal(invoiceSeriesFor(kind,rows).type,type);});
test('service template automatically follows bill tax type without changing saved layouts',()=>{assert.equal(preferredInvoiceTemplate(templates,'Service',true,'GST').id,'SERVICE');assert.equal(preferredInvoiceTemplate(templates,'Service',false,'SERVICE').id,'GST');assert.equal(preferredInvoiceTemplate(templates,'Sale',true,'GST').id,'NG');assert.equal(templates[0].fields.taxes,false);});
test('GST service cannot select a print override that hides GST; Non-GST-only layout cannot print GST',()=>{assert.equal(serviceGstTemplateCompatible(templates[0]),false);assert.equal(invoiceTemplateAllowedForSelection(templates[0],'Service',[line]),false);assert.equal(invoiceTemplateAllowedForSelection(templates[1],'Service',[line]),true);assert.equal(invoiceTemplateAllowedForSelection(templates[2],'Service',[line]),false);assert.equal(invoiceTemplateAllowedForSelection(templates[0],'Service',[{taxTreatment:'NonGST'}]),true);});

test('empty category switches reset tax, template and sequence in both directions',()=>{
 for(const category of ['Service','New goods','Service','Used goods','New goods']){
  const result=categoryInvoiceTaxDefaults(category,[]),service=category==='Service',nonGst=category!=='New goods';
  assert.equal(result.taxType,nonGst?'NonGST':'GST');
  assert.equal(preferredInvoiceTemplate(templates,service?'Service':'Sale',nonGst,'NG').id,service?'SERVICE':nonGst?'NG':'GST');
  assert.equal(invoiceSeriesFor(service?'Service':'Sale',nonGst?[{taxTreatment:'NonGST'}]:[]).type,service?'ServiceInvoice':nonGst?'NonGstInvoice':'Invoice');
 }
});
test('goods category restores known taxes without losing stock, price or discount selections',()=>{
 const product={...line,productId:'P',lineType:'Product',taxTreatment:'NonGST',tax:0,serials:['SERIAL'],lotId:'LOT',discount:50};
 const before=structuredClone(product);
 const result=categoryInvoiceTaxDefaults('New goods',[product],()=>({tax:18,taxTreatment:'Taxable'}));
 assert.equal(result.taxType,'GST');assert.equal(result.lines[0].tax,18);assert.equal(result.lines[0].taxTreatment,'Taxable');
 for(const key of ['productId','serials','lotId','discount','rate','qty'])assert.deepEqual(result.lines[0][key],product[key]);
 assert.deepEqual(product,before);
});
test('category defaults preserve existing zero-rate and Exempt items, unknown tax needs explicit review',()=>{
 const rows=[{...line,tax:0,taxTreatment:'Exempt'},{...line,tax:0},{...line,tax:0,taxTreatment:'NonGST'}];
 const result=categoryInvoiceTaxDefaults('New goods',rows);
 assert.equal(result.lines[0].taxTreatment,'Exempt');assert.equal(result.lines[1].tax,0);
 assert.equal(result.lines[2].taxTreatment,'Taxable');assert.equal(result.lines[2].tax,0);
 assert.equal(result.taxType,'GST');
});
test('service category keeps consumed-part tax and selects Mixed when required',()=>{
 const result=categoryInvoiceTaxDefaults('Service',[line,{...line,lineType:'ConsumedPart',productId:'PART',tax:18}]);
 assert.equal(result.lines[0].taxTreatment,'NonGST');assert.equal(result.lines[1].tax,18);assert.equal(result.taxType,'Mixed');
 assert.equal(preferredInvoiceTemplate(templates,'Service',result.taxType==='NonGST','NG').id,'GST');
});
test('Used goods defaults to Non-GST/NG and permits GST restoration without losing price or stock',()=>{
 const original={...line,lineType:'Product',productId:'USED',serials:['USED-001'],lotId:'LOT',discount:25};
 const used=categoryInvoiceTaxDefaults('Used goods',[original]);
 assert.equal(used.taxType,'NonGST');assert.equal(used.lines[0].tax,0);assert.equal(used.lines[0].taxTreatment,'NonGST');
 assert.equal(invoiceSeriesFor('Sale',used.lines).type,'NonGstInvoice');
 const {applyInvoiceTaxType}=require('../.test-build/invoice-tax-selection.js');
 const gst=applyInvoiceTaxType(used.lines,'GST',()=>({tax:original.tax,taxTreatment:'Taxable'}));
 assert.equal(gst[0].tax,18);assert.equal(invoiceSeriesFor('Sale',gst).type,'Invoice');
 for(const key of ['rate','qty','discount','serials','lotId'])assert.deepEqual(gst[0][key],original[key]);
 assert.equal(original.tax,18);assert.equal(original.taxTreatment,'Taxable');
});
