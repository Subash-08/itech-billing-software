import {endpoint, requireIdentity, checkOrigin, jsonBody} from '@/server/auth';
import {database} from '@/server/db';
import {attachEnquiryQuotation, enquiryQuotations} from '@/server/enquiry-quotations';

export const runtime = 'nodejs';
type Context = {params: Promise<{id: string}>};
export async function GET(request: Request, context: Context) {
  return endpoint(async () => {
    const identity = await requireIdentity();
    return enquiryQuotations(await database(), identity, (await context.params).id, new URL(request.url).searchParams);
  });
}
export async function POST(request: Request, context: Context) {
  return endpoint(async () => {
    checkOrigin(request);
    const identity = await requireIdentity();
    return attachEnquiryQuotation(await database(), identity, (await context.params).id, await jsonBody(request));
  });
}
