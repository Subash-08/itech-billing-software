import {endpoint, requireIdentity} from '@/server/auth';
import {database} from '@/server/db';
import {listActivity} from '@/server/activity';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  return endpoint(async () => {
    const {tenantId} = await requireIdentity();
    return listActivity(await database(), tenantId, new URL(request.url).searchParams);
  });
}
