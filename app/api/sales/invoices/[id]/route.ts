import {timeOperation} from '@/server/request-timing';
import {endpoint, requireIdentity, checkOrigin, jsonBody} from '@/server/auth';
import {database} from '@/server/db';
import {getInvoice, updateInvoiceDraft, cancelInvoiceDraft} from '@/server/sales-service';
import {UpdateInvoiceDraftSchema, CancelInvoiceDraftSchema} from '@/server/sales-schema';
export const runtime = 'nodejs';
type Context = {params: Promise<{id: string}>};
export async function GET(request: Request, context: Context) {
  return endpoint(async () => {
    const identity = await requireIdentity();
    const {id} = await context.params;
    const db = await database();
    const view = new URL(request.url).searchParams.get('view');
    return timeOperation('read', () => getInvoice(db, identity, id, view === 'workspace' || view === 'invoice' ? view : 'full'));
  });
}
export async function PUT(request: Request, context: Context) {
  return endpoint(async () => {
    checkOrigin(request);
    const identity = await requireIdentity();
    const {id} = await context.params;
    return updateInvoiceDraft(await database(), identity, id, UpdateInvoiceDraftSchema.parse(await jsonBody(request)));
  });
}
export async function DELETE(request: Request, context: Context) {
  return endpoint(async () => {
    checkOrigin(request);
    const identity = await requireIdentity();
    const {id} = await context.params;
    return cancelInvoiceDraft(await database(), identity, id, CancelInvoiceDraftSchema.parse(await jsonBody(request)));
  });
}
