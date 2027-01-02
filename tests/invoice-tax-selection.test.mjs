import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require = createRequire(import.meta.url);
const {applyInvoiceTaxType, inferInvoiceTaxType, composerInvoiceSeries, invoiceTemplateTaxFeedback, invoiceFinancialYearForPreview} = require('../.test-build/invoice-tax-selection.js');
const {formatIssuedInvoiceNumber} = require('../.test-build/invoice-numbering.js');
const {totals} = require('../.test-build/domain.js');
const item = (changes = {}) => ({tax: 18, taxTreatment: 'Taxable', rate: 1180, qty: 1, discount: 0, ...changes});

test('draft classification handles taxable, zero-rate, exempt, non-GST, mixed and empty lines', () => {
  assert.equal(inferInvoiceTaxType([]), 'GST');
  for (const lines of [[item()], [item({tax: 0})], [item({tax: 0, taxTreatment: 'Exempt'})], [item({taxTreatment: undefined})]]) assert.equal(inferInvoiceTaxType(lines), 'GST');
  assert.equal(inferInvoiceTaxType([item({taxTreatment: 'NonGST', tax: 0})]), 'NonGST');
  assert.equal(inferInvoiceTaxType([item(), item({taxTreatment: 'NonGST', tax: 0})]), 'Mixed');
});

test('Non-GST converts every item and new charge without changing financial inputs or stock selections', () => {
  const original = [item({productId: 'MOUSE', qty: 2, discount: 5, serials: ['SN1', 'SN2'], stockAllocations: [{lotId: 'L1', quantity: 2, serials: ['SN1', 'SN2']}]}), item({name: 'Shipping', rate: 50, tax: 5})];
  const before = structuredClone(original);
  const changed = applyInvoiceTaxType(original, 'NonGST');
  assert.deepEqual(original, before);
  assert.ok(changed.every(l => l.tax === 0 && l.taxTreatment === 'NonGST'));
  for (let i = 0; i < changed.length; i++) {
    const {tax, taxTreatment, ...other} = changed[i];
    const {tax: oldTax, taxTreatment: oldTreatment, ...expected} = before[i];
    assert.deepEqual(other, expected);
  }
  const later = applyInvoiceTaxType([...changed, item({name: 'Extra charge', rate: 100})], 'NonGST');
  assert.equal(later[2].taxTreatment, 'NonGST');
  assert.equal(later[2].rate, 100);
});

test('GST restores each known previous rate and Exempt treatment; unknown rates are never invented', () => {
  const original = [item({key: '18'}), item({key: '5', tax: 5}), item({key: 'exempt', tax: 0, taxTreatment: 'Exempt'})];
  const remembered = new Map(original.map(line => [line.key, line]));
  const nonGst = applyInvoiceTaxType(original, 'NonGST');
  assert.deepEqual(applyInvoiceTaxType(nonGst, 'GST', line => remembered.get(line.key)), original);
  const unknown = applyInvoiceTaxType([item({tax: 0, taxTreatment: 'NonGST'})], 'GST')[0];
  assert.equal(unknown.tax, 0);
  assert.equal(unknown.taxTreatment, 'Taxable');
});

test('Mixed does not overwrite existing item treatments, discounts or rates', () => {
  const lines = [item(), item({taxTreatment: 'Exempt', tax: 0}), item({taxTreatment: 'NonGST', tax: 0})];
  assert.deepEqual(applyInvoiceTaxType(lines, 'Mixed'), lines);
});

test('mixed totals tax only the taxable item, using existing calculations', () => {
  const lines = [item({rate: 1000, priceEntryMode: 'Exclusive'}), item({rate: 500, tax: 0, taxTreatment: 'NonGST'})];
  const result = totals({lines, inclusive: false});
  assert.equal(result.tax, 180);
  assert.equal(result.total, 1680);
  assert.equal(result.cgst, 90);
  assert.equal(result.sgst, 90);
});

test('switching tax type preserves entered inclusive and exclusive rates and makes the resulting totals explicit', () => {
  for (const [inclusive, expectedBefore, expectedAfter] of [[true, 1000, 1000], [false, 1180, 1000]]) {
    const lines = [item({rate: 1000})];
    assert.equal(totals({lines, inclusive}).total, expectedBefore);
    const nonGst = applyInvoiceTaxType(lines, 'NonGST');
    assert.equal(nonGst[0].rate, 1000);
    assert.equal(totals({lines: nonGst, inclusive}).total, expectedAfter);
    assert.equal(totals({lines: nonGst, inclusive}).tax, 0);
  }
});

test('number preview picks all three real series, including empty selection and per-item overrides', () => {
  const gst = [item()], nonGst = [item({taxTreatment: 'NonGST', tax: 0})], mixed = [...gst, ...nonGst];
  for (const [kind, lines, mode, prefix] of [
    ['Sale', gst, 'GST', 'INV'], ['Service', gst, 'GST', 'INV'],
    ['Sale', nonGst, 'NonGST', 'NG'], ['Service', nonGst, 'NonGST', 'SRV'],
    ['Sale', mixed, 'Mixed', 'INV'], ['Service', mixed, 'Mixed', 'INV'],
    ['Sale', [], 'GST', 'INV'], ['Service', [], 'GST', 'INV'],
    ['Sale', [], 'NonGST', 'NG'], ['Service', [], 'NonGST', 'SRV'],
    ['Sale', nonGst, 'Mixed', 'NG'], ['Service', gst, 'Mixed', 'INV'],
    ['Sale', [item({tax: 0})], 'GST', 'INV'], ['Service', [item({taxTreatment: 'Exempt', tax: 0})], 'GST', 'INV'],
  ]) assert.equal(composerInvoiceSeries(kind, lines, mode).prefix, prefix);
});

test('expected sequences are formatting previews only and do not change the supplied counter snapshot', () => {
  const snapshot = {Invoice: 260, ServiceInvoice: 2304, NonGstInvoice: 1};
  const before = structuredClone(snapshot);
  for (let i = 0; i < 20; i++) {
    for (const kind of ['Sale', 'Service']) for (const mode of ['GST', 'NonGST', 'Mixed']) {
      const series = composerInvoiceSeries(kind, [], mode);
      assert.ok(formatIssuedInvoiceNumber(series.prefix, '2026-2027', snapshot[series.type]));
    }
  }
  assert.deepEqual(snapshot, before);
});

test('Non-GST bill plus GST layout warns without changing tax or numbering; reverse mismatch is blocked', () => {
  const allowed = invoiceTemplateTaxFeedback(true, false);
  assert.equal(allowed.blocked, false);
  assert.match(allowed.message, /NG sequence/);
  assert.equal(invoiceTemplateTaxFeedback(false, true).blocked, true);
  assert.equal(invoiceTemplateTaxFeedback(true, true).message, '');
  assert.equal(invoiceTemplateTaxFeedback(false, false).message, '');
});

test('financial-year preview handles April rollover, leap days and invalid dates', () => {
  for (const [date, expected] of [['2027-03-31', '2026-2027'], ['2027-04-01', '2027-2028'], ['2027-01-01', '2026-2027'], ['2028-02-29', '2027-2028']]) assert.equal(invoiceFinancialYearForPreview(date), expected);
  for (const value of ['', 'bad', '2027-02-29', '2027-00-10', '2027-13-01', '2027-04-31']) assert.equal(invoiceFinancialYearForPreview(value), null);
});
