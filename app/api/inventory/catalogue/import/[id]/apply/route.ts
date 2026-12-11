import {checkOrigin, endpoint, jsonBody, requireIdentity} from '@/server/auth';
import {applyCatalogueDraft} from '@/server/product-import';

export const runtime = 'nodejs';

export async function POST(request: Request, context: {params: Promise<{id: string}>}) {
  return endpoint(async () => {
    checkOrigin(request);
    const identity = await requireIdentity();
    return applyCatalogueDraft(identity, (await context.params).id, await jsonBody(request));
  });
}
