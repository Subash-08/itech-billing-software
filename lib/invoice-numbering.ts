/** Keep the fiscal-year counter, but fit the printed number within GST's 16 characters. */
export function formatIssuedInvoiceNumber(prefix: string, financialYear: string, sequence: number): string {
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error('Invoice sequence is invalid.');
  const match = /^(\d{4})-(\d{4})$/.exec(financialYear);
  if (!match || Number(match[2]) !== Number(match[1]) + 1) throw new Error('Invoice financial year is invalid.');
  const number = `${prefix}-${match[1].slice(-2)}-${match[2].slice(-2)}-${String(sequence).padStart(4, '0')}`;
  if (number.length > 16 || !/^[A-Za-z0-9/-]+$/.test(number)) throw new Error('Invoice numbering limit reached. Configure a new valid series before issuing more invoices.');
  return number;
}

export const invoiceSeries = [
  {type: 'Invoice', prefix: 'INV', label: 'Sales invoices'},
  {type: 'ServiceInvoice', prefix: 'SRV', label: 'Service invoices'},
  {type: 'NonGstInvoice', prefix: 'NG', label: 'Non-GST invoices'},
] as const;
export type InvoiceSeries = typeof invoiceSeries[number]['type'];

export function isNonGstInvoice(lines: readonly {taxTreatment?: string}[]): boolean {
  return lines.length > 0 && lines.every(line => line.taxTreatment === 'NonGST');
}

export function invoiceSeriesFor(kind: string, lines: readonly {taxTreatment?: string}[]) {
  const type = kind === 'Service'
    ? isNonGstInvoice(lines) ? 'ServiceInvoice' : 'Invoice'
    : isNonGstInvoice(lines) ? 'NonGstInvoice' : 'Invoice';
  return invoiceSeries.find(series => series.type === type)!;
}

export function normalizeInvoicePrefix(prefix: string): string {
  const value = prefix.trim().toUpperCase();
  if (!/^[A-Z0-9](?:[A-Z0-9/-]*[A-Z0-9])?$/.test(value)) throw new Error('Use letters, numbers, / or - in the prefix, starting and ending with a letter or number.');
  if (value.length > 11) throw new Error('Keep the prefix within 11 characters so the invoice number fits within 16 characters.');
  return value;
}

export function defaultInvoicePrefix(prefix: string, year: string): string {
  return formatIssuedInvoiceNumber(prefix, year, 1).slice(0, -5);
}

export function formatConfiguredInvoiceNumber(prefix: string, sequence: number): string {
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error('Enter a positive whole invoice sequence number.');
  const number = `${normalizeInvoicePrefix(prefix)}-${String(sequence).padStart(4, '0')}`;
  if (number.length > 16) throw new Error('Invoice numbering limit reached for this prefix. Choose a shorter or new prefix before issuing.');
  return number;
}

export type OpeningInvoiceNumbering = {year: string; next: Record<InvoiceSeries, number>; prefixes?: Record<InvoiceSeries, string>; versions?: Record<InvoiceSeries, number>};
