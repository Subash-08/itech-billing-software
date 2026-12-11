import {endpoint, requireIdentity} from '@/server/auth';
import {createCatalogueWorkbook} from '@/server/product-import';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  try {
    const identity = await requireIdentity();
    const params = new URL(request.url).searchParams;
    const mode = params.get('mode') || 'update';
    const bytes = await createCatalogueWorkbook(identity, mode, {
      q: params.get('q') || undefined,
      category: params.get('category') || undefined,
      status: params.get('status') || undefined,
      productIds: params.getAll('productId'),
      stock: params.get('stock') || undefined,
      page: params.get('page') || undefined,
    });
    return new Response(bytes, {headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': 'attachment; filename="catalogue-' + mode + '.xlsx"',
      'Cache-Control': 'no-store',
    }});
  } catch (error) {
    return endpoint(async () => {throw error;});
  }
}
