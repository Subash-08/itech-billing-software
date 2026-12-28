import 'server-only';
import type {Db, Filter} from 'mongodb';
import {AppError} from './db';
import type {AuditRecord} from './audit';

const pageSizes = [10, 20, 50];
const dayMs = 86_400_000;

export async function listActivity(db: Db, tenantId: string, params: URLSearchParams) {
  const limit = Number(params.get('limit') ?? 20);
  if (!pageSizes.includes(limit)) throw new AppError(400, 'Choose 10, 20 or 50 activities.');
  const filter: Filter<AuditRecord> = {tenantId};
  const date = params.get('date');
  if (date !== null) {
    const midnightUtc = new Date(date + 'T00:00:00.000Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(midnightUtc.getTime()) ||
      midnightUtc.toISOString().slice(0, 10) !== date) throw new AppError(400, 'Choose a valid activity date.');
    // India business days start at 18:30 UTC on the preceding calendar day.
    const start = midnightUtc.getTime() - (5 * 60 + 30) * 60_000;
    filter.timestamp = {$gte: new Date(start), $lt: new Date(start + dayMs)};
  }
  const cursor = params.get('cursor');
  if (cursor !== null) {
    let position: {timestamp: Date; id: string};
    try {
      if (!/^[A-Za-z0-9_-]{1,300}$/.test(cursor)) throw new Error();
      const [time, id, cursorDate = null] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
      if (cursorDate !== date || !Number.isSafeInteger(time) || !Number.isFinite(new Date(time).getTime()) ||
        typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error();
      position = {timestamp: new Date(time), id};
    } catch {
      throw new AppError(400, 'Invalid activity page. Refresh to start from the latest activity.');
    }
    filter.$or = [{timestamp: {$lt: position.timestamp}}, {timestamp: position.timestamp, _id: {$lt: position.id}}];
  }
  const rows = await db.collection<AuditRecord>('auditHistory').find(filter, {
    projection: {_id: 1, action: 1, timestamp: 1, entityType: 1, entityId: 1,
      'after.invoiceNumber': 1, 'before.invoiceNumber': 1, 'after.returnNumber': 1,
      'after.purchaseNumber': 1, 'after.quotationNumber': 1, 'after.receiptNumber': 1},
  }).sort({timestamp: -1, _id: -1}).limit(limit + 1).toArray();
  const records = rows.slice(0, limit);
  const last = records.at(-1);
  return {
    records: records.map(({_id, action, timestamp, entityType, entityId, after, before}) => ({
      id: _id, action, timestamp, entityType, entityId,
      reference: after?.invoiceNumber || before?.invoiceNumber || after?.returnNumber ||
        after?.purchaseNumber || after?.quotationNumber || after?.receiptNumber || entityId,
    })),
    nextCursor: rows.length > limit && last
      ? Buffer.from(JSON.stringify([last.timestamp.getTime(), last._id, date])).toString('base64url')
      : null,
  };
}
