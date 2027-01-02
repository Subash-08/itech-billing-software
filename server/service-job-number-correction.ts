import 'server-only';
import {ClientSession, Db} from 'mongodb';
import {AppError, assertWriteIntegrity} from './db';
import {Identity} from './security';
import {lockBusinessDay} from './business-day';
import {recordAudit} from './audit';

export type JobNumberChange = {jobId: string; from: string; to: string; expectedVersion: number};
const references = ['invoices', 'quotations', 'stockMovements', 'serialUnits', 'warranties', 'idempotencyOperations', 'enquiries', 'customerReturns'];
const fields = new Set(['jobNumber', 'serviceJobNumber', 'sourceJobNumber', 'sourceReference', 'reference']);
function replaceReferences(value: any, mapping: Map<string, string>): any {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(item => replaceReferences(item, mapping));
  if (Object.prototype.toString.call(value) === '[object Date]' || Object.getPrototypeOf(value)?.constructor?.name !== 'Object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key,
    fields.has(key) && typeof child === 'string' && mapping.has(child) ? mapping.get(child) : replaceReferences(child, mapping)]));
}

/** Owner-run, backed-up metadata migration. No public mutation endpoint. */
export async function correctServiceJobNumbers(db: Db, identity: Identity, session: ClientSession, input: {
  correctionId: string; changes: JobNumberChange[]; prefix: string; next: number;
}) {
  assertWriteIntegrity();
  if (!session.inTransaction()) throw new AppError(500, 'Service number correction requires a transaction.');
  if (!input.changes.length || input.changes.length > 100 || !/^[A-Z0-9/-]{1,40}$/.test(input.prefix) ||
    !Number.isSafeInteger(input.next) || input.next < 1 ||
    ['jobId', 'from', 'to'].some(key => new Set(input.changes.map(row => row[key as keyof JobNumberChange])).size !== input.changes.length) ||
    input.changes.some(row => row.to !== `${input.prefix}-${String(Number(row.to.slice(input.prefix.length + 1))).padStart(4, '0')}` ||
      !Number.isSafeInteger(Number(row.to.slice(input.prefix.length + 1))) || Number(row.to.slice(input.prefix.length + 1)) < 1 ||
      Number(row.to.slice(input.prefix.length + 1)) >= input.next)) throw new AppError(400, 'Invalid service job number mapping.');
  const tenantId = identity.tenantId, archives = db.collection<any>('serviceJobNumberCorrections');
  const existing = await archives.findOne({_id: input.correctionId, tenantId}, {session});
  if (existing) {
    if (JSON.stringify(existing.changes) !== JSON.stringify(input.changes)) throw new AppError(409, 'This correction ID has a different mapping.');
    return {alreadyApplied: true, corrected: existing.changes, referencesUpdated: existing.referenceBackups.length};
  }
  await lockBusinessDay(db, session, tenantId, {internalAllowClosed: true});
  const numbers = input.changes.flatMap(row => [row.from, row.to]);
  const collision = await db.collection<any>('serviceJobs').findOne({tenantId, _id: {$nin: input.changes.map(row => row.jobId)},
    $or: [{jobNumber: {$in: numbers}}, {'jobNumberHistory.from': {$in: numbers}}]}, {session, projection: {_id: 1}});
  if (collision) throw new AppError(409, 'A requested service number belongs to another job. Nothing changed.');
  const originals: any[] = [];
  for (const row of input.changes) {
    const job = await db.collection<any>('serviceJobs').findOne({_id: row.jobId, tenantId, jobNumber: row.from, version: row.expectedVersion}, {session});
    if (!job) throw new AppError(409, 'A service job changed. Refresh before correcting numbers.');
    originals.push(job);
  }
  const configId = `SJN-${tenantId}`;
  const config = await db.collection<any>('serviceJobNumberSeries').findOne({_id: configId, tenantId}, {session});
  if (config && config.prefix !== input.prefix) throw new AppError(409, 'The service numbering prefix changed.');
  const mapping = new Map(input.changes.map(row => [row.from, row.to]));
  const referenceBackups: {collection: string; document: any}[] = [];
  for (const name of references) {
    const cursor = db.collection<any>(name).find({tenantId}, {session}).batchSize(100);
    try {for await (const document of cursor) {
      const next = replaceReferences(document, mapping);
      if (JSON.stringify(next) === JSON.stringify(document)) continue;
      referenceBackups.push({collection: name, document});
      await db.collection<any>(name).replaceOne({_id: document._id, tenantId}, next, {session});
    }} finally {await cursor.close();}
  }
  const now = new Date();
  for (const row of input.changes) {
    const result = await db.collection<any>('serviceJobs').updateOne({_id: row.jobId, tenantId, version: row.expectedVersion, jobNumber: row.from},
      {$set: {jobNumber: row.to, updatedAt: now, updatedBy: identity.userId}, $inc: {version: 1},
        $push: {jobNumberHistory: {from: row.from, to: row.to, at: now, correctionId: input.correctionId}} as any}, {session});
    if (result.matchedCount !== 1) throw new AppError(409, 'Concurrent service job update. Nothing changed.');
    await recordAudit(db, {identity, action: 'Service job number corrected', entityType: 'serviceJob', entityId: row.jobId,
      before: {jobNumber: row.from}, after: {jobNumber: row.to}, detail: `${row.from} → ${row.to}. Number only; device, estimate, invoices, payments, stock and closing totals unchanged.`}, session);
  }
  await db.collection<any>('serviceJobNumberSeries').updateOne({_id: configId, tenantId},
    {$set: {prefix: input.prefix, updatedAt: now}, $max: {lastSequence: input.next - 1}}, {session, upsert: true});
  await archives.insertOne({_id: input.correctionId, tenantId, changes: input.changes, originals, referenceBackups,
    beforeConfig: config, createdAt: now, createdBy: identity.userId}, {session});
  return {alreadyApplied: false, corrected: input.changes, referencesUpdated: referenceBackups.length, next: Math.max(input.next, (config?.lastSequence || 0) + 1)};
}
