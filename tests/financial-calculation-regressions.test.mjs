import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const {calculateSaleLinePaise} = require('../.test-build/sale-line-calculation.js');
const {calculateGst, allocateDiscountPaise} = require('../.test-build/gst.js');
const {documentRoundOffPaise, documentLineLiabilityPaise, newDocumentRoundingPolicy} = require('../.test-build/document-rounding.js');
const {totals} = require('../.test-build/domain.js');
const {allocateWarrantyReturn, effectiveWarrantyStatus} = require('../.test-build/warranty-coverage.js');

test('invoice preview uses server paise rounding at stacked discount boundaries', () => {
  const line = {qty: 1, rate: 4.27, tax: 18, discount: 50, invoiceDiscountBps: 1000};
  const preview = calculateGst(line, true);
  assert.equal(preview.total, 1.92);
  assert.equal(preview.base, 1.63);
  for (let ratePaise = 1; ratePaise <= 499; ratePaise++) {
    for (const discount of [1, 5, 10, 33, 50]) {
      for (const tax of [0, 5, 18, 28]) {
        for (const inclusive of [false, true]) {
          const expected = calculateSaleLinePaise({
            quantity: 1, unitRatePaise: ratePaise, taxBasisPoints: tax * 100,
            discountType: 'Percentage', discountValue: discount * 100,
            invoiceDiscountBps: 1000, inclusive,
          });
          const actual = calculateGst({qty: 1, rate: ratePaise / 100, tax, discount, invoiceDiscountBps: 1000}, inclusive);
          assert.equal(Math.round(actual.total * 100), expected.totalPaise);
          assert.equal(Math.round(actual.base * 100), expected.taxableBasePaise);
          assert.equal(Math.round((actual.cgst + actual.sgst) * 100), expected.taxPaise);
        }
      }
    }
  }
});

test('fixed invoice discount is recorded in entry-price and before-GST values', () => {
  for (const inclusive of [false, true]) {
    const result = calculateSaleLinePaise({
      quantity: 1, unitRatePaise: inclusive ? 118000 : 100000,
      taxBasisPoints: 1800, discountType: 'Percentage', discountValue: 0,
      invoiceLineDiscountPaise: 20000, inclusive,
    });
    assert.equal(result.taxableBasePaise, 80000);
    assert.equal(result.totalPaise, 94400);
    assert.equal(result.invoiceDiscountBasePaise, 20000);
    assert.equal(result.discountPaise, inclusive ? 23600 : 20000);
    assert.equal(result.itemDiscountPaise + result.invoiceDiscountPaise, result.discountPaise);
  }
});

test('fixed discounts allocate exactly across mixed tax lines and reject excess', () => {
  assert.deepEqual(allocateDiscountPaise([1, 1, 1], 2), [0, 1, 1]);
  assert.deepEqual(allocateDiscountPaise([0, 10, 30], 40), [0, 10, 30]);
  assert.throws(() => allocateDiscountPaise([10, 30], 41));
  assert.throws(() => calculateSaleLinePaise({
    quantity: 1, unitRatePaise: 100, inclusive: false,
    taxBasisPoints: 1800, discountType: 'Amount', discountValue: 0,
    invoiceLineDiscountPaise: 101,
  }));
});

test('service and product lines round only the bill total after discount and GST', () => {
  const bill = {inclusive: false, taxMode: 'Inter-state', lines: [
    {lineType: 'Service', qty: 1, rate: 100, tax: 18, discount: 0, invoiceLineDiscountPaise: 25},
    {lineType: 'ConsumedPart', qty: 1, rate: 28.51, tax: 0, discount: 0},
  ]};
  const before = totals(bill);
  const linePaise = Math.round(before.total * 100);
  assert.equal(linePaise, 14622);
  const roundOffPaise = documentRoundOffPaise(linePaise, 0, newDocumentRoundingPolicy());
  assert.equal(roundOffPaise, -22);
  const after = totals({...bill, roundOff: roundOffPaise / 100});
  assert.equal(Math.round(after.total * 100), 14600);
  assert.deepEqual({...after, total: before.total}, before);
  assert.equal(Math.round(after.igst * 100), 1796);
});

test('nearest rupee rounds exact half up and keeps a stored manual adjustment', () => {
  const policy = newDocumentRoundingPolicy();
  assert.equal(documentRoundOffPaise(12049, 7, policy), -49);
  assert.equal(documentRoundOffPaise(12050, -5, policy), 50);
  assert.equal(documentRoundOffPaise(12100, 0, policy), 0);
  assert.equal(documentRoundOffPaise(12050, -5), -5);
  assert.equal(documentRoundOffPaise(12050, -5, newDocumentRoundingPolicy(undefined, -5)), -5);
});

test('returns allocate billed liability including rounding across mixed lines', () => {
  for (const [lineTotals, billedTotal] of [[[5001, 3050, 901], 9000], [[5001, 3050, 900], 9000], [[4960, 3070, 903], 8900]]) {
    const lineSubtotal = lineTotals.reduce((sum, value) => sum + value, 0);
    let preceding = 0;
    const credits = lineTotals.map(lineTotal => {
      const credit = documentLineLiabilityPaise(lineTotal, preceding, lineSubtotal, billedTotal);
      preceding += lineTotal;
      return credit;
    });
    assert.equal(credits.reduce((sum, value) => sum + value, 0), billedTotal);
  }
});

test('incomplete form inputs stay renderable without approving invalid amounts', () => {
  assert.equal(calculateGst({qty: 0, rate: 100, tax: 18, discount: 0}, true).total, 0);
  assert.equal(calculateGst({qty: 1, rate: NaN, tax: 18, discount: 0}, true).total, 0);
});

test('returns distribute coverage across multiple warranty records', () => {
  assert.deepEqual(allocateWarrantyReturn([1, 1], 2), [0, 0]);
  assert.deepEqual(allocateWarrantyReturn([1, 3], 2), [0, 2]);
  assert.deepEqual(allocateWarrantyReturn([0, 2], 1), [0, 1]);
  assert.deepEqual(allocateWarrantyReturn([1], 2), [0]);
});

test('effective warranty expiry respects the last covered day and returned status', () => {
  assert.equal(effectiveWarrantyStatus({status: 'Active', endDate: '2026-12-05'}, '2026-12-05'), 'Active');
  assert.equal(effectiveWarrantyStatus({status: 'Active', endDate: '2026-12-04'}, '2026-12-05'), 'Expired');
  assert.equal(effectiveWarrantyStatus({status: 'Returned', endDate: '2026-12-04'}, '2026-12-05'), 'Returned');
  assert.equal(effectiveWarrantyStatus({status: 'Claimed', endDate: '2026-12-04'}, '2026-12-05'), 'Claimed');
  assert.equal(effectiveWarrantyStatus({status: 'Active', end: '2026-12-04'}, '2026-12-05'), 'Expired');
  assert.equal(effectiveWarrantyStatus({status: 'Active', endDate: '', end: '2026-12-04'}, '2026-12-05'), 'Expired');
  assert.equal(effectiveWarrantyStatus({status: 'Active', endDate: null, end: '2026-12-06'}, '2026-12-05'), 'Active');
  assert.equal(effectiveWarrantyStatus({status: 'Active', endDate: ''}, '2026-12-05'), 'Active');
});
