import 'server-only';
import {ClientSession, Db} from 'mongodb';
import {AppError} from './db';
import {nextTenantSequence} from './purchase-service';

/** An explicitly configured shop series stays fixed until deliberately changed. */
export async function allocateServiceJobNumber(db: Db, tenantId: string, session: ClientSession) {
  if (!session.inTransaction()) throw new AppError(500, 'Service numbering requires a transaction.');
  const settings = db.collection<any>('serviceJobNumberSeries');
  const config = await settings.findOne({_id: `SJN-${tenantId}`, tenantId}, {session});
  if (!config) return nextTenantSequence(db, tenantId, 'ServiceJob', new Date().getFullYear().toString(), 'JOB', session);
  if (!/^[A-Z0-9/-]{1,40}$/.test(config.prefix) || !Number.isSafeInteger(config.lastSequence) || config.lastSequence < 0) {
    throw new AppError(409, 'Service job numbering needs review before creating another job.');
  }
  const updated = await settings.findOneAndUpdate({_id: config._id, tenantId, lastSequence: config.lastSequence},
    {$inc: {lastSequence: 1}, $set: {updatedAt: new Date()}}, {session, returnDocument: 'after'});
  if (!updated || !Number.isSafeInteger(updated.lastSequence)) throw new AppError(409, 'Service job number changed. Retry.');
  const number = `${config.prefix}-${String(updated.lastSequence).padStart(4, '0')}`;
  const collision = await db.collection<any>('serviceJobs').findOne({tenantId, jobNumber: number}, {session, projection: {_id: 1}});
  if (collision) throw new AppError(409, 'The next service job number is already used. No job was saved.');
  return number;
}
