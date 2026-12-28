import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const {z} = require('zod');
const {transformSync} = require('next/dist/build/swc');
class AppError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function load(file, mocks = {}) {
  const exports = {};
  const code = transformSync(readFileSync(new URL('../' + file, import.meta.url), 'utf8'), {
    filename: file, jsc: {parser: {syntax: 'typescript'}, target: 'es2022'}, module: {type: 'commonjs'},
  }).code;
  vm.runInNewContext(code, {exports, Buffer, Response, Request, URL, Error, performance, console: {error() {}},
    require(specifier) {
      if (specifier in mocks) return mocks[specifier];
      if (specifier === 'server-only') return {};
      if (specifier === './request-timing') return {withRequestTimings: action => action(), timeOperation: (name, action) => action(), serverTiming: () => 'total;dur=0'};
      if (specifier === './db' || specifier === '@/server/db') return {AppError};
      if (specifier === 'zod' || specifier.startsWith('node:')) return require(specifier);
      throw new Error('Unexpected dependency in isolated test: ' + specifier);
    }}, {filename: file});
  return exports;
}
const {readRequestText} = load('server/request-body.ts');
const auth = load('server/auth.ts', {
  'next/headers': {}, './better-auth': {}, './security': {}, './origins': {},
  'better-auth/crypto': {}, './request-body': {readRequestText},
});

for (const storedFlag of [undefined, true, 'true']) {
  test(`account profile reports actual correction permission (${String(storedFlag)}) independently of profit`, async () => {
    const userReads = [];
    const db = {collection(name) {return {aggregate(pipeline) {
      assert.equal(name, 'authSessions');
      assert.equal(pipeline[0].$match._id, 'PROFILE-SESSION');
      assert.equal(pipeline[0].$match.userId, 'PROFILE-USER');
      assert.ok(pipeline[0].$match.expiresAt.$gt);
      assert.equal(pipeline[1].$lookup.pipeline[0].$match.disabled, false);
      assert.equal(pipeline[3].$lookup.pipeline[0].$match.disabled, false);
      return {next: async () => ({user: {tenantId: 'PROFILE-TENANT'}, tenant: {_id: 'PROFILE-TENANT'}})};
    }, async findOne(query) {
      if (name === 'authUsers') {userReads.push(query); return {tenantId: 'PROFILE-TENANT', name: 'User', email: 'user@example.invalid', invoiceCorrectionsAllowed: storedFlag};}
      if (name === 'authSessions') return {};
      if (name === 'tenants') return {companyName: 'Profile test'};
      return null;
    }}}};
    const profileAuth = load('server/auth.ts', {
      'next/headers': {headers: async () => new Headers({cookie: 'synthetic-test-cookie'})},
      './better-auth': {authObjectId: value => value, getAuth: async () => ({api: {getSession: async () => ({user: {id: 'PROFILE-USER'}, session: {id: 'PROFILE-SESSION'}})}})},
      './db': {AppError, database: async () => db}, './security': {}, './origins': {},
      'better-auth/crypto': {}, './request-body': {readRequestText},
    });
    const result = await profileAuth.profile();
    assert.equal(result.permissions.invoiceCorrectionsAllowed, storedFlag === true);
    assert.equal(result.profitUnlocked, false);
    assert.equal(result.accessModel, 'SharedCompanyOperations');
    assert.equal(userReads.at(-1).tenantId, 'PROFILE-TENANT');
    assert.equal(result.user.role, undefined);
  });
}
test('API errors hide unexpected messages and include a request reference', async () => {
  const response = await auth.endpoint(async () => {throw new Error('mongodb://private-host/customer-secret');});
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.requestId, response.headers.get('X-Request-ID'));
  assert.equal(JSON.stringify(body).includes('private-host'), false);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
});
test('typed public errors preserve status, arbitrary status objects stay private', async () => {
  const allowed = await auth.endpoint(async () => {throw new AppError(409, 'Invoice changed.');});
  assert.equal(allowed.status, 409);
  assert.equal((await allowed.json()).error, 'Invoice changed.');
  const unknown = await auth.endpoint(async () => {throw {status: 400, message: 'private-host'};});
  assert.equal(unknown.status, 503);
  assert.equal(JSON.stringify(await unknown.json()).includes('private-host'), false);
});
test('JSON parsing preserves validation errors and rejects invalid JSON', async () => {
  assert.equal((await auth.endpoint(async () => z.number().parse('bad'))).status, 400);
  await assert.rejects(auth.jsonBody(new Request('http://test', {method: 'POST', body: '{'})), {status: 400});
  assert.equal((await auth.jsonBody(new Request('http://test', {method: 'POST', body: '{"amount":42}'}))).amount, 42);
});
test('body reader limits UTF-8 bytes without requiring Content-Length', async () => {
  await assert.rejects(readRequestText(new Request('http://test', {method: 'POST', body: '€€'}), 5), {status: 413});
  assert.equal(await readRequestText(new Request('http://test', {method: 'POST', body: '€€'}), 6), '€€');
});
test('declared oversized request is rejected before reading', async () => {
  await assert.rejects(readRequestText(new Request('http://test', {
    method: 'POST', headers: {'content-length': '9999'}, body: 'x',
  }), 10), {status: 413});
});
test('stream overflow cancels further input', async () => {
  let cancelled = false;
  const stream = new ReadableStream({pull(controller) {controller.enqueue(new Uint8Array(20));}, cancel() {cancelled = true;}});
  await assert.rejects(readRequestText(new Request('http://test', {method: 'POST', body: stream, duplex: 'half'}), 10), {status: 413});
  assert.equal(cancelled, true);
});

function deadlineFixture(overrides = {}, auditFails = false) {
  let invoice = {_id: 'INV', tenantId: 'TEST', version: 2, status: 'Issued', duePaise: 5000, dueDate: '2026-12-01', ...overrides};
  const audits = [];
  const session = {testSession: true};
  const cache = new Map();
  const db = {};
  const route = load('app/api/sales/invoices/[id]/due-date/route.ts', {
    '@/server/auth': {...auth, checkOrigin() {}, requireIdentity: async () => ({tenantId: 'TEST', userId: 'USER'})},
    '@/server/db': {AppError, database: async () => db},
    '@/server/master-schema': load('server/master-schema.ts'),
    '@/server/purchase-service': {
      col() {return {
        async findOne(filter, options) {assert.equal(filter.tenantId, 'TEST'); assert.equal(options.session, session); return {...invoice};},
        async updateOne(filter, update, options) {
          assert.equal(options.session, session);
          const sameVersion = invoice.version === undefined ? filter.version.$exists === false : filter.version === invoice.version;
          if (!sameVersion) return {matchedCount: 0};
          invoice = {...invoice, ...update.$set};
          return {matchedCount: 1};
        },
      };},
      async executeIdempotentTransaction(database, identity, key, kind, id, payload, action) {
        if (cache.has(key)) return cache.get(key);
        const before = {...invoice};
        try {const value = await action(session); cache.set(key, value); return value;}
        catch (error) {invoice = before; throw error;}
      },
    },
    '@/server/audit': {async recordAudit(database, record, activeSession) {
      assert.equal(activeSession, session);
      if (auditFails) throw new Error('audit write failed');
      audits.push(record);
    }},
  });
  return {get invoice() {return invoice;}, audits, async update(input = {}) {
    return route.PATCH(new Request('http://test', {method: 'PATCH', body: JSON.stringify({
      promisedPaymentDate: '2026-12-20', expectedVersion: 2, ...input,
    })}), {params: Promise.resolve({id: 'INV'})});
  }};
}
test('deadline writes invoice and audit in the same transaction and preserves original due date', async () => {
  const fixture = deadlineFixture();
  assert.equal((await fixture.update()).status, 200);
  assert.equal(fixture.invoice.dueDate, '2026-12-01');
  assert.equal(fixture.invoice.promisedPaymentDate, '2026-12-20');
  assert.equal(fixture.invoice.version, 3);
  assert.equal(fixture.audits.length, 1);
});
test('deadline duplicate retry does not create a second audit or version', async () => {
  const fixture = deadlineFixture();
  await fixture.update(); await fixture.update();
  assert.equal(fixture.invoice.version, 3);
  assert.equal(fixture.audits.length, 1);
});
test('deadline rejects stale version, invalid date and missing version', async () => {
  const fixture = deadlineFixture();
  assert.equal((await fixture.update({expectedVersion: 1})).status, 409);
  assert.equal((await fixture.update({promisedPaymentDate: '2026-02-30'})).status, 400);
  assert.equal((await fixture.update({expectedVersion: undefined})).status, 400);
  assert.equal(fixture.audits.length, 0);
});
test('deadline rejects paid and draft invoices', async () => {
  assert.equal((await deadlineFixture({duePaise: 0}).update()).status, 400);
  assert.equal((await deadlineFixture({status: 'Draft'}).update()).status, 400);
});
test('legacy invoice without version accepts version zero', async () => {
  const fixture = deadlineFixture({version: undefined});
  assert.equal((await fixture.update({expectedVersion: 0})).status, 200);
  assert.equal(fixture.invoice.version, 1);
});
test('legacy null version is corrected atomically from version zero', async () => {
  const fixture = deadlineFixture({version: null});
  assert.equal((await fixture.update({expectedVersion: 0})).status, 200);
  assert.equal(fixture.invoice.version, 1);
});
test('failed audit rolls back the mocked transaction', async () => {
  const fixture = deadlineFixture({}, true);
  assert.equal((await fixture.update()).status, 503);
  assert.equal(fixture.invoice.version, 2);
  assert.equal(fixture.invoice.promisedPaymentDate, undefined);
});

function reportFixture(count, invoice = {}, events = []) {
  const settlement = load('lib/invoice-settlement.ts', {'./invoice-liability': load('lib/invoice-liability.ts')});
  const bounds = [];
  const route = load('app/api/company/reports/route.ts', {
    '@/server/auth': {...auth, requireIdentity: async () => ({tenantId: 'TEST'})},
    '@/server/db': {AppError, database: async () => ({})},
    '@/server/purchase-service': {col(db, collection) {return {find(query) {
      assert.equal(query.tenantId, 'TEST');
      let limit;
      return {sort() {return this;}, limit(value) {limit = value; bounds.push(value); return this;},
        async toArray() {
          return collection === 'invoices' ? Array.from({length: Math.min(count, limit)}, (_, n) => ({
            _id: String(n), invoiceDate: '2026-12-16', customerId: 'CUS', totalPaise: 11800, ...invoice,
          })) : [];
        }};
    }};}},
    '@/server/purchase-schema': {todayInKolkata: () => '2026-12-16'},
    '@/server/master-schema': load('server/master-schema.ts'),
    '@/server/account-initialization': {},
    '@/server/invoice-dated-events': {getDatedInvoiceEvents: async () => events},
    '@/lib/invoice-settlement': settlement,
    '@/lib/report-filters': {invoiceReportFilter: ({tenantId}) => ({tenantId, status: 'Issued'})},
  });
  return {bounds, run: () => route.GET(new Request('http://test/api/company/reports?report=Sales'))};
}
test('report boundary returns complete allowed rows', async () => {
  const fixture = reportFixture(10000);
  const response = await fixture.run();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).rows.length, 10000);
  assert.equal(fixture.bounds[0], 10001);
});
test('fully returned sales preserve original dated billing and post the return separately', async () => {
  const fixture = reportFixture(1, {lines: [{quantity: 1, returnedQuantity: 1}]},
    [{_id: 'RET', kind: 'Return', invoiceId: '0', date: '2026-12-17', totalPaise: -11800}]);
  const response = await fixture.run();
  assert.equal(response.status, 200);
  const {rows} = await response.json();
  assert.equal(rows[0][9], 'Fully returned');
  assert.equal(rows[0][6], 118);
  assert.equal(rows[1][9], 'Return');
  assert.equal(rows[1][1], '2026-12-17');
  assert.equal(rows[1][6], -118);
});
test('oversized report returns a clear error and no partial rows', async () => {
  const response = await reportFixture(10001).run();
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.match(body.error, /10,000/);
  assert.equal(body.rows, undefined);
});
test('demo summary separates shop spending, supplier settlements, withdrawals and collections', () => {
  const {demoPaymentTotals} = load('lib/demo-payment-totals.ts');
  const payments = [
    {direction: 'Out', account: 'Cash', amount: 450, purpose: 'Operating expense'},
    {direction: 'Out', account: 'Bank account', amount: 40000, purpose: 'Supplier payment'},
    {direction: 'Out', account: 'Cash', amount: 2000, purpose: 'Owner withdrawal'},
    {direction: 'In', account: 'Bank account', amount: 7080, purpose: 'Customer payment'},
    {direction: 'In', account: 'Cash', amount: 1000, purpose: 'Owner contribution'},
  ];
  assert.equal(demoPaymentTotals(payments, ['Operating expense', 'Shop expense'], 'Out').totalPaise, 45000);
  assert.equal(demoPaymentTotals(payments, ['Supplier payment'], 'Out').bankPaise, 4000000);
  assert.equal(demoPaymentTotals(payments, ['Customer payment'], 'In').totalPaise, 708000);
});
