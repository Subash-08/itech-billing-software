import {endpoint, requireIdentity, checkOrigin, jsonBody} from '@/server/auth';
import {database} from '@/server/db';
import {cancelIssuedInvoice, CancelIssuedInvoiceSchema} from '@/server/invoice-lifecycle';

export const runtime = 'nodejs';
type Context = {params: Promise<{id: string}>};

export async function POST(request: Request, context: Context) {
  return endpoint(async () => {
    checkOrigin(request);
    const identity = await requireIdentity();
    return cancelIssuedInvoice(await database(), identity, (await context.params).id,
      CancelIssuedInvoiceSchema.parse(await jsonBody(request)));
  });
}
