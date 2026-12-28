export function manualReturnProfit(
  originalManualProfitPaise: number,
  fullyReturned: boolean,
  earlierAdjustments: Array<{signedAdjustmentPaise?: number | null}>,
): number | null {
  if (!fullyReturned || earlierAdjustments.some(row => row.signedAdjustmentPaise == null)) return null;
  return -(originalManualProfitPaise + earlierAdjustments.reduce((sum, row) => sum + row.signedAdjustmentPaise!, 0));
}
