import 'server-only';
import {Db, ClientSession} from 'mongodb';
import {invoiceSeries, formatIssuedInvoiceNumber, type InvoiceSeries, type OpeningInvoiceNumbering} from '@/lib/invoice-numbering';
import {deriveFinancialYear, todayInKolkata} from './purchase-schema';
import {AppError, mongo} from './db';
import {col} from './purchase-service';
import {recordAudit} from './audit';
import {Identity} from './security';

async function readSeries(db: Db, tenantId: string, year: string, series: typeof invoiceSeries[number], session?: ClientSession) {
  const id = `CNT-${tenantId}-${series.type}-${year}`;
  const counter = await col(db, 'tenantCounters').findOne({_id: id, tenantId, sequenceType: series.type, year}, {session});
  // Existing or imported invoice numbers also reserve their positions, including
  // cancelled originals whose number was transferred to a replacement.
  const [first, second] = year.split('-');
  const prefix = `^${series.prefix}-(?:${first.slice(-2)}-${second.slice(-2)}|${year})-[0-9]+$`;
  const result = await col(db, 'invoices').aggregate([
    {$match: {tenantId, $or: [{invoiceNumber: {$regex: prefix}}, {archivedInvoiceNumber: {$regex: prefix}}]}},
    {$project: {numbers: ['$invoiceNumber', '$archivedInvoiceNumber']}},
    {$unwind: '$numbers'},
    {$match: {numbers: {$regex: prefix}}},
    {$project: {sequence: {$convert: {input: {$arrayElemAt: [{$split: ['$numbers', '-']}, -1]}, to: 'long', onError: 0, onNull: 0}}}},
    {$group: {_id: null, maximum: {$max: '$sequence'}}},
  ], {session}).next();
  const last = Math.max(counter?.currentValue || 0, Number(result?.maximum || 0));
  const next = last + 1;
  let preview: string | null;
  try {preview = formatIssuedInvoiceNumber(series.prefix, year, next);} catch {preview = null;}
  return {...series, next, preview, id, counterValue: counter?.currentValue ?? null};
}

export async function getInvoiceNumberSettings(db: Db, identity: Identity) {
  const year = deriveFinancialYear(todayInKolkata());
  const series = await Promise.all(invoiceSeries.map(entry => readSeries(db, identity.tenantId, year, entry)));
  return {year, series: series.map(({id, counterValue, ...entry}) => entry)};
}

export async function setInvoiceStartingNumber(db: Db, identity: Identity, input: {year: string; type: InvoiceSeries; next: number; expectedNext: number}) {
  if (input.year !== deriveFinancialYear(todayInKolkata())) throw new AppError(409, 'Financial year changed. Reload numbering settings.');
  const series = invoiceSeries.find(entry => entry.type === input.type);
  if (!series) throw new AppError(400, 'Invalid invoice series.');
  try {formatIssuedInvoiceNumber(series.prefix, input.year, input.next);} catch (error) {throw new AppError(400, (error as Error).message);}
  const session = (await mongo()).startSession();
  try {
    await session.withTransaction(async () => {
      const current = await readSeries(db, identity.tenantId, input.year, series, session);
      if (current.next !== input.expectedNext) throw new AppError(409, 'An invoice was issued or numbering changed. Reload and review the next number.');
      if (input.next < current.next) throw new AppError(400, 'The next invoice number cannot be lower than the current next number.');
      if (input.next === current.next && current.counterValue === input.next - 1) return;
      await col(db, 'tenantCounters').updateOne(
        {_id: current.id, tenantId: identity.tenantId, sequenceType: series.type, year: input.year},
        {$set: {currentValue: input.next - 1, updatedAt: new Date()}}, {upsert: true, session});
      await recordAudit(db, {identity, action: 'Invoice sequence configured', entityType: 'invoiceNumbering', entityId: current.id,
        detail: `${series.label}: next number ${current.next} → ${input.next}`}, session);
    });
  } finally {await session.endSession();}
  return getInvoiceNumberSettings(db, identity);
}

/** Validate an opening draft without reserving a number. During finalization,
 * apply the same values in the caller's atomic opening setup transaction. */
export async function validateOpeningInvoiceNumbering(db: Db, identity: Identity, input: OpeningInvoiceNumbering, session: ClientSession, apply = false) {
  if (input.year !== deriveFinancialYear(todayInKolkata())) throw new AppError(409, 'The financial year changed. Review the invoice starting numbers for the new financial year.');
  for (const series of invoiceSeries) {
    const next = input.next[series.type];
    try {formatIssuedInvoiceNumber(series.prefix, input.year, next);} catch (error) {
      throw new AppError(400, `${series.label}: ${(error as Error).message}`);
    }
    const current = await readSeries(db, identity.tenantId, input.year, series, session);
    if (next < current.next) throw new AppError(409, `${series.label}: next available number is ${current.next}. Previously used numbers cannot be assigned again. Review your opening draft.`);
    if (!apply || current.counterValue === next - 1) continue;
    await col(db, 'tenantCounters').updateOne(
      {_id: current.id, tenantId: identity.tenantId, sequenceType: series.type, year: input.year},
      {$set: {currentValue: next - 1, updatedAt: new Date()}}, {upsert: true, session});
    await recordAudit(db, {identity, action: 'Opening invoice sequence configured', entityType: 'invoiceNumbering', entityId: current.id,
      detail: `${series.label}: next number ${next}`}, session);
  }
}
