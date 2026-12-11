import {checkOrigin, endpoint, jsonBody, requireIdentity} from '@/server/auth';
import {editCatalogueDraft, getCatalogueDraft} from '@/server/product-import';

export const runtime = 'nodejs';
type Context = {params: Promise<{id: string}>};

export async function GET(_request: Request, context: Context) {
  return endpoint(async () => getCatalogueDraft(await requireIdentity(), (await context.params).id));
}

export async function PATCH(request: Request, context: Context) {
  return endpoint(async () => {
    checkOrigin(request);
    const identity = await requireIdentity();
    return editCatalogueDraft(identity, (await context.params).id, await jsonBody(request));
  });
}
