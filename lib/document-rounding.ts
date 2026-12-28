/** Document rounding changes the final liability only; base, GST and costs retain paise. */
export type DocumentRoundingPolicy = 'NearestRupee' | 'Manual';

export function nearestRupeeRoundOffPaise(totalPaise: number): number {
  if (!Number.isSafeInteger(totalPaise) || totalPaise < 0) throw new Error('Document total must be non-negative integer paise.');
  const total = BigInt(totalPaise);
  const rounded = ((total + 50n) / 100n) * 100n;
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Rounded document total exceeds the safe amount.');
  return Number(rounded - total);
}

/** Missing policy on an existing document means its original manual/legacy behavior. */
export function documentRoundOffPaise(totalPaise: number, manualRoundOffPaise = 0, policy?: DocumentRoundingPolicy): number {
  return policy === 'NearestRupee' ? nearestRupeeRoundOffPaise(totalPaise) : manualRoundOffPaise;
}

/** Apply this default only when creating a new document, never on update or issue. */
export function newDocumentRoundingPolicy(policy?: DocumentRoundingPolicy, manualRoundOffPaise = 0): DocumentRoundingPolicy {
  return policy ?? (manualRoundOffPaise ? 'Manual' : 'NearestRupee');
}

/** Cumulative shares conserve the final billed amount across all lines. */
export function documentLineLiabilityPaise(lineTotalPaise: number, precedingLineTotalPaise: number, documentLineTotalPaise: number, documentTotalPaise: number): number {
  if (![lineTotalPaise, precedingLineTotalPaise, documentLineTotalPaise, documentTotalPaise].every(Number.isSafeInteger) ||
      lineTotalPaise < 0 || precedingLineTotalPaise < 0 || documentLineTotalPaise <= 0 || documentTotalPaise < 0 ||
      BigInt(precedingLineTotalPaise) + BigInt(lineTotalPaise) > BigInt(documentLineTotalPaise)) {
    throw new Error('Invalid document line liability allocation.');
  }
  const share = (amount: bigint) => amount * BigInt(documentTotalPaise) / BigInt(documentLineTotalPaise);
  return Number(share(BigInt(precedingLineTotalPaise) + BigInt(lineTotalPaise)) - share(BigInt(precedingLineTotalPaise)));
}
