/** The cancelled record keeps its original printed number after a permitted transfer. */
export function documentInvoiceNumber(invoice: {invoiceNumber?: string; archivedInvoiceNumber?: string; _id: string}) {
  return invoice.invoiceNumber || invoice.archivedInvoiceNumber || invoice._id;
}

export function canReuseCancelledNumber(invoice: Record<string, any>, financialYear: string) {
  return invoice.status === 'Issued' && invoice.isCancelled === true && Boolean(invoice.cancellationId) &&
    invoice.financialYear === financialYear && typeof invoice.invoiceNumber === 'string' &&
    /^[A-Za-z0-9/-]{1,16}$/.test(invoice.invoiceNumber) &&
    invoice.issuedSnapshot?.invoiceNumber === invoice.invoiceNumber &&
    !invoice.irn && !invoice.eInvoiceIrn && !invoice.eWayBillNumber && !invoice.gstFiledAt && !invoice.archivedInvoiceNumber;
}
