import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const {businessDate} = createRequire(import.meta.url)('../.test-build/business-date.js');

test('Kolkata business date changes at 18:30 UTC', () => {
  assert.equal(businessDate(new Date('2026-12-05T18:29:59Z')), '2026-12-05');
  assert.equal(businessDate(new Date('2026-12-05T18:30:00Z')), '2026-12-06');
});

test('business date handles year and leap-day boundaries', () => {
  assert.equal(businessDate(new Date('2026-12-31T18:30:00Z')), '2027-01-01');
  assert.equal(businessDate(new Date('2028-02-28T18:30:00Z')), '2028-02-29');
});
