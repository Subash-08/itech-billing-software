type Receipt = {totalAmountPaise: number; allocations?: Array<{targetType: string; targetId: string; amountPaise: number}>};

/** Split an account movement proportionally across receipt allocations. The
 * unused remainder stays an advance, never an invented invoice receipt. */
export function receiptInvoiceAmounts(receipt: Receipt, signedMovementPaise: number): Map<string, number> {
  const result = new Map<string, number>();
  if (!Number.isSafeInteger(receipt.totalAmountPaise) || receipt.totalAmountPaise <= 0 || !Number.isSafeInteger(signedMovementPaise)) return result;
  const denominator = BigInt(receipt.totalAmountPaise);
  const amount = BigInt(Math.abs(signedMovementPaise));
  const sign = signedMovementPaise < 0 ? -1 : 1;
  let cumulative = 0n;
  for (const allocation of receipt.allocations || []) {
    if (!Number.isSafeInteger(allocation.amountPaise) || allocation.amountPaise <= 0) continue;
    const before = cumulative;
    cumulative += BigInt(allocation.amountPaise);
    if (cumulative > denominator) throw new Error('Receipt allocations exceed its amount.');
    const share = Number(amount * cumulative / denominator - amount * before / denominator) * sign;
    if (allocation.targetType === 'Invoice') result.set(allocation.targetId, (result.get(allocation.targetId) || 0) + share);
  }
  return result;
}

/** Attribute the day's net account amounts together so a split receipt cannot
 * lose a paise when the two proportional account shares are rounded. */
export function receiptInvoiceAccountAmounts(receipt: Receipt, cashPaise: number, bankPaise: number) {
  const cash = receiptInvoiceAmounts(receipt, cashPaise);
  const total = receiptInvoiceAmounts(receipt, cashPaise + bankPaise);
  return new Map([...total].map(([id, amount]) => [id, {cashPaise: cash.get(id) || 0, bankPaise: amount - (cash.get(id) || 0)}]));
}
