export function effectiveInvoiceTotalPaise(invoice: {originalTotalPaise?: number; totalPaise: number; adjustmentTotalPaise?: number}): number {
  const value = (invoice.originalTotalPaise ?? invoice.totalPaise) + (invoice.adjustmentTotalPaise ?? 0);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invoice liability requires reconciliation.');
  return value;
}

export type InvoiceFinancialState = {
  totalPaise: number; originalTotalPaise?: number; adjustmentTotalPaise?: number; duePaise?: number;
  allocatedPaidPaise?: number; allocatedReceiptPaise?: number; allocatedAdvancePaise?: number; allocatedCreditPaise?: number;
  isCancelled?: boolean; cancelledAt?: unknown; status?: string;
};

/** A price reduction is not a payment. Credits/advances remain distinct from cash receipts. */
export function invoicePaymentStatus(invoice: InvoiceFinancialState): 'Unpaid' | 'PartlyPaid' | 'Paid' | 'Cancelled' {
  if (invoice.isCancelled || invoice.cancelledAt || invoice.status === 'Cancelled') return 'Cancelled';
  if ((invoice.duePaise ?? 0) === 0) return 'Paid';
  const settled = Math.max(invoice.allocatedPaidPaise ?? 0,
    (invoice.allocatedReceiptPaise ?? 0) + (invoice.allocatedAdvancePaise ?? 0)) + (invoice.allocatedCreditPaise ?? 0);
  if (settled > 0) return 'PartlyPaid';
  const hasCounters = ['allocatedPaidPaise', 'allocatedReceiptPaise', 'allocatedAdvancePaise', 'allocatedCreditPaise']
    .some(key => typeof invoice[key as keyof InvoiceFinancialState] === 'number');
  return !hasCounters && (invoice.duePaise ?? 0) < effectiveInvoiceTotalPaise(invoice) ? 'PartlyPaid' : 'Unpaid';
}

export type PublicInvoiceAdjustment = {id: string; reference: string; date: string; reason: string;
  totalPaise: number; taxPaise: number; taxPolicy?: string; kind?: string};
export type InvoiceAdjustmentSummary = {invoiceNumber: string; originalTotalPaise: number; adjustmentTotalPaise: number;
  effectiveTotalPaise: number; hasAdjustments: boolean; recordsLoaded: boolean; adjustments: PublicInvoiceAdjustment[]};

export function invoiceAdjustmentSummary(invoice: InvoiceFinancialState & {invoiceNumber?: string; _id?: string}, records?: any[]): InvoiceAdjustmentSummary {
  const adjustments = (records || []).map(row => ({id: String(row._id), reference: row.adjustmentNumber || String(row._id),
    date: row.date || '', reason: row.reason || '', totalPaise: row.totalPaise || 0, taxPaise: row.taxPaise || 0,
    taxPolicy: row.taxPolicy, kind: row.kind}));
  if (Array.isArray(records) && adjustments.reduce((sum, row) => sum + row.totalPaise, 0) !== (invoice.adjustmentTotalPaise || 0)) {
    throw new Error('Invoice adjustment records do not match its current value. Reconcile before exporting.');
  }
  return {invoiceNumber: invoice.invoiceNumber || invoice._id || '', originalTotalPaise: invoice.originalTotalPaise ?? invoice.totalPaise,
    adjustmentTotalPaise: invoice.adjustmentTotalPaise || 0, effectiveTotalPaise: effectiveInvoiceTotalPaise(invoice),
    hasAdjustments: Boolean(invoice.adjustmentTotalPaise || adjustments.length), recordsLoaded: Array.isArray(records), adjustments};
}
