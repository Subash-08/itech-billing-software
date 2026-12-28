import {timeOperation} from '@/server/request-timing';
import {customerProfileFinancials} from '@/lib/customer-profile-financials';
import {endpoint, requireIdentity} from '@/server/auth';
import {database, AppError} from '@/server/db';
import {col} from '@/server/purchase-service';

export const runtime = 'nodejs';

export async function GET(
  request: Request,
  {params}: {params: Promise<{id: string}>}
) {
  return endpoint(async () => {
    const identity = await requireIdentity();
    const db = await database();
    const {id: customerId} = await params;
    const tenantId = identity.tenantId;

    return timeOperation('read', async () => {
      const customer = await col(db, 'customers').findOne({_id: customerId, tenantId});
      if (!customer) throw new AppError(404, 'Customer not found.');

      const url = new URL(request.url);
      const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10));
      const limit = Math.min(100, Math.max(1, parseInt(url.searchParams.get('limit') || '20', 10)));
      const skip = (page - 1) * limit;

      // 1. Fetch financial aggregates
      const [
        invoices,
        returns,
        receipts,
        advances,
        openingDue,
        serviceJobs,
        enquiries,
        corrections,
        refunds,
      ] = await Promise.all([
        col(db, 'invoices')
          .find({tenantId, customerId, status: 'Issued'}, {projection:{invoiceNumber:1,archivedInvoiceNumber:1,invoiceDate:1,createdAt:1,invoiceKind:1,businessCategory:1,status:1,isCancelled:1,cancelledAt:1,totalPaise:1,originalTotalPaise:1,adjustmentTotalPaise:1,duePaise:1,allocatedPaidPaise:1,allocatedReceiptPaise:1,allocatedAdvancePaise:1,allocatedCreditPaise:1,'lines.quantity':1,'lines.returnedQuantity':1}})
          .sort({createdAt: -1, _id: -1})
          .toArray(),
        col(db, 'customerReturns')
          .find({tenantId, customerId}, {projection:{invoiceId:1,refundPaise:1,totalRefundPaise:1,isReversed:1,status:1,createdAt:1,date:1,returnNumber:1}})
          .toArray(),
        col(db, 'customerReceipts')
          .find({tenantId, customerId, isReversed: {$ne: true}}, {projection:{date:1,createdAt:1,receiptNumber:1,totalAmountPaise:1,'components.method':1}})
          .toArray(),
        col(db, 'customerAdvances')
          .find({tenantId, customerId, status: {$in: ['Available', 'PartlyConsumed']}}, {projection:{status:1,remainingAmountPaise:1}})
          .toArray(),
        col(db, 'openingReceivables')
          .find({tenantId, customerId}).toArray(),
        col(db, 'serviceJobs')
          .find({tenantId, customerId})
          .sort({createdAt: -1})
          .toArray(),
        col(db, 'enquiries')
          .find({tenantId, customerId})
          .sort({createdAt: -1})
          .toArray(),
        col(db, 'invoiceAdjustments').find({tenantId, customerId}, {projection:{date:1,createdAt:1,adjustmentNumber:1,totalPaise:1}}).sort({date: -1, createdAt: -1}).toArray(),
        col(db, 'customerRefunds').find({tenantId, customerId, isReversed: {$ne: true}}, {projection:{refundDate:1,date:1,refundNumber:1,amountPaise:1,createdAt:1}}).toArray(),
      ]);

      const financials = customerProfileFinancials(invoices, returns, receipts, advances, openingDue, refunds);
      const {contributions, summary, invoiceRows} = financials;
      const invoiceRowMap = new Map(invoiceRows.map(row => [row._id, row]));

      // 2. Activity Timeline compilation
      type TimelineItem = {
        id: string;
        date: string;
        type: 'Invoice' | 'Return' | 'Receipt' | 'ServiceJob' | 'Enquiry' | 'OpeningDue' | 'Adjustment' | 'Refund';
        title: string;
        reference: string;
        amountPaise?: number;
        originalAmountPaise?: number;
        returnStatus?: string | null;
        status: string;
        createdAt: Date;
      };

      const timelineItems: TimelineItem[] = [
        ...corrections.map(adjustment => ({
          id: adjustment._id, date: adjustment.date, type: 'Adjustment' as const,
          title: 'Invoice adjustment', reference: adjustment.adjustmentNumber || adjustment._id,
          amountPaise: adjustment.totalPaise, status: 'Posted',
          createdAt: adjustment.createdAt || new Date(adjustment.date),
        })),
        ...invoices.map(inv => ({
          id: inv._id,
          date: inv.invoiceDate,
          type: 'Invoice' as const,
          title: `Sales invoice · current value`,
          reference: inv.invoiceNumber || inv.archivedInvoiceNumber || inv._id,
          amountPaise: invoiceRowMap.get(inv._id)?.effectiveTotalPaise,
          originalAmountPaise: inv.originalTotalPaise ?? inv.totalPaise,
          returnStatus: invoiceRowMap.get(inv._id)?.returnStatus,
          status: invoiceRowMap.get(inv._id)?.settlementLabel || inv.status,
          createdAt: inv.createdAt || new Date(inv.invoiceDate),
        })),
        ...returns.filter(ret => !ret.isReversed && !['Cancelled','Reversed'].includes(ret.status)).map(ret => ({
          id: ret._id,
          date: ret.date,
          type: 'Return' as const,
          title: 'Product returned · return credit',
          reference: ret.returnNumber || ret._id,
          amountPaise: ret.refundPaise,
          status: 'Completed',
          createdAt: ret.createdAt || new Date(ret.date),
        })),
        ...receipts.map(rcpt => ({
          id: rcpt._id,
          date: rcpt.date,
          type: 'Receipt' as const,
          title: `Payment Received (${rcpt.components?.map((c: any) => c.method).join(', ') || 'Cash'})`,
          reference: rcpt.receiptNumber || rcpt._id,
          amountPaise: rcpt.totalAmountPaise,
          status: 'Received',
          createdAt: rcpt.createdAt || new Date(rcpt.date),
        })),
        ...refunds.map(refund => ({id:refund._id,date:refund.refundDate || refund.date,type:'Refund' as const,title:'Money refunded',reference:refund.refundNumber || refund._id,amountPaise:refund.amountPaise,status:'Refunded',createdAt:refund.createdAt || new Date(refund.refundDate || refund.date)})),
        ...serviceJobs.map(job => ({
          id: job._id,
          date: job.createdAt?.toISOString().slice(0, 10) || '2026-09-01',
          type: 'ServiceJob' as const,
          title: `Service: ${job.device?.brand || ''} ${job.device?.model || ''}`,
          reference: job.jobNumber || job._id,
          amountPaise: job.estimate?.estimatedCostPaise,
          status: job.status,
          createdAt: job.createdAt,
        })),
        ...enquiries.map(enq => ({
          id: enq._id,
          date: enq.date || enq.createdAt?.toISOString().slice(0, 10) || '2026-09-01',
          type: 'Enquiry' as const,
          title: `Enquiry: ${enq.requirement || enq.category || 'General'}`,
          reference: enq.enquiryNumber || enq._id,
          amountPaise: enq.budgetPaise,
          status: enq.status,
          createdAt: enq.createdAt,
        })),
      ];

      for (const opening of openingDue) {
        timelineItems.push({
          id: opening._id,
          date: opening.cutoffDate || '2026-09-01',
          type: 'OpeningDue' as const,
          title: 'Opening Receivable Balance',
          reference: 'OPENING-DUE',
          amountPaise: opening.originalAmountPaise,
          status: opening.status || 'Active',
          createdAt: opening.createdAt || new Date('2026-09-01'),
        });
      }

      // Sort descending with stable tie-breaker
      timelineItems.sort((a, b) => {
        if (a.date !== b.date) return b.date.localeCompare(a.date);
        const diff = (new Date(b.createdAt || b.date).getTime() || 0) - (new Date(a.createdAt || a.date).getTime() || 0);
        if (diff !== 0) return diff;
        return b.id.localeCompare(a.id);
      });

      const totalCount = timelineItems.length;
      const paginatedTimeline = timelineItems.slice(skip, skip + limit);

      return {
        customer: {
          _id: customer._id,
          name: customer.name,
          phone: customer.phone,
          email: customer.email,
          address: customer.address,
          gst: customer.gst,
          type: customer.type,
          creditLimitPaise: customer.creditLimitPaise || 0,
          notes: customer.notes || '', details: customer.details || {}, status: customer.status, paymentTermsDays: customer.paymentTermsDays,
          outstandingDuePaise: summary.outstandingDuePaise,
        },
        contributions,
        summary,
        invoices: invoiceRows.slice(0,25),
        invoiceCount: invoices.length,
        timeline: paginatedTimeline,
        pagination: {
          page,
          limit,
          totalCount,
          totalPages: Math.max(1, Math.ceil(totalCount / limit)),
        },
      };
    });
  });
}
