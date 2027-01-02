import {timeOperation} from './request-timing';
import 'server-only';
import {MongoClient} from 'mongodb';
import dns from 'node:dns';

// Public DNS override is strictly opt-in via environment configuration
// (e.g. ENABLE_PUBLIC_DNS_OVERRIDE=true or MONGODB_DNS_SERVERS=8.8.8.8,1.1.1.1)
if (process.env.ENABLE_PUBLIC_DNS_OVERRIDE === 'true' || process.env.MONGODB_DNS_SERVERS) {
  try {
    const servers = process.env.MONGODB_DNS_SERVERS
      ? process.env.MONGODB_DNS_SERVERS.split(',').map(s => s.trim()).filter(Boolean)
      : ['8.8.8.8', '1.1.1.1'];
    if (servers.length > 0) {
      dns.setServers(servers);
    }
  } catch (err: any) {
    console.warn('[db] Failed to configure optional public DNS servers:', err?.message || err);
  }
}

export class AppError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const globalDb = globalThis as typeof globalThis & {
  itechMongo?: Promise<MongoClient>;
  itechIndexes?: Promise<void>;
  indexIntegrityVerified?: boolean;
  indexIntegrityErrors?: string[];
  itechIndexCatalog?: Map<string, Promise<any[]>>;
  itechRuntimeIndexCheck?: Promise<void>;
};

const REQUIRED_INDEX_MANIFEST_VERSION = 10;

function isDnsDiscoveryError(err: any): boolean {
  if (!err) return false;
  const code = err.code || err.cause?.code;
  const syscall = err.syscall || err.cause?.syscall;
  const msg = `${err.message || ''} ${err.cause?.message || ''}`;
  return (
    code === 'ETIMEOUT' ||
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN' ||
    syscall === 'querySrv' ||
    syscall === 'queryTxt' ||
    msg.includes('querySrv') ||
    msg.includes('queryTxt')
  );
}

async function connectClient(primaryUri: string): Promise<MongoClient> {
  const fallbackUri = process.env.MONGODB_FALLBACK_URI;
  let primaryClient: MongoClient | undefined;

  try {
    primaryClient = new MongoClient(primaryUri, {
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 5000,
    });
    return await primaryClient.connect();
  } catch (err: any) {
    if (primaryClient) {
      await primaryClient.close().catch(() => {});
    }

    if (fallbackUri && isDnsDiscoveryError(err)) {
      console.warn(
        `[db] Primary DNS discovery timed out or failed (${err.code || err.syscall || 'discovery_error'}). Attempting optional MONGODB_FALLBACK_URI...`
      );
      let fallbackClient: MongoClient | undefined;
      try {
        fallbackClient = new MongoClient(fallbackUri, {
          maxPoolSize: 10,
          serverSelectionTimeoutMS: 5000,
        });
        return await fallbackClient.connect();
      } catch (fallbackErr: any) {
        if (fallbackClient) {
          await fallbackClient.close().catch(() => {});
        }
        console.error(
          `[db] Fallback connection failed (${fallbackErr.code || fallbackErr.message}).`
        );
        throw fallbackErr;
      }
    }

    throw err;
  }
}

export async function mongo() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new AppError(503, 'MongoDB is not configured. The demo is still available.');
  if (!globalDb.itechMongo) {
    globalDb.itechMongo = connectClient(uri).catch(e => {
      globalDb.itechMongo = undefined;
      throw e;
    });
  }
  return globalDb.itechMongo;
}

export async function database() {
  return timeOperation('db_connect', async () => (await mongo()).db(process.env.MONGODB_DB || 'itech_dev'));
}

export function assertWriteIntegrity() {
  if (globalDb.indexIntegrityErrors && globalDb.indexIntegrityErrors.length > 0) {
    throw new AppError(
      500,
      'Database write operation suspended due to index integrity requirements. Please contact the administrator.'
    );
  }
}

function canonicalStringify(val: any): string {
  if (val === undefined || val === null) return '';
  if (typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return '[' + val.map(canonicalStringify).join(',') + ']';
  const keys = Object.keys(val).sort();
  return '{' + keys.map(k => `${JSON.stringify(k)}:${canonicalStringify(val[k])}`).join(',') + '}';
}

async function safeCreateIndex(
  col: any,
  keys: Record<string, 1 | -1 | string>,
  options?: any
) {
  const collectionName = String(col.collectionName);
  let catalog = globalDb.itechIndexCatalog?.get(collectionName);
  if (!catalog) {
    const loadedCatalog: Promise<any[]> = col.listIndexes().toArray().catch(() => []);
    globalDb.itechIndexCatalog?.set(collectionName, loadedCatalog);
    catalog = loadedCatalog;
  }
  const existing = await catalog;
  const keyJson = canonicalStringify(keys);
  const matched = existing.find((idx: any) => canonicalStringify(idx.key) === keyJson);

  if (matched) {
    // 1. Verify uniqueness
    const reqUnique = Boolean(options?.unique);
    const actUnique = Boolean(matched.unique);
    if (reqUnique !== actUnique) {
      const msg = `Incompatible index on ${col.collectionName}: key ${keyJson} requires unique=${reqUnique}, but existing index '${matched.name}' has unique=${actUnique}. Conflict report: Uniqueness constraint mismatch. Migration proposal: Review collection for duplicate records and execute an administrative index migration to reconcile '${matched.name}'. Automatic index drop is prohibited.`;
      console.error(`[db:index-integrity-error] ${msg}`);
      globalDb.indexIntegrityErrors = [...(globalDb.indexIntegrityErrors || []), msg];
      throw new AppError(500, 'Database index integrity check failed. Write access is suspended pending administrative migration.');
    }

    // 2. Verify partialFilterExpression (must not accept unexpected partial where full is required, and vice versa)
    const hasReqPartial = Boolean(options?.partialFilterExpression);
    const hasActPartial = Boolean(matched.partialFilterExpression);
    if (hasReqPartial !== hasActPartial) {
      const msg = `Incompatible index on ${col.collectionName}: key ${keyJson} requires ${hasReqPartial ? 'partialFilterExpression' : 'full index'}, but existing index '${matched.name}' has ${hasActPartial ? 'partialFilterExpression' : 'full index'}. Conflict report: Filter scope mismatch. Migration proposal: An administrator must verify query predicates and migrate index '${matched.name}'. Automatic drop is prohibited.`;
      console.error(`[db:index-integrity-error] ${msg}`);
      globalDb.indexIntegrityErrors = [...(globalDb.indexIntegrityErrors || []), msg];
      throw new AppError(500, 'Database index integrity check failed. Write access is suspended pending administrative migration.');
    }
    if (hasReqPartial && hasActPartial) {
      const reqPartial = canonicalStringify(options.partialFilterExpression);
      const actPartial = canonicalStringify(matched.partialFilterExpression);
      if (reqPartial !== actPartial) {
        const msg = `Incompatible index on ${col.collectionName}: key ${keyJson} requires partialFilterExpression=${reqPartial}, but existing index '${matched.name}' has ${actPartial}. Conflict report: Filter expression mismatch. Migration proposal: Verify predicate coverage and migrate index '${matched.name}'.`;
        console.error(`[db:index-integrity-error] ${msg}`);
        globalDb.indexIntegrityErrors = [...(globalDb.indexIntegrityErrors || []), msg];
        throw new AppError(500, 'Database index integrity check failed. Write access is suspended pending administrative migration.');
      }
    }

    // 3. Verify expireAfterSeconds (TTL)
    const reqTTL = options?.expireAfterSeconds !== undefined ? options.expireAfterSeconds : undefined;
    const actTTL = matched.expireAfterSeconds !== undefined ? matched.expireAfterSeconds : undefined;
    if (reqTTL !== actTTL) {
      const msg = `Incompatible index on ${col.collectionName}: key ${keyJson} requires expireAfterSeconds=${reqTTL}, but existing index '${matched.name}' has expireAfterSeconds=${actTTL}. Conflict report: TTL mismatch. Migration proposal: Adjust TTL settings on '${matched.name}'.`;
      console.error(`[db:index-integrity-error] ${msg}`);
      globalDb.indexIntegrityErrors = [...(globalDb.indexIntegrityErrors || []), msg];
      throw new AppError(500, 'Database index integrity check failed. Write access is suspended pending administrative migration.');
    }

    // 4. Verify collation if specified
    if (options?.collation || matched.collation) {
      const reqCollation = options?.collation ? canonicalStringify(options.collation) : '';
      const actCollation = matched.collation ? canonicalStringify(matched.collation) : '';
      if (reqCollation !== actCollation) {
        const msg = `Incompatible index on ${col.collectionName}: key ${keyJson} requires collation=${reqCollation || 'none'}, but existing index '${matched.name}' has collation=${actCollation || 'none'}.`;
        console.error(`[db:index-integrity-error] ${msg}`);
        globalDb.indexIntegrityErrors = [...(globalDb.indexIntegrityErrors || []), msg];
        throw new AppError(500, 'Database index integrity check failed. Write access is suspended pending administrative migration.');
      }
    }

    return matched.name;
  }

  // If index does not exist, create it
  try {
    return await col.createIndex(keys, options);
  } catch (err: any) {
    const msg = `Failed to create required index on ${col.collectionName} ${keyJson}: ${err?.message || err}`;
    console.error(`[db:index-create-error] ${msg}`);
    globalDb.indexIntegrityErrors = [...(globalDb.indexIntegrityErrors || []), msg];
    throw new AppError(500, 'Database index creation failed. Write access is suspended.');
  }
}

export async function ensureIndexes() {
  if (!globalDb.itechIndexes || !globalDb.indexIntegrityVerified) {
    globalDb.indexIntegrityErrors = [];
    globalDb.itechIndexes = (async () => {
      const db = await database();
      // One catalog lookup per collection replaces one lookup per index while
      // preserving the same integrity checks and index-creation behaviour.
      globalDb.itechIndexCatalog = new Map();
      await Promise.all([
        safeCreateIndex(db.collection('authUsers'), {email: 1}, {unique: true}),
        safeCreateIndex(db.collection('authSessions'), {expiresAt: 1}, {expireAfterSeconds: 0}),
        safeCreateIndex(db.collection('rateLimits'), {expiresAt: 1}, {expireAfterSeconds: 0}),
        safeCreateIndex(db.collection('files'), {tenantId: 1, createdAt: -1}),
        safeCreateIndex(db.collection('files'), {tenantId: 1, _id: 1, storageConnectionId: 1, status: 1}),
        safeCreateIndex(db.collection('storageConnections'), {tenantId: 1, _id: 1}),
        safeCreateIndex(db.collection('storageConnections'), {tenantId: 1, status: 1}),
        safeCreateIndex(db.collection('pendingUploads'), {tenantId: 1, userId: 1, status: 1}),
        // Keep expired upload evidence until provider cleanup is confirmed.
        safeCreateIndex(db.collection('pendingUploads'), {tenantId: 1, expiresAt: 1}),
        safeCreateIndex(db.collection('pendingUploads'), {tenantId: 1, publicId: 1}, {unique: true}),
        safeCreateIndex(db.collection('authUsers'), {tenantId: 1}),
        safeCreateIndex(db.collection('authSessions'), {userId: 1}),
        safeCreateIndex(db.collection('authSessions'), {token: 1}, {unique: true}),
        safeCreateIndex(db.collection('authAccounts'), {providerId: 1, accountId: 1}, {unique: true}),
        safeCreateIndex(db.collection('authRateLimits'), {key: 1}, {unique: true}),

        // Phase 2: Master data indexes
        safeCreateIndex(db.collection('companySettings'), {tenantId: 1}, {unique: true}),
        safeCreateIndex(db.collection('customers'), {tenantId: 1, status: 1, createdAt: -1}),
        safeCreateIndex(db.collection('customers'), {tenantId: 1, name: 1}),
        safeCreateIndex(db.collection('customers'), {tenantId: 1, phone: 1}),
        safeCreateIndex(
          db.collection('customers'),
          {tenantId: 1, gstNormalized: 1},
          {unique: true, partialFilterExpression: {gstNormalized: {$type: 'string', $gt: ''}, status: 'Active'}}
        ),

        safeCreateIndex(db.collection('suppliers'), {tenantId: 1, status: 1, createdAt: -1}),
        safeCreateIndex(db.collection('suppliers'), {tenantId: 1, name: 1}),
        safeCreateIndex(
          db.collection('suppliers'),
          {tenantId: 1, gstNormalized: 1},
          {unique: true, partialFilterExpression: {gstNormalized: {$type: 'string', $gt: ''}, status: 'Active'}}
        ),

        safeCreateIndex(db.collection('products'), {tenantId: 1, status: 1, createdAt: -1}),
        safeCreateIndex(db.collection('products'), {tenantId: 1, name: 1}),
        safeCreateIndex(db.collection('products'), {tenantId: 1, category: 1}),
        safeCreateIndex(db.collection('products'), {tenantId: 1, preferredSupplierId: 1}),

        // Serial uniqueness per tenant
        safeCreateIndex(db.collection('serialUnits'), {tenantId: 1, serialNormalized: 1}, {unique: true}),
        safeCreateIndex(db.collection('serialUnits'), {tenantId: 1, productId: 1, status: 1}),
        // Phase 3.5 serial index
        safeCreateIndex(db.collection('serialUnits'), {tenantId: 1, productId: 1, lotId: 1, status: 1}),
        safeCreateIndex(db.collection('serialUnits'), {tenantId: 1, lotId: 1}),

        safeCreateIndex(db.collection('stockLots'), {tenantId: 1, productId: 1, quantityRemaining: 1}),
        safeCreateIndex(db.collection('stockLots'), {tenantId: 1, productId: 1, quantitySellable: 1}),
        safeCreateIndex(db.collection('stockLots'), {tenantId: 1, purchaseId: 1}),
        // Phase 3.5 stockLots indexes
        safeCreateIndex(db.collection('stockLots'), {tenantId: 1, productId: 1, receivedDate: -1}),
        safeCreateIndex(db.collection('stockLots'), {tenantId: 1, purchaseReceiptId: 1}),

        safeCreateIndex(db.collection('stockMovements'), {tenantId: 1, productId: 1, date: -1}),
        safeCreateIndex(db.collection('stockMovements'), {tenantId: 1, createdAt: -1}),
        safeCreateIndex(
          db.collection('stockMovements'),
          {tenantId: 1, idempotencyKey: 1},
          {unique: true, partialFilterExpression: {idempotencyKey: {$type: 'string', $gt: ''}}}
        ),
        // Phase 3.5 stockMovements index
        safeCreateIndex(db.collection('stockMovements'), {tenantId: 1, lotId: 1, date: -1}),

        safeCreateIndex(db.collection('accountMovements'), {tenantId: 1, account: 1, date: -1}),
        safeCreateIndex(db.collection('accountMovements'), {tenantId: 1, date: -1, account: 1}),

        safeCreateIndex(db.collection('openingSetups'), {tenantId: 1}, {unique: true}),
        safeCreateIndex(db.collection('openingReceivables'), {tenantId: 1, customerId: 1, status: 1}),
        safeCreateIndex(db.collection('openingPayables'), {tenantId: 1, supplierId: 1, status: 1}),

        safeCreateIndex(db.collection('serviceCatalog'), {tenantId: 1, name: 1}),
        safeCreateIndex(db.collection('serviceCatalog'), {tenantId: 1, status: 1, active: 1}),

        safeCreateIndex(
          db.collection('invoiceTemplates'),
          {tenantId: 1, nameNormalized: 1},
          {unique: true, partialFilterExpression: {status: 'Active'}}
        ),
        safeCreateIndex(
          db.collection('invoiceTemplates'),
          {tenantId: 1, isDefault: 1},
          {unique: true, partialFilterExpression: {isDefault: true, status: 'Active'}}
        ),
        safeCreateIndex(db.collection('templateRevisions'), {tenantId: 1, templateId: 1, revision: 1}, {unique: true}),

        safeCreateIndex(db.collection('auditHistory'), {tenantId: 1, timestamp: -1}),
        safeCreateIndex(db.collection('auditHistory'), {tenantId: 1, timestamp: -1, _id: -1}),
        safeCreateIndex(db.collection('auditHistory'), {tenantId: 1, entityType: 1, entityId: 1}),

        // Phase 3: Purchases, stock receipts, and supplier settlement
        safeCreateIndex(db.collection('purchases'), {tenantId: 1, purchaseNumber: 1}, {unique: true}),
        safeCreateIndex(
          db.collection('purchases'),
          {tenantId: 1, supplierId: 1, financialYear: 1, supplierInvoiceNumberNormalized: 1},
          {unique: true, partialFilterExpression: {billStatus: 'Posted', supplierInvoiceNumberNormalized: {$type: 'string', $gt: ''}}}
        ),
        safeCreateIndex(db.collection('purchases'), {tenantId: 1, documentStatus: 1, orderDate: -1}),
        safeCreateIndex(db.collection('purchases'), {tenantId: 1, billStatus: 1, duePaise: 1}),
        // Phase 3.5 purchases indexes
        safeCreateIndex(db.collection('purchases'), {tenantId: 1, supplierId: 1, orderDate: -1}),
        safeCreateIndex(db.collection('purchases'), {tenantId: 1, billStatus: 1, dueDate: 1}),
        safeCreateIndex(db.collection('purchases'), {tenantId: 1, billStatus: 1, promisedPaymentDate: 1}),
        safeCreateIndex(db.collection('invoices'), {tenantId: 1, status: 1, dueDate: 1}),
        safeCreateIndex(db.collection('invoices'), {tenantId: 1, status: 1, promisedPaymentDate: 1}),
        safeCreateIndex(db.collection('openingPayables'), {tenantId: 1, supplierId: 1, remainingAmountPaise: 1}),
        safeCreateIndex(db.collection('serviceJobs'), {tenantId: 1, status: 1, updatedAt: 1}),
        safeCreateIndex(db.collection('serviceJobs'), {tenantId: 1, jobNumber: 1}),
        safeCreateIndex(db.collection('serviceJobs'), {tenantId: 1, 'jobNumberHistory.from': 1}),
        safeCreateIndex(db.collection('enquiries'), {tenantId: 1, status: 1, followUpDate: 1}),
        safeCreateIndex(db.collection('attentionReads'), {tenantId: 1, userId: 1, key: 1}, {unique: true}),
        safeCreateIndex(db.collection('attentionReads'), {expiresAt: 1}, {expireAfterSeconds: 0}),
        safeCreateIndex(db.collection('purchases'), {tenantId: 1, supplierId: 1, billStatus: 1, orderDate: -1}),
        safeCreateIndex(db.collection('purchases'), {tenantId: 1, receiptStatus: 1, orderDate: -1}),
        safeCreateIndex(db.collection('purchases'), {tenantId: 1, paymentStatus: 1, orderDate: -1}),

        safeCreateIndex(db.collection('purchaseReceipts'), {tenantId: 1, receiptNumber: 1}, {unique: true}),
        safeCreateIndex(db.collection('purchaseReceipts'), {tenantId: 1, purchaseId: 1, receiptDate: -1}),

        safeCreateIndex(db.collection('supplierPayments'), {tenantId: 1, paymentNumber: 1}, {unique: true}),
        safeCreateIndex(db.collection('supplierPayments'), {tenantId: 1, supplierId: 1, date: -1}),

        safeCreateIndex(db.collection('supplierAllocations'), {tenantId: 1, targetType: 1, targetId: 1}),
        safeCreateIndex(db.collection('supplierAllocations'), {tenantId: 1, sourceId: 1}),
        // Phase 3.5 supplierAllocations indexes
        safeCreateIndex(db.collection('supplierAllocations'), {tenantId: 1, supplierId: 1, effectiveDate: -1}),
        safeCreateIndex(db.collection('supplierAllocations'), {tenantId: 1, isReversal: 1, reversesAllocationId: 1}),

        safeCreateIndex(db.collection('supplierAdvances'), {tenantId: 1, advanceNumber: 1}, {unique: true}),
        safeCreateIndex(db.collection('supplierAdvances'), {tenantId: 1, supplierId: 1, status: 1}),
        // Phase 3.5 supplierAdvances index
        safeCreateIndex(db.collection('supplierAdvances'), {tenantId: 1, supplierId: 1, status: 1, createdAt: -1}),

        safeCreateIndex(db.collection('supplierCreditNotes'), {tenantId: 1, creditNoteNumber: 1}, {unique: true}),
        safeCreateIndex(db.collection('supplierCreditNotes'), {tenantId: 1, supplierId: 1, date: -1}),
        // Phase 3.5 supplierCreditNotes index
        safeCreateIndex(db.collection('supplierCreditNotes'), {tenantId: 1, purchaseId: 1, date: -1}),

        safeCreateIndex(db.collection('supplierReturns'), {tenantId: 1, returnNumber: 1}, {unique: true}),
        safeCreateIndex(db.collection('supplierReturns'), {tenantId: 1, purchaseId: 1}),
        // Phase 3.5 supplierReturns index
        safeCreateIndex(db.collection('supplierReturns'), {tenantId: 1, supplierId: 1, createdAt: -1}),

        safeCreateIndex(db.collection('supplierRefunds'), {tenantId: 1, refundNumber: 1}, {unique: true}),
        safeCreateIndex(db.collection('supplierRefunds'), {tenantId: 1, supplierId: 1, date: -1}),

        safeCreateIndex(db.collection('tenantAccountBalances'), {tenantId: 1, account: 1}, {unique: true}),
        safeCreateIndex(db.collection('tenantCounters'), {tenantId: 1, sequenceType: 1, year: 1}, {unique: true}),
        safeCreateIndex(db.collection('invoiceNumberSeries'), {tenantId: 1, type: 1}, {unique: true}),
        safeCreateIndex(db.collection('invoiceNumberSeries'), {tenantId: 1, prefix: 1}, {unique: true}),
        safeCreateIndex(db.collection('invoiceNumberPrefixes'), {tenantId: 1, prefix: 1}, {unique: true}),
        safeCreateIndex(db.collection('invoices'), {tenantId: 1, archivedInvoiceNumber: 1}),
        safeCreateIndex(db.collection('invoices'), {tenantId: 1, invoiceNumber: 1, _id: 1}),
        safeCreateIndex(db.collection('invoices'), {tenantId: 1, 'numberReuse.number': 1}),
        safeCreateIndex(db.collection('idempotencyOperations'), {tenantId: 1, idempotencyKey: 1}, {unique: true}),

        // Phase 4: Quotations, invoices, customer receipts/advances/allocations, warranties, reservations
        safeCreateIndex(db.collection('quotations'), {tenantId: 1, quotationNumber: 1}, {unique: true}),
        safeCreateIndex(db.collection('quotations'), {tenantId: 1, sourceEnquiryId: 1, customerId: 1, createdAt: -1, _id: -1}),
        safeCreateIndex(db.collection('quotations'), {tenantId: 1, status: 1, createdAt: -1}),
        safeCreateIndex(db.collection('quotations'), {tenantId: 1, quotationDate: -1, createdAt: -1, _id: -1}),
        safeCreateIndex(db.collection('quotations'), {tenantId: 1, customerId: 1, status: 1, createdAt: -1}),

        safeCreateIndex(db.collection('invoices'), {tenantId: 1, invoiceNumber: 1}, {
          unique: true,
          partialFilterExpression: {status: 'Issued', invoiceNumber: {$type: 'string', $gt: ''}},
        }),
        safeCreateIndex(db.collection('invoices'), {tenantId: 1, status: 1, invoiceDate: -1}),
        safeCreateIndex(db.collection('invoices'), {tenantId: 1, invoiceDate: -1, createdAt: -1, _id: -1}),
        safeCreateIndex(db.collection('invoices'), {tenantId: 1, customerId: 1, status: 1, invoiceDate: -1}),
        safeCreateIndex(db.collection('invoices'), {tenantId: 1, duePaise: 1, status: 1}),
        safeCreateIndex(db.collection('invoices'), {tenantId: 1, paymentStatus: 1, invoiceDate: -1, _id: -1}),
        safeCreateIndex(db.collection('invoices'), {tenantId: 1, businessCategory: 1, invoiceDate: -1, _id: -1}),
        safeCreateIndex(db.collection('invoices'), {tenantId: 1, taxMode: 1, invoiceDate: -1, _id: -1}),

        // Daily closing reads are on every profit/daybook visit. These indexes
        // also protect chronological and one-record-per-day invariants.
        safeCreateIndex(db.collection('dailyClosings'), {tenantId: 1, date: 1}, {unique: true}),
        safeCreateIndex(db.collection('dailyClosings'), {tenantId: 1, date: -1}),
        safeCreateIndex(db.collection('dailyClosingDrafts'), {tenantId: 1, date: 1}, {unique: true}),
        safeCreateIndex(db.collection('manualProfitAdjustments'), {tenantId: 1, date: 1}),
        safeCreateIndex(db.collection('invoiceAdjustments'), {tenantId: 1, invoiceId: 1, createdAt: -1}),
        safeCreateIndex(db.collection('invoiceAdjustments'), {tenantId: 1, date: 1}),
        safeCreateIndex(db.collection('businessHolidays'), {tenantId: 1, date: 1}, {unique: true}),

        safeCreateIndex(db.collection('customerReceipts'), {tenantId: 1, receiptNumber: 1}, {unique: true}),
        safeCreateIndex(db.collection('customerReceipts'), {tenantId: 1, customerId: 1, date: -1}),
        safeCreateIndex(db.collection('customerReceipts'), {tenantId: 1, invoiceId: 1}),

        safeCreateIndex(db.collection('customerAllocations'), {tenantId: 1, targetType: 1, targetId: 1}),
        safeCreateIndex(db.collection('customerAllocations'), {tenantId: 1, sourceId: 1}),
        safeCreateIndex(db.collection('customerAllocations'), {tenantId: 1, customerId: 1, effectiveDate: -1}),

        safeCreateIndex(db.collection('customerAdvances'), {tenantId: 1, advanceNumber: 1}, {unique: true}),
        safeCreateIndex(db.collection('customerAdvances'), {tenantId: 1, customerId: 1, status: 1}),

        safeCreateIndex(db.collection('warranties'), {tenantId: 1, invoiceId: 1}),
        safeCreateIndex(
          db.collection('warranties'),
          {tenantId: 1, invoiceId: 1, invoiceLineId: 1, serial: 1},
          {unique: true, partialFilterExpression: {status: 'Active', serial: {$type: 'string', $gt: ''}}}
        ),
        safeCreateIndex(db.collection('warranties'), {tenantId: 1, customerId: 1, status: 1}),
        safeCreateIndex(db.collection('warranties'), {tenantId: 1, productId: 1, status: 1}),

        safeCreateIndex(db.collection('stockReservations'), {tenantId: 1, customerId: 1, status: 1}),
        safeCreateIndex(db.collection('stockReservations'), {tenantId: 1, productId: 1, status: 1}),
        safeCreateIndex(db.collection('stockReservations'), {tenantId: 1, expiresAt: 1, status: 1}),
        safeCreateIndex(db.collection('stockReservations'), {tenantId: 1, customerId: 1, productId: 1, status: 1, expiresAt: 1}),
        safeCreateIndex(db.collection('stockMovements'), {tenantId: 1, reservationId: 1}),
        safeCreateIndex(db.collection('serialUnits'), {tenantId: 1, reservationId: 1}),
        safeCreateIndex(db.collection('tenantSerialGates'), {tenantId: 1}, {unique: true}),
        safeCreateIndex(db.collection('serviceJobs'), {tenantId: 1, status: 1}),

        // Storage & uploads indexes
        safeCreateIndex(db.collection('storageConnections'), {tenantId: 1, status: 1}),
        safeCreateIndex(db.collection('pendingUploads'), {tenantId: 1, status: 1, expiresAt: 1}),
        safeCreateIndex(db.collection('pendingUploads'), {tenantId: 1, userId: 1, createdAt: -1}),
        safeCreateIndex(db.collection('files'), {tenantId: 1, _id: 1, storageConnectionId: 1, status: 1}),
      ]);
      await db.collection<any>('schemaMetadata').updateOne(
        {_id: 'required-indexes'},
        {$set: {version: REQUIRED_INDEX_MANIFEST_VERSION, verifiedAt: new Date()}},
        {upsert: true}
      );
      globalDb.indexIntegrityVerified = true;
      globalDb.itechIndexCatalog = undefined;
    })().catch(e => {
      globalDb.itechIndexes = undefined;
      globalDb.indexIntegrityVerified = false;
      globalDb.itechIndexCatalog = undefined;
      throw e;
    });
  }
  return globalDb.itechIndexes;
}

/**
 * Request-time index gate. Index creation and full catalogue verification are
 * migrations, not work that every serverless cold start should repeat. A
 * versioned marker makes normal starts one indexed lookup; a missing/stale
 * marker performs the full fail-closed verification once and records success.
 */
export async function ensureRuntimeIndexes() {
  if (globalDb.indexIntegrityVerified) return;
  if (!globalDb.itechRuntimeIndexCheck) {
    globalDb.itechRuntimeIndexCheck = (async () => {
      const db = await database();
      const marker = await db.collection<any>('schemaMetadata').findOne({_id: 'required-indexes'});
      if (marker?.version === REQUIRED_INDEX_MANIFEST_VERSION) {
        globalDb.indexIntegrityVerified = true;
        return;
      }
      await ensureIndexes();
    })().catch(error => {
      globalDb.itechRuntimeIndexCheck = undefined;
      throw error;
    });
  }
  await globalDb.itechRuntimeIndexCheck;
}
