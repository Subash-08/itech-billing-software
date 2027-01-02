import {endpoint, requireIdentity, checkOrigin, jsonBody} from '@/server/auth';
import {database} from '@/server/db';
import {getInvoiceNumberSettings, setInvoiceStartingNumber} from '@/server/invoice-number-settings';
import {z} from 'zod';
export const runtime = 'nodejs';
export async function GET() {
  return endpoint(async () => {const identity = await requireIdentity(); return getInvoiceNumberSettings(await database(), identity);});
}
export async function PUT(request: Request) {
  return endpoint(async () => {
    checkOrigin(request);
    const identity = await requireIdentity();
    const input = z.object({year: z.string(), type: z.enum(['Invoice', 'ServiceInvoice', 'NonGstInvoice']),
      prefix: z.string().trim().min(1).max(11).optional(), expectedPrefix: z.string().optional(), expectedVersion: z.number().int().nonnegative().optional(),
      next: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), expectedNext: z.number().int().positive().max(Number.MAX_SAFE_INTEGER)}).strict().parse(await jsonBody(request));
    return setInvoiceStartingNumber(await database(), identity, input);
  });
}
