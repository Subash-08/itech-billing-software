/** Display supplier prices separately from the economic cost used for stock
 * valuation. Non-recoverable GST may already be part of that stock cost. */
export function stockLotPurchasePricing(lot: any, product: any, purchase?: any) {
  const line = purchase?.lines?.find((row: any) => row.lineId === lot.purchaseLineId);
  if (line && Number.isSafeInteger(line.quantityOrdered) && line.quantityOrdered > 0 &&
      Number.isSafeInteger(line.taxableBasePaise) && Number.isSafeInteger(line.totalPaise)) {
    return {beforeGstPaise: Math.round(line.taxableBasePaise / line.quantityOrdered),
      includingGstPaise: Math.round(line.totalPaise / line.quantityOrdered),
      taxBasisPoints: line.taxBasisPoints ?? null, estimated: false, source: 'Supplier bill · after line discount'};
  }
  if (!Number.isSafeInteger(lot.costPaise) || lot.costPaise < 0) return null;
  if (lot.costBasis === 'IncludingGST') return {beforeGstPaise: null, includingGstPaise: lot.costPaise,
    taxBasisPoints: null, estimated: false, source: 'Recorded cost includes GST · original tax split unavailable'};
  const rate = product?.taxBasisPoints;
  if (!Number.isSafeInteger(rate) || rate < 0 || rate > 10000 || lot.costBasis !== 'ExcludingRecoverableGST') return null;
  return {beforeGstPaise: lot.costPaise, includingGstPaise: Math.round(lot.costPaise * (10000 + rate) / 10000),
    taxBasisPoints: rate, estimated: true, source: 'Estimate using current product GST · original purchase tax not recorded'};
}
