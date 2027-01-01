import {invoiceSeriesFor} from './invoice-numbering';

export type InvoiceTaxType = 'GST' | 'NonGST' | 'Mixed';
export type ItemTax = {tax: number; taxTreatment?: 'Taxable' | 'Exempt' | 'NonGST'};

export function inferInvoiceTaxType(lines: readonly ItemTax[]): InvoiceTaxType {
  if (!lines.length) return 'GST';
  if (lines.every(line => line.taxTreatment === 'NonGST')) return 'NonGST';
  return lines.some(line => line.taxTreatment === 'NonGST') ? 'Mixed' : 'GST';
}

/** UI convenience only. Rates, discounts, stock allocations and quantities stay intact. */
export function applyInvoiceTaxType<T extends ItemTax>(
  lines: readonly T[], type: InvoiceTaxType, restore?: (line: T) => ItemTax | undefined,
): T[] {
  return lines.map(line => {
    if (type === 'NonGST') return {...line, taxTreatment: 'NonGST', tax: 0};
    if (type === 'GST' && line.taxTreatment === 'NonGST') {
      const original = restore?.(line);
      return {...line, taxTreatment: original?.taxTreatment === 'Exempt' ? 'Exempt' : 'Taxable', tax: original?.tax ?? 0};
    }
    return line;
  });
}

/** Empty drafts can preview the selected series; real lines remain authoritative. */
export function composerInvoiceSeries(kind: string, lines: readonly {taxTreatment?: string}[], type: InvoiceTaxType) {
  return invoiceSeriesFor(kind, lines.length ? lines : type === 'NonGST' ? [{taxTreatment: 'NonGST'}] : []);
}

export function invoiceTemplateTaxFeedback(nonGstBill: boolean, nonGstLayout: boolean) {
  if (!nonGstBill && nonGstLayout) return {blocked: true,
    message: 'This layout is Non-GST only. Choose a GST-capable layout for GST, Exempt or mixed items.'};
  if (nonGstBill && !nonGstLayout) return {blocked: false,
    message: 'This bill still uses the NG sequence and has no GST. This layout may show GST labels; choose a Non-GST layout for a cleaner bill.'};
  return {blocked: false, message: ''};
}

export function invoiceFinancialYearForPreview(date: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  const [, y, m, d] = match;
  const check = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (!Number(y) || check.toISOString().slice(0, 10) !== date) return null;
  const first = Number(m) >= 4 ? Number(y) : Number(y) - 1;
  return `${first}-${first + 1}`;
}
