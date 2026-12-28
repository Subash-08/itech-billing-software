import 'server-only';
import {assertInventorySpreadsheetImportEnabled} from './inventory-import-access';
import {createHash} from 'node:crypto';
import {Workbook, type CellValue} from 'exceljs';
import type {ClientSession, Db} from 'mongodb';
import {z} from 'zod';
import {
  catalogueClearToken, catalogueFields, type CatalogueDraft, type CatalogueDraftSummary,
  type CatalogueField, type CatalogueMode, type CatalogueRow, type CatalogueValues,
} from '@/lib/catalogue-import-fields';
import {AppError, database, mongo} from './db';
import {col, createProduct, updateProduct} from './master-service';
import {ProductInputSchema, type ProductInput} from './master-schema';
import {readImportWorkbook} from './read-import-workbook';
import type {Identity} from './security';

const maxRows = 500;
const maxApplyRows = 25;
const maxColumns = 30;
const version = 'itech-catalogue-v1';
const fields = Object.keys(catalogueFields) as CatalogueField[];
const optionalFields = new Set<CatalogueField>(['description', 'model', 'preferredSupplierId']);
const trackingSources = [
  ['stockLots', 'productId'],
  ['stockMovements', 'productId'],
  ['stockReservations', 'productId'],
  ['purchases', 'lines.productId'],
  ['invoices', 'lines.productId'],
  ['quotations', 'lines.productId'],
  ['serviceJobs', 'parts.productId'],
] as const;

const draftMode = z.enum(['add', 'update']);
const patchFields = z.enum([...fields, 'quantity']);
const patchInput = z.object({
  updatedAt: z.iso.datetime().optional(),
  rows: z.array(z.object({
    rowNumber: z.number().int().min(2).max(maxRows + 1),
    values: z.partialRecord(patchFields, z.string().max(1001)),
  }).strict()).min(1).max(maxRows),
}).strict();
const applyInput = z.object({
  updatedAt: z.iso.datetime().optional(),
  rowNumbers: z.array(z.number().int().min(2).max(maxRows + 1)).min(1).max(maxApplyRows),
}).strict();

type StoredRow = {
  rowNumber: number;
  values: CatalogueValues;
  cellErrors: Partial<Record<CatalogueField | 'quantity', string>>;
  unsupportedColumns?: string[];
  appliedProductId?: string;
  applyError?: string;
};

type ImportDraft = {
  _id: string;
  tenantId: string;
  mode: CatalogueMode;
  rows: StoredRow[];
  rowCount: number;
  appliedCount: number;
  revision: number;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
};
type CatalogueProduct = Partial<ProductInput> & {_id: string; status?: string; updatedAt?: Date; createdAt?: Date};
type Reviews = {rows: CatalogueRow[]; inputs: Map<number, ProductInput>};
type ProductQuery = {q?: string; category?: string; status?: string; stock?: string; productIds?: string[]; page?: string};

function drafts(db: Db) {
  return db.collection<ImportDraft>('productImportDrafts');
}

function draftFilter(identity: Identity, id: string) {
  if (!/^PIM-[a-f\d]{64}$/.test(id)) throw new AppError(404, 'Import draft not found.');
  return {_id: id, tenantId: identity.tenantId};
}

function summary(draft: ImportDraft): CatalogueDraftSummary {
  return {
    id: draft._id,
    mode: draft.mode,
    createdAt: draft.createdAt.toISOString(),
    updatedAt: draft.updatedAt.toISOString(),
    rowCount: draft.rowCount,
    appliedCount: draft.appliedCount,
  };
}

// Normalize stored catalogue amounts to GST-inclusive rupees for a lossless round-trip.
function storedValues(product: CatalogueProduct): CatalogueValues {
  return {
    id: product._id,
    name: product.name ?? '',
    description: product.description ?? '',
    category: product.category ?? '',
    brand: product.brand ?? '',
    condition: product.condition ?? 'New',
    model: product.model ?? '',
    hsn: product.hsn ?? '',
    cost: String((product.costPaise ?? 0) / 100),
    sellingPrice: String((product.sellingPricePaise ?? 0) / 100),
    priceEntryMode: product.priceEntryMode ?? 'Inclusive',
    tax: String((product.taxBasisPoints ?? 1800) / 100),
    low: String(product.low ?? 2),
    warranty: String(product.warranty ?? 12),
    preferredSupplierId: product.preferredSupplierId ?? '',
    isSerialTracked: product.isSerialTracked ? 'Serial' : 'Quantity',
  };
}
function productRevision(product: CatalogueProduct): string {
  return createHash('sha256').update(JSON.stringify([
    storedValues(product), product.status, product.updatedAt ?? product.createdAt, product.isSerialTracked,
  ])).digest('hex');
}

function cellText(value: CellValue, label: string): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    const text = String(value).trim();
    if (text.length > 1000) throw new Error(label + ' is too long.');
    return text;
  }
  if ('richText' in value) return cellText(value.richText.map(part => part.text).join(''), label);
  throw new Error(label + ' must contain plain text or a number. Formulas and other cell types are unsupported.');
}

function readRows(workbook: Workbook, identity: Identity, mode: CatalogueMode): StoredRow[] {
  const instructions = workbook.getWorksheet('Instructions');
  const sheet = workbook.getWorksheet('Products');
  if (!sheet || instructions?.getCell('B1').value !== version || instructions.getCell('B2').value !== mode) {
    throw new AppError(400, 'Download the matching catalogue template and keep the Products and Instructions sheets.');
  }
  if (instructions.getCell('B3').value !== identity.tenantId) {
    throw new AppError(400, 'This catalogue workbook belongs to another company.');
  }
  if (sheet.rowCount > maxRows + 1 || sheet.columnCount > maxColumns) {
    throw new AppError(400, 'A catalogue workbook can contain up to ' + maxRows + ' products and ' + maxColumns + ' columns.');
  }

  const byHeader = new Map<string, CatalogueField>(
    fields.map(field => [catalogueFields[field].toLowerCase(), field]),
  );
  const headings = new Map<number, {label: string; field?: CatalogueField | 'quantity'}>();
  const usedFields = new Set<string>();
  const quantityHeaders = /^(qty|quantity|stock|stock quantity|on hand|available|available quantity|serials|serial numbers|serial number)$/i;
  for (let column = 1; column <= sheet.columnCount; column++) {
    let label: string;
    try {
      label = cellText(sheet.getRow(1).getCell(column).value, 'Column heading');
    } catch {
      throw new AppError(400, 'Use plain text in every column heading.');
    }
    const field = byHeader.get(label.toLowerCase()) ?? (quantityHeaders.test(label) ? 'quantity' : undefined);
    if (field && field !== 'quantity' && usedFields.has(field)) throw new AppError(400, 'Duplicate column: ' + label + '.');
    if (field) usedFields.add(field);
    headings.set(column, {label: label || 'Column ' + column, field});
  }

  if (!usedFields.has('name') || (mode === 'update' && (!usedFields.has('id') || !usedFields.has('revision')))) {
    throw new AppError(400, 'Keep the Name column and, for updates, Product ID and Revision.');
  }

  const rows: StoredRow[] = [];
  for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber++) {
    const row = sheet.getRow(rowNumber);
    const values: CatalogueValues = {};
    const cellErrors: StoredRow['cellErrors'] = {};
    const unsupportedColumns: string[] = [];
    for (const [column, {field, label}] of headings) {
      const value = row.getCell(column).value;
      if (value === null || value === undefined || value === '') continue;
      if (!field) {
        unsupportedColumns.push(label);
        continue;
      }
      try {
        values[field] = cellText(value, label);
      } catch (error) {
        cellErrors[field] = (error as Error).message;
        if (field === 'quantity') values.quantity = 'Unsupported';
      }
    }
    if (Object.values(values).some(Boolean) || Object.keys(cellErrors).length || unsupportedColumns.length) {
      rows.push({rowNumber, values, cellErrors, ...(unsupportedColumns.length ? {unsupportedColumns} : {})});
    }
  }
  if (!rows.length) throw new AppError(400, 'No product rows found in the workbook.');
  return rows;
}

const stockError = 'Stock quantity and serials cannot be changed here. Use Opening Inventory, Purchase Receipt or Adjust stock.';

function decimalPaise(text: string, label: string, errors: string[]) {
  const amount = Math.round(Number(text) * 100);
  if (!/^\d+(?:\.\d{1,2})?$/.test(text) || !Number.isSafeInteger(amount)) {
    errors.push(label + ' must be a non-negative number with up to two decimal places.');
    return 0;
  }
  return amount;
}

function makeInput(mode: CatalogueMode, values: CatalogueValues, previous: CatalogueValues, errors: string[]) {
  const merged: CatalogueValues = {...previous};
  for (const field of fields) {
    const value = values[field]?.trim();
    if (!value) continue;
    if (value.toLowerCase() === catalogueClearToken) {
      if (optionalFields.has(field)) merged[field] = '';
      else errors.push(catalogueFields[field] + ' cannot be cleared.');
    } else {
      merged[field] = value;
    }
  }
  const tracking = merged.isSerialTracked?.toLowerCase();
  if (tracking !== 'serial' && tracking !== 'quantity') {
    errors.push('Choose Serial or Quantity for Tracking type.');
  }
  if (mode === 'add' && !merged.model) errors.push('Model is required for a new product.');
  const whole = (field: 'low' | 'warranty', fallback: number) => {
    const text = merged[field];
    if (!text) return fallback;
    if (!/^\d+$/.test(text)) errors.push(catalogueFields[field] + ' must be a whole non-negative number.');
    return Number(text);
  };
  const input = ProductInputSchema.safeParse({
    name: merged.name ?? '', description: merged.description, category: merged.category ?? '',
    brand: merged.brand ?? '', condition: merged.condition ?? 'New', model: merged.model, hsn: merged.hsn ?? '',
    costPaise: decimalPaise(merged.cost ?? '', catalogueFields.cost, errors),
    sellingPricePaise: decimalPaise(merged.sellingPrice ?? '', catalogueFields.sellingPrice, errors),
    priceEntryMode: merged.priceEntryMode ?? 'Inclusive',
    taxBasisPoints: decimalPaise(merged.tax ?? '', catalogueFields.tax, errors),
    low: whole('low', 2), warranty: whole('warranty', 12),
    preferredSupplierId: merged.preferredSupplierId, isSerialTracked: tracking === 'serial',
  });
  if (!input.success) {
    for (const issue of input.error.issues) {
      const field = String(issue.path[0]);
      errors.push(field + ': ' + issue.message);
    }
    return null;
  }
  return input.data;
}

async function referencesByProduct(db: Db, identity: Identity, ids: string[], session?: ClientSession) {
  const seen = new Set<string>();
  if (!ids.length) return seen;
  for (const [collection, path] of trackingSources) {
    const remaining = ids.filter(id => !seen.has(id));
    if (!remaining.length) break;
    const matches = await col(db, collection).distinct(
      path, {tenantId: identity.tenantId, [path]: {$in: remaining}}, {session},
    );
    for (const id of matches) if (typeof id === 'string') seen.add(id);
  }
  return seen;
}

function duplicateCounts(values: string[]) {
  const counts = new Map<string, number>();
  for (const value of values) if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

async function review(
  db: Db, identity: Identity, draft: ImportDraft, storedRows = draft.rows, session?: ClientSession,
): Promise<Reviews> {
  const pending = storedRows.filter(row => !row.appliedProductId);
  const pendingIds = pending.map(row => row.values.id ?? '').filter(Boolean);
  const names = draft.mode === 'add' ? pending.map(row => row.values.name ?? '').filter(Boolean) : [];
  const productDocuments: CatalogueProduct[] = [];
  if (pendingIds.length || names.length) {
    productDocuments.push(...await db.collection<CatalogueProduct>('products').find({
      tenantId: identity.tenantId,
      ...(draft.mode === 'add' ? {name: {$in: names}} : {_id: {$in: pendingIds}}),
    }, {session, collation: {locale: 'en', strength: 2}}).toArray());
  }

  const products = new Map(productDocuments.map(product => [product._id, product]));
  const referenceIds = pending.flatMap(({values}) => {
    const product = products.get(values.id ?? '');
    if (!product || !values.isSerialTracked) return [];
    return values.isSerialTracked.toLowerCase() === storedValues(product).isSerialTracked?.toLowerCase() ? [] : [product._id];
  });
  const referenced = await referencesByProduct(db, identity, [...new Set(referenceIds)], session);
  const suppliers = new Set(pending.map(row => row.values.preferredSupplierId || products.get(row.values.id ?? '')?.preferredSupplierId)
    .filter((id): id is string => !!id && id.toLowerCase() !== catalogueClearToken));
  const activeSuppliers = new Set(suppliers.size ? await col(db, 'suppliers').distinct('_id', {
    tenantId: identity.tenantId, _id: {$in: [...suppliers]}, status: 'Active',
  }, {session}) : []);
  const idCounts = duplicateCounts(draft.rows.map(row => row.values.id ?? ''));
  const nameCounts = duplicateCounts(draft.rows.map(row => row.values.name?.trim().toLowerCase() ?? ''));
  const knownNames = new Set(productDocuments.map(product => product.name?.toLowerCase()));
  const inputs = new Map<number, ProductInput>();

  const rows = storedRows.map((row): CatalogueRow => {
    const {rowNumber, values} = row;
    const empty = {rowNumber, values, errors: [], warnings: [], changes: []};
    if (row.appliedProductId) return {...empty, status: 'Applied', productId: row.appliedProductId};

    const errors = Object.values(row.cellErrors).filter((value): value is string => !!value);
    const warnings: string[] = [];
    const conflicts: string[] = [];
    const product = products.get(values.id ?? '');
    const previous = product ? storedValues(product) : {};
    if (values.quantity?.trim()) errors.push(stockError);
    if (row.unsupportedColumns?.length) {
      errors.push('Unsupported columns have values: ' + row.unsupportedColumns.join(', ') + '. Remove these values and upload again.');
    }
    if (draft.mode === 'update') {
      if (!values.id) errors.push('Product ID is required.');
      else if (!product) conflicts.push('Product ID does not exist in this company.');
      else {
        if (product.status === 'Archived') conflicts.push('Restore this archived product before updating it.');
        if (values.revision !== productRevision(product)) conflicts.push('The product changed or its revision is missing. Export it again and reapply your changes.');
        if (referenced.has(product._id)) conflicts.push('Tracking type cannot change after this product has been used in stock or documents.');
      }
      if ((idCounts.get(values.id ?? '') ?? 0) > 1) conflicts.push('Product ID is repeated in this workbook.');
    } else {
      if (values.id || values.revision) errors.push('Clear Product ID and Revision when adding a new product.');
      const name = values.name?.toLowerCase() ?? '';
      if (knownNames.has(name) || (nameCounts.get(name) ?? 0) > 1) {
        errors.push('This product name already exists or is repeated in this workbook. Use the existing product for opening stock, or give a different product a distinct name.');
      }
    }

    const input = makeInput(draft.mode, values, previous, errors);
    if (input?.preferredSupplierId && !activeSuppliers.has(input.preferredSupplierId)) {
      errors.push('Preferred supplier ID must belong to an active supplier in this company.');
    }
    const next = input ? storedValues({_id: values.id ?? '', ...input}) : {};
    const changes = fields.filter(field => field !== 'id' && field !== 'revision' && (previous[field] ?? '') !== (next[field] ?? ''))
      .map(field => ({field, previous: previous[field] ?? '', value: next[field] ?? ''}));
    if (draft.mode === 'update' && product && input && !changes.length) warnings.push('This row makes no changes.');
    if (input && !conflicts.length && !errors.length) inputs.set(rowNumber, input);
    return {...empty, errors: [...errors, ...conflicts, ...(row.applyError ? [row.applyError] : [])], warnings, changes,
      status: conflicts.length || row.applyError ? 'Conflict' : errors.length ? 'NeedsDetails' : 'Ready',
    };
  });

  return {rows, inputs};
}

async function renderDraft(db: Db, identity: Identity, draft: ImportDraft): Promise<CatalogueDraft> {
  return {...summary(draft), rows: (await review(db, identity, draft)).rows};
}

export async function listCatalogueDrafts(identity: Identity) {
  const db = await database();
  await assertInventorySpreadsheetImportEnabled(db, identity.tenantId);
  const records = await drafts(db).find({tenantId: identity.tenantId, mode: 'add'}, {
    projection: {mode: 1, rowCount: 1, appliedCount: 1, createdAt: 1, updatedAt: 1},
  }).sort({updatedAt: -1}).limit(50).toArray();
  return {drafts: records.map(summary)};
}

export async function getCatalogueDraft(identity: Identity, id: string) {
  const db = await database();
  const draft = await drafts(db).findOne(draftFilter(identity, id));
  if (!draft) throw new AppError(404, 'Import draft not found.');
  await assertInventorySpreadsheetImportEnabled(db, identity.tenantId, draft.mode);
  return renderDraft(db, identity, draft);
}

export async function saveCatalogueDraft(identity: Identity, requestedMode: unknown, bytes: ArrayBuffer) {
  const mode = draftMode.parse(requestedMode);
  const id = 'PIM-' + createHash('sha256').update(JSON.stringify([identity.tenantId, mode])).update(new Uint8Array(bytes)).digest('hex');
  const db = await database();
  await assertInventorySpreadsheetImportEnabled(db, identity.tenantId, mode);
  const filter = draftFilter(identity, id);
  const existing = await drafts(db).findOne(filter);
  if (existing) return renderDraft(db, identity, existing);
  const workbook = await readImportWorkbook(bytes);
  const rows = readRows(workbook, identity, mode);
  const timestamp = new Date();
  const draft = {
    _id: id, tenantId: identity.tenantId, mode, rows,
    rowCount: rows.length, appliedCount: 0, revision: 1, createdBy: identity.userId,
    createdAt: timestamp, updatedAt: timestamp,
  };
  const saved = await drafts(db).findOneAndUpdate(filter, {$setOnInsert: draft}, {
    upsert: true, returnDocument: 'after',
  }).catch(error => {
    if (error?.code !== 11000) throw error;
    return drafts(db).findOne(filter);
  });
  if (!saved) throw new AppError(500, 'Could not save import draft.');
  return renderDraft(db, identity, saved);
}

function checkVersion(draft: ImportDraft, updatedAt?: string) {
  if (updatedAt && updatedAt !== draft.updatedAt.toISOString()) {
    throw new AppError(409, 'This import draft changed. Open it again before applying edits.');
  }
}

function checkDuplicateRows(rowNumbers: number[]) {
  if (new Set(rowNumbers).size !== rowNumbers.length) throw new AppError(400, 'Each row number may appear only once.');
}

function nextTimestamp(previous: Date) {
  return new Date(Math.max(Date.now(), previous.getTime() + 1));
}

export async function editCatalogueDraft(identity: Identity, id: string, payload: unknown) {
  const input = patchInput.parse(payload);
  checkDuplicateRows(input.rows.map(row => row.rowNumber));
  const db = await database();
  const filter = draftFilter(identity, id);
  const draft = await drafts(db).findOne(filter);
  if (!draft) throw new AppError(404, 'Import draft not found.');
  await assertInventorySpreadsheetImportEnabled(db, identity.tenantId, draft.mode);
  checkVersion(draft, input.updatedAt);
  const byNumber = new Map(input.rows.map(row => [row.rowNumber, row.values]));
  const rows = draft.rows.map(row => {
    const updates = byNumber.get(row.rowNumber);
    if (!updates) return row;
    byNumber.delete(row.rowNumber);
    if (row.appliedProductId) throw new AppError(409, 'Already applied rows cannot be edited.');
    if (updates.revision !== undefined && updates.revision !== row.values.revision) {
      throw new AppError(400, 'Revision cannot be edited. Export the product again.');
    }
    if (draft.mode === 'update' && updates.id !== undefined && updates.id !== row.values.id) {
      throw new AppError(400, 'Product ID cannot be changed on an update draft. Upload a fresh catalogue export.');
    }
    const cellErrors = {...row.cellErrors};
    for (const field of Object.keys(updates) as Array<keyof CatalogueValues>) delete cellErrors[field];
    return {...row, applyError: '', values: {...row.values, ...updates}, cellErrors};
  });
  if (byNumber.size) throw new AppError(400, 'Some selected rows do not exist in the draft.');
  const next = await drafts(db).findOneAndUpdate({...filter, revision: draft.revision}, {
    $set: {rows, updatedAt: nextTimestamp(draft.updatedAt)}, $inc: {revision: 1},
  }, {returnDocument: 'after'});
  if (!next) throw new AppError(409, 'This import draft changed. Open it again before saving.');
  return renderDraft(db, identity, next);
}

export async function applyCatalogueDraft(identity: Identity, id: string, payload: unknown) {
  const input = applyInput.parse(payload);
  checkDuplicateRows(input.rowNumbers);
  const client = await mongo();
  const db = client.db(process.env.MONGODB_DB || 'itech_dev');
  const filter = draftFilter(identity, id);
  const before = await drafts(db).findOne(filter);
  if (!before) throw new AppError(404, 'Import draft not found.');
  await assertInventorySpreadsheetImportEnabled(db, identity.tenantId, before.mode);
  const rowList = new Map(before.rows.map(row => [row.rowNumber, row]));
  if (input.rowNumbers.some(number => !rowList.has(number))) throw new AppError(400, 'Some selected rows do not exist.');
  if (input.rowNumbers.every(number => rowList.get(number)?.appliedProductId)) {
    return renderDraft(db, identity, before);
  }
  checkVersion(before, input.updatedAt);
  let expectedRevision = before.revision;
  const session = client.startSession();
  try {
    for (const rowNumber of input.rowNumbers) {
      try {
        const committed = await session.withTransaction(async () => {
          const draft = await drafts(db).findOne(filter, {session});
          if (!draft) throw new AppError(404, 'Import draft not found.');
          await assertInventorySpreadsheetImportEnabled(db, identity.tenantId, draft.mode, session);
          if (draft.revision !== expectedRevision) throw new AppError(409, 'The import draft changed during apply. Open it again to continue.');
          const index = draft.rows.findIndex(row => row.rowNumber === rowNumber);
          const row = draft.rows[index];
          if (row.appliedProductId) return false;

          const candidate = {...row, applyError: ''};
          const validation = await review(db, identity, draft, [candidate], session);
          const productInput = validation.inputs.get(rowNumber);
          if (validation.rows[0]?.status !== 'Ready' || !productInput) return false;

          let productId: string;
          if (draft.mode === 'add') {
            const product = await createProduct(identity, productInput, {db, session});
            productId = product._id;
          } else {
            productId = row.values.id!;
            if (validation.rows[0].changes.length) await updateProduct(identity, productId, productInput, {db, session});
          }
          await drafts(db).updateOne({...filter, revision: draft.revision}, {
            $set: {
              ['rows.' + index + '.appliedProductId']: productId,
              ['rows.' + index + '.applyError']: '',
              updatedAt: nextTimestamp(draft.updatedAt),
            },
            $inc: {revision: 1, appliedCount: 1},
          }, {session});
          return true;
        });
        if (committed) expectedRevision++;
      } catch (error) {
        if (!(error instanceof AppError) || error.status >= 500 || error.message.startsWith('The import draft changed')) throw error;
        const draft = await drafts(db).findOne({...filter, revision: expectedRevision});
        if (!draft) throw new AppError(409, 'The import draft changed during apply. Open it again to continue.');
        const index = draft.rows.findIndex(row => row.rowNumber === rowNumber);
        const changed = await drafts(db).updateOne({...filter, revision: expectedRevision}, {
          $set: {['rows.' + index + '.applyError']: error.message, updatedAt: nextTimestamp(draft.updatedAt)},
          $inc: {revision: 1},
        });
        if (!changed.modifiedCount) throw new AppError(409, 'The import draft changed during apply. Open it again to continue.');
        expectedRevision++;
      }
    }
  } finally {
    await session.endSession();
  }
  return getCatalogueDraft(identity, id);
}

export async function createCatalogueWorkbook(identity: Identity, requestedMode: unknown, query: ProductQuery) {
  const mode = draftMode.parse(requestedMode);
  if (mode === 'add') await assertInventorySpreadsheetImportEnabled(await database(), identity.tenantId, mode);
  const workbook = new Workbook();
  const instructions = workbook.addWorksheet('Instructions');
  instructions.addRows([
    ['Template version', version], ['Mode', mode], ['Company', identity.tenantId],
    ['How to use', mode === 'add' ? 'Enter your catalogue rows and leave Product ID and Revision blank.' : 'Keep Product ID and Revision. Leave a cell blank to keep its current value.'],
    ['Price basis', 'Enter GST-inclusive rupee amounts in both price columns. Use the selling price entry mode only to select the invoice entry preference.'],
    ['Clearing values', 'Type [clear] to clear Description, Model, or Preferred supplier ID on an update.'],
    ['Tracking type', 'Enter Serial or Quantity. Tracking type cannot change after use.'],
    ['Stock', 'Use Opening Inventory, Purchase Receipt or Adjust stock for quantities and serials.'],
    ['Limits', 'Up to ' + maxRows + ' product rows in one import. Keep the first row as headings.'],
  ]);
  instructions.getColumn(1).width = 24;
  instructions.getColumn(2).width = 110;
  const sheet = workbook.addWorksheet('Products', {views: [{state: 'frozen', ySplit: 1}]});
  sheet.columns = fields.map(field => ({key: field, header: catalogueFields[field], width: Math.max(18, catalogueFields[field].length + 3), style: {numFmt: '@'}}));
  sheet.getRow(1).font = {bold: true};

  if (mode === 'update') {
    const db = await database();
    const filter: Record<string, unknown> = {tenantId: identity.tenantId};
    const status = z.enum(['Active', 'Archived', 'All']).default('Active').parse(query.status || undefined);
    if (status !== 'All') filter.status = status;
    if (query.category && query.category !== 'All') filter.category = query.category.slice(0, 80);
    const productIds = z.array(z.string().min(1).max(100)).max(maxRows).parse(query.productIds ?? []);
    if (productIds.length) filter._id = {$in: [...new Set(productIds)]};
    const stockFilter = z.enum(['All stock', 'Low stock', 'Used']).default('All stock').parse(query.stock || undefined);
    if (stockFilter === 'Used') filter.condition = 'Used';
    const q = query.q?.trim().slice(0, 150).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (q) filter.$or = ['name', 'brand', 'model', 'hsn', 'description'].map(field => ({[field]: {$regex: q, $options: 'i'}}));
    const page = z.coerce.number().int().min(1).max(10000).default(1).parse(query.page || undefined);
    const products = stockFilter === 'Low stock'
      ? await db.collection<CatalogueProduct>('products').aggregate<CatalogueProduct>([
        {$match: filter},
        {$lookup: {
          from: 'stockLots', localField: '_id', foreignField: 'productId',
          pipeline: [
            {$match: {tenantId: identity.tenantId}},
            {$group: {_id: null, sellable: {$sum: {$ifNull: ['$quantitySellable', 0]}}}},
          ],
          as: 'stockSummary',
        }},
        {$match: {$expr: {$lte: [
          {$ifNull: [{$first: '$stockSummary.sellable'}, 0]},
          {$ifNull: ['$low', 2]},
        ]}}},
        {$unset: 'stockSummary'},
        {$sort: {name: 1, _id: 1}},
        {$skip: (page - 1) * maxRows},
        {$limit: maxRows + 1},
      ]).toArray()
      : await db.collection<CatalogueProduct>('products').find(filter)
        .sort({name: 1, _id: 1}).skip((page - 1) * maxRows).limit(maxRows + 1).toArray();
    if (products.length > maxRows && !query.page) {
      throw new AppError(400, 'More than ' + maxRows + ' products match. Narrow the filters or download export pages individually.');
    }
    if (productIds.length && products.length !== new Set(productIds).size) {
      throw new AppError(404, 'One or more selected products are unavailable for this export.');
    }
    for (const product of products.slice(0, maxRows)) {
      sheet.addRow({...storedValues(product), revision: productRevision(product)});
    }
  }

  return new Uint8Array(await workbook.xlsx.writeBuffer());
}
