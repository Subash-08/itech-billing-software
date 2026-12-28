import {endpoint, requireIdentity, checkOrigin, jsonBody} from '@/server/auth';
import {database} from '@/server/db';
import {getInvoiceNumberSettings, setInvoiceStartingNumber} from '@/server/invoice-number-settings';
import {z} from 'zod';
export const runtime = 'nodejs';
export async function GET() {
  return endpoint(async () => getInvoiceNumberSettings(await database(), await requireIdentity()));
}
export async function PUT(request: Request) {
  return endpoint(async () => {
    checkOrigin(request);
    const identity = await requireIdentity();
    const input = z.object({year: z.string(), type: z.enum(['Invoice', 'ServiceInvoice', 'NonGstInvoice']),
      next: z.number().int().positive(), expectedNext: z.number().int().positive()}).strict().parse(await jsonBody(request));
    return setInvoiceStartingNumber(await database(), identity, input);
  });
}
