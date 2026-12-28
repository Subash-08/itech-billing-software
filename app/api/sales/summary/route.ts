import {timeOperation} from '@/server/request-timing';
import {endpoint, requireIdentity} from '@/server/auth';
import {database} from '@/server/db';
import {getSalesSummary} from '@/server/sales-service';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  return endpoint(async () => {
    const identity = await requireIdentity();
    const db = await database();
    const url = new URL(request.url);

    const params = Object.fromEntries(url.searchParams);
    if (!params.search && params.q) params.search = params.q;
    return timeOperation('read', () => getSalesSummary(db, identity, params, url.searchParams.get('view') === 'invoices'));
  });
}
