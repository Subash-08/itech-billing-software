import 'server-only';
import type {Db} from 'mongodb';

// Public financial evidence only: never include stock cost or private profit fields.
export async function getPublicInvoiceAdjustments(db: Db, tenantId: string, invoiceIds: string[]) {
  if (!invoiceIds.length) return [];
  return db.collection<any>('invoiceAdjustments').find({tenantId, invoiceId: {$in: invoiceIds}}, {projection: {
    _id: 1, invoiceId: 1, adjustmentNumber: 1, date: 1, reason: 1, totalPaise: 1, taxPaise: 1, taxPolicy: 1, kind: 1, sourceAdjustmentId: 1, lineId: 1, taxableBasePaise: 1, cgstPaise: 1, sgstPaise: 1, igstPaise: 1,
  }}).sort({date: 1, createdAt: 1, _id: 1}).toArray();
}
