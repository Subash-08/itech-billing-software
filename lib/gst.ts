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
export type GstInput={invoiceDiscountBps?:number;invoiceLineDiscountPaise?:number;qty:number;rate:number;tax:number;discount:number;discountType?:'Percentage'|'Amount';taxTreatment?:'Taxable'|'Exempt'|'NonGST';priceEntryMode?:'Inclusive'|'Exclusive'};
export function calculateGst(l:GstInput,inclusive:boolean,taxMode:'Intra-state'|'Inter-state'='Intra-state'){
 const lineInclusive=l.priceEntryMode?l.priceEntryMode==='Inclusive':inclusive;
 const gross=l.qty*l.rate;
 const discount=l.discountType==='Amount'?l.discount:gross*l.discount/100;
 const afterItem=roundMoney(gross-roundMoney(discount));
 const discounted=roundMoney(afterItem-roundMoney(afterItem*(l.invoiceDiscountBps || 0)/10000));
 const taxRate=(l.taxTreatment==='Exempt'||l.taxTreatment==='NonGST')?0:l.tax;
 const baseBeforeFixed=roundMoney((lineInclusive&&taxRate>0)?discounted/(1+taxRate/100):discounted);
 const fixed=(l.invoiceLineDiscountPaise || 0)/100;
 const base=roundMoney(baseBeforeFixed-fixed);
 const tax=roundMoney(lineInclusive&&taxRate>0&&!fixed?discounted-base:base*taxRate/100);
 const total=roundMoney(lineInclusive&&!fixed?discounted:base+tax);
 const igst=taxMode==='Inter-state'?tax:0;const cgst=igst?0:roundMoney(tax/2),sgst=igst?0:roundMoney(tax-cgst);
 return {base,tax,total,cgst,sgst,igst,discount:roundMoney(discount)};
}
