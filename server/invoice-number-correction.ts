import 'server-only';
import {Db, ClientSession} from 'mongodb';
import {AppError, assertWriteIntegrity} from './db';
import type {Identity} from './security';
import {assertInvoiceCorrectionPermission} from './invoice-corrections';
import {lockBusinessDay} from './business-day';
import {recordAudit} from './audit';

export type InvoiceNumberChange = {invoiceId: string; from: string; to: string; expectedVersion: number};
const linkedCollections = ['serviceJobs', 'customerReceipts', 'customerAllocations', 'customerAdvances', 'customerRefunds',
  'accountMovements', 'stockMovements', 'serialUnits', 'warranties', 'invoiceAdjustments', 'customerReturns',
  'creditNotes', 'manualProfitAdjustments', 'enquiries', 'reservations', 'quotations', 'idempotencyOperations'];
const numberFields = new Set(['invoiceNumber', 'sourceInvoiceNumber', 'originalInvoiceNumber', 'originalDocumentNumber', 'invoiceReference', 'reference']);

function replaceCopiedNumbers(value: any, mapping: Map<string, string>): any {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(item => replaceCopiedNumbers(item, mapping));
  if (Object.prototype.toString.call(value) === '[object Date]' || Object.getPrototypeOf(value)?.constructor?.name !== 'Object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key,
    numberFields.has(key) && typeof child === 'string' && mapping.has(child) ? mapping.get(child) : replaceCopiedNumbers(child, mapping)]));
}

/** Exact one-off metadata correction, not a financial correction or renumber-all
 * endpoint. The caller owns the transaction and must take a durable backup first. */
export async function correctIssuedInvoiceNumbers(db: Db, identity: Identity, session: ClientSession, input: {
  correctionId: string; reason: string; changes: InvoiceNumberChange[]; servicePrefix: string; serviceNext: number;
}) {
  assertWriteIntegrity();
  if (!session.inTransaction()) throw new AppError(500, 'Number correction requires a transaction.');
  await assertInvoiceCorrectionPermission(db, identity, session);
  const tenantId = identity.tenantId;
  const archive = db.collection<any>('invoiceNumberCorrections');
  const existing = await archive.findOne({_id: input.correctionId, tenantId}, {session});
  if (existing) {
    if (JSON.stringify(existing.changes) !== JSON.stringify(input.changes)) throw new AppError(409, 'This correction ID was used for a different mapping.');
    return {success: true, alreadyApplied: true, corrected: existing.changes, referencesUpdated: existing.referenceBackups.length};
  }
  if (!input.reason.trim() || !input.changes.length || input.changes.length > 20 ||
    new Set(input.changes.map(row => row.invoiceId)).size !== input.changes.length ||
    new Set(input.changes.map(row => row.from)).size !== input.changes.length ||
    new Set(input.changes.map(row => row.to)).size !== input.changes.length ||
    input.changes.some(row => row.from === row.to || !/^[A-Z0-9/-]{1,16}$/.test(row.to))) throw new AppError(400, 'Invalid invoice number correction mapping.');
  await lockBusinessDay(db, session, tenantId, {internalAllowClosed: true});
  const ids = input.changes.map(row => row.invoiceId);
  const numbers = [...new Set(input.changes.flatMap(row => [row.from, row.to]))];
  const collision = await db.collection<any>('invoices').findOne({tenantId, _id: {$nin: ids},
    $or: [{invoiceNumber: {$in: numbers}}, {archivedInvoiceNumber: {$in: numbers}}, {'numberReuse.number': {$in: numbers}}]}, {session, projection: {_id: 1}});
  if (collision) throw new AppError(409, 'A requested number belongs to another bill or reserved replacement. Nothing was changed.');
  const originals = [];
  for (const change of input.changes) {
    const invoice = await db.collection<any>('invoices').findOne({_id: change.invoiceId, tenantId}, {session});
    if (!invoice || invoice.status !== 'Issued' || invoice.isCancelled || invoice.archivedInvoiceNumber || invoice.numberReuse ||
      invoice.replacementInvoiceId || invoice.replacesInvoiceId || invoice.irn || invoice.eInvoiceIrn || invoice.gstFiledAt ||
      invoice.invoiceKind !== 'Service' || invoice.invoiceNumber !== change.from ||
      invoice.issuedSnapshot?.invoiceNumber !== change.from || invoice.version !== change.expectedVersion) {
      throw new AppError(409, 'A bill changed, is cancelled/reused, or has an inconsistent snapshot. Review before renumbering.');
    }
    originals.push(invoice);
  }
  if (new Set(originals.map(invoice => invoice.financialYear)).size !== 1 || !originals[0].financialYear) throw new AppError(409, 'These bills must belong to the same reporting financial year.');
  const configId = `INS-${tenantId}-ServiceInvoice`;
  const config = await db.collection<any>('invoiceNumberSeries').findOne({_id: configId, tenantId}, {session});
  if (config && config.prefix !== input.servicePrefix) throw new AppError(409, 'Service prefix changed. Review the intended next number.');
  if (!Number.isSafeInteger(input.serviceNext) || input.serviceNext < 1 || input.changes.some(change =>
    !change.to.startsWith(input.servicePrefix + '-') || Number(change.to.slice(input.servicePrefix.length + 1)) >= input.serviceNext)) throw new AppError(400, 'Service next number must follow the corrected invoices.');
  const beforeCounter = await db.collection<any>('tenantCounters').findOne({tenantId, sequenceType: 'ServiceInvoice', year: originals[0].financialYear}, {session});
  const prefixId = JSON.stringify([tenantId, input.servicePrefix]);
  const beforePrefix = await db.collection<any>('invoiceNumberPrefixes').findOne({_id: prefixId, tenantId}, {session});
  const mapping = new Map(input.changes.map(row => [row.from, row.to]));
  const referenceBackups: {collection: string; document: any}[] = [];
  for (const name of linkedCollections) {
    const cursor = db.collection<any>(name).find({tenantId}, {session}).batchSize(100);
    try {
      for await (const document of cursor) {
        const updated = replaceCopiedNumbers(document, mapping);
        if (JSON.stringify(updated) === JSON.stringify(document)) continue;
        referenceBackups.push({collection: name, document});
        await db.collection<any>(name).replaceOne({_id: document._id, tenantId}, updated, {session});
      }
    } finally {await cursor.close();}
  }
  // Release all four unique keys inside this transaction before assigning the
  // requested permutation. No partially renamed state is visible to readers.
  for (const invoice of originals) {
    const released = await db.collection<any>('invoices').updateOne({_id: invoice._id, tenantId, version: invoice.version, invoiceNumber: invoice.invoiceNumber},
      {$unset: {invoiceNumber: ''}}, {session});
    if (released.matchedCount !== 1) throw new AppError(409, 'Bill changed while correcting numbers.');
  }
  const now = new Date();
  for (const change of input.changes) {
    const original = originals.find(invoice => invoice._id === change.invoiceId)!;
    const changed = await db.collection<any>('invoices').updateOne({_id: change.invoiceId, tenantId, version: change.expectedVersion, invoiceNumber: {$exists: false}},
      {$set: {invoiceNumber: change.to, 'issuedSnapshot.invoiceNumber': change.to, updatedAt: now, updatedBy: identity.userId, numberCorrectionId: input.correctionId,
        invoiceNumberHistory: [...(original.invoiceNumberHistory || []), {from: change.from, to: change.to, correctionId: input.correctionId, reason: input.reason, at: now}]},
        $inc: {version: 1}}, {session});
    if (changed.matchedCount !== 1) throw new AppError(409, 'Bill changed while saving its corrected number.');
    await recordAudit(db, {identity, action: 'Invoice number corrected', entityType: 'invoice', entityId: change.invoiceId,
      before: {invoiceNumber: change.from}, after: {invoiceNumber: change.to}, detail: `${change.from} → ${change.to}. Number only; amounts, GST, payments and closed-day totals unchanged. ${input.reason}`}, session);
  }
  const maximum = Math.max(input.serviceNext - 1, beforeCounter?.currentValue || 0, beforePrefix?.lastSequence || 0);
  await db.collection<any>('tenantCounters').updateOne({_id: `CNT-${tenantId}-ServiceInvoice-${originals[0].financialYear}`, tenantId},
    {$set: {sequenceType: 'ServiceInvoice', year: originals[0].financialYear, updatedAt: now}, $max: {currentValue: maximum}}, {session, upsert: true});
  await db.collection<any>('invoiceNumberPrefixes').updateOne({_id: prefixId, tenantId}, {$set: {prefix: input.servicePrefix, updatedAt: now}, $max: {lastSequence: maximum}}, {session, upsert: true});
  await db.collection<any>('invoiceNumberSeries').updateOne({_id: configId, tenantId}, {$set: {type: 'ServiceInvoice', prefix: input.servicePrefix, updatedAt: now}, $inc: {version: 1}}, {session, upsert: true});
  await archive.insertOne({_id: input.correctionId, tenantId, changes: input.changes, reason: input.reason, originals, referenceBackups,
    beforeCounter, beforePrefix, beforeConfig: config, createdAt: now, createdBy: identity.userId}, {session});
  return {success: true, alreadyApplied: false, corrected: input.changes, referencesUpdated: referenceBackups.length, serviceNext: maximum + 1};
}
