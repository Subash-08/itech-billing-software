export type InvoiceReportFilters = {
  tenantId: string;
  customerId?: string;
  category?: string;
  paymentStatus?: string;
};

/** Used for both an invoice and the original invoice behind a return adjustment. */
export function invoiceReportFilter({tenantId, customerId, category, paymentStatus}: InvoiceReportFilters) {
  const query: Record<string, unknown> = {tenantId, status: 'Issued'};
  if (customerId && customerId !== 'All customers') query.customerId = customerId;
  if (paymentStatus === 'Paid') query.duePaise = 0;
  if (paymentStatus === 'Unpaid / partial') query.duePaise = {$gt: 0};
  if (query.duePaise !== undefined) query.isCancelled = {$ne: true};
  if (category === 'Tax invoices') {
    query.lines = {$elemMatch: {taxBasisPoints: {$gt: 0}, taxTreatment: {$nin: ['Exempt', 'NonGST']}}};
  } else if (category === 'Non-GST invoices') {
    query.lines = {$not: {$elemMatch: {taxTreatment: {$ne: 'NonGST'}}}};
    query['lines.0'] = {$exists: true};
  } else if (category === 'New goods') query.businessCategory = 'NewGoods';
  else if (category === 'Used goods') query.businessCategory = 'UsedGoods';
  else if (category === 'Service') query.businessCategory = 'Service';
  return query;
}
