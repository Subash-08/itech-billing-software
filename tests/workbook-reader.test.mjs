import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('..',import.meta.url));
const require=createRequire(root+'/package.json');
const ExcelJS=require('exceljs'),JSZip=require('jszip');
const {transformSync}=require('next/dist/build/swc');
const cache=new Map();
function load(file){file=path.resolve(root,file);if(!path.extname(file))file+='.ts';if(cache.has(file))return cache.get(file).exports;const m={exports:{}};cache.set(file,m);const code=transformSync(readFileSync(file,'utf8'),{filename:file,jsc:{parser:{syntax:'typescript'},target:'es2022'},module:{type:'commonjs'}}).code;new Function('module','exports','require',code)(m,m.exports,s=>s==='server-only'?{}:s.startsWith('@/')?load(s.slice(2)):s.startsWith('.')?load(path.resolve(path.dirname(file),s)):require(s));return m.exports;}
const {readImportWorkbook,readWorkbookForm}=load('server/read-import-workbook.ts');
async function fixture(){const w=new ExcelJS.Workbook();w.addWorksheet('Opening stock').addRows([['Product ID','Quantity','Unit cost before GST (₹)','Received date','Serial numbers'],['PRD-TEST',2,44067.80,'','SERIAL-1,SERIAL-2']]);return w.xlsx.writeBuffer();}
async function prefix(bytes){const z=await JSZip.loadAsync(bytes);for(const name of Object.keys(z.files)){if(!/^xl\/(workbook|styles|sharedStrings|worksheets\/sheet\d+)\.xml$/.test(name))continue;const xml=await z.file(name).async('string');z.file(name,xml.replace('xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"','xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"').replace(/(<\/?)([A-Za-z][\w.-]*)(?=[\s/>])/g,'$1x:$2'));}return z.generateAsync({type:'nodebuffer',compression:'DEFLATE'});}
test('ordinary Excel workbooks retain numeric values and headers',async()=>{const w=await readImportWorkbook(await fixture());assert.equal(w.getWorksheet('Opening stock').getCell('C2').value,44067.8);});
test('prefixed spreadsheet XML works with browser-style ArrayBuffer uploads',async()=>{const bytes=await prefix(await fixture());const w=await readImportWorkbook(new Uint8Array(bytes).buffer);assert.equal(w.getWorksheet('Opening stock').getCell('A2').value,'PRD-TEST');assert.equal(w.getWorksheet('Opening stock').getCell('B2').value,2);});
test('multipart upload preserves the workbook for the same preview path',async()=>{const bytes=await prefix(await fixture());const body=new FormData();body.set('file',new Blob([bytes]),'opening-stock.xlsx');body.set('cutoff','2026-12-27');const parsed=await readWorkbookForm(new Request('http://localhost/import',{method:'POST',body}));const file=parsed.get('file');const w=await readImportWorkbook(await file.arrayBuffer());assert.equal(parsed.get('cutoff'),'2026-12-27');assert.equal(w.getWorksheet('Opening stock').rowCount,2);});
test('malformed and oversized uploads remain blocked',async()=>{await assert.rejects(readImportWorkbook(Buffer.from('not a zip')),/Invalid or unsupported/);await assert.rejects(readImportWorkbook(Buffer.alloc(2*1024*1024+1)),/2 MB/);});
test('unsupported spreadsheet namespace is not rewritten',async()=>{const z=await JSZip.loadAsync(await prefix(await fixture()));const xml=await z.file('xl/workbook.xml').async('string');z.file('xl/workbook.xml',xml.replace('http://schemas.openxmlformats.org/spreadsheetml/2006/main','https://invalid.example/namespace'));await assert.rejects(readImportWorkbook(await z.generateAsync({type:'nodebuffer'})),/Invalid or unsupported/);});
test('archive member limit remains enforced before parsing',async()=>{const z=await JSZip.loadAsync(await fixture());for(let i=0;i<257;i++)z.file('extra'+i+'.xml','x');await assert.rejects(readImportWorkbook(await z.generateAsync({type:'nodebuffer'})),/Invalid or unsupported/);});
test('expanded archive limit remains enforced before namespace conversion',async()=>{const z=await JSZip.loadAsync(await fixture());z.file('xl/extra.xml','x'.repeat(16*1024*1024));await assert.rejects(readImportWorkbook(await z.generateAsync({type:'nodebuffer',compression:'DEFLATE'})),/expands beyond/);});
