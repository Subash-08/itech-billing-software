export type SaleDiscountType = 'Percentage' | 'Amount';

export type SaleLineCalculationInput = {
  quantity: number;
  unitRatePaise: number;
  inclusive: boolean;
  taxBasisPoints: number;
  discountType: SaleDiscountType;
  invoiceDiscountBps?: number;
  invoiceLineDiscountPaise?: number;
  discountValue: number;
};

export type SaleLineCalculation = {
  grossPaise: number;
  discountPaise: number;
  itemDiscountPaise: number;
  invoiceDiscountPaise: number;
  invoiceDiscountBasePaise: number;
  taxableBasePaise: number;
  taxPaise: number;
  totalPaise: number;
};

function assertInteger(name: string, value: number) {
  if (!Number.isSafeInteger(value)) throw new Error(`${name} must be a safe integer.`);
}

export function sumSalePaise(values: number[]): number {
  let total = 0n;
  for (const value of values) {
    assertInteger('Amount', value);
    total += BigInt(value);
  }
  const result = Number(total);
  assertInteger('Total', result);
  return result;
}

/** Max intermediate product we allow before BigInt becomes mandatory (2^52). */
const MAX_INTERMEDIATE = Number.MAX_SAFE_INTEGER; // 9_007_199_254_740_991

/** Round a BigInt division result toward nearest integer (half-up). */
function bigRound(numerator: bigint, denominator: bigint): number {
  const q = numerator / denominator;
  const rem = numerator % denominator;
  // half-up: if 2*rem >= denominator, round up
  const rounded = rem * 2n >= denominator ? q + 1n : q;
  const result = Number(rounded);
  if (!Number.isSafeInteger(result)) throw new Error('Rounded paise value overflows safe integer range.');
  return result;
}

export function calculateSaleLinePaise(input: SaleLineCalculationInput): SaleLineCalculation {
  assertInteger('quantity', input.quantity);
  assertInteger('unitRatePaise', input.unitRatePaise);
  assertInteger('taxBasisPoints', input.taxBasisPoints);
  assertInteger('discountValue', input.discountValue);
  if (input.quantity < 1 || input.unitRatePaise < 0) throw new Error('Quantity and rate are invalid.');
  if (input.taxBasisPoints < 0 || input.taxBasisPoints > 10000) throw new Error('GST rate is invalid.');
  if (input.discountValue < 0 || !['Percentage', 'Amount'].includes(input.discountType)) throw new Error('Discount is invalid.');

  const grossPaise = input.quantity * input.unitRatePaise;
  assertInteger('grossPaise', grossPaise);

  let discountPaise: number;
  if (input.discountType === 'Percentage') {
    if (input.discountValue > 10000) throw new Error('Percentage discount cannot exceed 100%.');
    // grossPaise * discountValue may overflow if both are very large; use BigInt path when needed.
    const intermediate = grossPaise * input.discountValue;
    if (Math.abs(intermediate) > MAX_INTERMEDIATE) {
      discountPaise = bigRound(BigInt(grossPaise) * BigInt(input.discountValue), 10000n);
    } else {
      discountPaise = Math.round(intermediate / 10000);
    }
  } else {
    discountPaise = input.discountValue;
  }

  if (discountPaise < 0 || discountPaise > grossPaise) throw new Error('Discount cannot exceed the line value.');

  const itemDiscountPaise = discountPaise;
  const extra = input.invoiceDiscountBps ?? 0;
  if (!Number.isInteger(extra) || extra < 0 || extra > 10000) throw new Error('Invalid invoice discount.');
  discountPaise += bigRound(BigInt(grossPaise - discountPaise) * BigInt(extra), 10000n);
  const discountedPaise = grossPaise - discountPaise;

  let taxableBasePaise: number;
  let taxPaise: number;

  if (input.inclusive && input.taxBasisPoints > 0) {
    // taxableBase = discountedPaise * 10000 / (10000 + taxBasisPoints)
    const num = BigInt(discountedPaise) * 10000n;
    const den = BigInt(10000 + input.taxBasisPoints);
    taxableBasePaise = bigRound(num, den);
    taxPaise = discountedPaise - taxableBasePaise;
  } else {
    taxableBasePaise = discountedPaise;
    if (input.taxBasisPoints > 0) {
      // taxPaise = taxableBase * taxBasisPoints / 10000
      const intermediate = taxableBasePaise * input.taxBasisPoints;
      if (Math.abs(intermediate) > MAX_INTERMEDIATE) {
        taxPaise = bigRound(BigInt(taxableBasePaise) * BigInt(input.taxBasisPoints), 10000n);
      } else {
        taxPaise = Math.round(intermediate / 10000);
      }
    } else {
      taxPaise = 0;
    }
  }

  const fixed = input.invoiceLineDiscountPaise ?? 0;
  assertInteger('Line share of invoice discount', fixed);
  if (fixed < 0 || fixed > taxableBasePaise) throw new Error('Invoice discount exceeds the taxable line amount.');
  if (fixed) {
    taxableBasePaise -= fixed;
    taxPaise = bigRound(BigInt(taxableBasePaise) * BigInt(input.taxBasisPoints), 10000n);
  }

  const totalPaise = input.inclusive && !fixed ? discountedPaise : sumSalePaise([taxableBasePaise, taxPaise]);
  const combinedDiscountPaise = grossPaise - (input.inclusive ? totalPaise : taxableBasePaise);
  return {
    grossPaise,
    discountPaise: combinedDiscountPaise,
    itemDiscountPaise,
    invoiceDiscountPaise: combinedDiscountPaise - itemDiscountPaise,
    invoiceDiscountBasePaise: fixed,
    taxableBasePaise,
    taxPaise,
    totalPaise,
  };
}

