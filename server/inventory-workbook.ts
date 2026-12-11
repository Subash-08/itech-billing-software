import 'server-only';
import type ExcelJS from 'exceljs';
import type {Document, Filter} from 'mongodb';
import {AppError, database, mongo} from './db';
import type {
  PurchaseDocument,
  StockLotDocument,
  SupplierAllocationDocument,
  SupplierAdvanceDocument,
  SupplierCreditNoteDocument,
  SupplierPaymentDocument,
  SupplierRefundDocument,
  SupplierReturnDocument,
} from './purchase-schema';
import type {Identity} from './security';
import type {SerialUnitDocument} from './serial-identity';

type Query = {
  q: string;
  category: string;
  status: 'Active' | 'Archived' | 'All';
  stock: 'All stock' | 'Low stock' | 'Used';
  productIds: string[];
};

interface ProductRecord {
  _id: string;
  name: string;
  description?: string;
  category?: string;
  brand?: string;
  model?: string;
  condition?: string;
  hsn?: string;
  costPaise?: number;
  sellingPricePaise?: number;
  priceEntryMode?: string;
  taxBasisPoints?: number;
  low?: number;
  warranty?: number;
  preferredSupplierId?: string;
  isSerialTracked?: boolean;
  status?: string;
}

interface SupplierRecord {
  _id: string;
  name: string;
  phone?: string;
  gst?: string;
  email?: string;
  address?: string;
  paymentTermsDays?: number;
  status?: string;
}

interface OpeningPayable {
  _id: string;
  supplierId: string;
  reference: string;
  date: string;
  originalAmountPaise?: number;
  amountPaise: number;
  remainingAmountPaise: number;
  status: string;
}

type Settlement = {Payment: number; Advance: number; CreditNote: number};

const rowLimit = 15000;
const rupees = (paise: number | undefined) => typeof paise === 'number' ? paise / 100 : '';
const iso = (value: Date | undefined) => value instanceof Date ? value.toISOString() : '';
const quantity = (value: number | undefined) => value ?? 0;
const postedStatuses = new Set(['Posted', 'Credited', 'FullyCredited']);
const balanceKey = (targetId: string, lineId?: string) => JSON.stringify([targetId, lineId ?? '']);

function addSheet(workbook: ExcelJS.Workbook, name: string, headers: string[]) {
  const sheet = workbook.addWorksheet(name, {views: [{state: 'frozen', ySplit: 1}]});
  sheet.columns = headers.map(header => ({
    header,
    width: Math.max(15, Math.min(38, header.length + 4)),
    ...(header.endsWith('(INR)') ? {style: {numFmt: '#,##0.00'}} : {}),
  }));
  const heading = sheet.getRow(1);
  heading.font = {bold: true, color: {argb: 'FFFFFFFF'}};
  heading.fill = {type: 'pattern', pattern: 'solid', fgColor: {argb: 'FF233551'}};
  sheet.autoFilter = {from: {row: 1, column: 1}, to: {row: 1, column: headers.length}};
  return sheet;
}

/** Read a point-in-time report so its bill balances and allocations reconcile. */
export async function inventoryWorkbook(workbook: ExcelJS.Workbook, identity: Identity, query: Query) {
  const db = await database();
  const session = (await mongo()).startSession({snapshot: true});
  const tenantId = identity.tenantId;
  async function rows<T extends Document>(
    collection: string,
    filter: Filter<T> = {},
    sort: Record<string, 1 | -1> = {_id: 1},
  ): Promise<T[]> {
    const query = {...filter, tenantId} as Filter<T>;
    const records = await db.collection<T>(collection).find(query, {session}).sort(sort).limit(rowLimit + 1).toArray();
    if (records.length > rowLimit) {
      throw new AppError(400, 'This report is too large for a single download. Filter by product or category.');
    }
    return records as T[];
  }
  try {
    const selectedIds = [...new Set(query.productIds)];
    const hasSelection = selectedIds.length > 0;
    const scopeAll = !hasSelection && !query.q && query.category === 'All' && query.status === 'All' && query.stock === 'All stock';
    const productFilter: Filter<ProductRecord> = {};
    if (hasSelection) productFilter._id = {$in: selectedIds};
    else {
      if (query.status !== 'All') productFilter.status = query.status;
      if (query.category !== 'All') productFilter.category = query.category;
      if (query.stock === 'Used') productFilter.condition = 'Used';
      if (query.q) {
        const search = new RegExp(query.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        productFilter.$or = ['name', 'brand', 'model', 'hsn', 'description'].map(field => ({[field]: search}));
      }
    }
    const candidates = await rows<ProductRecord>('products', productFilter, {name: 1, _id: 1});
    if (hasSelection && candidates.length !== selectedIds.length) {
      throw new AppError(404, 'A selected product could not be found in your company.');
    }
    const candidateLots = await rows<StockLotDocument>('stockLots', {productId: {$in: candidates.map(product => product._id)}});
    const stock = new Map<string, {sellable: number; reserved: number; defective: number}>();
    for (const lot of candidateLots) {
      const totals = stock.get(lot.productId) ?? {sellable: 0, reserved: 0, defective: 0};
      totals.sellable += quantity(lot.quantitySellable ?? lot.quantityRemaining);
      totals.reserved += quantity(lot.quantityReserved);
      totals.defective += quantity(lot.quantityDefective);
      stock.set(lot.productId, totals);
    }

    const products = !hasSelection && query.stock === 'Low stock'
      ? candidates.filter(product => (stock.get(product._id)?.sellable ?? 0) <= (product.low ?? 2))
      : candidates;
    const productIds = products.map(product => product._id);
    const productSet = new Set(productIds);
    const lots = candidateLots.filter(lot => productSet.has(lot.productId));
    const serials = await rows<SerialUnitDocument>('serialUnits', {productId: {$in: productIds}});
    const lotsById = new Map(lots.map(lot => [lot._id, lot]));
    const purchaseIdsFromLots = [...new Set(lots.flatMap(lot => lot.purchaseId ? [lot.purchaseId] : []))];
    const purchases = await rows<PurchaseDocument>('purchases', scopeAll ? {} : {
      $or: [{'lines.productId': {$in: productIds}}, {_id: {$in: purchaseIdsFromLots}}],
    }, {orderDate: -1, _id: 1});
    const purchaseById = new Map(purchases.map(purchase => [purchase._id, purchase]));
    const supplierIdsFromProducts = [...new Set([
      ...products.flatMap(product => product.preferredSupplierId ? [product.preferredSupplierId] : []),
      ...purchases.map(purchase => purchase.supplierId),
    ])];
    const supplierScope = scopeAll ? {} : {supplierId: {$in: supplierIdsFromProducts}};
    const openingPayables = await rows<OpeningPayable>('openingPayables', supplierScope, {date: -1, _id: 1});
    const allocations = await rows<SupplierAllocationDocument>('supplierAllocations', {
      $or: [
        {targetType: 'PurchaseLine', targetId: {$in: purchases.map(purchase => purchase._id)}},
        {targetType: 'OpeningPayable', targetId: {$in: openingPayables.map(payable => payable._id)}},
      ],
    }, {effectiveDate: -1, _id: 1});
    const payments = await rows<SupplierPaymentDocument>('supplierPayments', supplierScope, {date: -1, _id: 1});
    const credits = await rows<SupplierCreditNoteDocument>('supplierCreditNotes', supplierScope, {date: -1, _id: 1});
    const advances = await rows<SupplierAdvanceDocument>('supplierAdvances', supplierScope, {createdAt: -1, _id: 1});
    const refunds = await rows<SupplierRefundDocument>('supplierRefunds', supplierScope, {date: -1, _id: 1});
    const returns = await rows<SupplierReturnDocument>('supplierReturns', supplierScope, {date: -1, _id: 1});
    const suppliers = await rows<SupplierRecord>('suppliers', scopeAll ? {} : {_id: {$in: supplierIdsFromProducts}}, {name: 1, _id: 1});
    const nameBySupplier = new Map(suppliers.map(supplier => [supplier._id, supplier.name]));
    const nameByProduct = new Map(products.map(product => [product._id, product.name]));
    const supplierName = (id: string | undefined) => id ? nameBySupplier.get(id) ?? id : '';
    const company = await db.collection('companySettings').findOne({tenantId}, {session, projection: {name: 1}});
    const allocationByTarget = new Map<string, Settlement>();
    const allocationByLine = new Map<string, Settlement>();
    for (const allocation of allocations) {
      const signedAmount = (allocation.isReversal ? -1 : 1) * allocation.amountPaise;
      for (const [totals, key] of [
        [allocationByTarget, allocation.targetId],
        [allocationByLine, balanceKey(allocation.targetId, allocation.purchaseLineId)],
      ] as const) {
        const sum = totals.get(key) ?? {Payment: 0, Advance: 0, CreditNote: 0};
        sum[allocation.sourceType] += signedAmount;
        totals.set(key, sum);
      }
    }

    const info = addSheet(workbook, 'Report details', ['Field', 'Value']);
    info.getColumn(2).width = 95;
    info.getColumn(2).alignment = {wrapText: true};
    info.addRows([
      ['Company', company?.name ?? ''],
      ['Generated at (UTC)', new Date().toISOString()],
      ['Scope', hasSelection ? 'Selected products' : scopeAll ? 'All products and suppliers' : 'Matching products'],
      ['Search', hasSelection ? '' : query.q],
      ['Category', hasSelection ? '' : query.category],
      ['Product status', hasSelection ? '' : query.status],
      ['Stock filter', hasSelection ? '' : query.stock],
      ['Product count', products.length],
      ['Purchase scope', 'Purchase Items lists matching product lines. Supplier Bills lists the full value of each linked bill once.'],
      ['Supplier scope', 'Opening payables, payments, credits, advances, refunds and returns include account history for the suppliers in scope. These are supplier-wide amounts.'],
      ['Payments and balances', 'Payment allocations and advance allocations reduce balances. The Payments tab contains actual disbursements. Credits are separate. Unapplied supplier credit is not deducted from current bill balances.'],
      ['Opening lots', 'Historical supplier is unknown unless a purchase record is linked. Preferred supplier is a catalogue setting.'],
    ]);

    const productSheet = addSheet(workbook, 'Products', [
      'Product ID', 'Name', 'Description', 'Category', 'Brand', 'Model', 'Condition', 'HSN', 'GST (%)',
      'Catalogue cost incl GST (INR)', 'Selling price incl GST (INR)', 'Price entry mode',
      'Tracking', 'Warranty months', 'Low-stock threshold', 'Status', 'Preferred supplier ID', 'Preferred supplier',
      'Available', 'Reserved', 'Defective', 'On hand',
    ]);
    for (const product of products) {
      const totals = stock.get(product._id) ?? {sellable: 0, reserved: 0, defective: 0};
      productSheet.addRow([product._id, product.name, product.description, product.category, product.brand, product.model,
        product.condition, product.hsn, typeof product.taxBasisPoints === 'number' ? product.taxBasisPoints / 100 : '',
        rupees(product.costPaise), rupees(product.sellingPricePaise), product.priceEntryMode,
        product.isSerialTracked ? 'Serial' : 'Quantity', product.warranty, product.low, product.status,
        product.preferredSupplierId, supplierName(product.preferredSupplierId), totals.sellable, totals.reserved, totals.defective,
        totals.sellable + totals.reserved + totals.defective]);
    }

    const lotSheet = addSheet(workbook, 'Stock lots', [
      'Lot ID', 'Product ID', 'Product', 'Source type', 'Source reference', 'Received date', 'Purchase ID', 'Purchase line ID',
      'Receipt ID', 'Actual supplier ID', 'Actual supplier', 'Economic cost basis', 'Unit cost (INR)', 'Original lot cost (INR)',
      'Received', 'Available', 'Reserved', 'Defective', 'Sold', 'Returned', 'Removed',
    ]);
    for (const lot of lots) {
      const purchase = lot.purchaseId ? purchaseById.get(lot.purchaseId) : undefined;
      lotSheet.addRow([lot._id, lot.productId, nameByProduct.get(lot.productId), lot.lotType, lot.sourceReference, lot.receivedDate,
        lot.purchaseId, lot.purchaseLineId, lot.purchaseReceiptId, purchase?.supplierId,
        purchase ? purchase.supplierSnapshot?.name || supplierName(purchase.supplierId) : 'Unknown',
        lot.costBasis ?? 'LegacyUnitCost', rupees(lot.costPaise), rupees(lot.costTotalPaise), lot.quantityReceived,
        lot.quantitySellable ?? lot.quantityRemaining, lot.quantityReserved, lot.quantityDefective, lot.quantitySold, lot.quantityReturned,
        lot.quantityRemoved]);
    }
    const serialSheet = addSheet(workbook, 'Serial numbers', ['Serial ID', 'Serial number', 'Product ID', 'Product', 'Lot ID', 'Purchase ID', 'Status']);
    for (const serial of serials) {
      serialSheet.addRow([serial._id, serial.serialOriginal, serial.productId, nameByProduct.get(serial.productId),
        serial.lotId, lotsById.get(serial.lotId)?.purchaseId, serial.status]);
    }

    const items = addSheet(workbook, 'Purchase items', [
      'Purchase ID', 'Purchase number', 'Line ID', 'Product ID', 'Product', 'Supplier ID', 'Supplier', 'Ordered', 'Received', 'Returned',
      'Unit bill cost (INR)', 'Taxable (INR)', 'GST (INR)', 'Line total (INR)', 'Payment applied (INR)', 'Advance applied (INR)',
      'Total paid allocations (INR)', 'Credits applied (INR)', 'Line amount due (INR)', 'Bill status',
    ]);
    const bills = addSheet(workbook, 'Supplier bills', [
      'Record type', 'Bill ID', 'Bill reference', 'Supplier bill reference', 'Supplier ID', 'Supplier', 'Bill date', 'Due date', 'Status',
      'Whole bill amount (INR)', 'Payment applied (INR)', 'Advance applied (INR)', 'Total paid allocations (INR)',
      'Credits applied (INR)', 'Whole bill due (INR)',
    ]);
    let lineCount = 0;
    for (const purchase of purchases) {
      const supplier = purchase.supplierSnapshot?.name || supplierName(purchase.supplierId);
      const applied = allocationByTarget.get(purchase._id);
      const posted = postedStatuses.has(purchase.billStatus);
      bills.addRow(['Purchase', purchase._id, purchase.purchaseNumber, purchase.supplierInvoiceNumber, purchase.supplierId, supplier,
        purchase.supplierInvoiceDate || purchase.postingDate || purchase.orderDate, purchase.dueDate, purchase.billStatus,
        rupees(purchase.totalPaise), rupees(applied?.Payment), rupees(applied?.Advance),
        rupees(purchase.allocatedPaidPaise), rupees(purchase.creditedLiabilityPaise), posted ? rupees(purchase.duePaise) : '']);
      for (const line of purchase.lines || []) {
        if (line.lineType !== 'Product' || !productSet.has(line.productId)) continue;
        if (++lineCount > rowLimit) throw new AppError(400, 'Too many purchase items. Filter by product or category.');
        const lineApplied = allocationByLine.get(balanceKey(purchase._id, line.lineId));
        items.addRow([purchase._id, purchase.purchaseNumber, line.lineId, line.productId, line.productSnapshot?.name || nameByProduct.get(line.productId),
          purchase.supplierId, supplier, line.quantityOrdered, line.quantityReceived, line.quantityReturned, rupees(line.unitCostPaise),
          rupees(line.taxableBasePaise), rupees(line.taxAmountPaise), rupees(line.totalPaise), rupees(lineApplied?.Payment),
          rupees(lineApplied?.Advance), rupees(line.allocatedPaidPaise), rupees(line.creditedLiabilityPaise),
          posted ? rupees(line.remainingDuePaise) : '', purchase.billStatus]);
      }
    }
    for (const payable of openingPayables) {
      const applied = allocationByTarget.get(payable._id);
      bills.addRow(['Opening payable', payable._id, payable.reference, '', payable.supplierId, supplierName(payable.supplierId),
        payable.date, '', payable.status, rupees(payable.originalAmountPaise ?? payable.amountPaise),
        rupees(applied?.Payment), rupees(applied?.Advance), applied ? rupees(applied.Payment + applied.Advance) : '',
        rupees(applied?.CreditNote), rupees(payable.remainingAmountPaise)]);
    }

    const supplierSheet = addSheet(workbook, 'Suppliers', ['Supplier ID', 'Name', 'Phone', 'Email', 'Address', 'GSTIN', 'Terms days', 'Status']);
    for (const supplier of suppliers) {
      supplierSheet.addRow([supplier._id, supplier.name, supplier.phone, supplier.email, supplier.address, supplier.gst,
        supplier.paymentTermsDays, supplier.status]);
    }
    const transactionSheet = addSheet(workbook, 'Payments and credits', [
      'Type', 'ID', 'Reference', 'Supplier ID', 'Supplier', 'Date', 'Related ID', 'Account or method', 'Status',
      'Original amount (INR)', 'Net cash outflow (INR)', 'Supplier credit remaining (INR)',
    ]);
    const componentsSheet = addSheet(workbook, 'Payment components', [
      'Payment ID', 'Component ID', 'Supplier ID', 'Date', 'Account', 'Method', 'Reference', 'Movement ID',
      'Status', 'Original amount (INR)', 'Net cash outflow (INR)',
    ]);
    let componentCount = 0;
    for (const payment of payments) {
      const methods = [...new Set((payment.components ?? []).map(component => component.account + ' / ' + component.method))].join(', ');
      transactionSheet.addRow(['Payment', payment._id, payment.paymentNumber, payment.supplierId, supplierName(payment.supplierId), payment.date,
        payment.reversalPaymentId, methods, payment.isReversed ? 'Reversed' : 'Active', rupees(payment.totalAmountPaise),
        rupees(payment.isReversed ? 0 : payment.totalAmountPaise), '']);
      for (const component of payment.components ?? []) {
        if (++componentCount > rowLimit) throw new AppError(400, 'Too many payment components. Filter by product or category.');
        componentsSheet.addRow([payment._id, component.componentId, payment.supplierId, payment.date, component.account,
          component.method, component.reference, component.movementId, payment.isReversed ? 'Reversed' : 'Active',
          rupees(component.amountPaise), rupees(payment.isReversed ? 0 : component.amountPaise)]);
      }
    }
    for (const credit of credits) {
      transactionSheet.addRow(['Credit note', credit._id, credit.creditNoteNumber, credit.supplierId, supplierName(credit.supplierId), credit.date,
        credit.purchaseId, '', credit.isReversed ? 'Reversed' : 'Active', rupees(credit.acceptedCreditPaise), '', '']);
    }
    for (const advance of advances) {
      transactionSheet.addRow(['Advance or unapplied credit', advance._id, advance.advanceNumber, advance.supplierId, supplierName(advance.supplierId),
        iso(advance.createdAt), advance.sourceId, advance.sourceType, advance.status, rupees(advance.originalAmountPaise), '', rupees(advance.remainingAmountPaise)]);
    }
    for (const refund of refunds) {
      transactionSheet.addRow(['Supplier refund', refund._id, refund.refundNumber, refund.supplierId, supplierName(refund.supplierId), refund.date,
        refund.advanceId, refund.account, refund.isReversed ? 'Reversed' : 'Active', rupees(refund.amountPaise),
        rupees(refund.isReversed ? 0 : -refund.amountPaise), '']);
    }
    const allocationSheet = addSheet(workbook, 'Payment allocations', [
      'Allocation ID', 'Date', 'Supplier ID', 'Source type', 'Source ID', 'Target type', 'Target ID', 'Purchase line ID',
      'Movement', 'Reverses allocation ID', 'Signed amount (INR)',
    ]);
    for (const allocation of allocations) {
      allocationSheet.addRow([allocation._id, allocation.effectiveDate, allocation.supplierId, allocation.sourceType, allocation.sourceId,
        allocation.targetType, allocation.targetId, allocation.purchaseLineId, allocation.isReversal ? 'Reversal' : 'Allocation',
        allocation.reversesAllocationId, rupees(allocation.amountPaise * (allocation.isReversal ? -1 : 1))]);
    }
    const returnsSheet = addSheet(workbook, 'Supplier returns', [
      'Return ID', 'Date', 'Supplier ID', 'Supplier', 'Purchase ID', 'Purchase line ID', 'Product ID', 'Lot ID', 'Quantity', 'Status',
    ]);
    for (const entry of returns) {
      returnsSheet.addRow([entry._id, entry.date, entry.supplierId, supplierName(entry.supplierId), entry.purchaseId,
        entry.purchaseLineId, entry.productId, entry.lotId, entry.quantity, entry.status]);
    }
  } finally {
    await session.endSession();
  }
}
