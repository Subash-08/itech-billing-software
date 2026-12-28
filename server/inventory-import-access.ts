import 'server-only';
import {inventorySpreadsheetImportEnabled} from '@/lib/inventory-import-feature';
import {AppError} from './db';
import type {ClientSession, Db} from 'mongodb';

export async function assertInventorySpreadsheetImportEnabled(db: Db, tenantId: string, mode = 'add', session?: ClientSession) {
  if (!inventorySpreadsheetImportEnabled) {
    throw new AppError(403, 'Spreadsheet imports are temporarily disabled. Use manual product and opening balance entry.');
  }
  if (mode !== 'add') throw new AppError(403, 'Spreadsheet updates are disabled. Import products only during opening setup.');
  const setup = await db.collection('openingSetups').findOne({tenantId}, {session, projection: {status: 1}});
  if (!setup) throw new AppError(409, 'Save your opening setup draft first, then import products and stock.');
  if (setup.status !== 'Draft') throw new AppError(409, 'Opening setup is finalized. Use Purchases to receive new stock. Spreadsheet imports are closed.');
  // Share a write with finalization so an apply racing with finalization retries
  // and rechecks the status. This leaves draftVersion and balances untouched.
  if (session) {
    const locked = await db.collection('openingSetups').updateOne({tenantId, status: 'Draft'}, {$inc: {importRevision: 1}}, {session});
    if (!locked.matchedCount) throw new AppError(409, 'Opening setup changed. Refresh before importing.');
  }
}
