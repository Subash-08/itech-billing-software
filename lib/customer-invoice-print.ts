import {effectiveInvoiceTotalPaise} from './invoice-liability';

/** Read-only customer copy. Never persist this projection over an issued snapshot. */
export function customerInvoicePrintProjection(invoice: any, records?: any[]) {
  if (!Array.isArray(records) || !records.length || invoice.isCancelled || invoice.status !== 'Issued') return undefined;
  if (records.reduce((sum, row) => sum + row.totalPaise, 0) !== (invoice.adjustmentTotalPaise || 0)) {
    throw new Error('Invoice adjustment history needs reconciliation before printing.');
  }
  const original = invoice.issuedSnapshot || invoice;
  const originals: any[] = original.lines || invoice.lines || [];
  const converted = new Set(records.filter(row => row.kind === 'TaxReclassification').map(row => row.sourceAdjustmentId));
  const affected = (row: any) => originals.find(line => line.lineId === row.lineId) || (!row.lineId && originals.length === 1 ? originals[0] : undefined);
  if (records.some(row => {
    const line = affected(row);
    return !line || row.kind === 'Cancellation' ||
      (row.taxPolicy !== 'Taxable' && line.taxTreatment === 'Taxable' && line.taxBasisPoints > 0 && !converted.has(row._id));
  })) return undefined;

  const fields = ['taxableBasePaise', 'taxPaise', 'cgstPaise', 'sgstPaise', 'igstPaise', 'totalPaise'] as const;
  const lines = originals.map(line => {
    const amounts = Object.fromEntries(fields.map(key => [key, line[key] || 0]));
    for (const row of records.filter(row => affected(row)?.lineId === line.lineId)) {
      for (const key of fields) amounts[key] += row[key] ?? (key === 'taxableBasePaise' ? row.totalPaise - (row.taxPaise || 0) : 0);
    }
    if (Object.values(amounts).some(value => !Number.isSafeInteger(value) || value < 0) ||
      amounts.taxableBasePaise + amounts.taxPaise !== amounts.totalPaise ||
      amounts.cgstPaise + amounts.sgstPaise + amounts.igstPaise !== amounts.taxPaise || !(line.quantity > 0)) {
      throw new Error('Corrected invoice item amounts do not reconcile.');
    }
    return {...line, ...amounts, printAmountsPaise: amounts, unitRatePaise: amounts.taxableBasePaise / line.quantity,
      inclusive: false, priceEntryMode: 'Exclusive', discountType: 'Amount', discountValue: 0,
      grossPaise: amounts.taxableBasePaise, discountPaise: 0, itemDiscountPaise: 0,
      invoiceDiscountPaise: 0, invoiceLineDiscountPaise: 0, invoiceDiscountBasePaise: 0};
  });
  const sums = Object.fromEntries(fields.map(key => [key, lines.reduce((sum, line) => sum + line[key], 0)]));
  sums.totalPaise += original.roundOffPaise || 0;
  if (sums.totalPaise !== effectiveInvoiceTotalPaise(invoice)) throw new Error('Corrected invoice total does not reconcile.');
  return {...original, ...sums, lines, inclusive: false, invoiceDiscountBps: 0, invoiceDiscountPaise: 0,
    discountLabel: '', isCustomerPrintCopy: true};
}
