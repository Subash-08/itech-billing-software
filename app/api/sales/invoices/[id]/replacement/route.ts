import {endpoint, requireIdentity, checkOrigin, jsonBody} from '@/server/auth';
import {database} from '@/server/db';
import {createReplacementDraft, ReplacementInvoiceSchema} from '@/server/invoice-lifecycle';

export const runtime = 'nodejs';
type Context = {params: Promise<{id: string}>};

export async function POST(request: Request, context: Context) {
  return endpoint(async () => {
    checkOrigin(request);
    const identity = await requireIdentity();
    return createReplacementDraft(await database(), identity, (await context.params).id,
      ReplacementInvoiceSchema.parse(await jsonBody(request)));
  });
}
