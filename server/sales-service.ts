import {serviceGstTemplateCompatible} from '../lib/invoice-tax-selection';
import {validateQuotationEnquiry} from './enquiry-quotations';
import {isNonGstTemplate} from '@/lib/extensions';
import {invoiceSeriesFor, isNonGstInvoice} from '@/lib/invoice-numbering';

import {invoicePaymentStatus} from '@/lib/invoice-liability';
import {canReuseCancelledNumber} from '@/lib/reused-invoice-number';
import {isLinkedQuotationReplacement} from '@/lib/invoice-cancellation-policy';
import {newDocumentRoundingPolicy, type DocumentRoundingPolicy} from '../lib/document-rounding';
import {getPublicInvoiceAdjustments} from './invoice-adjustment-data';
import 'server-only';
import {allocateDiscountPaise} from '@/lib/gst';
import {Db, ClientSession} from 'mongodb';
import {AsyncLocalStorage} from 'node:async_hooks';
import {AppError} from './db';
import {Identity} from './security';
import {recordAudit} from './audit';
import {uid} from '../lib/domain';
import {cumulativeCostSlice} from '../lib/pricing-helper';
import {
  todayInKolkata,
  deriveFinancialYear,
} from './purchase-schema';
import {
  calculateSaleLinePaise,
  calculateSaleDocumentTotals,
  splitSaleTax,
  SaleTaxMode,
} from './sales-calculations';
import {
  CreateInvoiceDraftInput,
  IssueInvoiceInput,
  CreateQuotationSchema,
  UpdateQuotationSchema,
  CancelQuotationSchema,
  ReopenQuotationSchema,
  ShareQuotationSchema,
  CreateInvoiceDraftSchema,
  IssueInvoiceSchema,
  UpdateInvoiceDraftSchema,
  CancelInvoiceDraftSchema,
  ConvertQuotationSchema,
  SalesListQuerySchema,
  ReservationListQuerySchema,
} from './sales-schema';
import {z} from 'zod';
import {normalizeSerial} from './master-schema';
import {canonicalSerialKey, resolveSerialUnit, transitionSerialUnit} from './serial-identity';
import {assertSalePostingDay, settleInvoiceOnIssue, addWarrantyMonths} from './sales-posting';
import {sameGstState} from '../lib/indian-states';
import {consumeStockReservation} from './stock-reservations';
import {
  nextTenantSequence,
  executeIdempotentTransaction,
  col,
} from './purchase-service';

const salesTransaction = new AsyncLocalStorage<ClientSession>();

const hasProfitAccess = (identity: Identity) => Boolean(identity.profitUntil && new Date(identity.profitUntil) > new Date());

function withoutPrivateProfitFields<T extends Record<string, any>>(document: T): T {
  const copy: any = {...document};
  delete copy.inventoryCostPaise;
  delete copy.calculatedProfitPaise;
  delete copy.manualProfitPaise;
  delete copy.profitCalculationStatus;
  const sanitizeLines = (lines: any[] = []) => lines.map(line => {
    const safe = {...line};
    delete safe.directCostPaise;
    delete safe.directCostConfirmed;
    delete safe.costOfGoodsPaise;
    delete safe.calculatedProfitPaise;
    if (safe.stockAllocations) safe.stockAllocations = safe.stockAllocations.map((allocation: any) => {
      const clean = {...allocation};
      delete clean.costOfGoodsPaise;
      return clean;
    });
    return safe;
  });
  if (copy.lines) copy.lines = sanitizeLines(copy.lines);
  if (copy.issuedSnapshot) copy.issuedSnapshot = {...copy.issuedSnapshot, lines: sanitizeLines(copy.issuedSnapshot.lines)};
  return copy;
}

function costSafeInputLines(lines: any[], identity: Identity, priorLines: SaleLineDocument[] = []) {
  const priorByKey = new Map(priorLines.map(line => [line.clientLineKey, line]));
  return lines.map(line => {
    if (hasProfitAccess(identity)) return line;
    const prior = priorByKey.get(line.clientLineKey);
    return {
      ...line,
      directCostPaise: prior?.directCostPaise ?? null,
      directCostConfirmed: prior?.directCostConfirmed === true,
    };
  });
}

export type InvoiceStatus = 'Draft' | 'Issued' | 'Cancelled';
export type QuotationStatus = 'Draft' | 'Sent' | 'Accepted' | 'Rejected' | 'Converted' | 'Expired';

export type SaleLineDocument = {
  invoiceLineDiscountPaise?: number;
  itemDiscountPaise?: number;
  invoiceDiscountPaise?: number;
  invoiceDiscountBasePaise?: number;
  lineId: string;
  clientLineKey: string;
  lineType: 'Product' | 'Service' | 'Charge' | 'ConsumedPart';
  partId?: string;
  lotId?: string;
  serials?: string[];
  productId?: string;
  productSnapshot?: {
    name: string; description?: string; hsn: string; category: string;
    brand: string; model: string; isSerialTracked: boolean; condition: 'New' | 'Used';
  };
  stockAllocations?: Array<{lotId: string; reservationId?: string | null; quantity: number; serials: string[]}>;
  warrantyMonths?: number;
  serviceId?: string;
  serviceSnapshot?: {name: string; description?: string; sac: string};
  serviceJobId?: string | null;
  sac?: string;
  description: string;
  details: string;
  hsn?: string;
  quantity: number;
  unitRatePaise: number;
  discountType: 'Percentage' | 'Amount';
  discountValue: number;
  taxBasisPoints: number;
  taxTreatment: 'Taxable' | 'Exempt' | 'NonGST';
  priceEntryMode: 'Inclusive' | 'Exclusive';
  inclusive: boolean;
  grossPaise: number;
  discountPaise: number;
  taxableBasePaise: number;
  taxPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
  returnedQuantity: number;
  creditedReturnPaise: number;
  directCostPaise?: number | null;
  directCostConfirmed?: boolean;
  costOfGoodsPaise?: number | null;
  calculatedProfitPaise?: number | null;
};

export type CustomerAddressSnapshot = {
  name: string; phone: string; address: string;
  state: string; stateCode: string; postalCode: string;
};

export type QuotationDocument = {
  _id: string;
  quotationNumber: string;
  tenantId: string;
  version: number;
  status: QuotationStatus;
  customerId: string;
  customerSnapshot: {name: string; phone: string; email: string; gst: string; address: string};
  billTo: CustomerAddressSnapshot;
  shipTo?: CustomerAddressSnapshot | null;
  invoiceKind: 'Sale' | 'Service';
  businessCategory: 'NewGoods' | 'UsedGoods' | 'Service';
  quotationDate: string;
  validUntil: string;
  inclusive: boolean;
  taxMode: SaleTaxMode;
  placeOfSupply: string;
  templateId: string;
  templateRevision: number;
  sourceEnquiryId?: string | null;
  serviceJobId?: string | null;
  orderReference?: string | null;
  notes: string;
  lines: SaleLineDocument[];
  grossPaise: number;
  discountPaise: number;
  taxableBasePaise: number;
  taxPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  lineTotalPaise: number;
  invoiceDiscountPaise?: number;
  invoiceDiscountBps?: number;
  discountLabel?: string;
  roundingPolicy?: DocumentRoundingPolicy;
  roundOffPaise: number;
  totalPaise: number;
  convertedToInvoiceId?: string | null;
  cancelReason?: string | null;
  createdAt: Date;
  createdBy: string;
  updatedAt: Date;
  updatedBy: string;
};

export type InvoiceDocument = {
  _id: string;
  tenantId: string;
  version: number;
  status: InvoiceStatus;
  invoiceNumber?: string;
  archivedInvoiceNumber?: string;
  numberReuse?: {number: string; attestedBy: string; attestedAt: Date} | null;
  replacesInvoiceId?: string;
  financialYear?: string;
  invoiceDate: string;
  dueDate?: string | null;
  issuedAt?: Date;
  issuedBy?: string;
  customerId: string;
  customerSnapshot: {name: string; phone: string; email: string; gst: string; address: string};
  billTo: CustomerAddressSnapshot;
  shipTo?: CustomerAddressSnapshot | null;
  invoiceKind: 'Sale' | 'Service';
  businessCategory: 'NewGoods' | 'UsedGoods' | 'Service';
  inclusive: boolean;
  taxMode: SaleTaxMode;
  placeOfSupply: string;
  templateId: string;
  templateRevision: number;
  sourceQuotationId?: string | null;
  serviceJobId?: string | null;
  enquiryId?: string | null;
  reservationId?: string | null;
  orderReference?: string | null;
  deliveryNote?: string | null;
  dispatchThrough?: string | null;
  notes: string;
  lines: SaleLineDocument[];
  grossPaise: number;
  discountPaise: number;
  taxableBasePaise: number;
  taxPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  lineTotalPaise: number;
  invoiceDiscountPaise?: number;
  invoiceDiscountBps?: number;
  discountLabel?: string;
  roundingPolicy?: DocumentRoundingPolicy;
  roundOffPaise: number;
  totalPaise: number;
  originalTotalPaise: number;
  manualProfitPaise?: number | null;
  allocatedReceiptPaise: number;
  allocatedCreditPaise: number;
  allocatedAdvancePaise?: number;
  duePaise: number;
  issuedSnapshot?: object;
  createdAt: Date;
  createdBy: string;
  updatedAt: Date;
  updatedBy: string;
};

type CreateQuotationInput = z.infer<typeof CreateQuotationSchema>;

function sessionOpt(session?: ClientSession) {
  return session ? {session} : {};
}

function validatedCalculation<T>(calculate: () => T): T {
  try { return calculate(); }
  catch (error) { throw new AppError(400, error instanceof Error ? error.message : 'Invalid invoice calculation.'); }
}

async function buildSaleLines(
  db: Db,
  tenantId: string,
  rawLines: CreateInvoiceDraftInput['lines'],
  inclusive: boolean,
  taxMode: SaleTaxMode,
  session?: ClientSession,
  requireStock = false,
  invoiceDiscountBps = 0,
  invoiceDiscountPaise = 0,
): Promise<SaleLineDocument[]> {
  // Resolve line references in bounded batches. The former implementation did
  // one Atlas round trip per product/service and another per allocation lot,
  // which made draft saves and invoice issue time grow linearly with item count.
  // These reads remain inside the caller's transaction snapshot.
  const productIds = [...new Set(rawLines
    .filter(line => line.lineType === 'Product' || line.lineType === 'ConsumedPart')
    .map(line => line.productId)
    .filter((id): id is string => Boolean(id)))];
  const serviceIds = [...new Set(rawLines
    .filter(line => line.lineType === 'Service')
    .map(line => line.serviceId)
    .filter((id): id is string => Boolean(id)))];
  const lotIds = [...new Set(rawLines
    .filter(line => line.lineType === 'Product')
    .flatMap(line => line.stockAllocations?.map(allocation => allocation.lotId) || [])
    .filter((id): id is string => Boolean(id)))];
  const products = productIds.length
    ? await col(db, 'products').find({_id: {$in: productIds}, tenantId, status: 'Active'}, sessionOpt(session)).toArray()
    : [];
  const services = serviceIds.length
    ? await col(db, 'serviceCatalog').find({_id: {$in: serviceIds}, tenantId, status: 'Active', active: true}, sessionOpt(session)).toArray()
    : [];
  const lots = lotIds.length
    ? await col(db, 'stockLots').find({_id: {$in: lotIds}, tenantId}, sessionOpt(session)).toArray()
    : [];
  const productById = new Map(products.map((product: any) => [product._id, product]));
  const serviceById = new Map(services.map((service: any) => [service._id, service]));
  const lotById = new Map(lots.map((lot: any) => [lot._id, lot]));
  if (invoiceDiscountPaise && invoiceDiscountBps) throw new AppError(400, 'Choose an amount or a percentage for the invoice discount.');
  const calculateLine = (line: typeof rawLines[number], invoiceLineDiscountPaise = 0) =>
    validatedCalculation(() => calculateSaleLinePaise({
      quantity: line.quantity, unitRatePaise: line.unitRatePaise,
      inclusive: line.priceEntryMode ? line.priceEntryMode === 'Inclusive' : inclusive,
      taxBasisPoints: line.taxBasisPoints, discountType: line.discountType, discountValue: line.discountValue,
      invoiceDiscountBps, invoiceLineDiscountPaise,
    }));
  const shares = invoiceDiscountPaise ? validatedCalculation(() =>
    allocateDiscountPaise(rawLines.map(line => calculateLine(line).taxableBasePaise), invoiceDiscountPaise)
  ) : [];
  const result: SaleLineDocument[] = [];
  for (let idx = 0; idx < rawLines.length; idx++) {
    const l = rawLines[idx];
    const lineId = uid('SLN');
    const lineInclusive = l.priceEntryMode ? l.priceEntryMode === 'Inclusive' : inclusive;
    const invoiceLineDiscountPaise = shares[idx] || 0;
    const calc = calculateLine(l, invoiceLineDiscountPaise);
    const tax = splitSaleTax(calc.taxPaise, taxMode);
    const base: Omit<SaleLineDocument, 'lineType' | 'productId' | 'productSnapshot' | 'stockAllocations' | 'serviceId' | 'serviceSnapshot' | 'sac'> = {
      invoiceLineDiscountPaise, lineId, clientLineKey: l.clientLineKey, description: l.description, details: l.details || '', quantity: l.quantity,
      unitRatePaise: l.unitRatePaise, discountType: l.discountType, discountValue: l.discountValue,
      taxBasisPoints: l.taxBasisPoints, taxTreatment: l.taxTreatment,
      priceEntryMode: lineInclusive ? 'Inclusive' : 'Exclusive', inclusive: lineInclusive, ...calc, ...tax,
      returnedQuantity: 0, creditedReturnPaise: 0,
      directCostPaise: l.directCostPaise ?? null,
      directCostConfirmed: l.directCostConfirmed === true,
    };
    if (l.lineType === 'Product') {
      const product = productById.get(l.productId!);
      if (!product) throw new AppError(404, `Line ${idx + 1}: Product not found or archived.`);
      const allocatedQty = l.stockAllocations.reduce((s: number, a: {quantity: number}) => s + a.quantity, 0);
      if ((requireStock || l.stockAllocations.length > 0) && allocatedQty !== l.quantity)
        throw new AppError(400, `Line ${idx + 1}: Stock allocation quantity (${allocatedQty}) must equal line quantity (${l.quantity}).`);
      for (const allocation of l.stockAllocations) {
        const lot = lotById.get(allocation.lotId);
        if (lot && lot.productId !== l.productId) throw new AppError(404, `Line ${idx + 1}: Stock lot not found for this product.`);
        if (!lot) throw new AppError(404, `Line ${idx + 1}: Stock lot not found for this product.`);
      }
      result.push({
        ...base, lineType: 'Product', productId: l.productId,
        productSnapshot: {
          name: product.name, description: product.description || '', hsn: l.hsn || product.hsn || '', category: product.category || 'General',
          brand: product.brand || '', model: product.model || '', isSerialTracked: !!product.isSerialTracked,
          condition: product.condition === 'Used' ? 'Used' : 'New',
        },
        details: l.details || product.description || '', stockAllocations: l.stockAllocations, warrantyMonths: l.warrantyMonths ?? 0, hsn: l.hsn || product.hsn || '',
      });
    } else if (l.lineType === 'Service') {
      let serviceSnap: {name: string; description: string; sac: string} | undefined;
      if (l.serviceId) {
        const svc = serviceById.get(l.serviceId);
        if (!svc) throw new AppError(404, `Line ${idx + 1}: Service not found or archived.`);
        serviceSnap = {name: svc.name, description: svc.description || '', sac: svc.sac || l.sac};
      }
      result.push({...base, details: l.details || serviceSnap?.description || '', lineType: 'Service', ...(l.serviceId ? {serviceId: l.serviceId} : {}), serviceSnapshot: serviceSnap, ...(l.serviceJobId ? {serviceJobId: l.serviceJobId} : {}), sac: l.sac, warrantyMonths: l.warrantyMonths ?? 0});
    } else if (l.lineType === 'ConsumedPart') {
      const product = productById.get(l.productId!);
      if (!product) throw new AppError(404, `Line ${idx + 1}: Consumed part product not found or archived.`);
      result.push({
        ...base,
        lineType: 'ConsumedPart',
        serviceJobId: l.serviceJobId,
        partId: l.partId,
        productId: l.productId,
        productSnapshot: {
          name: product.name,
          description: product.description || '',
          hsn: l.hsn || product.hsn || '',
          category: product.category || 'General',
          brand: product.brand || '',
          model: product.model || '',
          isSerialTracked: !!product.isSerialTracked,
          condition: product.condition === 'Used' ? 'Used' : 'New',
        },
        details: l.details || product.description || '',
        lotId: l.lotId,
        serials: l.serials || [],
        warrantyMonths: l.warrantyMonths ?? 0,
        hsn: l.hsn || product.hsn || '',
      });
    } else {
      result.push({...base, lineType: 'Charge', sac: l.sac});
    }
  }
  return result;
}

async function resolveCustomer(db: Db, tenantId: string, customerId: string, session?: ClientSession) {
  const customer = await col(db, 'customers').findOne({_id: customerId, tenantId, status: 'Active'}, sessionOpt(session));
  if (!customer) throw new AppError(404, 'Customer not found or archived.');
  return customer;
}

async function resolveTemplate(db: Db, tenantId: string, templateId: string, templateRevision: number, session?: ClientSession) {
  const active = await col(db, 'invoiceTemplates').findOne({_id: templateId, tenantId, status: 'Active'}, sessionOpt(session));
  if (!active) throw new AppError(404, 'Selected invoice template is unavailable or archived.');
  const rev = await col(db, 'templateRevisions').findOne({tenantId, templateId, revision: templateRevision}, sessionOpt(session));
  if (!rev) throw new AppError(404, `Invoice template revision ${templateRevision} not found.`);
  if (!Array.isArray(rev.snapshot?.columns) || !rev.snapshot?.fields)
    throw new AppError(409, 'Selected template revision has an incomplete layout snapshot. Select a complete saved revision.');
  return rev;
}

/**
 * GST treatment is derived from the seller's state and the actual delivery
 * destination, never from a client-side toggle alone. The address snapshots
 * remain authoritative after a customer profile is later edited.
 */
async function assertSupplyTaxTreatment(
  db: Db,
  tenantId: string,
  input: {taxMode: SaleTaxMode; placeOfSupply: string; billTo?: CustomerAddressSnapshot | null; shipTo?: CustomerAddressSnapshot | null},
  session?: ClientSession,
  knownCompanySettings?: any,
) {
  const place = input.placeOfSupply.trim();
  if (!place) throw new AppError(400, 'Place of supply is required.');
  const destinationAddress = input.shipTo || input.billTo;
  const destination = destinationAddress?.state || '';
  const destinationMatchesPlace = destination
    ? sameGstState(destination, place, destinationAddress?.stateCode)
    : undefined;
  if (destinationMatchesPlace === false) {
    throw new AppError(400, 'Place of supply must match the bill-to or ship-to state.');
  }
  const settings = knownCompanySettings ?? await col(db, 'companySettings').findOne({tenantId}, sessionOpt(session));
  const sameState = sameGstState(settings?.state, place, settings?.stateCode);
  if (sameState === undefined) return;
  if (input.taxMode === 'Inter-state' && sameState) {
    throw new AppError(400, 'Interstate / IGST cannot be used when the destination is in the shop state.');
  }
  if (input.taxMode === 'Intra-state' && !sameState) {
    throw new AppError(400, 'A destination outside the shop state requires Interstate / IGST.');
  }
}

// 1. Create Quotation
export async function createQuotation(db: Db, identity: Identity, raw: CreateQuotationInput) {
  const input = CreateQuotationSchema.parse(raw);
  if (input.sourceQuotationId) throw new AppError(400, 'A quotation cannot have a source quotation.');
  return executeIdempotentTransaction(db, identity, input.idempotencyKey, 'quotation.create', undefined, input,
    session => salesTransaction.run(session, () => createQuotationWithinTransaction(db, identity, input)));
}

async function createQuotationWithinTransaction(db: Db, identity: Identity, input: CreateQuotationInput) {
  const tenantId = identity.tenantId;
  const session = salesTransaction.getStore();
  const customer = await resolveCustomer(db, tenantId, input.customerId, session);
  await validateQuotationEnquiry(db, tenantId, input.enquiryId, input.customerId, session);
  await resolveTemplate(db, tenantId, input.templateId, input.templateRevision, session);
  await assertSupplyTaxTreatment(db, tenantId, input, session);
  const quotationLines = input.lines.map(line => ({...line, directCostPaise: null, directCostConfirmed: false}));
  const lines = await buildSaleLines(db, tenantId, quotationLines, input.inclusive, input.taxMode, session);
  const totals = calculateSaleDocumentTotals(lines, input.roundOffPaise, newDocumentRoundingPolicy(input.roundingPolicy, input.roundOffPaise));
  const now = new Date();
  const yearStr = input.quotationDate.slice(0, 4);
  const quotationNumber = await nextTenantSequence(db, tenantId, 'Quotation', yearStr, 'QUO', session);
  const quotationId = uid('QUO');
  const billTo: CustomerAddressSnapshot = {
    name: customer.name, phone: customer.phone || '', address: customer.address || '',
    state: customer.details?.state || customer.state || '', stateCode: customer.stateCode || '',
    postalCode: customer.details?.postalCode || customer.postalCode || '',
  };
  const doc: QuotationDocument = {
    _id: quotationId, quotationNumber, tenantId, version: 1, status: 'Draft',
    customerId: input.customerId,
    customerSnapshot: {name: customer.name, phone: customer.phone || '', email: customer.email || '', gst: customer.gst || '', address: customer.address || ''},
    billTo: input.billTo ?? billTo, shipTo: input.shipTo,
    invoiceKind: input.invoiceKind, businessCategory: input.businessCategory,
    quotationDate: input.quotationDate, validUntil: input.validUntil,
    inclusive: input.inclusive, taxMode: input.taxMode, placeOfSupply: input.placeOfSupply,
    templateId: input.templateId, templateRevision: input.templateRevision,
    sourceEnquiryId: input.enquiryId, serviceJobId: input.serviceJobId,
    orderReference: input.orderReference, notes: input.notes,
    lines, ...totals,
    createdAt: now, createdBy: identity.userId, updatedAt: now, updatedBy: identity.userId,
  };
  await col<QuotationDocument>(db, 'quotations').insertOne(doc, sessionOpt(session));
  await recordAudit(db, {identity, action: 'quotation.create', entityType: 'quotation', entityId: quotationId,
    after: doc as any, detail: `Created quotation ${quotationNumber}`}, session);
  return doc;
}

// 2. Convert Quotation to Invoice Draft
export async function convertQuotationToDraft(
  db: Db, identity: Identity,
  input: {quotationId: string; expectedVersion: number; invoiceDate: string; idempotencyKey: string},
) {
  input = ConvertQuotationSchema.parse(input);
  return executeIdempotentTransaction(db, identity, input.idempotencyKey, 'quotation.convert', input.quotationId, input, async session => {
    const tenantId = identity.tenantId;
    const quotation = await col<QuotationDocument>(db, 'quotations').findOne({_id: input.quotationId, tenantId}, {session});
    if (!quotation) throw new AppError(404, 'Quotation not found.');
    if (quotation.convertedToInvoiceId) throw new AppError(409, 'Quotation already has a linked invoice draft. Open that invoice.');
    if (quotation.validUntil < input.invoiceDate) throw new AppError(400, 'Quotation expired. Update validity before converting.');
    if (quotation.version !== input.expectedVersion) throw new AppError(409, 'Quotation was modified by another session. Please reload.');
    if (!['Draft', 'Sent', 'Accepted'].includes(quotation.status)) throw new AppError(400, `Quotation is ${quotation.status} and cannot be converted.`);
    const now = new Date();
    const invoiceId = uid('INV');
    const invoiceDoc: InvoiceDocument = {
    _id: invoiceId, tenantId, version: 1, status: 'Draft',
      invoiceDate: input.invoiceDate, dueDate: undefined,
      customerId: quotation.customerId, customerSnapshot: quotation.customerSnapshot,
      billTo: quotation.billTo, shipTo: quotation.shipTo,
      invoiceKind: quotation.invoiceKind, businessCategory: quotation.businessCategory,
      inclusive: quotation.inclusive, taxMode: quotation.taxMode, placeOfSupply: quotation.placeOfSupply,
      templateId: quotation.templateId, templateRevision: quotation.templateRevision,
      sourceQuotationId: quotation._id, serviceJobId: quotation.serviceJobId, enquiryId: quotation.sourceEnquiryId,
      orderReference: quotation.orderReference, deliveryNote: '', dispatchThrough: '', notes: quotation.notes,
      lines: quotation.lines,
      grossPaise: quotation.grossPaise, discountPaise: quotation.discountPaise, taxableBasePaise: quotation.taxableBasePaise,
      taxPaise: quotation.taxPaise, cgstPaise: quotation.cgstPaise, sgstPaise: quotation.sgstPaise, igstPaise: quotation.igstPaise,
      lineTotalPaise: quotation.lineTotalPaise, roundOffPaise: quotation.roundOffPaise, totalPaise: quotation.totalPaise,
      ...(quotation.roundingPolicy ? {roundingPolicy: quotation.roundingPolicy} : {}),
      originalTotalPaise: 0, allocatedReceiptPaise: 0, allocatedCreditPaise: 0, duePaise: 0,
      createdAt: now, createdBy: identity.userId, updatedAt: now, updatedBy: identity.userId,
    };
    await col<InvoiceDocument>(db, 'invoices').insertOne(invoiceDoc, {session});
    const linked = await col<QuotationDocument>(db, 'quotations').updateOne(
      {_id: input.quotationId, tenantId, version: quotation.version},
      {$set: {convertedToInvoiceId: invoiceId, version: quotation.version + 1, updatedAt: now, updatedBy: identity.userId}},
      {session},
    );
    if (linked.matchedCount !== 1) throw new AppError(409, 'Quotation changed during conversion.');
    await recordAudit(db, {identity, action: 'quotation.convert', entityType: 'quotation', entityId: input.quotationId,
      detail: `Converted quotation ${quotation.quotationNumber} -> invoice draft ${invoiceId}`}, session);
    return invoiceDoc;
  });
}

// 2a. Update Quotation Draft
export async function updateQuotation(db: Db, identity: Identity, id: string, raw: z.infer<typeof UpdateQuotationSchema>) {
  const input = UpdateQuotationSchema.parse(raw);
  return executeIdempotentTransaction(db, identity, input.quotation.idempotencyKey, 'quotation.update', id, input, async session => {
    const before = await col<QuotationDocument>(db, 'quotations').findOne({_id: id, tenantId: identity.tenantId}, {session});
    if (!before) throw new AppError(404, 'Quotation not found.');
    if (before.status !== 'Draft' || before.version !== input.expectedVersion) {
      throw new AppError(409, 'Only current draft version of quotation can be edited.');
    }
    if (before.convertedToInvoiceId) {
      throw new AppError(409, 'Converted quotation cannot be edited.');
    }
    const tenantId = identity.tenantId;
    const customer = await resolveCustomer(db, tenantId, input.quotation.customerId, session);
    const enquiryId = input.quotation.enquiryId ?? before.sourceEnquiryId;
    await validateQuotationEnquiry(db, tenantId, enquiryId, input.quotation.customerId, session, enquiryId === before.sourceEnquiryId);
    await resolveTemplate(db, tenantId, input.quotation.templateId, input.quotation.templateRevision, session);
    const quotationLines = input.quotation.lines.map(line => ({...line, directCostPaise: null, directCostConfirmed: false}));
    const lines = await buildSaleLines(db, tenantId, quotationLines, input.quotation.inclusive, input.quotation.taxMode, session);
    const totals = calculateSaleDocumentTotals(lines, input.quotation.roundOffPaise, before.roundingPolicy);
    const now = new Date();
    const oldLineIds = new Map(before.lines.map((l: SaleLineDocument) => [l.clientLineKey, l.lineId]));
    const billTo: CustomerAddressSnapshot = {
      name: customer.name, phone: customer.phone || '', address: customer.address || '',
      state: customer.details?.state || customer.state || '', stateCode: customer.stateCode || '',
      postalCode: customer.details?.postalCode || customer.postalCode || '',
    };
    const nextLines = lines.map(line => ({...line, lineId: oldLineIds.get(line.clientLineKey) ?? line.lineId}));
    const updatePayload = {
      customerId: input.quotation.customerId,
      customerSnapshot: {name: customer.name, phone: customer.phone || '', email: customer.email || '', gst: customer.gst || '', address: customer.address || ''},
      billTo: input.quotation.billTo ?? billTo, shipTo: input.quotation.shipTo,
      invoiceKind: input.quotation.invoiceKind, businessCategory: input.quotation.businessCategory,
      quotationDate: input.quotation.quotationDate, validUntil: input.quotation.validUntil,
      inclusive: input.quotation.inclusive, taxMode: input.quotation.taxMode, placeOfSupply: input.quotation.placeOfSupply,
      templateId: input.quotation.templateId, templateRevision: input.quotation.templateRevision,
      sourceEnquiryId: enquiryId, serviceJobId: input.quotation.serviceJobId,
      orderReference: input.quotation.orderReference, notes: input.quotation.notes,
      lines: nextLines, ...totals,
      version: before.version + 1, updatedAt: now, updatedBy: identity.userId,
    };
    const res = await col<QuotationDocument>(db, 'quotations').updateOne(
      {_id: id, tenantId, status: 'Draft', version: input.expectedVersion},
      {$set: updatePayload},
      {session}
    );
    if (res.matchedCount !== 1) throw new AppError(409, 'Quotation was modified by another session. Please reload.');
    await recordAudit(db, {identity, action: 'quotation.update', entityType: 'quotation', entityId: id,
      detail: `Updated quotation ${before.quotationNumber} (v${before.version} -> v${before.version + 1})`}, session);
    return {_id: id, quotationNumber: before.quotationNumber, tenantId, ...updatePayload};
  });
}

// 2b. Mark a reviewed quotation as shared with the customer.
export async function shareQuotation(db: Db, identity: Identity, id: string, raw: z.infer<typeof ShareQuotationSchema>) {
  const input = ShareQuotationSchema.parse(raw);
  return executeIdempotentTransaction(db, identity, input.idempotencyKey, 'quotation.share', id, input, async session => {
    const before = await col<QuotationDocument>(db, 'quotations').findOne({_id: id, tenantId: identity.tenantId}, {session});
    if (!before) throw new AppError(404, 'Quotation not found.');
    if (before.convertedToInvoiceId || before.status === 'Converted') throw new AppError(409, 'Converted quotation cannot be marked as shared.');
    if (before.status !== 'Draft' || before.version !== input.expectedVersion) {
      throw new AppError(409, 'Only the current draft quotation can be marked as shared. Reload and try again.');
    }
    const now = new Date();
    const result = await col<QuotationDocument>(db, 'quotations').updateOne(
      {_id: id, tenantId: identity.tenantId, status: 'Draft', version: input.expectedVersion},
      {$set: {status: 'Sent', sharedAt: now, sharedBy: identity.userId, sharedChannel: input.channel, updatedAt: now, updatedBy: identity.userId}, $inc: {version: 1}},
      {session},
    );
    if (result.matchedCount !== 1) throw new AppError(409, 'Quotation changed while it was being marked as shared. Reload and try again.');
    await recordAudit(db, {identity, action: 'quotation.share', entityType: 'quotation', entityId: id,
      detail: `Marked quotation ${before.quotationNumber} as shared via ${input.channel}`}, session);
    return {quotationId: id, status: 'Sent', version: before.version + 1, sharedAt: now, sharedChannel: input.channel};
  });
}

// 2c. Cancel Quotation
export async function cancelQuotation(db: Db, identity: Identity, id: string, raw: z.infer<typeof CancelQuotationSchema>) {
  const input = CancelQuotationSchema.parse(raw);
  return executeIdempotentTransaction(db, identity, input.idempotencyKey, 'quotation.cancel', id, input, async session => {
    const before = await col<QuotationDocument>(db, 'quotations').findOne({_id: id, tenantId: identity.tenantId}, {session});
    if (!before) throw new AppError(404, 'Quotation not found.');
    if (!['Draft', 'Sent'].includes(before.status) || before.version !== input.expectedVersion) {
      throw new AppError(409, 'Only draft or sent quotation at current version can be cancelled.');
    }
    if (before.convertedToInvoiceId) {
      throw new AppError(409, 'Converted quotation cannot be cancelled.');
    }
    const now = new Date();
    const res = await col<QuotationDocument>(db, 'quotations').updateOne(
      {_id: id, tenantId: identity.tenantId, version: input.expectedVersion},
      {$set: {status: 'Cancelled', cancelReason: input.reason, updatedAt: now, updatedBy: identity.userId}, $inc: {version: 1}},
      {session}
    );
    if (res.matchedCount !== 1) throw new AppError(409, 'Quotation was modified by another session. Please reload.');
    await recordAudit(db, {identity, action: 'quotation.cancel', entityType: 'quotation', entityId: id,
      detail: `Cancelled quotation ${before.quotationNumber}: ${input.reason}`}, session);
    return {quotationId: id, status: 'Cancelled', version: before.version + 1};
  });
}

// 2d. Reopen Quotation
export async function reopenQuotation(db: Db, identity: Identity, id: string, raw: z.infer<typeof ReopenQuotationSchema>) {
  const input = ReopenQuotationSchema.parse(raw);
  return executeIdempotentTransaction(db, identity, input.idempotencyKey, 'quotation.reopen', id, input, async session => {
    const before = await col<QuotationDocument>(db, 'quotations').findOne({_id: id, tenantId: identity.tenantId}, {session});
    if (!before) throw new AppError(404, 'Quotation not found.');
    if (!['Cancelled', 'Expired'].includes(before.status) || before.version !== input.expectedVersion) {
      throw new AppError(409, 'Only cancelled or expired quotation at current version can be reopened.');
    }
    if (input.validUntil < todayInKolkata()) {
      throw new AppError(400, 'New validity date cannot be in the past.');
    }
    const now = new Date();
    const res = await col<QuotationDocument>(db, 'quotations').updateOne(
      {_id: id, tenantId: identity.tenantId, version: input.expectedVersion},
      {$set: {status: 'Draft', validUntil: input.validUntil, updatedAt: now, updatedBy: identity.userId}, $unset: {cancelReason: ''}, $inc: {version: 1}},
      {session}
    );
    if (res.matchedCount !== 1) throw new AppError(409, 'Quotation was modified by another session. Please reload.');
    await recordAudit(db, {identity, action: 'quotation.reopen', entityType: 'quotation', entityId: id,
      detail: `Reopened quotation ${before.quotationNumber} with validity ${input.validUntil}`}, session);
    return {quotationId: id, status: 'Draft', version: before.version + 1, validUntil: input.validUntil};
  });
}

// 3. Prepare Invoice Draft (internal helper)
async function prepareInvoiceDraft(db: Db, identity: Identity, input: CreateInvoiceDraftInput, session: ClientSession, priorLines: SaleLineDocument[] = []) {
  const tenantId = identity.tenantId;
  const customer = await resolveCustomer(db, tenantId, input.customerId, session);
  const template = await resolveTemplate(db, tenantId, input.templateId, input.templateRevision, session);
  if (input.invoiceKind === 'Service' && !isNonGstInvoice(input.lines) && !serviceGstTemplateCompatible(template.snapshot)) throw new AppError(400, 'GST service bills require a GST-capable layout showing GST amounts and the tax summary. Select GST Sales Invoice.');
  if (isNonGstTemplate(template.snapshot) && !isNonGstInvoice(input.lines)) throw new AppError(400, 'Select a GST-capable template when any invoice item is not Non-GST.');
  await assertSupplyTaxTreatment(db, tenantId, input, session);
  const protectedLines = costSafeInputLines(input.lines, identity, priorLines);
  const lines = await buildSaleLines(db, tenantId, protectedLines, input.inclusive, input.taxMode, session, false, input.invoiceDiscountBps, input.invoiceDiscountPaise);
  const totals = calculateSaleDocumentTotals(lines, input.roundOffPaise, input.roundingPolicy);
  const now = new Date();
  const invoiceId = uid('INV');
  const billTo: CustomerAddressSnapshot = {
    name: customer.name, phone: customer.phone || '', address: customer.address || '',
    state: customer.details?.state || customer.state || '', stateCode: customer.stateCode || '',
    postalCode: customer.details?.postalCode || customer.postalCode || '',
  };
  const doc: InvoiceDocument = {
    invoiceDiscountPaise: input.invoiceDiscountPaise ?? 0,
    invoiceDiscountBps: input.invoiceDiscountBps ?? 0, discountLabel: input.discountLabel || '',
    _id: invoiceId, tenantId, version: 1, status: 'Draft',
    invoiceDate: input.invoiceDate, dueDate: input.dueDate,
    customerId: input.customerId,
    customerSnapshot: {name: customer.name, phone: customer.phone || '', email: customer.email || '', gst: customer.gst || '', address: customer.address || ''},
    billTo: input.billTo ?? billTo, shipTo: input.shipTo,
    invoiceKind: input.invoiceKind, businessCategory: input.businessCategory,
    inclusive: input.inclusive, taxMode: input.taxMode, placeOfSupply: input.placeOfSupply,
    templateId: input.templateId, templateRevision: input.templateRevision,
    sourceQuotationId: input.sourceQuotationId, serviceJobId: input.serviceJobId,
    enquiryId: input.enquiryId, reservationId: input.reservationId,
    orderReference: input.orderReference, deliveryNote: input.deliveryNote, dispatchThrough: input.dispatchThrough,
    notes: input.notes, lines, ...totals,
    originalTotalPaise: 0, allocatedReceiptPaise: 0, allocatedCreditPaise: 0, duePaise: 0,
    createdAt: now, createdBy: identity.userId, updatedAt: now, updatedBy: identity.userId,
  };
  return doc;
}

// 4. Create / Update / Cancel Invoice Draft
export async function createInvoiceDraft(db: Db, identity: Identity, raw: CreateInvoiceDraftInput) {
  const input = CreateInvoiceDraftSchema.parse(raw);
  if (input.sourceQuotationId) throw new AppError(400, 'Use the quotation conversion endpoint to create a linked draft.');
  return executeIdempotentTransaction(db, identity, input.idempotencyKey, 'invoice.createDraft', undefined, input, async session => {
    const doc = await prepareInvoiceDraft(db, identity, {...input, roundingPolicy: newDocumentRoundingPolicy(input.roundingPolicy, input.roundOffPaise)}, session);
    await col<InvoiceDocument>(db, 'invoices').insertOne(doc, {session});
    await recordAudit(db, {identity, action: 'invoice.createDraft', entityType: 'invoice', entityId: doc._id,
      detail: 'Created draft; no stock or financial posting.'}, session);
    return doc;
  });
}

export async function updateInvoiceDraft(db: Db, identity: Identity, id: string, raw: z.infer<typeof UpdateInvoiceDraftSchema>) {
  const input = UpdateInvoiceDraftSchema.parse(raw);
  return executeIdempotentTransaction(db, identity, input.draft.idempotencyKey, 'invoice.updateDraft', id, input, async session => {
    const before = await col<InvoiceDocument>(db, 'invoices').findOne({_id: id, tenantId: identity.tenantId}, {session});
    if (!before) throw new AppError(404, 'Invoice not found.');
    if (before.status !== 'Draft' || before.version !== input.expectedVersion) throw new AppError(409, 'Only the current draft version can be edited.');
    if (input.draft.sourceQuotationId && input.draft.sourceQuotationId !== before.sourceQuotationId) throw new AppError(400, 'Quotation links cannot be reassigned.');
    if (before.sourceQuotationId && input.draft.customerId !== before.customerId) throw new AppError(400, 'A converted quotation must retain its customer.');
    if (((before as any).relatedInvoiceId || (before as any).replacesInvoiceId) && input.draft.customerId !== before.customerId) {
      throw new AppError(400, 'A linked replacement or additional sale must retain the original customer. Create a separate sale for another customer.');
    }
    const prepared = await prepareInvoiceDraft(db, identity, {...input.draft, sourceQuotationId: before.sourceQuotationId, roundingPolicy: before.roundingPolicy}, session, before.lines);
    if (before.numberReuse && (before.invoiceKind !== prepared.invoiceKind ||
        isNonGstInvoice(before.lines) !== isNonGstInvoice(prepared.lines))) {
      throw new AppError(400, 'A reused invoice number must keep its original sales/service and Non-GST classification. For a different classification, cancel this draft and create a replacement with the next number.');
    }
    const oldLineIds = new Map(before.lines.map((line: SaleLineDocument) => [line.clientLineKey, line.lineId]));
    const {_id: ignored, ...next} = {...prepared, lines: prepared.lines.map(line => ({...line, lineId: oldLineIds.get(line.clientLineKey) ?? line.lineId})),
      version: before.version + 1, createdAt: before.createdAt, createdBy: before.createdBy};
    const result = await col<InvoiceDocument>(db, 'invoices').updateOne({_id: id, tenantId: identity.tenantId, status: 'Draft', version: input.expectedVersion}, {$set: next}, {session});
    if (result.matchedCount !== 1) throw new AppError(409, 'Draft changed; reload.');
    await recordAudit(db, {identity, action: 'invoice.updateDraft', entityType: 'invoice', entityId: id,
      detail: `Draft version ${before.version} -> ${next.version}; no financial posting.`}, session);
    return {_id: id, ...next};
  });
}

export async function cancelInvoiceDraft(db: Db, identity: Identity, id: string, raw: z.infer<typeof CancelInvoiceDraftSchema>) {
  const input = CancelInvoiceDraftSchema.parse(raw);
  return executeIdempotentTransaction(db, identity, input.idempotencyKey, 'invoice.cancelDraft', id, input, async session => {
    const before = await col<InvoiceDocument>(db, 'invoices').findOne({_id: id, tenantId: identity.tenantId}, {session});
    if (!before) throw new AppError(404, 'Invoice not found.');
    if (before.status !== 'Draft' || before.version !== input.expectedVersion) throw new AppError(409, 'Only the current draft can be cancelled. Issued invoices require the credit/return workflow.');
    const now = new Date();
    const result = await col<InvoiceDocument>(db, 'invoices').updateOne({_id: id, tenantId: identity.tenantId, status: 'Draft', version: input.expectedVersion},
      {$set: {status: 'Cancelled', updatedAt: now, updatedBy: identity.userId}, $inc: {version: 1}}, {session});
    if (result.matchedCount !== 1) throw new AppError(409, 'Draft changed; reload.');
    await recordAudit(db, {identity, action: 'invoice.cancelDraft', entityType: 'invoice', entityId: id, detail: input.reason}, session);
    return {invoiceId: id, status: 'Cancelled', version: before.version + 1};
  });
}

// 5. Issue Invoice (Atomic)
export async function issueInvoice(db: Db, identity: Identity, rawInput: IssueInvoiceInput) {
  const input = IssueInvoiceSchema.parse(rawInput);
  return executeIdempotentTransaction(db, identity, input.idempotencyKey, 'invoice.issue', input.draftId, input, async session => {
    const tenantId = identity.tenantId;
    const draft = await col<InvoiceDocument>(db, 'invoices').findOne({_id: input.draftId, tenantId}, {session});
    if (!draft) throw new AppError(404, 'Invoice not found.');
    if (draft.status !== 'Draft' || draft.version !== input.expectedVersion) throw new AppError(409, 'Draft state/version changed. Reload before issuing.');
    if (!Array.isArray(draft.lines) || !draft.lines.length) throw new AppError(400, 'Add at least one item before issuing this draft.');
    await assertSalePostingDay(db, tenantId, draft.invoiceDate, session);
    await resolveCustomer(db, tenantId, draft.customerId, session);
    const template = await resolveTemplate(db, tenantId, draft.templateId, draft.templateRevision, session);
    if (draft.invoiceKind === 'Service' && !isNonGstInvoice(draft.lines) && !serviceGstTemplateCompatible(template.snapshot)) throw new AppError(400, 'GST service bills require the GST Sales Invoice layout with GST amounts and tax summary.');
    if (isNonGstTemplate(template.snapshot) && !isNonGstInvoice(draft.lines)) throw new AppError(400, 'Select a GST-capable template when any invoice item is not Non-GST.');
    const seller = await col(db, 'companySettings').findOne({tenantId}, {session});
    if (!seller?.name) throw new AppError(409, 'Complete company settings before issuing.');
    await assertSupplyTaxTreatment(db, tenantId, draft, session, seller);
    if (draft.reservationId) throw new AppError(409, 'Select a stock hold on each relevant lot allocation; the legacy invoice-level hold reference is not supported.');
    let linkedServiceJob: any = null;
    if (draft.serviceJobId) {
      linkedServiceJob = await col(db, 'serviceJobs').findOne({_id: draft.serviceJobId, tenantId}, {session});
      if (!linkedServiceJob) throw new AppError(404, 'Linked service job not found.');
      if (linkedServiceJob.customerId !== draft.customerId) throw new AppError(400, 'Service job customer does not match invoice customer.');
      if (linkedServiceJob.invoiceId && linkedServiceJob.invoiceId !== draft._id) {
        throw new AppError(409, `Service job is already billed on invoice ${linkedServiceJob.invoiceId}.`);
      }
    }
    if (draft.enquiryId) {
      const enquiry = await col(db, 'enquiries').findOne({_id: draft.enquiryId, tenantId}, {session});
      if (!enquiry) throw new AppError(404, 'Linked enquiry not found.');
      if (enquiry.customerId && enquiry.customerId !== draft.customerId) {
        throw new AppError(400, 'Enquiry customer does not match invoice customer.');
      }
    }
    let eligibleQuotationStatuses = ['Draft', 'Sent', 'Accepted'];
    if (draft.sourceQuotationId && (draft as any).replacesInvoiceId) {
      const original = await col(db, 'invoices').findOne({_id: (draft as any).replacesInvoiceId, tenantId}, {session});
      if (!isLinkedQuotationReplacement(draft, original)) throw new AppError(409, 'Replacement invoice linkage changed. Reconcile the original before issuing.');
      eligibleQuotationStatuses = [...eligibleQuotationStatuses, 'Converted'];
    }
    if (draft.sourceQuotationId) {
      const quotation = await col(db, 'quotations').findOne({_id: draft.sourceQuotationId, tenantId,
        customerId: draft.customerId, convertedToInvoiceId: draft._id, status: {$in: eligibleQuotationStatuses}}, {session});
      if (!quotation) throw new AppError(409, 'The linked quotation is no longer eligible for this invoice.');
    }
    const parsed = CreateInvoiceDraftSchema.parse({...draft, idempotencyKey: input.idempotencyKey,
      lines: draft.lines.map((l: SaleLineDocument) => ({...l, hsn: l.hsn || l.productSnapshot?.hsn || '', sac: l.sac || ''}))});
    const calculated = await buildSaleLines(db, tenantId, parsed.lines, draft.inclusive, draft.taxMode, session, true, draft.invoiceDiscountBps, draft.invoiceDiscountPaise);
    const lines = calculated.map((line, index) => ({...line, lineId: draft.lines[index].lineId}));
    const totals = calculateSaleDocumentTotals(lines, draft.roundOffPaise, draft.roundingPolicy);
    if (totals.totalPaise !== draft.totalPaise) throw new AppError(409, 'Draft totals are inconsistent. Re-save the draft before issuing.');
    if (!draft.billTo?.name?.trim()) throw new AppError(400, 'Bill-to name is required before issuing an invoice.');
    const now = new Date();
    const usedSerials = new Set<string>();
    let invoiceCostPaise = 0;
    let hasUnknownDirectCost = false;
    const stockMovements: any[] = [];
    for (const line of lines) {
      if (line.lineType === 'ConsumedPart') {
        const jId = line.serviceJobId || draft.serviceJobId;
        if (!jId) throw new AppError(400, 'Consumed part lines require a linked serviceJobId.');
        if (!linkedServiceJob || linkedServiceJob._id !== jId) {
          linkedServiceJob = await col(db, 'serviceJobs').findOne({_id: jId, tenantId}, {session});
        }
        const part = (linkedServiceJob?.parts || []).find((p: any) => p.partId === line.partId);
        if (!part) throw new AppError(404, `Part ${line.partId} not found on service job ${jId}.`);
        if (part.reversed) throw new AppError(400, `Part ${part.productName || line.partId} has been reversed and cannot be billed.`);
        if (part.invoiced && part.invoiceId !== draft._id) throw new AppError(409, `Part ${part.productName || line.partId} is already billed.`);

        const partCost = Number.isSafeInteger(part.costTotalPaise)
          ? part.costTotalPaise
          : (part.unitCostPaise || 0) * line.quantity;
        line.costOfGoodsPaise = partCost;
        line.calculatedProfitPaise = line.taxableBasePaise - partCost;
        invoiceCostPaise += partCost;

        // Mark part as invoiced on service job - stock was ALREADY decremented during consumption!
        await col(db, 'serviceJobs').updateOne(
          {_id: jId, tenantId, 'parts.partId': line.partId},
          {
            $set: {
              'parts.$.invoiced': true,
              'parts.$.invoiceId': draft._id,
              'parts.$.billingRatePaise': line.unitRatePaise,
              updatedAt: now,
            },
          },
          {session}
        );
        continue;
      }
      if (line.lineType !== 'Product') {
        if (line.directCostConfirmed && Number.isSafeInteger(line.directCostPaise) && (line.directCostPaise ?? -1) >= 0) {
          const directTotal = (line.directCostPaise || 0) * line.quantity;
          line.costOfGoodsPaise = directTotal;
          line.calculatedProfitPaise = line.taxableBasePaise - directTotal;
          invoiceCostPaise += directTotal;
        } else {
          line.costOfGoodsPaise = null;
          line.calculatedProfitPaise = null;
          hasUnknownDirectCost = true;
        }
        continue;
      }
      let productLineCostPaise = 0;
      for (const allocation of line.stockAllocations!) {
        const lotFilter = {_id: allocation.lotId, tenantId, productId: line.productId};
        // Atomically reserve the sellable quantity and read the pre-update lot.
        // All subsequent validation and writes share this transaction, so any
        // invalid serial, payment or cost rolls back the stock update.
        const costLot = allocation.reservationId
          ? await col(db, 'stockLots').findOne(lotFilter, {session})
          : await col(db, 'stockLots').findOneAndUpdate(
            {...lotFilter, quantitySellable: {$gte: allocation.quantity}},
            {$inc: {quantitySellable: -allocation.quantity, quantityRemaining: -allocation.quantity, quantitySold: allocation.quantity, version: 1},
              $set: {updatedAt: now}},
            {session, returnDocument: 'before'});
        if (!costLot) throw new AppError(409, 'Stock lot sellable quantity changed or the lot is unavailable. Reload allocations.');
        const lotQty = costLot.quantityReceived || 0;
        if (lotQty < 1) throw new AppError(409, 'Stock lot has no valid received quantity for cost calculation.');
        const lotCostTotal = Number.isSafeInteger(costLot.costTotalPaise)
          ? costLot.costTotalPaise
          : (costLot.costPaise || 0) * lotQty;
        // The transaction reads its own earlier lot updates, so quantitySold already
        // includes any previous allocation from this invoice.
        const startQty = (costLot.quantitySold || 0) + (costLot.quantityConsumed || 0);
        const endQty = startQty + allocation.quantity;
        if (endQty > lotQty) throw new AppError(409, 'Stock lot cost allocation exceeds received quantity.');
        const allocationCostPaise = cumulativeCostSlice(lotCostTotal, lotQty, startQty, allocation.quantity);
        (allocation as any).costOfGoodsPaise = allocationCostPaise;
        productLineCostPaise += allocationCostPaise;
        const rawSerials = allocation.serials || [];
        if (line.productSnapshot!.isSerialTracked ? rawSerials.length !== allocation.quantity : rawSerials.length !== 0)
          throw new AppError(400, 'Serial count does not match product tracking and allocated quantity.');
        if (allocation.reservationId) {
          for (const rawSerial of rawSerials) {
            const key = canonicalSerialKey(rawSerial);
            if (!key || usedSerials.has(key)) throw new AppError(400, 'Invalid or duplicate serial.');
            usedSerials.add(key);
          }
          await consumeStockReservation(db, identity, session, {reservationId: allocation.reservationId,
            customerId: draft.customerId, productId: line.productId!, lotId: allocation.lotId,
            quantity: allocation.quantity, serials: allocation.serials, invoiceId: draft._id, invoiceLineId: line.lineId});
          continue;
        }
        for (let sIdx = 0; sIdx < rawSerials.length; sIdx++) {
          const rawSerial = (rawSerials[sIdx] || '').trim();
          const {unit, version} = await resolveSerialUnit(db, session, tenantId, rawSerial, {
            productId: line.productId,
            lotId: allocation.lotId,
            expectedStatus: 'InStock',
          });
          const key = unit.serialNormalized;
          if (usedSerials.has(key)) throw new AppError(400, 'Invalid or duplicate serial.');
          usedSerials.add(key);

          await transitionSerialUnit(db, session, unit._id, {
            transition: 'Sale',
            expected: {
              tenantId,
              productId: line.productId,
              lotId: allocation.lotId,
              status: 'InStock',
              version,
            },
            nextState: {
              status: 'Sold',
              soldAt: now,
              invoiceId: draft._id,
              soldInvoiceId: draft._id,
              invoiceLineId: line.lineId,
            },
          });
        }
        stockMovements.push({_id: uid('STM'), tenantId, productId: line.productId!, lotId: allocation.lotId,
          date: draft.invoiceDate, type: 'Sale', qty: -allocation.quantity, onHandDelta: -allocation.quantity,
          sellableDelta: -allocation.quantity, soldDelta: allocation.quantity, reference: draft._id,
          invoiceId: draft._id, invoiceLineId: line.lineId, createdAt: now, createdBy: identity.userId});
      }
      line.costOfGoodsPaise = productLineCostPaise;
      line.calculatedProfitPaise = line.taxableBasePaise - productLineCostPaise;
      invoiceCostPaise += productLineCostPaise;
    }
    if (stockMovements.length) await col(db, 'stockMovements').insertMany(stockMovements, {session});
    const calculatedProfitPaise = hasUnknownDirectCost
      ? null
      : lines.reduce((sum, line) => sum + (line.calculatedProfitPaise || 0), 0);
    const settlement = await settleInvoiceOnIssue(db, identity, session, {...draft, totalPaise: totals.totalPaise}, input);
    const year = deriveFinancialYear(draft.invoiceDate);
    let invoiceNumber: string;
    if (draft.numberReuse) {
      const original = await col(db, 'invoices').findOne({_id: draft.replacesInvoiceId, tenantId}, {session});
      if (!original || original.replacementInvoiceId !== draft._id || original.customerId !== draft.customerId ||
          original.invoiceKind !== draft.invoiceKind || isNonGstInvoice(original.issuedSnapshot?.lines || original.lines || []) !== isNonGstInvoice(lines) ||
          original.invoiceNumber !== draft.numberReuse.number ||
          !canReuseCancelledNumber(original, year)) throw new AppError(409, 'The original invoice number can no longer be reused. Confirm the original sales/service and Non-GST classification.');
      const transferred = await col(db, 'invoices').updateOne({_id: original._id, tenantId,
        version: original.version, replacementInvoiceId: draft._id, invoiceNumber: original.invoiceNumber, isCancelled: true},
      {$unset: {invoiceNumber: ''}, $set: {archivedInvoiceNumber: original.invoiceNumber, numberReusedByInvoiceId: draft._id,
        updatedAt: now, updatedBy: identity.userId}, $inc: {version: 1}}, {session});
      if (transferred.matchedCount !== 1) throw new AppError(409, 'Original invoice number changed. Reload before issuing.');
      invoiceNumber = draft.numberReuse.number;
    } else {
      const series = invoiceSeriesFor(draft.invoiceKind, lines);
      invoiceNumber = await nextTenantSequence(db, tenantId, series.type, year, series.prefix, session);
    }
    const sellerSnapshot = Object.fromEntries(['name','phone','email','address','gst','bank','account','ifsc','declaration','logoFileId'].map(key => [key, seller[key] ?? '']));
    const publicIssuedLines = withoutPrivateProfitFields({lines}).lines;
    const issuedSnapshot = {invoiceDiscountPaise: draft.invoiceDiscountPaise, invoiceDiscountBps: draft.invoiceDiscountBps, discountLabel: draft.discountLabel, schemaVersion: 1, invoiceNumber, invoiceDate: draft.invoiceDate, dueDate: draft.dueDate,
      seller: sellerSnapshot, customer: draft.customerSnapshot, billTo: draft.billTo, shipTo: draft.shipTo,
      invoiceKind: draft.invoiceKind, businessCategory: draft.businessCategory,
      inclusive: draft.inclusive, taxMode: draft.taxMode, placeOfSupply: draft.placeOfSupply,
      templateId: draft.templateId, templateRevision: draft.templateRevision, template: template.snapshot,
      orderReference: draft.orderReference, deliveryNote: draft.deliveryNote, dispatchThrough: draft.dispatchThrough,
      notes: draft.notes, lines: publicIssuedLines, ...totals};
    const updated = await col<InvoiceDocument>(db, 'invoices').updateOne({_id: draft._id, tenantId, status: 'Draft', version: input.expectedVersion},
      {$set: {status: 'Issued', invoiceNumber, financialYear: deriveFinancialYear(draft.invoiceDate), issuedAt: now,
        issuedBy: identity.userId, lines, ...totals, originalTotalPaise: totals.totalPaise,
        allocatedReceiptPaise: settlement.receiptApplied, allocatedAdvancePaise: settlement.advanceUsed,
        allocatedCreditPaise: 0, allocatedPaidPaise: settlement.receiptApplied + settlement.advanceUsed,
        duePaise: settlement.duePaise, issuedSnapshot,
        inventoryCostPaise: invoiceCostPaise, calculatedProfitPaise,
        profitCalculationStatus: calculatedProfitPaise === null ? 'PendingDirectCost' : 'Automatic',
        paymentStatus: settlement.duePaise === 0 ? 'Paid' : settlement.duePaise < totals.totalPaise ? 'PartlyPaid' : 'Unpaid',
        updatedAt: now, updatedBy: identity.userId}, $inc: {version: 1}}, {session});
    if (updated.matchedCount !== 1) throw new AppError(409, 'Draft changed during issue.');

    if (draft.serviceJobId) {
      await col(db, 'serviceJobs').updateOne(
        {_id: draft.serviceJobId, tenantId},
        {
          $set: {
            invoiceId: draft._id,
            status: linkedServiceJob?.status === 'Delivered' ? 'Delivered' : 'ReadyForDelivery',
            updatedAt: now,
            updatedBy: identity.userId,
          },
          $inc: {version: 1},
        },
        {session}
      );
    }
    if (draft.enquiryId) {
      await col(db, 'enquiries').updateOne(
        {_id: draft.enquiryId, tenantId},
        {
          $set: {
            status: 'Converted',
            convertedInvoiceId: draft._id,
            updatedAt: now,
            updatedBy: identity.userId,
          },
          $inc: {version: 1},
        },
        {session}
      );
    }

    const warrantyDocuments: any[] = [];
    for (const line of lines) {
      if (!line.warrantyMonths) continue;
      if (line.lineType === 'ConsumedPart') {
        const serials = line.serials || [];
        const units = serials.length > 0 ? serials.map(serial => ({serial, quantity: 1})) : [{serial: null, quantity: line.quantity}];
        for (const unit of units) {
          warrantyDocuments.push({
            _id: uid('WAR'),
            tenantId,
            invoiceId: draft._id,
            invoiceNumber,
            invoiceLineId: line.lineId,
            customerId: draft.customerId,
            customerSnapshot: draft.customerSnapshot,
            productId: line.productId,
            productSnapshot: line.productSnapshot,
            serviceId: undefined,
            serviceJobId: draft.serviceJobId || line.serviceJobId,
            ...unit,
            serialNumber: unit.serial ?? undefined,
            startDate: draft.invoiceDate,
            endDate: addWarrantyMonths(draft.invoiceDate, line.warrantyMonths),
            warrantyMonths: line.warrantyMonths,
            status: 'Active',
            version: 1,
            attachmentIds: [],
            createdAt: now,
            createdBy: identity.userId,
          });
        }
        continue;
      }
      const units = line.lineType === 'Product' && line.productSnapshot?.isSerialTracked
        ? line.stockAllocations!.flatMap(a => a.serials.map(serial => ({serial, quantity: 1})))
        : [{serial: null, quantity: line.quantity}];
      for (const unit of units) warrantyDocuments.push({_id: uid('WAR'), tenantId,
        invoiceId: draft._id, invoiceNumber, invoiceLineId: line.lineId, customerId: draft.customerId,
        customerSnapshot: draft.customerSnapshot, productId: line.productId,
        productSnapshot: line.productSnapshot, serviceId: line.serviceId, ...unit,
        serialNumber: unit.serial ?? undefined, startDate: draft.invoiceDate,
        endDate: addWarrantyMonths(draft.invoiceDate, line.warrantyMonths), warrantyMonths: line.warrantyMonths,
        status: 'Active', version: 1, attachmentIds: [], createdAt: now, createdBy: identity.userId});
    }
    if (warrantyDocuments.length) await col(db, 'warranties').insertMany(warrantyDocuments, {session});
    if (draft.sourceQuotationId) {
      const r = await col(db, 'quotations').updateOne({_id: draft.sourceQuotationId, tenantId,
        convertedToInvoiceId: draft._id, status: {$in: eligibleQuotationStatuses}},
        {$set: {status: 'Converted', updatedAt: now, updatedBy: identity.userId}, $inc: {version: 1}}, {session});
      if (r.matchedCount !== 1) throw new AppError(409, 'Quotation changed during issue.');
    }
    await recordAudit(db, {identity, action: 'invoice.issue', entityType: 'invoice', entityId: draft._id,
      detail: `Issued ${invoiceNumber}; due ${settlement.duePaise} paise`,
      after: {invoiceNumber, reusedFromInvoiceId: draft.numberReuse ? draft.replacesInvoiceId : undefined, totalPaise: totals.totalPaise, duePaise: settlement.duePaise,
        receiptId: settlement.receiptId, advanceUsedPaise: settlement.advanceUsed,
        creditLimitOverride: input.creditLimitOverride, creditLimitOverrideReason: input.creditLimitOverrideReason}}, session);
    return {invoiceId: draft._id, invoiceNumber, totalPaise: totals.totalPaise, duePaise: settlement.duePaise, receiptId: settlement.receiptId};
  });
}

// 6. List Invoices / Quotations
export function buildSalesFilter(identity: Identity, raw: unknown, kind: 'invoices' | 'quotations') {
  const params = SalesListQuerySchema.parse(raw);
  const allowed = kind === 'invoices' ? ['Draft', 'Issued', 'Cancelled'] : ['Draft', 'Sent', 'Accepted', 'Rejected', 'Converted', 'Expired'];
  if (params.status && !allowed.includes(params.status)) throw new AppError(400, 'Invalid document status for this list.');
  const filter: Record<string, any> = {tenantId: identity.tenantId};
  if (params.status) filter.status = params.status;
  if (kind === 'invoices' && params.status === 'Issued') filter.isCancelled = {$ne: true};
  if (kind === 'invoices' && params.status === 'Cancelled') {
    delete filter.status;
    filter.$and = [{$or: [{status: 'Cancelled'}, {status: 'Issued', isCancelled: true}]}];
  }
  if (params.customerId) filter.customerId = params.customerId;
  if (kind === 'invoices' && params.paymentStatus) filter.paymentStatus = params.paymentStatus;
  if (kind === 'invoices' && params.businessCategory) filter.businessCategory = params.businessCategory;
  if (kind === 'invoices' && params.taxMode) filter.taxMode = params.taxMode;
  if (params.dateFrom || params.dateTo) filter[kind === 'invoices' ? 'invoiceDate' : 'quotationDate'] = {
    ...(params.dateFrom && {$gte: params.dateFrom}), ...(params.dateTo && {$lte: params.dateTo})};
  if (params.hasDue === 'true') {
    if (kind !== 'invoices' || (params.status && params.status !== 'Issued')) throw new AppError(400, 'Only issued invoices have outstanding dues.');
    filter.status = 'Issued'; filter.isCancelled = {$ne: true}; filter.duePaise = {$gt: 0};
  }
  if (params.search) {
    const escaped = params.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [{[kind === 'invoices' ? 'invoiceNumber' : 'quotationNumber']: {$regex: escaped, $options: 'i'}},
      ...(kind === 'invoices' ? [{archivedInvoiceNumber: {$regex: escaped, $options: 'i'}}] : []),
      {'customerSnapshot.name': {$regex: escaped, $options: 'i'}},
      {'customerSnapshot.phone': {$regex: escaped, $options: 'i'}}];
  }
  return {filter, page: params.page, limit: params.limit};
}

const quotationListProjection = {
  quotationNumber: 1, quotationDate: 1, validUntil: 1, customerId: 1,
  'customerSnapshot.name': 1, businessCategory: 1, status: 1, totalPaise: 1, version: 1,
};

const salesListProjection = {
  createdAt: 1, invoiceNumber: 1, archivedInvoiceNumber: 1, invoiceDate: 1, dueDate: 1, customerId: 1,
  'customerSnapshot.name': 1, invoiceKind: 1, businessCategory: 1, status: 1, isCancelled: 1, cancelledAt: 1,
  totalPaise: 1, originalTotalPaise: 1, adjustmentTotalPaise: 1, creditedReturnPaise: 1, duePaise: 1,
  allocatedPaidPaise: 1, allocatedReceiptPaise: 1, allocatedAdvancePaise: 1, allocatedCreditPaise: 1,
  'lines.quantity': 1, 'lines.returnedQuantity': 1,
};

async function listSalesDocuments(db: Db, identity: Identity, raw: unknown, kind: 'invoices' | 'quotations', listView = false, cursor?: string) {
  const {filter, page, limit} = buildSalesFilter(identity, raw, kind);
  const compact = listView && kind === 'invoices';
  const pageFilter = {...filter};
  if (cursor) {
    let position: {date: string; created: Date; id: string};
    try {
      if (!compact || !/^[A-Za-z0-9_-]{1,300}$/.test(cursor)) throw new Error();
      const [date, timestamp, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
      const created = new Date(timestamp);
      if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
          !Number.isSafeInteger(timestamp) || !Number.isFinite(created.getTime()) ||
          typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error();
      position = {date, created, id};
    } catch {
      throw new AppError(400, 'Invalid invoice page. Return to page one and try again.');
    }
    const {date, created, id} = position;
    pageFilter.$and = [...(filter.$and || []), {$or: [
      {invoiceDate: {$lt: date}},
      {invoiceDate: date, createdAt: {$lt: created}},
      {invoiceDate: date, createdAt: null},
      {invoiceDate: date, createdAt: created, _id: {$lt: id}},
    ]}];
  }
  const [pageItems, total] = await Promise.all([
    col(db, kind).find(pageFilter, listView ? {projection: kind === 'invoices' ? salesListProjection : quotationListProjection} : {})
      .sort({[kind === 'invoices' ? 'invoiceDate' : 'quotationDate']: -1, createdAt: -1, _id: -1})
      .skip(cursor ? 0 : (page - 1) * limit).limit(compact ? limit + 1 : limit).toArray(),
    col(db, kind).countDocuments(filter),
  ]);
  const items = pageItems.slice(0, limit);
  const last = items.at(-1);
  const lastTimestamp = last?.createdAt?.getTime?.();
  const nextCursor = compact && pageItems.length > limit && Number.isSafeInteger(lastTimestamp) && typeof last?.invoiceDate === 'string'
    ? Buffer.from(JSON.stringify([last.invoiceDate, lastTimestamp, last._id])).toString('base64url')
    : null;
  const publicAdjustments = kind === 'invoices' && !listView ? await getPublicInvoiceAdjustments(db, identity.tenantId, items.map(item => item._id)) : [];
  const normalizedItems = kind === 'invoices' ? items.map(item => ({...item, paymentStatus: invoicePaymentStatus(item as any),
    ...(!listView ? {invoiceAdjustments: publicAdjustments.filter(row => row.invoiceId === item._id)} : {})})) : items;
  const visibleItems = hasProfitAccess(identity) ? normalizedItems : normalizedItems.map(item => withoutPrivateProfitFields(item));
  return {items: visibleItems, total, page, limit, totalPages: Math.ceil(total / limit), nextCursor};
}

export const listInvoices = (db: Db, identity: Identity, raw: unknown, listView = false, cursor?: string) => listSalesDocuments(db, identity, raw, 'invoices', listView, cursor);
export const listQuotations = (db: Db, identity: Identity, raw: unknown, listView = false) => listSalesDocuments(db, identity, raw, 'quotations', listView);

// 7. Get Invoice
export async function getInvoice(db: Db, identity: Identity, invoiceId: string, view: 'full' | 'workspace' | 'invoice' = 'full') {
  const scope = {tenantId: identity.tenantId, invoiceId};
  const [invoice, receipts, warranties, invoiceAdjustments, receiptGate] = await Promise.all([
    col<InvoiceDocument>(db, 'invoices').findOne({_id: invoiceId, tenantId: identity.tenantId}),
    view === 'invoice' ? Promise.resolve([]) : col(db, 'customerReceipts').find({
      tenantId: identity.tenantId,
      $or: [
        {invoiceId},
        {allocations: {$elemMatch: {targetType: 'Invoice', targetId: invoiceId}}},
      ],
    }).sort({date: -1, createdAt: -1}).limit(50).toArray(),
    view === 'full'
      ? col(db, 'warranties').find(scope).sort({createdAt: -1}).limit(50).toArray()
      : Promise.resolve([]),
    getPublicInvoiceAdjustments(db, identity.tenantId, [invoiceId]),
    view === 'invoice' ? Promise.resolve(null) : col(db, 'businessDayGates').findOne({tenantId: identity.tenantId}, {projection: {closedThrough: 1}}),
  ]);
    if (!invoice) throw new AppError(404, 'Invoice not found.');
    const normalized = {...invoice, invoiceNumber: invoice.invoiceNumber || invoice.archivedInvoiceNumber, paymentStatus: invoicePaymentStatus(invoice as any), invoiceAdjustments};
    return {invoice: hasProfitAccess(identity) ? normalized : withoutPrivateProfitFields(normalized), receipts: receipts.map(receipt => ({...receipt, accountEditable: !receipt.isReversed && receipt.date <= todayInKolkata() && (!receiptGate?.closedThrough || receipt.date > receiptGate.closedThrough)})), warranties};
}

// 8. Get Quotation
export async function getQuotation(db: Db, identity: Identity, quotationId: string) {
  const quotation = await col<QuotationDocument>(db, 'quotations').findOne({_id: quotationId, tenantId: identity.tenantId});
  if (!quotation) throw new AppError(404, 'Quotation not found.');
  return {quotation: withoutPrivateProfitFields(quotation)};
}

// 9. Get Sales Summary
export async function getSalesSummary(
  db: Db,
  identity: Identity,
  raw: unknown = {},
  invoicesOnly = false
) {
  const tenantId = identity.tenantId;
  const {filter: matchInvoices} = buildSalesFilter(identity, raw, 'invoices');
  const matchQuotations: any = {tenantId};
  const parsed = SalesListQuerySchema.parse(raw);
  if (parsed.customerId) {
    matchQuotations.customerId = parsed.customerId;
  }

  const [invoicesFacet, quotationsFacet, advancesRes] = await Promise.all([
    col<InvoiceDocument>(db, 'invoices').aggregate([
      {$match: matchInvoices},
      {
        $facet: {
          draftCount: [
            {$match: {status: 'Draft'}},
            {$count: 'count'},
          ],
          issuedCount: [
            {$match: {status: 'Issued', isCancelled: {$ne: true}, cancelledAt: null}},
            {$count: 'count'},
          ],
          cancelledCount: [
            {$match: {$or: [
              {status: 'Cancelled', invoiceNumber: {$type: 'string', $gt: ''}},
              {status: 'Issued', $or: [{isCancelled: true}, {cancelledAt: {$ne: null}}]},
            ]}},
            {$count: 'count'},
          ],
          totals: [
            {$match: {status: 'Issued'}},
            {
              $group: {
                _id: null,
                totalSalesPaise: {$sum: '$totalPaise'},
                totalPaidPaise: {$sum: '$allocatedPaidPaise'},
                totalDuePaise: {$sum: '$duePaise'},
              },
            },
          ],
          unpaidDue: [
            {$match: {status: 'Issued', duePaise: {$gt: 0}}},
            {$group: {_id: null, count: {$sum: 1}, sum: {$sum: '$duePaise'}}},
          ],
        },
      },
    ]).next(),
    invoicesOnly ? Promise.resolve(null) : col<QuotationDocument>(db, 'quotations').aggregate([
      {$match: matchQuotations},
      {
        $facet: {
          draftCount: [{$match: {status: 'Draft'}}, {$count: 'count'}],
          sentCount: [{$match: {status: 'Sent'}}, {$count: 'count'}],
          convertedCount: [{$match: {status: 'Converted'}}, {$count: 'count'}],
          expiredCount: [{$match: {status: 'Expired'}}, {$count: 'count'}],
          pipelineTotals: [
            {$match: {status: {$in: ['Draft', 'Sent', 'Accepted']}}},
            {$group: {_id: null, totalQuotedPaise: {$sum: '$totalPaise'}}},
          ],
        },
      },
    ]).next(),
    col(db, 'customerAdvances').aggregate([
      {$match: {tenantId, ...(parsed.customerId ? {customerId: parsed.customerId} : {}), status: {$in: ['Available', 'PartlyConsumed']}}},
      {$group: {_id: null, totalRemainingPaise: {$sum: '$remainingAmountPaise'}}},
    ]).next(),
  ]);

  const invTotals = invoicesFacet?.totals?.[0] || {totalSalesPaise: 0, totalPaidPaise: 0, totalDuePaise: 0};
  const unpaidDue = invoicesFacet?.unpaidDue?.[0] || {count: 0, sum: 0};

  return {
    invoices: {
      draftCount: invoicesFacet?.draftCount?.[0]?.count ?? 0,
      issuedCount: invoicesFacet?.issuedCount?.[0]?.count ?? 0,
      cancelledCount: invoicesFacet?.cancelledCount?.[0]?.count ?? 0,
      totalSalesPaise: invTotals.totalSalesPaise,
      totalPaidPaise: invTotals.totalPaidPaise,
      totalDuePaise: invTotals.totalDuePaise,
      grossTotalPaise: invTotals.totalSalesPaise,
      paidPaise: invTotals.totalPaidPaise,
      duePaise: invTotals.totalDuePaise,
      unpaidCount: unpaidDue.count,
      unpaidDuePaise: unpaidDue.sum,
    },
    quotations: {
      draftCount: quotationsFacet?.draftCount?.[0]?.count ?? 0,
      sentCount: quotationsFacet?.sentCount?.[0]?.count ?? 0,
      convertedCount: quotationsFacet?.convertedCount?.[0]?.count ?? 0,
      expiredCount: quotationsFacet?.expiredCount?.[0]?.count ?? 0,
      totalQuotedPaise: quotationsFacet?.pipelineTotals?.[0]?.totalQuotedPaise ?? 0,
    },
    totalCustomerAdvanceAvailablePaise: advancesRes?.totalRemainingPaise ?? 0,
    advances: {availablePaise: advancesRes?.totalRemainingPaise ?? 0},
  };
}
