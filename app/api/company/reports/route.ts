import {invoiceReturnStatus} from '@/lib/invoice-settlement';
import {endpoint, requireIdentity, requireProfit} from '@/server/auth';
import {database, AppError} from '@/server/db';
import {col} from '@/server/purchase-service';
import {todayInKolkata} from '@/server/purchase-schema';
import {isValidCalendarDate} from '@/server/master-schema';
import {signedAccountMovementPaise} from '@/server/account-initialization';
import {invoiceReportFilter} from '@/lib/report-filters';
import {getDatedInvoiceEvents} from '@/server/invoice-dated-events';

export const runtime = 'nodejs';

const MAX_REPORT_ROWS = 10000;
function checkReportRows<T>(rows: T[]): T[] {
  if (rows.length > MAX_REPORT_ROWS) throw new AppError(400, 'This report exceeds 10,000 records. Choose a shorter date range or a customer or supplier filter.');
  return rows;
}

export async function GET(request: Request) {
  return endpoint(async () => {
    const url = new URL(request.url);
    const reportType = url.searchParams.get('report') || 'Sales';
    const from = url.searchParams.get('from') || todayInKolkata().slice(0, 8) + '01';
    const to = url.searchParams.get('to') || todayInKolkata();
    if (!isValidCalendarDate(from) || !isValidCalendarDate(to) || from > to) throw new AppError(400, 'Choose a valid date range.');
    const customerId = url.searchParams.get('customerId') || undefined;
    const supplierId = url.searchParams.get('supplierId') || undefined;
    const paymentStatus = url.searchParams.get('paymentStatus') || 'All payments';
    const category = url.searchParams.get('category') || 'All categories';

    let identity;
    if (reportType === 'Profit') {
      identity = await requireProfit();
    } else {
      identity = await requireIdentity();
    }

    const db = await database();
    const tenantId = identity.tenantId;

    switch (reportType) {
      case 'Tax summary':
      case 'Sales': {
        const query = {...invoiceReportFilter({tenantId, customerId, category, paymentStatus}),
          invoiceDate: {$gte: from, $lte: to}};

        const invoices = await col(db, 'invoices').find(query, {projection: {
          invoiceNumber: 1, archivedInvoiceNumber: 1, invoiceDate: 1, customerId: 1, customerSnapshot: 1, businessCategory: 1,
          totalPaise: 1, creditedReturnPaise: 1, allocatedPaidPaise: 1, allocatedReceiptPaise: 1,
          allocatedAdvancePaise: 1, duePaise: 1, taxMode: 1, isCancelled: 1,
          ...(reportType === 'Tax summary' ? {lines: 1} : {'lines.quantity': 1, 'lines.returnedQuantity': 1, status: 1, cancelledAt: 1}),
        }}).sort({invoiceDate: -1}).limit(MAX_REPORT_ROWS + 1).toArray().then(checkReportRows);
        const customers = reportType === 'Tax summary' ? [] : await col(db, 'customers').find({
          tenantId, _id: {$in: [...new Set(invoices.map(invoice => invoice.customerId))]},
        }, {projection: {name: 1}}).limit(MAX_REPORT_ROWS + 1).toArray().then(checkReportRows);
        const custMap = new Map(customers.map((c) => [c._id, c.name]));
        const candidateCorrections = checkReportRows(await getDatedInvoiceEvents(db, tenantId, from, to, undefined,
          customerId && !customerId.startsWith('All ') ? customerId : undefined, MAX_REPORT_ROWS + 1));
        const correctedInvoices = candidateCorrections.length ? await col(db, 'invoices').find({
          ...invoiceReportFilter({tenantId, customerId, category, paymentStatus}),
          _id: {$in: [...new Set(candidateCorrections.map(adjustment => adjustment.invoiceId))]},
        }, {projection: {_id: 1, businessCategory: 1, customerSnapshot: 1}}).limit(MAX_REPORT_ROWS + 1).toArray().then(checkReportRows) : [];
        const correctedById = new Map(correctedInvoices.map(invoice => [invoice._id, invoice]));
        const corrections = candidateCorrections.filter(adjustment => correctedById.has(adjustment.invoiceId));

        if (reportType === 'Tax summary') {
          const rows = invoices.map((b) => {
            const lines = b.lines || [];
            const taxable = lines.reduce((s: number, l: any) => s + (l.taxableBasePaise || 0), 0) / 100;
            const cgst = lines.reduce((s: number, l: any) => s + (l.cgstPaise || 0), 0) / 100;
            const sgst = lines.reduce((s: number, l: any) => s + (l.sgstPaise || 0), 0) / 100;
            const igst = lines.reduce((s: number, l: any) => s + (l.igstPaise || 0), 0) / 100;
            const total = (b.totalPaise || 0) / 100;
            return [
              b.invoiceNumber || b.archivedInvoiceNumber || b._id,
              b.invoiceDate,
              b.taxMode || 'Intra-state',
              taxable,
              cgst,
              sgst,
              igst,
              total,
            ];
          });
          rows.push(...corrections.map(adjustment => [
            (adjustment.adjustmentNumber || adjustment._id) + '  -  ' + (adjustment.invoiceNumber || adjustment.invoiceId),
            adjustment.date, adjustment.taxPolicy === 'Commercial' ? 'Commercial adjustment (tax unchanged)' : adjustment.taxMode || 'Tax adjustment', adjustment.taxPolicy === 'Commercial' ? 0 : (adjustment.taxableBasePaise || 0) / 100,
            (adjustment.cgstPaise || 0) / 100, (adjustment.sgstPaise || 0) / 100,
            (adjustment.igstPaise || 0) / 100, (adjustment.totalPaise || 0) / 100,
          ]));
          return {
            headers: ['Invoice / adjustment', 'Date', 'Supply type', 'Taxable value', 'CGST', 'SGST', 'IGST', 'Total'],
            rows: checkReportRows(rows),
          };
        }

        const rows = invoices.map((b) => {
          const total = (b.totalPaise || 0) / 100;
          // Return credits are dated rows below, not a cumulative rewrite of this sale.
          const returnCredits = 0;
          const netBilled = total;
          const paid = (b.allocatedPaidPaise ?? ((b.allocatedReceiptPaise || 0) + (b.allocatedAdvancePaise || 0))) / 100;
          const due = (b.duePaise || 0) / 100;
          return [
            b.invoiceNumber || b.archivedInvoiceNumber || b._id,
            b.invoiceDate,
            custMap.get(b.customerId) || b.customerSnapshot?.name || 'Customer',
            b.businessCategory || 'Sale',
            total,
            returnCredits,
            netBilled,
            paid,
            due,
            b.isCancelled || b.cancelledAt || b.status === 'Cancelled' ? 'Cancelled' : invoiceReturnStatus(b.lines) || 'Issued',
          ];
        });
        rows.push(...corrections.map(adjustment => [
          (adjustment.adjustmentNumber || adjustment._id) + '  -  ' + (adjustment.invoiceNumber || adjustment.invoiceId),
          adjustment.date, correctedById.get(adjustment.invoiceId)?.customerSnapshot?.name || 'Customer',
          correctedById.get(adjustment.invoiceId)?.businessCategory || 'Adjustment',
          adjustment.kind === 'Return' ? 0 : (adjustment.totalPaise || 0) / 100,
          adjustment.kind === 'Return' ? -(adjustment.totalPaise || 0) / 100 : 0,
          (adjustment.totalPaise || 0) / 100, 0, 0,
          adjustment.kind === 'Cancellation' ? 'Cancellation' : adjustment.kind === 'Return' ? 'Return' : 'Adjustment',
        ]));
        return {
          headers: ['Invoice / adjustment', 'Date', 'Customer', 'Category', 'Gross billed', 'Return credits', 'Net billed', 'Receipts / advance applied', 'Current due', 'Record status'],
          rows: checkReportRows(rows),
        };
      }

      case 'Purchases': {
        const query: Record<string, any> = {
          tenantId,
          billStatus: {$in: ['Posted', 'Credited', 'FullyCredited']},
          orderDate: {$gte: from, $lte: to},
        };
        if (supplierId && supplierId !== 'All suppliers') query.supplierId = supplierId;
        if (paymentStatus === 'Paid') query.duePaise = 0;
        if (paymentStatus === 'Unpaid / partial') query.duePaise = {$gt: 0};

        const purchases = await col(db, 'purchases').find(query, {projection: {
          purchaseNumber: 1, orderDate: 1, supplierId: 1, supplierSnapshot: 1, receiptStatus: 1,
          totalPaise: 1, creditedLiabilityPaise: 1, allocatedPaidPaise: 1, duePaise: 1,
        }}).sort({orderDate: -1}).limit(MAX_REPORT_ROWS + 1).toArray().then(checkReportRows);
        const suppliers = await col(db, 'suppliers').find({
          tenantId, _id: {$in: [...new Set(purchases.map(purchase => purchase.supplierId))]},
        }, {projection: {name: 1}}).limit(MAX_REPORT_ROWS + 1).toArray().then(checkReportRows);
        const suppMap = new Map(suppliers.map((s) => [s._id, s.name]));

        const rows = purchases.map((p) => [
          p.purchaseNumber || p._id,
          p.orderDate,
          suppMap.get(p.supplierId) || p.supplierSnapshot?.name || 'Supplier',
          p.receiptStatus || 'Received',
          (p.totalPaise || 0) / 100,
          (p.creditedLiabilityPaise || 0) / 100,
          (p.allocatedPaidPaise || 0) / 100,
          (p.duePaise || 0) / 100,
        ]);
        return {
          headers: ['Purchase', 'Date', 'Supplier', 'Receipt status', 'Original total', 'Supplier credits', 'Paid', 'Due'],
          rows: checkReportRows(rows),
        };
      }

      case 'Inventory': {
        const products = await col(db, 'products').find({tenantId, status: 'Active'}, {
          projection: {name: 1, category: 1, sellingPricePaise: 1},
        }).sort({name: 1}).limit(MAX_REPORT_ROWS + 1).toArray().then(checkReportRows);
        const buckets = await col(db, 'stockLots').aggregate([
          {$match: {tenantId, productId: {$in: products.map(product => product._id)}}}, {$group: {_id: '$productId',
            sellable: {$sum: '$quantitySellable'}, reserved: {$sum: '$quantityReserved'}, defective: {$sum: '$quantityDefective'}}}
        ]).limit(MAX_REPORT_ROWS + 1).toArray().then(checkReportRows);
        const stock = new Map(buckets.map(l => [l._id, l]));
        const rows = products.map((p) => {
          const l = stock.get(p._id);
          return [p._id, p.name, p.category, (l?.sellable || 0) + (l?.reserved || 0) + (l?.defective || 0),
            l?.sellable || 0, (p.sellingPricePaise || 0) / 100];
        });
        return {
          headers: ['Product ID', 'Product', 'Category', 'On hand', 'Available', 'Price'],
          rows: checkReportRows(rows),
        };
      }

      case 'Expenses': {
        const movements = await col(db, 'accountMovements')
          .find({
            tenantId,
            date: {$gte: from, $lte: to},
            category: {$in: ['Expense', 'ExpenseReversal']},
          })
          .sort({date: -1})
          .limit(MAX_REPORT_ROWS + 1).toArray().then(checkReportRows);

        const rows = movements.map((m) => [
          m.date,
          m.partyName || m.payee || 'Shop',
          m.reason || m.notes || 'Operating expense',
          m.account,
          -signedAccountMovementPaise(m) / 100,
        ]);
        return {
          headers: ['Date', 'Payee', 'Reason', 'Account', 'Amount'],
          rows: checkReportRows(rows),
        };
      }

      case 'Customer dues': {
        const query: Record<string, any> = {
          tenantId,
          status: 'Issued',
          duePaise: {$gt: 0},
          invoiceDate: {$lte: to},
        };
        if (customerId && customerId !== 'All customers') query.customerId = customerId;

        const invoices = await col(db, 'invoices').find(query).sort({dueDate: 1}).limit(MAX_REPORT_ROWS + 1).toArray().then(checkReportRows);
        const opening = await col(db, 'openingReceivables').find({
          tenantId, remainingAmountPaise: {$gt: 0}, date: {$lte: to},
          ...(customerId && !customerId.startsWith('All ') ? {customerId} : {}),
        }).limit(MAX_REPORT_ROWS + 1).toArray().then(checkReportRows);
        const partyIds = [...new Set([...invoices.map(row => row.customerId), ...opening.map(row => row.customerId)])];
        const customers = await col(db, 'customers').find({tenantId, _id: {$in: partyIds}}, {projection: {name: 1}}).limit(MAX_REPORT_ROWS + 1).toArray().then(checkReportRows);
        const custMap = new Map(customers.map((c) => [c._id, c.name]));

        const rows = invoices.map((b) => [
          b.invoiceNumber || b.archivedInvoiceNumber || b._id,
          custMap.get(b.customerId) || 'Customer',
          b.promisedPaymentDate || b.dueDate,
          (b.duePaise || 0) / 100,
        ]);

        rows.push(...opening.map(o => [o.reference || o._id, custMap.get(o.customerId) || 'Opening balance', o.date, o.remainingAmountPaise / 100]));
        return {
          headers: ['Bill', 'Party', 'Due date', 'Current balance'],
          rows: checkReportRows(rows),
        };
      }

      case 'Supplier dues': {
        const query: Record<string, any> = {
          tenantId,
          billStatus: {$in: ['Posted', 'Credited', 'FullyCredited']},
          duePaise: {$gt: 0},
          orderDate: {$lte: to},
        };
        if (supplierId && supplierId !== 'All suppliers') query.supplierId = supplierId;

        const purchases = await col(db, 'purchases').find(query).sort({dueDate: 1}).limit(MAX_REPORT_ROWS + 1).toArray().then(checkReportRows);
        const opening = await col(db, 'openingPayables').find({
          tenantId, remainingAmountPaise: {$gt: 0}, date: {$lte: to},
          ...(supplierId && !supplierId.startsWith('All ') ? {supplierId} : {}),
        }).limit(MAX_REPORT_ROWS + 1).toArray().then(checkReportRows);
        const partyIds = [...new Set([...purchases.map(row => row.supplierId), ...opening.map(row => row.supplierId)])];
        const suppliers = await col(db, 'suppliers').find({tenantId, _id: {$in: partyIds}}, {projection: {name: 1}}).limit(MAX_REPORT_ROWS + 1).toArray().then(checkReportRows);
        const suppMap = new Map(suppliers.map((s) => [s._id, s.name]));

        const rows = purchases.map((p) => [
          p.purchaseNumber || p._id,
          suppMap.get(p.supplierId) || 'Supplier',
          p.promisedPaymentDate || p.dueDate,
          (p.duePaise || 0) / 100,
        ]);

        rows.push(...opening.map(o => [o.reference || o._id, suppMap.get(o.supplierId) || 'Opening balance', o.date, o.remainingAmountPaise / 100]));
        return {
          headers: ['Bill', 'Party', 'Due date', 'Current balance'],
          rows: checkReportRows(rows),
        };
      }

      case 'Services': {
        const query: Record<string, any> = {
          tenantId,
          createdAt: {
            $gte: new Date(from + 'T00:00:00.000+05:30'),
            $lte: new Date(to + 'T23:59:59.999+05:30'),
          },
        };
        if (customerId && customerId !== 'All customers') query.customerId = customerId;

        const jobs = await col(db, 'serviceJobs').find(query, {projection: {
          jobNumber: 1, customerSnapshot: 1, 'device.brand': 1, 'device.model': 1, status: 1,
          'estimate.estimatedCostPaise': 1, finalAmountPaise: 1,
        }}).sort({createdAt: -1}).limit(MAX_REPORT_ROWS + 1).toArray().then(checkReportRows);
        const rows = jobs.map((j) => [
          j.jobNumber || j._id,
          j.customerSnapshot?.name || 'Customer',
          `${j.device?.brand || ''} ${j.device?.model || ''}`.trim(),
          j.status,
          (j.estimate?.estimatedCostPaise || 0) / 100,
          j.finalAmountPaise == null ? 'Not invoiced' : j.finalAmountPaise / 100,
        ]);
        return {
          headers: ['Job', 'Customer', 'Device', 'Status', 'Estimate', 'Final service amount'],
          rows: checkReportRows(rows),
        };
      }

      case 'Returns': {
        const [custReturns, suppReturns] = await Promise.all([
          col(db, 'customerReturns')
            .find({tenantId, date: {$gte: from, $lte: to}})
            .sort({date: -1})
            .limit(MAX_REPORT_ROWS + 1).toArray().then(checkReportRows),
          col(db, 'supplierReturns')
            .find({tenantId, date: {$gte: from, $lte: to}})
            .sort({date: -1})
            .limit(MAX_REPORT_ROWS + 1).toArray().then(checkReportRows),
        ]);

        const rows = [
          ...custReturns.map((r) => [
            r.returnNumber || r._id,
            'Customer',
            r.invoiceId || '',
            r.date,
            r.quantity ?? r.lines?.reduce((q: number, l: any) => q + (l.quantity || 0), 0) ?? 0,
            (r.refundPaise || 0) / 100,
            r.status || 'Recorded',
          ]),
          ...suppReturns.map((r) => [
            r.returnNumber || r._id,
            'Supplier',
            r.purchaseId || '',
            r.date,
            r.quantity || 1,
            (r.totalReturnCreditPaise || 0) / 100,
            r.isReversed ? 'Reversed' : r.status || r.creditStatus || 'Recorded',
          ]),
        ];
        return {
          headers: ['Adjustment', 'Type', 'Original bill', 'Date', 'Quantity', 'Refund / supplier credit', 'Status'],
          rows: checkReportRows(rows),
        };
      }

      case 'Profit': {
        const invoiceFilter = invoiceReportFilter({tenantId, customerId, category});
        const restrictOriginal = (customerId && customerId !== 'All customers') ||
          (category && category !== 'All categories');
        const adjustmentPipeline: Record<string, any>[] = [
          {$match: {tenantId, date: {$gte: from, $lte: to}}},
        ];
        if (restrictOriginal) {
          adjustmentPipeline.push(
            {$lookup: {
              from: 'invoices',
              let: {originalId: {$ifNull: ['$originalDocumentId', '$invoiceId']}},
              pipeline: [
                {$match: {...invoiceFilter, $expr: {$eq: ['$_id', '$$originalId']}}},
                {$project: {_id: 1}},
              ],
              as: 'matchingInvoice',
            }},
            {$match: {'matchingInvoice.0': {$exists: true}}},
          );
        }
        adjustmentPipeline.push(
          {$sort: {date: -1, _id: -1}},
          {$project: {date: 1, signedAdjustmentPaise: 1}},
        );
        const [invoices, adjustments] = await Promise.all([
          col(db, 'invoices')
            .find({...invoiceFilter, invoiceDate: {$gte: from, $lte: to}}, {projection: {
              invoiceNumber: 1, archivedInvoiceNumber: 1, invoiceDate: 1, businessCategory: 1, manualProfitPaise: 1, calculatedProfitPaise: 1,
            }})
            .sort({invoiceDate: -1})
            .limit(MAX_REPORT_ROWS + 1).toArray().then(checkReportRows),
          col(db, 'manualProfitAdjustments')
            .aggregate(adjustmentPipeline)
            .limit(MAX_REPORT_ROWS + 1).toArray().then(checkReportRows),
        ]);

        const rows = [
          ...invoices.map((b) => [
            b.invoiceNumber || b.archivedInvoiceNumber || b._id,
            b.invoiceDate,
            b.businessCategory || 'Sale',
            (b.manualProfitPaise ?? b.calculatedProfitPaise) !== null && (b.manualProfitPaise ?? b.calculatedProfitPaise) !== undefined
              ? (b.manualProfitPaise ?? b.calculatedProfitPaise) / 100
              : 'Pending',
          ]),
          ...adjustments.map((a) => [
            a._id,
            a.date,
            'Return adjustment',
            a.signedAdjustmentPaise !== null && a.signedAdjustmentPaise !== undefined
              ? a.signedAdjustmentPaise / 100
              : 'Pending',
          ]),
        ];
        return {
          headers: ['Invoice', 'Date', 'Category', 'Profit (automatic or override)'],
          rows: checkReportRows(rows),
        };
      }

      default:
        throw new AppError(400, `Unknown report type: ${reportType}`);
    }
  });
}
