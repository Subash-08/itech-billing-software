import {endpoint, requireIdentity, checkOrigin, jsonBody} from '@/server/auth';
import {database, AppError} from '@/server/db';
import {col, executeIdempotentTransaction} from '@/server/purchase-service';
import {recordAudit} from '@/server/audit';
import {CalendarDateSchema} from '@/server/master-schema';
import {z} from 'zod';

const UpdatePromisedDateSchema = z.object({
  promisedPaymentDate: CalendarDateSchema,
  notes: z.string().max(500).optional(),
  expectedVersion: z.number().int().min(0),
}).strict();

export const runtime = 'nodejs';

export async function PATCH(
  request: Request,
  props: {params: Promise<{id: string}>}
) {
  return endpoint(async () => {
    checkOrigin(request);
    const identity = await requireIdentity();
    const db = await database();
    const {id} = await props.params;
    const body = UpdatePromisedDateSchema.parse(await jsonBody(request));

    return executeIdempotentTransaction(db, identity,
      `invoice-deadline:${id}:${body.expectedVersion}:${body.promisedPaymentDate}`,
      'InvoiceDeadline', id, body, async session => {
      const invoice = await col(db, 'invoices').findOne({_id: id, tenantId: identity.tenantId}, {session});
      if (!invoice) throw new AppError(404, 'Invoice not found.');
      if (invoice.status !== 'Issued' || invoice.duePaise <= 0) throw new AppError(400, 'Only issued invoices with an outstanding balance need a payment deadline.');

      if ((invoice.version ?? 0) !== body.expectedVersion) {
        throw new AppError(409, 'Invoice was modified by another session. Please reload.');
      }

      const now = new Date();
      const result = await col(db, 'invoices').updateOne(
        {_id: id, tenantId: identity.tenantId, status: 'Issued', duePaise: {$gt: 0},
          ...(invoice.version === undefined ? {version: {$exists: false}} : {version: invoice.version})},
        {
          $set: {
            promisedPaymentDate: body.promisedPaymentDate,
            promisedDateNotes: body.notes || '',
            updatedAt: now,
            updatedBy: identity.userId,
            version: (invoice.version ?? 0) + 1,
          },
        }, {session}
      );
      if (result.matchedCount !== 1) throw new AppError(409, 'Invoice changed. Reload before updating its deadline.');

      await recordAudit(db, {
        identity,
        action: 'Update',
        entityType: 'invoice',
        entityId: id,
        detail: `Updated promised payment date to ${body.promisedPaymentDate} (Original due date ${invoice.dueDate} preserved)`,
      }, session);

      return {success: true, invoiceId: id, promisedPaymentDate: body.promisedPaymentDate};
    });
  });
}
