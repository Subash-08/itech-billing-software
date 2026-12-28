import {endpoint, requireIdentity, checkOrigin, jsonBody} from '@/server/auth';
import {database} from '@/server/db';
import {previewCustomerReturn} from '@/server/sales-returns';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  return endpoint(async () => {
    checkOrigin(request);
    const identity = await requireIdentity();
    return previewCustomerReturn(await database(), identity, await jsonBody(request));
  });
}
