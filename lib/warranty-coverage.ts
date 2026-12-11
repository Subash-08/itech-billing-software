export function effectiveWarrantyStatus(
  warranty: {status: string; endDate?: string; end?: string},
  date: string,
) {
  const endDate = warranty.endDate || warranty.end;
  return warranty.status === 'Active' && endDate && endDate < date ? 'Expired' : warranty.status;
}

export function allocateWarrantyReturn(
  remainingQuantities: number[],
  returnQuantity: number,
): number[] {
  let unallocated = returnQuantity;
  return remainingQuantities.map(quantity => {
    const released = Math.min(quantity, unallocated);
    unallocated -= released;
    return quantity - released;
  });
}
