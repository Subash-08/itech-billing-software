export type CancellationAllocation = {customerId: unknown; sourceType: unknown; amountPaise: number};
type CancellationFacts = {allocations: CancellationAllocation[]; returns: number; adjustments: number; warrantyClaims: number};

/** A converted quotation may supply only the cancelled sale's explicitly linked replacement. */
export function isLinkedQuotationReplacement(draft: any, original: any): boolean {
  return Boolean(draft.replacesInvoiceId && draft.sourceQuotationId && original &&
    original._id === draft.replacesInvoiceId && original.tenantId === draft.tenantId &&
    original.customerId === draft.customerId && original.sourceQuotationId === draft.sourceQuotationId &&
    original.status === 'Issued' && original.isCancelled === true && original.replacementInvoiceId === draft._id);
}

/** Used by both the action visibility and the transaction. Never restore a return twice. */
export function invoiceCancellationBlockReason(invoice: any, facts: CancellationFacts): string | null {
  if (invoice.status !== 'Issued' || invoice.isCancelled) return 'Only an active issued invoice can be cancelled.';
  if (facts.returns || invoice.lines?.some((line: any) => (line.returnedQuantity || 0) > 0)) {
    return 'This invoice already has a return. Keep the original invoice and use its linked replacement; do not cancel it again.';
  }
  if (invoice.serviceJobId || invoice.lines?.some((line: any) => line.lineType === 'ConsumedPart' || line.serviceJobId)) {
    return 'This invoice has service work or consumed parts. Review its job and return history first.';
  }
  if (facts.adjustments || facts.warrantyClaims || invoice.adjustmentTotalPaise || invoice.allocatedCreditPaise) {
    return 'This invoice has an adjustment, return credit or warranty claim. Review its history before making another change.';
  }
  let receipts = 0;
  let advances = 0;
  const paymentError = 'Invoice payments need reconciliation before cancellation.';
  for (const allocation of facts.allocations) {
    if (allocation.customerId !== invoice.customerId || !Number.isSafeInteger(allocation.amountPaise) ||
      allocation.amountPaise <= 0) return paymentError;
    if (allocation.sourceType === 'Receipt') receipts += allocation.amountPaise;
    else if (allocation.sourceType === 'Advance') advances += allocation.amountPaise;
    else return paymentError;
  }
  const paid = invoice.allocatedPaidPaise ?? 0;
  const due = invoice.duePaise;
  if (!Number.isSafeInteger(paid) || !Number.isSafeInteger(due) || due < 0 ||
    paid !== receipts + advances || due !== invoice.totalPaise - paid ||
    (invoice.allocatedReceiptPaise ?? 0) !== receipts ||
    (invoice.allocatedAdvancePaise ?? 0) !== advances) {
    return paymentError;
  }
  return null;
}
