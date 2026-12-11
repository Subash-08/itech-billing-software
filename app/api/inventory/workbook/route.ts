import ExcelJS from 'exceljs';
import {z} from 'zod';
import {requireProfit} from '@/server/auth';
import {AppError} from '@/server/db';
import {inventoryWorkbook} from '@/server/inventory-workbook';

export const runtime = 'nodejs';

const reportQuery = z.object({
  q: z.string().trim().max(150).default(''),
  category: z.string().trim().max(80).default('All'),
  status: z.enum(['Active', 'Archived', 'All']).default('All'),
  stock: z.enum(['All stock', 'Low stock', 'Used']).default('All stock'),
  productIds: z.array(z.string().trim().min(1).max(100)).max(200),
});

export async function GET(request: Request) {
  const cache = {'Cache-Control': 'no-store'};
  try {
    const identity = await requireProfit();
    const params = new URL(request.url).searchParams;
    const query = reportQuery.parse({
      q: params.get('q') ?? undefined,
      category: params.get('category') ?? undefined,
      status: params.get('status') ?? undefined,
      stock: params.get('stock') ?? undefined,
      productIds: [...params.getAll('productId'), ...params.getAll('productIds')],
    });
    const workbook = new ExcelJS.Workbook();
    await inventoryWorkbook(workbook, identity, query);
    return new Response(new Uint8Array(await workbook.xlsx.writeBuffer()), {
      headers: {
        ...cache,
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': 'attachment; filename="inventory-supplier-report.xlsx"',
      },
    });
  } catch (error) {
    if (error instanceof AppError || error instanceof z.ZodError) {
      return Response.json({error: error instanceof z.ZodError ? error.issues[0]?.message : error.message},
        {status: error instanceof AppError ? error.status : 400, headers: cache});
    }
    console.error('Inventory workbook export failed', error);
    return Response.json({error: 'Could not generate the inventory report. Please retry.'}, {status: 500, headers: cache});
  }
}
