import {checkOrigin, endpoint, requireIdentity} from '@/server/auth';
import {AppError} from '@/server/db';
import {openingTemplate, previewOpeningSheet} from '@/server/opening-spreadsheet';
import {readWorkbookForm} from '@/server/read-import-workbook';

export const runtime = 'nodejs';

function kindOf(request: Request) {
  const kind = new URL(request.url).searchParams.get('kind');
  if (kind !== 'stock' && kind !== 'payables') throw new AppError(400, 'Choose an opening stock or payables template.');
  return kind;
}

export async function GET(request: Request) {
  try {
    const identity = await requireIdentity();
    const kind = kindOf(request);
    const workbook = await openingTemplate(kind, identity.tenantId);
    return new Response(workbook, {headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="opening-${kind}.xlsx"`,
      'Cache-Control': 'no-store',
    }});
  } catch (error) {
    return endpoint(async () => {throw error;});
  }
}

export async function POST(request: Request) {
  return endpoint(async () => {
    checkOrigin(request);
    const identity = await requireIdentity();
    const kind = kindOf(request);
    const form = await readWorkbookForm(request);
    const file = form.get('file');
    if (!(file instanceof File) || !file.name.toLowerCase().endsWith('.xlsx')) throw new AppError(400, 'Select an .xlsx file.');
    return previewOpeningSheet(await file.arrayBuffer(), kind, identity.tenantId, String(form.get('cutoff') || ''));
  });
}
