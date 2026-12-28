import {endpoint, requireIdentity, checkOrigin, jsonBody} from '@/server/auth';
import {database} from '@/server/db';
import {InvoiceCorrectionSchema} from '@/server/invoice-correction-schema';
import {correctInvoice, getInvoiceCorrections} from '@/server/invoice-corrections';
export const runtime = 'nodejs';
type Context = {params: Promise<{id: string}>};
export async function GET(_request: Request, context: Context) {
  return endpoint(async () => {
    const identity = await requireIdentity();
    return getInvoiceCorrections(await database(), identity, (await context.params).id);
  });
}
export async function POST(request: Request, context: Context) {
  return endpoint(async () => {
    checkOrigin(request);
    const identity = await requireIdentity();
    return correctInvoice(await database(), identity, (await context.params).id, InvoiceCorrectionSchema.parse(await jsonBody(request)));
  });
}
