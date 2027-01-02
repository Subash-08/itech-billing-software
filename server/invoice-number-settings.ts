import 'server-only';
import {Db, ClientSession} from 'mongodb';
import {invoiceSeries, defaultInvoicePrefix, formatConfiguredInvoiceNumber, normalizeInvoicePrefix, type InvoiceSeries, type OpeningInvoiceNumbering} from '@/lib/invoice-numbering';
import {deriveFinancialYear, todayInKolkata} from './purchase-schema';
import {AppError, mongo, assertWriteIntegrity} from './db';
import {recordAudit} from './audit';
import type {Identity} from './security';

const col = (db: Db, name: string) => db.collection<any>(name);
const configId = (tenantId: string, type: InvoiceSeries) => `INS-${tenantId}-${type}`;
const prefixId = (tenantId: string, prefix: string) => JSON.stringify([tenantId, prefix]);
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function format(prefix: string, next: number) {
  try {return formatConfiguredInvoiceNumber(prefix, next);}
  catch (error) {throw new AppError(400, (error as Error).message);}
}
function normalized(prefix: string) {
  try {return normalizeInvoicePrefix(prefix);}
  catch (error) {throw new AppError(400, (error as Error).message);}
}

/** Existing fiscal counters anchor the initial prefix. Once configured, neither
 * prefix nor counter depends on today's financial year. GET never writes. */
async function readSeries(db: Db, tenantId: string, type: InvoiceSeries, session?: ClientSession) {
  const definition = invoiceSeries.find(row => row.type === type);
  if (!definition) throw new AppError(400, 'Invalid invoice series.');
  const config = await col(db, 'invoiceNumberSeries').findOne({_id: configId(tenantId, type), tenantId}, {session});
  let legacyYear: string | undefined;
  let legacyValue = 0;
  if (!config) {
    const counter = await col(db, 'tenantCounters').find({tenantId, sequenceType: type, year: {$regex: /^\d{4}-\d{4}$/}}, {session}).sort({year: -1}).limit(1).next();
    legacyYear = counter?.year;
    legacyValue = counter?.currentValue || 0;
    if (!legacyYear) {
      const pattern = `^${escapeRegex(definition.prefix)}-(?:[0-9]{2}-[0-9]{2}|[0-9]{4}-[0-9]{4})-[0-9]+$`;
      const old = await col(db, 'invoices').find({tenantId, $or: [{invoiceNumber: {$regex: pattern, $options: 'i'}}, {archivedInvoiceNumber: {$regex: pattern, $options: 'i'}}]},
        {session, projection: {invoiceNumber: 1, archivedInvoiceNumber: 1, financialYear: 1, invoiceDate: 1}}).sort({invoiceDate: -1, createdAt: -1, _id: -1}).limit(1).next();
      const match = (old?.invoiceNumber || old?.archivedInvoiceNumber || '').match(/-([0-9]{2}|[0-9]{4})-([0-9]{2}|[0-9]{4})-[0-9]+$/);
      if (match) {
        const first = match[1].length === 2 ? 2000 + Number(match[1]) : Number(match[1]);
        const second = first + 1;
        if (String(second).slice(-match[2].length) === match[2]) legacyYear = `${first}-${second}`;
      }
    }
    if (!legacyYear) {
      const anchor = await col(db, 'tenantCounters').find({tenantId, sequenceType: {$in: invoiceSeries.map(row => row.type)}, year: {$regex: /^\d{4}-\d{4}$/}}, {session}).sort({year: -1}).limit(1).next();
      const opening = anchor ? null : await col(db, 'openingSetups').findOne({tenantId}, {session, projection: {cutoffDate: 1}});
      const start = opening?.cutoffDate ? new Date(new Date(opening.cutoffDate + 'T12:00:00Z').getTime() + 86400000).toISOString().slice(0, 10) : todayInKolkata();
      legacyYear = anchor?.year || deriveFinancialYear(start);
    }
  }
  const prefix = config?.prefix || defaultInvoicePrefix(definition.prefix, legacyYear!);
  const state = await readPrefix(db, tenantId, prefix, session, config ? 0 : legacyValue, config ? undefined : legacyYear);
  const next = state.last + 1;
  let preview: string | null = null;
  try {preview = formatConfiguredInvoiceNumber(prefix, next);} catch {}
  return {...definition, prefix, next, preview, version: config?.version || 0, configured: !!config};
}

async function readPrefix(db: Db, tenantId: string, prefix: string, session?: ClientSession, legacyMinimum = 0, legacyYear?: string) {
  const counter = await col(db, 'invoiceNumberPrefixes').findOne({_id: prefixId(tenantId, prefix), tenantId}, {session});
  if (counter) return {last: Math.max(counter.lastSequence || 0, legacyMinimum)};
  if (!legacyYear) {
    const old = prefix.match(/^(INV|SRV|NG)-([0-9]{2})-([0-9]{2})$/);
    if (old) {
      const first = 2000 + Number(old[2]);
      if (String(first + 1).slice(-2) === old[3]) {
        legacyYear = `${first}-${first + 1}`;
        const type = invoiceSeries.find(series => series.prefix === old[1])!.type;
        const legacy = await col(db, 'tenantCounters').findOne({tenantId, sequenceType: type, year: legacyYear}, {session});
        legacyMinimum = Math.max(legacyMinimum, legacy?.currentValue || 0);
      }
    }
  }
  // This bounded result is needed only when first adopting a prefix, not on
  // every invoice after initialization. Both original and archived bills count.
  let pattern = `^${escapeRegex(prefix)}-[0-9]+$`;
  if (legacyYear) {
    const base = prefix.replace(/-\d{2}-\d{2}$/, '');
    pattern = `^(?:${escapeRegex(prefix)}|${escapeRegex(base + '-' + legacyYear)})-[0-9]+$`;
  }
  const maximum = await col(db, 'invoices').aggregate([
    {$match: {tenantId, $or: [{invoiceNumber: {$regex: pattern, $options: 'i'}}, {archivedInvoiceNumber: {$regex: pattern, $options: 'i'}}]}},
    {$project: {numbers: ['$invoiceNumber', '$archivedInvoiceNumber']}}, {$unwind: '$numbers'},
    {$match: {numbers: {$regex: pattern, $options: 'i'}}},
    {$project: {sequence: {$convert: {input: {$arrayElemAt: [{$split: ['$numbers', '-']}, -1]}, to: 'long', onError: 0, onNull: 0}}}},
    {$group: {_id: null, maximum: {$max: '$sequence'}}},
  ], {session}).next();
  return {last: Math.max(legacyMinimum, Number(maximum?.maximum || 0))};
}

async function assertAvailable(db: Db, tenantId: string, number: string, session: ClientSession) {
  const used = await col(db, 'invoices').findOne({tenantId, $or: [{invoiceNumber: number}, {archivedInvoiceNumber: number}, {'numberReuse.number': number}]}, {session, projection: {_id: 1}});
  if (used) throw new AppError(409, `Invoice number ${number} is already used or reserved. Choose a different next number. Use the dedicated cancelled-number reuse action for an eligible cancelled bill.`);
}
async function assertDistinctPrefix(db: Db, tenantId: string, type: InvoiceSeries, prefix: string, session: ClientSession) {
  const other = await col(db, 'invoiceNumberSeries').findOne({tenantId, prefix, type: {$ne: type}}, {session});
  if (other) throw new AppError(409, 'Another invoice series already uses this prefix. Choose a separate prefix.');
}

export async function getInvoiceNumberSettings(db: Db, identity: Identity) {
  const series = await Promise.all(invoiceSeries.map(row => readSeries(db, identity.tenantId, row.type)));
  return {year: deriveFinancialYear(todayInKolkata()), series};
}

async function configure(db: Db, identity: Identity, type: InvoiceSeries, prefix: string, next: number, current: Awaited<ReturnType<typeof readSeries>>, session: ClientSession, openingBatch = false) {
  const number = format(prefix, next);
  await assertDistinctPrefix(db, identity.tenantId, type, prefix, session);
  if (!openingBatch) {
    for (const other of invoiceSeries.filter(series => series.type !== type)) {
      const effective = await readSeries(db, identity.tenantId, other.type, session);
      if (effective.prefix === prefix) throw new AppError(409, `${effective.label} already uses this prefix. Choose a separate prefix.`);
    }
  }
  await assertAvailable(db, identity.tenantId, number, session);
  const history = prefix === current.prefix ? {last: current.next - 1} : await readPrefix(db, identity.tenantId, prefix, session);
  if (next <= history.last) throw new AppError(409, `The next number cannot be lower than the next available number ${history.last + 1} for ${prefix}.`);
  if (current.prefix !== prefix) {
    await col(db, 'invoiceNumberPrefixes').updateOne({_id: prefixId(identity.tenantId, current.prefix), tenantId: identity.tenantId},
      {$set: {prefix: current.prefix, updatedAt: new Date()}, $max: {lastSequence: current.next - 1}}, {session, upsert: true});
  }
  await col(db, 'invoiceNumberPrefixes').updateOne({_id: prefixId(identity.tenantId, prefix), tenantId: identity.tenantId},
    {$set: {prefix, lastSequence: next - 1, updatedAt: new Date()}}, {session, upsert: true});
  await col(db, 'invoiceNumberSeries').updateOne({_id: configId(identity.tenantId, type), tenantId: identity.tenantId},
    {$set: {type, prefix, updatedAt: new Date()}, $inc: {version: 1}}, {session, upsert: true});
  await recordAudit(db, {identity, action: 'Invoice sequence configured', entityType: 'invoiceNumbering', entityId: configId(identity.tenantId, type),
    detail: `${current.label}: ${current.prefix} / ${current.next} to ${prefix} / ${next}. Existing bills unchanged.`}, session);
}

export async function setInvoiceStartingNumber(db: Db, identity: Identity, input: {year?: string; type: InvoiceSeries; prefix?: string; next: number; expectedNext: number; expectedVersion?: number; expectedPrefix?: string}) {
  assertWriteIntegrity();
  const session = (await mongo()).startSession();
  try {
    await session.withTransaction(async () => {
      const current = await readSeries(db, identity.tenantId, input.type, session);
      if (current.next !== input.expectedNext || (input.expectedVersion !== undefined && current.version !== input.expectedVersion) ||
        (input.expectedPrefix !== undefined && current.prefix !== input.expectedPrefix)) throw new AppError(409, 'An invoice was issued or numbering changed. Refresh and review the next number.');
      await configure(db, identity, input.type, normalized(input.prefix ?? current.prefix), input.next, current, session);
    });
  } catch (error: any) {
    if (error.code === 11000) throw new AppError(409, 'This prefix or number was taken by another operation. Refresh numbering settings.');
    throw error;
  } finally {await session.endSession();}
  return getInvoiceNumberSettings(db, identity);
}

/** Allocation belongs to the invoice issue transaction; drafts never call it. */
export async function allocateInvoiceNumber(db: Db, tenantId: string, type: InvoiceSeries, session: ClientSession) {
  assertWriteIntegrity();
  if (!session?.inTransaction()) throw new AppError(500, 'Invoice numbering requires an active issue transaction.');
  const current = await readSeries(db, tenantId, type, session);
  const number = format(current.prefix, current.next);
  await assertDistinctPrefix(db, tenantId, type, current.prefix, session);
  await assertAvailable(db, tenantId, number, session);
  await col(db, 'invoiceNumberPrefixes').updateOne({_id: prefixId(tenantId, current.prefix), tenantId},
    {$set: {prefix: current.prefix, lastSequence: current.next, updatedAt: new Date()}}, {session, upsert: true});
  await col(db, 'invoiceNumberSeries').updateOne({_id: configId(tenantId, type), tenantId},
    {$set: {type, prefix: current.prefix, updatedAt: new Date()}, $inc: {version: 1}}, {session, upsert: true});
  return number;
}

export async function validateOpeningInvoiceNumbering(db: Db, identity: Identity, input: OpeningInvoiceNumbering, session: ClientSession, apply = false) {
  if (input.year !== deriveFinancialYear(todayInKolkata())) throw new AppError(409, 'The financial year changed. Review the invoice starting numbers for the new financial year.');
  const seen = new Set<string>();
  for (const series of invoiceSeries) {
    const current = await readSeries(db, identity.tenantId, series.type, session);
    const prefix = normalized(input.prefixes?.[series.type] ?? current.prefix);
    const next = input.next[series.type];
    const number = format(prefix, next);
    if (seen.has(prefix)) throw new AppError(400, 'Use a separate prefix for Sales, Service and Non-GST invoices.');
    seen.add(prefix);
    if (input.versions && input.versions[series.type] !== current.version) throw new AppError(409, `${series.label}: numbering changed. Refresh and review Opening Setup.`);
    await assertDistinctPrefix(db, identity.tenantId, series.type, prefix, session);
    await assertAvailable(db, identity.tenantId, number, session);
    const history = prefix === current.prefix ? {last: current.next - 1} : await readPrefix(db, identity.tenantId, prefix, session);
    if (next <= history.last) throw new AppError(409, `${series.label}: next available number is ${history.last + 1}. Previously used numbers cannot be assigned again. Review your opening draft.`);
    if (apply) await configure(db, identity, series.type, prefix, next, current, session, true);
  }
}
