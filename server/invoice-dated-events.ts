import 'server-only';
import type {ClientSession, Db} from 'mongodb';

/** Read existing immutable events by posting date. This is not another ledger.
 * A return is a negative sale on its actual date, never a rewrite of the old sale. */
export async function getDatedInvoiceEvents(
  db: Db, tenantId: string, from: string, to: string,
  session?: ClientSession, customerId?: string, limit?: number,
): Promise<any[]> {
  const filter = {tenantId, date: {$gte: from, $lte: to}, ...(customerId ? {customerId} : {})};
  const options = session ? {session} : {};
  const adjustmentsCursor = db.collection<any>('invoiceAdjustments').find(filter, options).sort({date: -1, _id: -1});
  const returnsCursor = db.collection<any>('customerReturns').find(filter, options).sort({date: -1, _id: -1});
  if (limit !== undefined) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid dated-event row limit.');
    adjustmentsCursor.limit(limit);
    returnsCursor.limit(limit);
  }
  // Sequential reads also work safely inside a shared transaction session.
  const adjustments = await adjustmentsCursor.toArray();
  const returns = await returnsCursor.toArray();
  const rows = [...adjustments, ...returns.map(record => ({
    _id: `return:${record._id}`, kind: 'Return', returnId: record._id,
    tenantId, invoiceId: record.invoiceId, invoiceNumber: record.invoiceNumber, customerId: record.customerId,
    adjustmentNumber: record.returnNumber || record._id, date: record.date, reason: record.reason,
    taxPolicy: 'Taxable', totalPaise: -(record.refundPaise ?? record.totalRefundPaise ?? 0), taxableBasePaise: -(record.taxableBasePaise || 0),
    cgstPaise: -(record.cgstPaise || 0), sgstPaise: -(record.sgstPaise || 0), igstPaise: -(record.igstPaise || 0),
    taxPaise: -((record.cgstPaise || 0) + (record.sgstPaise || 0) + (record.igstPaise || 0)),
    createdAt: record.createdAt,
  }))].sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b._id).localeCompare(String(a._id)));
  return limit === undefined ? rows : rows.slice(0, limit);
}
