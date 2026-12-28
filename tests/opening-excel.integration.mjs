import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(root + '/package.json');
const {MongoClient} = require('mongodb');
const ExcelJS = require('exceljs');
const {transformSync} = require('next/dist/build/swc');
// Isolated local replica set only. Never load application environment files.
process.env.MONGODB_URI = 'mongodb://127.0.0.1:27029/?replicaSet=correction-test';
process.env.MONGODB_DB = 'itech_opening_excel_test';
process.env.MONGODB_FALLBACK_URI = '';
const cache = new Map();
function load(file) {
  file = path.resolve(root, file);
  if (!path.extname(file)) file += '.ts';
  if (cache.has(file)) return cache.get(file).exports;
  const module = {exports: {}}; cache.set(file, module);
  const code = transformSync(readFileSync(file, 'utf8'), {filename: file,
    jsc: {parser: {syntax: 'typescript', tsx: false}, target: 'es2022'}, module: {type: 'commonjs'}}).code;
  const localRequire = specifier => {
      if (specifier === 'server-only') return {};
      if (specifier.startsWith('.')) return load(path.resolve(path.dirname(file), specifier));
      if (specifier.startsWith('@/')) return load(specifier.slice(2));
      return require(specifier);
    };
  // Use one JS realm: ExcelJS uses instanceof Array when writing rows.
  new Function('module', 'exports', 'require', code)(module, module.exports, localRequire);
  return module.exports;
}
const client = await MongoClient.connect(process.env.MONGODB_URI, {serverSelectionTimeoutMS: 5000});
globalThis.itechMongo = Promise.resolve(client);
const db = client.db(process.env.MONGODB_DB);
const tenantId = 'OPENING-EXCEL-LOCAL-' + Date.now();
const identity = {tenantId, userId: 'test', sessionId: 'test'};
const masters = load('server/master-service.ts');
const imports = load('server/product-import.ts');
const opening = load('server/opening-spreadsheet.ts');
const {todayInKolkata, deriveFinancialYear} = load('server/purchase-schema.ts');
const day = new Date(todayInKolkata() + 'T12:00:00Z'); day.setUTCDate(day.getUTCDate() - 1);
const cutoff = day.toISOString().slice(0,10);
const payload = {cutoffDate: cutoff, openingCashPaise: 5000000, openingBankPaise: 15000000,
  draftReceivables: [], draftPayables: [], draftStockLots: [],
  invoiceNumbering: {year: deriveFinancialYear(todayInKolkata()), next: {Invoice: 1, ServiceInvoice: 1, NonGstInvoice: 1}}};
let passed = 0;
async function check(name, fn) {await fn(); passed++; console.log('PASS ' + name);}
const bytes = async w => w.xlsx.writeBuffer();
async function stock(rows) {const w = new ExcelJS.Workbook();w.addWorksheet('Opening stock').addRows([
  ['Product ID','Quantity','Unit cost before GST (₹)','Received date','Serial numbers'], ...rows]);return bytes(w);}
try {
  await check('unsaved setup requires saving a draft', async () => {
    await assert.rejects(imports.createCatalogueWorkbook(identity,'add',{}), /Save your opening setup/);
  });
  await db.collection('companySettings').insertOne({tenantId,name:'Test shop',phone:'9000000000',address:'Sample',state:'Tamil Nadu',stateCode:'33',postalCode:'636001'});
  await masters.saveOpeningDraft(identity,payload);
  const baseline = await db.collection('openingSetups').findOne({tenantId});
  assert.equal(baseline.draftVersion,1);
  await check('stale screens cannot overwrite a newer opening draft',async()=>{
    await assert.rejects(masters.saveOpeningDraft(identity,{...payload,openingCashPaise:0},0),/newer opening draft/);
    const after=await db.collection('openingSetups').findOne({tenantId});
    assert.equal(after.draftVersion,1);assert.equal(after.openingCashPaise,5000000);
  });
  const template = await imports.createCatalogueWorkbook(identity,'add',{});
  const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(template);
  const fields = load('lib/catalogue-import-fields.ts').catalogueFields;
  const sheet = workbook.getWorksheet('Products');
  for(let i=0;i<10;i++) sheet.addRow(Object.keys(fields).map(key => ({
    id:'', revision:'', name:'Import product '+i, description:'Test', category:'Accessories', brand:'Sample', condition:'New', model:'Model '+i,
    hsn:'84716060',cost:354,sellingPrice:590,priceEntryMode:'Inclusive',tax:18,low:2,warranty:12,preferredSupplierId:'',isSerialTracked:i===0?'Serial':'Quantity',
  })[key]));
  const original = await bytes(workbook);
  let draft;
  await check('10 catalogue rows preview without posting stock or changing Draft v1 balances', async () => {
    draft = await imports.saveCatalogueDraft(identity,'add',original);
    assert.equal(draft.rows.length,10);assert.ok(draft.rows.every(r=>r.status==='Ready'));
    assert.equal(await db.collection('products').countDocuments({tenantId}),0);
    assert.equal(JSON.stringify(await db.collection('openingSetups').findOne({tenantId})),JSON.stringify(baseline));
  });
  await check('wrong company workbook is rejected', async () => {
    workbook.getWorksheet('Instructions').getCell('B3').value='OTHER';
    await assert.rejects(imports.saveCatalogueDraft(identity,'add',await bytes(workbook)),/another company/);
    workbook.getWorksheet('Instructions').getCell('B3').value=tenantId;
  });
  await check('update upload is blocked while catalogue export remains available', async () => {
    await assert.rejects(imports.saveCatalogueDraft(identity,'update',original),/updates are disabled/);
    assert.ok((await imports.createCatalogueWorkbook(identity,'update',{})).length);
  });
  await check('formula, stock quantity and missing required product details are flagged', async () => {
    sheet.getCell('C2').value={formula:'1+1',result:2};sheet.getCell('R1').value='Quantity';sheet.getCell('R2').value=5;sheet.getCell('F3').value='';
    const invalid=await imports.saveCatalogueDraft(identity,'add',await bytes(workbook));
    assert.ok(invalid.rows[0].errors.length);assert.ok(invalid.rows[1].errors.length);
    sheet.getCell('C2').value='Import product 0';sheet.getCell('R1').value=null;sheet.getCell('R2').value=null;sheet.getCell('F3').value='Sample';
  });
  await check('reuploading identical catalogue resumes the same import draft',async()=>{
    assert.equal((await imports.saveCatalogueDraft(identity,'add',original)).id,draft.id);
  });
  await check('apply creates 10 zero-stock products once and preserves opening money and version',async()=>{
    draft=await imports.applyCatalogueDraft(identity,draft.id,{updatedAt:draft.updatedAt,rowNumbers:draft.rows.map(r=>r.rowNumber)});
    assert.equal(draft.rows.filter(r=>r.status==='Applied').length,10);
    await imports.applyCatalogueDraft(identity,draft.id,{rowNumbers:draft.rows.map(r=>r.rowNumber)});
    assert.equal(await db.collection('products').countDocuments({tenantId}),10);
    for(const collection of ['stockLots','serialUnits','accountMovements'])assert.equal(await db.collection(collection).countDocuments({tenantId}),0);
    const after=await db.collection('openingSetups').findOne({tenantId});
    assert.equal(after.draftVersion,1);assert.equal(after.openingCashPaise,5000000);assert.equal(after.openingBankPaise,15000000);
    assert.equal(JSON.stringify(after.invoiceNumbering),JSON.stringify(baseline.invoiceNumbering));
  });
  await check('duplicate product names cannot create accidental new entries',async()=>{
    const again=await imports.saveCatalogueDraft(identity,'add',await bytes(workbook));
    assert.ok(again.rows.every(r=>r.errors.some(e=>/already exists/.test(e))));
  });
  const products=await db.collection('products').find({tenantId}).sort({name:1}).toArray();
  const serial=products.find(p=>p.isSerialTracked), quantity=products.find(p=>!p.isSerialTracked);
  const good=await stock([[serial._id,2,300,'','OPEN-001,OPEN-002'],[quantity._id,10,80,'','']]);
  let preview;
  await check('stock preview validates quantity, before-GST cost, serials and blank cutoff date',async()=>{
    preview=await opening.previewOpeningSheet(good,'stock',tenantId,cutoff);
    assert.ok(preview.rows.every(r=>r.lot));assert.equal(preview.rows[0].lot.receivedDate,cutoff);
    assert.equal(await db.collection('stockLots').countDocuments({tenantId}),0);
  });
  await check('unknown IDs, fractional quantity, missing or duplicate serials, unwanted serials and future dates fail',async()=>{
    const rows=[['OTHER',1,300,'',''],[quantity._id,1.5,300,'',''],[serial._id,2,300,'','ONE'],[serial._id,2,300,'','A,A'],[quantity._id,1,300,'','BAD'],[quantity._id,1,300,'2099-01-01',''],[quantity._id,1,-1,'','']];
    const result=await opening.previewOpeningSheet(await stock(rows),'stock',tenantId,cutoff);
    assert.ok(result.rows.every(r=>r.error));
  });
  await check('invalid and oversized workbooks fail safely',async()=>{
    await assert.rejects(opening.previewOpeningSheet(Buffer.from('bad'),'stock',tenantId,cutoff),/unsupported Excel/);
    await assert.rejects(opening.previewOpeningSheet(Buffer.alloc(2*1024*1024+1),'stock',tenantId,cutoff),/2 MB/);
  });
  await check('supplier opening dues validate IDs, unpaid amounts and repeated saved bills',async()=>{
    const supplierId='SUP-OPEN-EXCEL-'+tenantId;
    await db.collection('suppliers').insertOne({_id:supplierId,tenantId,name:'Opening supplier',status:'Active'});
    const w=new ExcelJS.Workbook(); const s=w.addWorksheet('Opening payables');
    s.addRows([['Supplier ID','Bill reference','Bill date','Amount still due (₹)','Notes'],[supplierId,'OLD-001','',15000,'Only unpaid amount']]);
    const result=await opening.previewOpeningSheet(await bytes(w),'payables',tenantId,cutoff);
    assert.equal(result.rows[0].payable.amountPaise,1500000);
    await db.collection('openingSetups').updateOne({tenantId},{$set:{draftPayables:[result.rows[0].payable]}});
    assert.ok((await opening.previewOpeningSheet(await bytes(w),'payables',tenantId,cutoff)).rows[0].error);
    await db.collection('openingSetups').updateOne({tenantId},{$set:{draftPayables:[]}});
    s.getCell('A2').value='WRONG-COMPANY';
    assert.ok((await opening.previewOpeningSheet(await bytes(w),'payables',tenantId,cutoff)).rows[0].error);
    s.getCell('A2').value=supplierId; s.getCell('D2').value=0;
    assert.ok((await opening.previewOpeningSheet(await bytes(w),'payables',tenantId,cutoff)).rows[0].error);
  });
  await check('500 row limit, header changes and stale catalogue edits are rejected',async()=>{
    await assert.rejects(opening.previewOpeningSheet(await stock(Array.from({length:501},()=>[quantity._id,1,300,'',''])),'stock',tenantId,cutoff),/500/);
    const w=new ExcelJS.Workbook();w.addWorksheet('Opening stock').addRow(['Changed header']);
    await assert.rejects(opening.previewOpeningSheet(await bytes(w),'stock',tenantId,cutoff),/Column 1 must be "Product ID"/);
    await assert.rejects(opening.previewOpeningSheet(original,'stock',tenantId,cutoff),/product-list file/);
    await assert.rejects(imports.editCatalogueDraft(identity,draft.id,{updatedAt:'2000-01-01T00:00:00.000Z',rows:[{rowNumber:2,values:{name:'Changed'}}]}),/draft changed/);
  });
  const merged=await masters.saveOpeningDraft(identity,{...payload,draftStockLots:preview.rows.map(r=>r.lot)});
  await check('saving imported lots retains cash, bank, numbering and draft stock without posting',async()=>{
    const stored=await db.collection('openingSetups').findOne({tenantId});
    assert.equal(stored.openingCashPaise,5000000);assert.equal(stored.openingBankPaise,15000000);
    assert.equal(stored.draftStockLots.length,2);assert.equal(await db.collection('stockLots').countDocuments({tenantId}),0);
    const repeated=await opening.previewOpeningSheet(good,'stock',tenantId,cutoff);
    assert.ok(repeated.rows.every(r=>r.error));
  });
  await check('old update import drafts cannot be read, edited or applied',async()=>{
    const old=await db.collection('productImportDrafts').findOne({_id:draft.id});
    const oldId='PIM-'+'b'.repeat(64);
    await db.collection('productImportDrafts').insertOne({...old,_id:oldId,mode:'update'});
    for(const fn of [()=>imports.getCatalogueDraft(identity,oldId),()=>imports.editCatalogueDraft(identity,oldId,{rows:[{rowNumber:2,values:{name:'Changed'}}]}),()=>imports.applyCatalogueDraft(identity,oldId,{rowNumbers:[2]})]) await assert.rejects(fn(),/updates are disabled/);
  });
  await check('other companies cannot read import drafts or use these product IDs',async()=>{
    await assert.rejects(imports.getCatalogueDraft({...identity,tenantId:'OTHER'},draft.id),/not found/);
  });
  await check('finalization posts opening lots and serials exactly once',async()=>{
    await masters.finalizeOpeningSetup(identity,{expectedDraftVersion:merged.draftVersion});
    assert.equal(await db.collection('stockLots').countDocuments({tenantId}),2);
    assert.equal(await db.collection('serialUnits').countDocuments({tenantId}),2);
    assert.equal(await db.collection('accountMovements').countDocuments({tenantId}),2);
    await assert.rejects(masters.finalizeOpeningSetup(identity,{expectedDraftVersion:merged.draftVersion}),/finalized/);
  });
  await check('all import reads, uploads, edits, apply and templates close after finalization',async()=>{
    for(const fn of [()=>imports.listCatalogueDrafts(identity),()=>imports.saveCatalogueDraft(identity,'add',original),()=>imports.applyCatalogueDraft(identity,draft.id,{rowNumbers:[2]}),()=>imports.editCatalogueDraft(identity,draft.id,{rows:[{rowNumber:2,values:{name:'Changed'}}]}),()=>imports.createCatalogueWorkbook(identity,'add',{}),()=>opening.openingTemplate('stock',tenantId),()=>opening.previewOpeningSheet(good,'stock',tenantId,cutoff)]) await assert.rejects(fn(),/finalized/);
    assert.ok((await imports.createCatalogueWorkbook(identity,'update',{})).length);
  });
  console.log(`${passed} opening Excel checks passed. Only isolated localhost test records were written.`);
} finally {
  for(const collection of await db.listCollections().toArray()) await db.collection(collection.name).deleteMany({tenantId});
  await client.close();
}
