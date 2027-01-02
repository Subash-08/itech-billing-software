import {invoiceSeriesFor} from './invoice-numbering';
import {isNonGstTemplate, type InvoiceTemplate} from './extensions';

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

export function invoiceTemplateTaxFeedback(nonGstBill: boolean, nonGstLayout: boolean, kind = 'Sale') {
  if (!nonGstBill && nonGstLayout) return {blocked: true,
    message: 'This layout is Non-GST only. Choose a GST-capable layout for GST, Exempt or mixed items.'};
  if (nonGstBill && !nonGstLayout) return {blocked: false,
    message: kind === 'Service' ? '' : 'This bill still uses the NG sequence and has no GST. This layout may show GST labels; choose a Non-GST layout for a cleaner bill.'};
  return {blocked: false, message: ''};
}

export function newServiceTaxDefaults<T extends ItemTax & {productId?: string; lineType?: string}>(lines: readonly T[]): T[] {
  return lines.map(line => line.lineType === 'ConsumedPart' || line.lineType === 'Product' || line.productId
    ? {...line} : {...line, taxTreatment: 'NonGST', tax: 0});
}

/** An explicit category switch resets its defaults; subsequent tax edits remain available. */
export function categoryInvoiceTaxDefaults<T extends ItemTax & {productId?: string; lineType?: string}>(
  category: string, lines: readonly T[], restore?: (line: T) => ItemTax | undefined,
): {lines: T[]; taxType: InvoiceTaxType} {
  if (category === 'Used goods') return {lines: applyInvoiceTaxType(lines, 'NonGST'), taxType: 'NonGST'};
  const next = category === 'Service' ? newServiceTaxDefaults(lines) : applyInvoiceTaxType(lines, 'GST', restore);
  return {lines: next, taxType: category === 'Service' ? next.length ? inferInvoiceTaxType(next) : 'NonGST' : 'GST'};
}

export function changeInvoicePriceMode<T extends ItemTax & {rate: number; priceEntryMode?: 'Inclusive' | 'Exclusive'}>(
  lines: readonly T[], kind: string, wasInclusive: boolean, nextInclusive: boolean,
): T[] {
  return lines.map(line => {
    const prior = line.priceEntryMode ? line.priceEntryMode === 'Inclusive' : wasInclusive;
    const multiplier = line.taxTreatment === 'Taxable' && line.tax ? 1 + line.tax / 100 : 1;
    const rate = kind !== 'Service' && prior !== nextInclusive
      ? nextInclusive ? line.rate * multiplier : line.rate / multiplier : line.rate;
    return {...line, rate, priceEntryMode: nextInclusive ? 'Inclusive' : 'Exclusive'};
  });
}

export function serviceGstTemplateCompatible(template: {fields?: Record<string, boolean>; name?: string}) {
  return !isNonGstTemplate(template) && template.fields?.taxes === true && template.fields?.taxSummary === true;
}

export function invoiceTemplateAllowedForSelection(template: InvoiceTemplate, kind: string, lines: readonly {taxTreatment?: string}[]) {
  const nonGst = lines.length > 0 && lines.every(line => line.taxTreatment === 'NonGST');
  return (!isNonGstTemplate(template) || nonGst) && (kind !== 'Service' || nonGst || serviceGstTemplateCompatible(template));
}

export function preferredInvoiceTemplate(templates: InvoiceTemplate[], kind: string, nonGst: boolean, defaultId?: string) {
  const active = templates.filter(template => template.status !== 'Archived');
  if (kind === 'Service' && nonGst) {
    const service = active.find(template => /service/i.test(template.name + ' ' + template.title));
    if (service) return service;
  }
  if (nonGst) return active.find(isNonGstTemplate) || active.find(template => template.id === defaultId);
  const compatible = active.filter(template => kind === 'Service' ? serviceGstTemplateCompatible(template) : !isNonGstTemplate(template));
  return compatible.find(template => /^gst sales invoice$/i.test(template.name)) ||
    compatible.find(template => template.id === defaultId) || compatible[0];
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
