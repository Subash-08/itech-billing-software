import 'server-only';
import {assertInventorySpreadsheetImportEnabled} from './inventory-import-access';
import ExcelJS from 'exceljs';
import {AppError, database} from './db';
import {CalendarDateSchema, DraftPayableSchema, DraftStockLotSchema} from './master-schema';
import {canonicalSerialKey} from './serial-identity';
import {readImportWorkbook} from './read-import-workbook';

export type OpeningSheet = 'stock' | 'payables';
const headers = {
  stock: ['Product ID', 'Quantity', 'Unit cost before GST (₹)', 'Received date', 'Serial numbers'],
  payables: ['Supplier ID', 'Bill reference', 'Bill date', 'Amount still due (₹)', 'Notes'],
};
const sheetNames = {stock: 'Opening stock', payables: 'Opening payables'};

export async function openingTemplate(kind: OpeningSheet, tenantId: string) {
  const db = await database();
  await assertInventorySpreadsheetImportEnabled(db, tenantId);
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(sheetNames[kind], {views: [{state: 'frozen', ySplit: 1}]});
  sheet.addRow(headers[kind]).font = {bold: true, color: {argb: 'FFFFFFFF'}};
  sheet.getRow(1).fill = {type: 'pattern', pattern: 'solid', fgColor: {argb: 'FF153C54'}};
  sheet.columns.forEach((column, index) => {
    column.width = index === 4 ? 38 : 25;
    if ((kind === 'stock' ? [0, 3, 4] : [0, 1, 2, 4]).includes(index)) column.numFmt = '@';
  });
  const guide = workbook.addWorksheet('Guide');
  guide.getColumn(1).width = 100;
  guide.addRow(['Enter one row per stock lot or supplier bill. Keep the column headers.']);
  guide.addRow(['Use YYYY-MM-DD dates. A blank date uses your opening cutoff.']);
  guide.addRow([kind === 'stock'
    ? 'Use published Product IDs and one serial per tracked unit, separated by line breaks or commas.'
    : 'Use active Supplier IDs and the amount still unpaid at cutoff. Enter payments separately after cutoff.']);
  const records = await db.collection(kind === 'stock' ? 'products' : 'suppliers')
    .find({tenantId, status: 'Active'}, {projection: {name: 1, isSerialTracked: 1}})
    .sort({name: 1, _id: 1}).limit(5001).toArray();
  const lookup = workbook.addWorksheet(kind === 'stock' ? 'Product IDs' : 'Supplier IDs');
  lookup.addRow(kind === 'stock' ? ['Product ID', 'Name', 'Serial tracked'] : ['Supplier ID', 'Name']).font = {bold: true};
  lookup.columns.forEach(column => {column.width = 28;});
  for (const record of records.slice(0, 5000)) {
    lookup.addRow([String(record._id), record.name, ...(kind === 'stock' ? [record.isSerialTracked ? 'Yes' : 'No'] : [])]);
  }
  if (records.length > 5000) guide.addRow(['The lookup shows the first 5,000 records. You may use other active IDs from Inventory or Suppliers.']);
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}

function cell(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'number' || typeof value === 'string') return String(value).trim();
  throw new Error('Use plain values in editable cells.');
}

function moneyPaise(value: string): number {
  if (!/^\d+(\.\d{1,2})?$/.test(value)) throw new Error('Enter an amount in rupees with at most two decimals.');
  return Math.round(Number(value) * 100);
}

export async function previewOpeningSheet(bytes: ArrayBuffer, kind: OpeningSheet, tenantId: string, cutoff: string) {
  const db = await database();
  await assertInventorySpreadsheetImportEnabled(db, tenantId);
  if (!CalendarDateSchema.safeParse(cutoff).success) throw new AppError(400, 'Choose a valid opening cutoff first.');
  const workbook = await readImportWorkbook(bytes);
  const sheet = workbook.getWorksheet(sheetNames[kind]);
  if (!sheet) {
    if (workbook.getWorksheet('Products')) {
      throw new AppError(400, 'This is a product-list file. Use Import product list to create products. To add quantities, upload the opening-stock file here.');
    }
    throw new AppError(400, `This file needs a sheet named "${sheetNames[kind]}". Found: ${workbook.worksheets.map(item => item.name).join(', ') || 'no sheets'}. Download the template from this dialog.`);
  }
  const mismatch = headers[kind].findIndex((header, index) => sheet.getRow(1).getCell(index + 1).text.trim() !== header);
  if (mismatch !== -1) {
    const found = sheet.getRow(1).getCell(mismatch + 1).text.trim();
    throw new AppError(400, `Column ${mismatch + 1} must be "${headers[kind][mismatch]}". Found "${found || '(blank)'}". Keep the template headings in row 1.`);
  }
  if (sheet.rowCount > 501) throw new AppError(400, 'Import up to 500 rows per file.');
  const setup = await db.collection('openingSetups').findOne({tenantId});
  if (setup?.status === 'Finalized') throw new AppError(409, 'Opening balances are finalized.');
  const lookup = new Set<string>();
  const entries: {rowNumber: number; values: string[]; error?: string}[] = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    let values: string[] = [];
    try {
      values = headers[kind].map((_, index) => cell(row.getCell(index + 1).value));
      if (!values.some(Boolean)) return;
      if (row.cellCount > headers[kind].length) throw new Error('Remove extra columns from the import sheet.');
      lookup.add(values[0]);
      entries.push({rowNumber, values});
    } catch (error) {
      entries.push({rowNumber, values, error: (error as Error).message});
    }
  });
  if (!entries.length) throw new AppError(400, 'Add at least one row to the template.');
  const records = await db.collection<{_id: string; tenantId: string; status: string; name: string; isSerialTracked?: boolean}>(kind === 'stock' ? 'products' : 'suppliers')
    .find({_id: {$in: [...lookup]}, tenantId, status: 'Active'}, {projection: {name: 1, isSerialTracked: 1}}).toArray();
  const byId = new Map(records.map(record => [String(record._id), record]));
  const serialsInFile = new Set<string>((setup?.draftStockLots || []).flatMap((lot: {serials?: string[]}) => (lot.serials || []).map(canonicalSerialKey)));
  const billsInFile = new Set<string>((setup?.draftPayables || []).map((bill: {supplierId: string; reference: string}) => JSON.stringify([bill.supplierId, bill.reference.trim().toLowerCase()])));
  const lotsInFile = new Set<string>((setup?.draftStockLots || []).filter((lot: {serials?: string[]}) => !lot.serials?.length).map((lot: {productId: string; receivedDate?: string; qty: number; costPaise: number}) => JSON.stringify([lot.productId, lot.receivedDate || cutoff, lot.qty, lot.costPaise])));
  const rows = entries.map(({rowNumber, values, error}) => {
    try {
      if (error) throw new Error(error);
      const [id, first, second, fourth, fifth] = values;
      const record = byId.get(id);
      if (!record) throw new Error(kind === 'stock' ? 'Choose an active Product ID.' : 'Choose an active Supplier ID.');
      if (kind === 'stock') {
        const serials = fifth.split(/[\n,]+/).map(value => value.trim()).filter(Boolean);
        const lot = DraftStockLotSchema.parse({
          productId: id, qty: Number(first), costPaise: moneyPaise(second), receivedDate: fourth || cutoff, serials,
        });
        if (lot.receivedDate! > cutoff) throw new Error('Received date must be on or before the cutoff.');
        if (!Number.isSafeInteger(lot.qty * lot.costPaise)) throw new Error('Stock value is too large.');
        if (record.isSerialTracked ? serials.length !== lot.qty : serials.length > 0) {
          throw new Error(record.isSerialTracked ? 'Enter one serial per unit.' : 'Remove serials for quantity-tracked stock.');
        }
        const keys = serials.map(canonicalSerialKey);
        if (new Set(keys).size !== keys.length || keys.some(key => serialsInFile.has(key))) throw new Error('Duplicate serial in this upload.');
        const lotKey = JSON.stringify([lot.productId, lot.receivedDate || cutoff, lot.qty, lot.costPaise]);
        if (!keys.length && lotsInFile.has(lotKey)) throw new Error('Stock lot already exists in the draft or this upload. Combine matching quantities before importing.');
        if (!keys.length) lotsInFile.add(lotKey);
        keys.forEach(key => serialsInFile.add(key));
        return {rowNumber, name: record.name, lot};
      }
      if (!first) throw new Error('Enter the supplier bill reference.');
      const payable = DraftPayableSchema.parse({
        supplierId: id, reference: first, date: second || cutoff, amountPaise: moneyPaise(fourth), notes: fifth,
      });
      if (payable.date > cutoff) throw new Error('Bill date must be on or before the cutoff.');
      const key = JSON.stringify([id, payable.reference.toLowerCase()]);
      if (billsInFile.has(key)) throw new Error('Duplicate bill reference for this supplier.');
      billsInFile.add(key);
      return {rowNumber, name: record.name, payable};
    } catch (error) {
      const issue = (error as {issues?: {message: string}[]}).issues?.[0];
      return {rowNumber, error: issue?.message || (error as Error).message};
    }
  });
  return {rows};
}
