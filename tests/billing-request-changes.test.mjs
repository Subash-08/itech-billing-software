import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
const require = createRequire(import.meta.url);
const {transformSync} = require('next/dist/build/swc');
const root = fileURLToPath(new URL('..', import.meta.url));
const {declarationRuns, wrapDeclaration} = require('../.test-build/declaration-format.js');
const {receiptInvoiceAmounts, receiptInvoiceAccountAmounts} = require('../.test-build/receipt-attribution.js');
const {receiptAccountChange} = require('../.test-build/receipt-account-change.js');
const {formatIssuedInvoiceNumber} = require('../.test-build/invoice-numbering.js');

test('declaration renders bold, italic and combined emphasis while retaining newlines and literal HTML', () => {
  const runs = declarationRuns('1. **Bold**\n2. *Italic* ***Both*** <script>alert(1)</script>');
  assert.equal(runs.find(r => r.text === 'Bold').bold, true);
  assert.equal(runs.find(r => r.text === 'Italic').italic, true);
  assert.deepEqual(runs.find(r => r.text === 'Both'), {text: 'Both', bold: true, italic: true});
  assert.equal(runs.map(r => r.text).join(''), '1. Bold\n2. Italic Both <script>alert(1)</script>');
  assert.equal(declarationRuns('plain **unfinished').map(r => r.text).join(''), 'plain **unfinished');
});
test('PDF wrapping retains every word, line break and emphasis without overflowing', () => {
  const lines = wrapDeclaration('**Bold** *italic*\nverylongword', 5, run => run.text.length);
  assert.equal(lines.map(line => line.map(run => run.text).join('')).join(' ').replace(/\s/g, ''), 'Bolditalicverylongword');
  assert.ok(lines.every(line => line.reduce((sum, run) => sum + run.text.length, 0) <= 5));
  assert.ok(lines.flat().some(run => run.bold));
});
test('cash receipt allocated after issue is attributed without a movement.invoiceId', () => {
  const receipt = {totalAmountPaise: 50000, allocations: [{targetType: 'Invoice', targetId: 'NG-2', amountPaise: 50000}]};
  assert.equal(receiptInvoiceAmounts(receipt, 50000).get('NG-2'), 50000);
  assert.equal(receiptInvoiceAmounts(receipt, -50000).get('NG-2'), -50000);
});
test('split receipts and excess advances do not double-count invoices or invent collections', () => {
  const receipt = {totalAmountPaise: 10000, allocations: [
    {targetType: 'Invoice', targetId: 'A', amountPaise: 4000},
    {targetType: 'OpeningReceivable', targetId: 'OLD', amountPaise: 1000},
    {targetType: 'Invoice', targetId: 'B', amountPaise: 3000},
  ]};
  const cash = receiptInvoiceAmounts(receipt, 6000);
  const bank = receiptInvoiceAmounts(receipt, 4000);
  assert.equal(cash.get('A') + bank.get('A'), 4000);
  assert.equal(cash.get('B') + bank.get('B'), 3000);
  assert.equal(cash.has('OLD'), false);
  assert.equal([...cash.values(), ...bank.values()].reduce((a,b) => a+b, 0), 7000);
});
test('odd-paise allocation and its reversal cancel exactly', () => {
  const receipt = {totalAmountPaise: 10001, allocations: [{targetType: 'Invoice', targetId: 'A', amountPaise: 5000}]};
  assert.equal(receiptInvoiceAmounts(receipt, 3333).get('A') + receiptInvoiceAmounts(receipt, -3333).get('A'), 0);
  assert.throws(() => receiptInvoiceAmounts({totalAmountPaise: 1, allocations: [{targetType: 'Invoice', targetId: 'A', amountPaise: 2}]}, 1));
});
test('numbering expands past 9999 and never wraps or silently exceeds the supported length', () => {
  assert.equal(formatIssuedInvoiceNumber('INV', '2026-2027', 10000), 'INV-26-27-10000');
  assert.throws(() => formatIssuedInvoiceNumber('INV', '2026-2027', 1000000));
});
test('account change preserves split amounts, references and creates equal opposite movements', () => {
  const components = [{account:'Cash',method:'Cash',amountPaise:50000,reference:'keep'}, {account:'Bank',method:'Card',amountPaise:10000}];
  const result = receiptAccountChange(components, 0, 'Bank', 'UPI');
  assert.equal(result.components[0].amountPaise, 50000);
  assert.equal(result.components[0].reference, 'keep');
  assert.deepEqual(result.components[1], components[1]);
  assert.deepEqual(result.movements, [{account:'Cash',qty:-50000},{account:'Bank',qty:50000}]);
  assert.equal(components[0].account, 'Cash');
  assert.equal(receiptAccountChange(components, 1, 'Bank', 'UPI').movements.length, 0);
  assert.throws(() => receiptAccountChange(components, 0, 'Bank', 'Cash'));
  assert.throws(() => receiptAccountChange(components, 9, 'Cash', 'Cash'));
  assert.throws(() => receiptAccountChange(components, 0, 'Cash', 'Cash'));
});

// Service-level tests use an isolated in-memory transaction adapter, never Atlas.
function fixture() {
  const identity = {tenantId:'T', userId:'U'};
  let records = {
    customerReceipts:[{_id:'R',tenantId:'T',customerId:'C',receiptNumber:'R-1',date:'2027-01-02',isReversed:false,totalAmountPaise:50000,allocatedAmountPaise:50000,allocations:[{targetId:'I',amountPaise:50000}],components:[{account:'Cash',method:'Cash',amountPaise:50000}]}],
    customers:[{_id:'C',tenantId:'T',financialVersion:0}],
    tenantAccountBalances:[{tenantId:'T',account:'Cash',balancePaise:100000,version:0},{tenantId:'T',account:'Bank',balancePaise:100000,version:0}],
    accountMovements:[],audit:[],enquiries:[{_id:'E',tenantId:'T',enquiryNumber:'ENQ-1',customerId:'C',version:1,status:'Open'}],
    quotations:[{_id:'Q',tenantId:'T',customerId:'C',quotationNumber:'QUO-1',version:1,status:'Draft'}],
  };
  let closedThrough = '2027-01-01';
  const cache = new Map();
  const operations = new Map();
  function match(row, filter) {return Object.entries(filter).every(([key,v]) => {
    const got = row[key];
    if (v && typeof v === 'object') return Object.entries(v).every(([op,n]) => op === '$gte' ? got>=n : op === '$lte' ? got<=n : op === '$ne' ? got!==n : op === '$exists' ? (got!==undefined)===n : op === '$nin' ? !n.includes(got) : op === '$in' ? n.includes(got) : false);
    return v === null ? got == null : got === v;
  });}
  function collection(name) {
    records[name] ||= [];
    return {
      findOne:async filter => structuredClone(records[name].find(row=>match(row,filter)) || null),
      findOneAndUpdate:async(filter,update) => {const row = records[name].find(row=>match(row,filter));if(!row)return null;apply(row,update);return structuredClone(row);},
      updateOne:async(filter,update) => {const row=records[name].find(row=>match(row,filter));if(!row)return {matchedCount:0};apply(row,update);return {matchedCount:1};},
      insertOne:async row => {records[name].push(structuredClone(row));return {};},
    };
  }
  function apply(row,update) {Object.assign(row,update.$set);for(const [key,v] of Object.entries(update.$inc||{})) row[key]=(row[key]||0)+v;}
  class AppError extends Error {constructor(status,message){super(message);this.status=status;}}
  const session = {inTransaction:()=>true};
  const checkDay = async(_db,_session,_tenant,{date}) => {if(date<=closedThrough)throw new AppError(409,'Day closed');};
  const stubs = {
    'server/db.ts':{AppError},
    'server/purchase-schema.ts':{todayInKolkata:()=> '2027-01-03'},
    'server/business-day.ts':{lockBusinessDay:checkDay},
    'server/sales-posting.ts':{assertSalePostingDay:async(db,tenant,date,session)=>checkDay(db,session,tenant,{date})},
    'server/audit.ts':{recordAudit:async(_db,row)=>records.audit.push(structuredClone(row))},
    'lib/domain.ts':{uid:prefix=>prefix+'-'+Math.random()},
    'server/purchase-service.ts':{col:(_db,name)=>collection(name),executeIdempotentTransaction:async(_db,_identity,key,_operation,_id,payload,fn)=>{
      const fingerprint=JSON.stringify(payload);
      if(operations.has(key)){const old=operations.get(key);if(old.fingerprint!==fingerprint)throw new AppError(409,'Key reused');return old.result;}
      const snapshot=structuredClone(records);
      try {const result=await fn(session);operations.set(key,{fingerprint,result});return result;}
      catch(error){records=snapshot;throw error;}
    }},
  };
  function load(relative) {
    let file=path.resolve(root,relative);if(!path.extname(file))file+='.ts';
    const name=path.relative(root,file).replaceAll('\\','/');
    if(stubs[name])return stubs[name];
    if(cache.has(file))return cache.get(file).exports;
    const module={exports:{}};cache.set(file,module);
    const code=transformSync(readFileSync(file,'utf8'),{filename:file,jsc:{parser:{syntax:'typescript'},target:'es2022'},module:{type:'commonjs'}}).code;
    vm.runInNewContext(code,{module,exports:module.exports,console,Date,URLSearchParams,structuredClone,require:specifier=>{
      if(specifier==='server-only')return {};
      if(specifier.startsWith('.'))return load(path.resolve(path.dirname(file),specifier));
      return require(specifier);
    }},{filename:file});return module.exports;
  }
  return {identity,load,records:()=>records,setClosed:value=>closedThrough=value};
}
const changeInput={receiptId:'R',expectedVersion:0,componentIndex:0,account:'Bank',method:'UPI',reason:'Received in bank, not cash',idempotencyKey:'change-1'};
test('receipt service changes an older unclosed receipt atomically without changing amount, allocations or dues',async()=>{
  const f=fixture(),before=structuredClone(f.records().customerReceipts[0]);
  await f.load('server/receipt-account-service.ts').changeReceiptAccount({},f.identity,changeInput);
  const after=f.records();assert.equal(after.tenantAccountBalances[0].balancePaise,50000);assert.equal(after.tenantAccountBalances[1].balancePaise,150000);
  assert.equal(after.customerReceipts[0].totalAmountPaise,before.totalAmountPaise);assert.deepEqual(after.customerReceipts[0].allocations,before.allocations);
  assert.equal(after.customerReceipts[0].components[0].method,'UPI');assert.equal(after.accountMovements.length,2);assert.ok(after.accountMovements.every(row=>row.date==='2027-01-02'));
  assert.equal(after.audit.length,1);
});
test('duplicate submission has one effect, changed payload with the same key fails',async()=>{
  const f=fixture(),service=f.load('server/receipt-account-service.ts');
  await service.changeReceiptAccount({},f.identity,changeInput);await service.changeReceiptAccount({},f.identity,changeInput);
  assert.equal(f.records().accountMovements.length,2);
  await assert.rejects(service.changeReceiptAccount({},f.identity,{...changeInput,reason:'changed'}));
});
for(const scenario of ['closed receipt','closed today','stale','reversed','foreign tenant','insufficient cash','invalid method','future receipt','invalid index','invalid receipt total','destination overflow']) {
  test('receipt correction rejects '+scenario+' without partial writes',async()=>{
    const f=fixture();let input={...changeInput};let identity=f.identity;
    if(scenario==='closed receipt')f.setClosed('2027-01-02');
    if(scenario==='closed today')f.setClosed('2027-01-03');
    if(scenario==='stale')input.expectedVersion=1;
    if(scenario==='reversed')f.records().customerReceipts[0].isReversed=true;
    if(scenario==='foreign tenant')identity={...identity,tenantId:'OTHER'};
    if(scenario==='insufficient cash')f.records().tenantAccountBalances[0].balancePaise=0;
    if(scenario==='invalid method')input.method='Cash';
    if(scenario==='future receipt')f.records().customerReceipts[0].date='2027-01-04';
    if(scenario==='invalid index')input.componentIndex=9;
    if(scenario==='invalid receipt total')f.records().customerReceipts[0].totalAmountPaise=1;
    if(scenario==='destination overflow')f.records().tenantAccountBalances[1].balancePaise=Number.MAX_SAFE_INTEGER;
    const before=JSON.stringify(f.records());
    await assert.rejects(f.load('server/receipt-account-service.ts').changeReceiptAccount({},identity,input));assert.equal(JSON.stringify(f.records()),before);
  });
}
test('existing quotation linking is audited, idempotent and keeps amounts and status unchanged',async()=>{
  const f=fixture(),service=f.load('server/enquiry-quotations.ts');
  const input={quotationId:'Q',expectedVersion:1,idempotencyKey:'link-1'};
  await service.attachEnquiryQuotation({},f.identity,'E',input);await service.attachEnquiryQuotation({},f.identity,'E',input);
  assert.equal(f.records().quotations[0].sourceEnquiryId,'E');assert.equal(f.records().quotations[0].status,'Draft');assert.equal(f.records().audit.length,1);assert.equal(f.records().enquiries[0].version,2);
});
for(const scenario of ['wrong customer','other tenant','already linked','converted','cancelled','stale quotation','closed enquiry','won enquiry']) {
  test('quotation linking rejects '+scenario+' without partial writes',async()=>{
    const f=fixture(),quote=f.records().quotations[0];
    if(scenario==='wrong customer')quote.customerId='OTHER';if(scenario==='other tenant')quote.tenantId='OTHER';
    if(scenario==='already linked')quote.sourceEnquiryId='OTHER';if(scenario==='converted')quote.convertedToInvoiceId='I';if(scenario==='cancelled')quote.status='Cancelled';if(scenario==='stale quotation')quote.version=2;
    if(scenario==='closed enquiry')f.records().enquiries[0].status='Closed';if(scenario==='won enquiry')f.records().enquiries[0].status='Won';
    const before=JSON.stringify(f.records());
    await assert.rejects(f.load('server/enquiry-quotations.ts').attachEnquiryQuotation({},f.identity,'E',{quotationId:'Q',expectedVersion:1,idempotencyKey:'link-1'}));assert.equal(JSON.stringify(f.records()),before);
  });
}

test('odd-paise cash and bank allocation totals remain exact and reverse exactly', () => {
  const receipt = {totalAmountPaise: 10001, allocations: [{targetType:'Invoice', targetId:'I', amountPaise:5000}]};
  const positive = receiptInvoiceAccountAmounts(receipt,3333,6668).get('I');
  const negative = receiptInvoiceAccountAmounts(receipt,-3333,-6668).get('I');
  assert.equal(positive.cashPaise + positive.bankPaise, 5000);
  assert.equal(positive.cashPaise + negative.cashPaise, 0);
  assert.equal(positive.bankPaise + negative.bankPaise, 0);
});

test('declaration React output uses emphasis and escapes HTML instead of executing it', () => {
  const module = {exports: {}};
  const filename = path.join(root, 'components/declaration-text.tsx');
  const code = transformSync(readFileSync(filename, 'utf8'), {filename, jsc: {parser: {syntax:'typescript', tsx:true}, target:'es2022', transform:{react:{runtime:'automatic'}}},module:{type:'commonjs'}}).code;
  vm.runInNewContext(code,{module,exports:module.exports,require:name=>name==='@/lib/declaration-format'?{declarationRuns}:require(name)});
  const React=require('react');const {renderToStaticMarkup}=require('react-dom/server');
  const html=renderToStaticMarkup(React.createElement(module.exports.default,{value:'**Bold** *Italic* <script>bad()</script>'}));
  assert.ok(html.includes('<strong>Bold</strong>'));assert.ok(html.includes('<em>Italic</em>'));
  assert.ok(html.includes('&lt;script&gt;bad()&lt;/script&gt;'));assert.equal(html.includes('<script>'),false);
});
