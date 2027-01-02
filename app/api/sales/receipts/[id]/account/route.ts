import {endpoint, requireIdentity, checkOrigin, jsonBody} from '@/server/auth';
import {database} from '@/server/db';
import {changeReceiptAccount} from '@/server/receipt-account-service';

export const runtime = 'nodejs';
export async function POST(request: Request, context: {params: Promise<{id: string}>}) {
  return endpoint(async () => {
    checkOrigin(request);
    const identity = await requireIdentity();
    const {id} = await context.params;
    return changeReceiptAccount(await database(), identity, {...await jsonBody(request), receiptId: id});
  });
}
