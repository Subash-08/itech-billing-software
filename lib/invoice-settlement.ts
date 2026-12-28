import {effectiveInvoiceTotalPaise, type InvoiceFinancialState} from './invoice-liability';
type ReturnLine = {quantity?: number; returnedQuantity?: number};
type SettlementInvoice = InvoiceFinancialState & {lines?: ReturnLine[]};

export function invoiceReturnStatus(lines: ReturnLine[] = []) {
  const sold = lines.filter(line => (line.quantity || 0) > 0);
  if (!sold.some(line => (line.returnedQuantity || 0) > 0)) return null;
  return sold.every(line => (line.returnedQuantity || 0) >= (line.quantity || 0))
    ? 'Fully returned' : 'Partly returned';
}
/** Presentation only. Never treats a return credit or advance as new money received. */
export function invoiceSettlementPresentation(invoice: SettlementInvoice) {
  const receiptPaise = Math.max(0, invoice.allocatedReceiptPaise ?? ((invoice.allocatedPaidPaise || 0) - (invoice.allocatedAdvancePaise || 0)));
  const advancePaise = Math.max(0, invoice.allocatedAdvancePaise || 0);
  const creditPaise = Math.max(0, invoice.allocatedCreditPaise || 0);
  const duePaise = Math.max(0, invoice.duePaise || 0);
  const cancelled = !!(invoice.isCancelled || invoice.cancelledAt || invoice.status === 'Cancelled');
  const returnStatus = invoiceReturnStatus(invoice.lines);
  const settledPaise = receiptPaise + advancePaise + creditPaise;
  const settlementLabel = cancelled ? 'Cancelled'
    : duePaise > 0 ? settledPaise > 0 ? receiptPaise > 0 && !advancePaise && !creditPaise ? 'Partly paid' : 'Partly settled' : 'Unpaid'
    : !effectiveInvoiceTotalPaise(invoice) ? 'No amount due'
    : !settledPaise ? 'Settled · review details'
    : receiptPaise && !advancePaise && !creditPaise ? 'Paid'
    : creditPaise && !receiptPaise && !advancePaise ? 'Settled by credit'
    : advancePaise && !receiptPaise && !creditPaise ? 'Settled by advance' : 'Settled';
  return {receiptPaise, advancePaise, creditPaise, settlementLabel, returnStatus, isCancelled: cancelled};
}
