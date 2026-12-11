import {checkOrigin, endpoint, requireIdentity} from '@/server/auth';
import {AppError} from '@/server/db';
import {listCatalogueDrafts, saveCatalogueDraft} from '@/server/product-import';
import {readWorkbookForm} from '@/server/read-import-workbook';

export const runtime = 'nodejs';

export async function GET() {
  return endpoint(async () => listCatalogueDrafts(await requireIdentity()));
}

export async function POST(request: Request) {
  return endpoint(async () => {
    checkOrigin(request);
    const identity = await requireIdentity();
    const form = await readWorkbookForm(request);
    const file = form.get('file');
    if (!(file instanceof File) || !file.name.toLowerCase().endsWith('.xlsx')) {
      throw new AppError(400, 'Select a catalogue .xlsx file.');
    }
    return saveCatalogueDraft(identity, form.get('mode'), await file.arrayBuffer());
  });
}
