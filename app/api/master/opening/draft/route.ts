import {endpoint, requireIdentity, checkOrigin, jsonBody} from '@/server/auth';
import {saveOpeningDraft, getOpeningSetup} from '@/server/master-service';
import {OpeningDraftSchema} from '@/server/master-schema';
import {z} from 'zod';

export const runtime = 'nodejs';

export async function GET() {
  return endpoint(async () => {
    const identity = await requireIdentity();
    return getOpeningSetup(identity);
  });
}

export async function PUT(request: Request) {
  return endpoint(async () => {
    checkOrigin(request);
    const identity = await requireIdentity();
    const {expectedDraftVersion, ...body} = OpeningDraftSchema.extend({expectedDraftVersion: z.number().int().min(0)}).parse(await jsonBody(request));
    return saveOpeningDraft(identity, body, expectedDraftVersion);
  });
}

export const POST = PUT;


