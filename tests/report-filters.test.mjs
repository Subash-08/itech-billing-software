import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const {invoiceReportFilter} = createRequire(import.meta.url)('../.test-build/report-filters.js');

test('report filters retain tenant and issued status when restricting a customer and category', () => {
  assert.deepEqual(invoiceReportFilter({
    tenantId: 'TENANT-A', customerId: 'CUSTOMER-12', category: 'Used goods',
  }), {tenantId: 'TENANT-A', status: 'Issued', customerId: 'CUSTOMER-12', businessCategory: 'UsedGoods'});
});

test('all-party filters do not become literal customer identifiers', () => {
  assert.deepEqual(invoiceReportFilter({
    tenantId: 'TENANT-A', customerId: 'All customers', category: 'All categories', paymentStatus: 'All payments',
  }), {tenantId: 'TENANT-A', status: 'Issued'});
});

test('tax report requires a positive tax rate on the same taxable line, including legacy taxable lines', () => {
  assert.deepEqual(invoiceReportFilter({tenantId: 'A', category: 'Tax invoices'}).lines, {
    $elemMatch: {taxBasisPoints: {$gt: 0}, taxTreatment: {$nin: ['Exempt', 'NonGST']}},
  });
});

test('non-GST report requires a nonempty invoice containing only non-GST lines', () => {
  const filter = invoiceReportFilter({tenantId: 'A', category: 'Non-GST invoices'});
  assert.deepEqual(filter.lines, {$not: {$elemMatch: {taxTreatment: {$ne: 'NonGST'}}}});
  assert.deepEqual(filter['lines.0'], {$exists: true});
});

test('payment selection is expressed against the current due', () => {
  assert.deepEqual(invoiceReportFilter({tenantId: 'A', paymentStatus: 'Paid'}).isCancelled, {$ne: true});
  assert.equal(invoiceReportFilter({tenantId: 'A', paymentStatus: 'Paid'}).duePaise, 0);
  assert.deepEqual(invoiceReportFilter({tenantId: 'A', paymentStatus: 'Unpaid / partial'}).duePaise, {$gt: 0});
});
