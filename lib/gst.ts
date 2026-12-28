import {calculateSaleLinePaise} from './sale-line-calculation';

export function allocateDiscountPaise(weights: number[], amount: number): number[] {
  if (!amount) return weights.map(() => 0);
  const total = weights.reduce((sum, weight) => sum + BigInt(weight), 0n);
  if (amount < 0 || BigInt(amount) > total) throw new Error('Invoice discount cannot exceed the amount before GST after item discounts.');
  let cumulative = 0n;
  let distributed = 0n;
  return weights.map(weight => {
    cumulative += BigInt(weight);
    const next = cumulative * BigInt(amount) / total;
    const share = Number(next - distributed);
    distributed = next;
    return share;
  });
}

/** Shared UI arithmetic. Amount discounts apply to the whole line before tax. */
export function roundMoney(value:number){return Math.round((value+Number.EPSILON)*100)/100;}
export type PrintAmountsPaise={taxableBasePaise:number;taxPaise:number;cgstPaise:number;sgstPaise:number;igstPaise:number;totalPaise:number};
export type GstInput={printAmountsPaise?:PrintAmountsPaise;invoiceDiscountBps?:number;invoiceLineDiscountPaise?:number;qty:number;rate:number;tax:number;discount:number;discountType?:'Percentage'|'Amount';taxTreatment?:'Taxable'|'Exempt'|'NonGST';priceEntryMode?:'Inclusive'|'Exclusive'};
export function calculateGst(
  line: GstInput,
  inclusive: boolean,
  taxMode: 'Intra-state' | 'Inter-state' = 'Intra-state',
) {
  const empty = {base: 0, tax: 0, total: 0, cgst: 0, sgst: 0, igst: 0, discount: 0};
  if (line.printAmountsPaise) {
    const p = line.printAmountsPaise;
    if (!Object.values(p).every(value => Number.isSafeInteger(value) && value >= 0) ||
      p.taxableBasePaise + p.taxPaise !== p.totalPaise || p.cgstPaise + p.sgstPaise + p.igstPaise !== p.taxPaise) throw new Error('Printed invoice amounts do not reconcile.');
    return {base:p.taxableBasePaise/100,tax:p.taxPaise/100,total:p.totalPaise/100,cgst:p.cgstPaise/100,sgst:p.sgstPaise/100,igst:p.igstPaise/100,discount:0};
  }
  // Form fields can be temporarily empty or invalid while the user is typing.
  // Submission validation remains responsible for rejecting those inputs.
  try {
    const calculation = calculateSaleLinePaise({
      quantity: line.qty,
      unitRatePaise: Math.round(line.rate * 100),
      inclusive: line.priceEntryMode ? line.priceEntryMode === 'Inclusive' : inclusive,
      taxBasisPoints: line.taxTreatment === 'Exempt' || line.taxTreatment === 'NonGST'
        ? 0 : Math.round(line.tax * 100),
      discountType: line.discountType || 'Percentage',
      discountValue: Math.round(line.discount * 100),
      invoiceDiscountBps: line.invoiceDiscountBps,
      invoiceLineDiscountPaise: line.invoiceLineDiscountPaise,
    });
    const cgstPaise = taxMode === 'Inter-state' ? 0 : Math.round(calculation.taxPaise / 2);
    return {
      base: calculation.taxableBasePaise / 100,
      tax: calculation.taxPaise / 100,
      total: calculation.totalPaise / 100,
      cgst: cgstPaise / 100,
      sgst: taxMode === 'Inter-state' ? 0 : (calculation.taxPaise - cgstPaise) / 100,
      igst: taxMode === 'Inter-state' ? calculation.taxPaise / 100 : 0,
      discount: calculation.itemDiscountPaise / 100,
    };
  } catch {
    return empty;
  }
}
