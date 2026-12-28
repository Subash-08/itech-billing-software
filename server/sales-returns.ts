import {documentLineLiabilityPaise} from '../lib/document-rounding';
import 'server-only';
import {manualReturnProfit} from '../lib/return-profit-review';
import {Db, ClientSession} from 'mongodb';
import {AppError} from './db';
import {Identity} from './security';
import {recordAudit} from './audit';
import {uid} from '../lib/domain';
import {allocateWarrantyReturn} from '../lib/warranty-coverage';
import {cumulativeCostSlice} from '../lib/pricing-helper';
import {todayInKolkata} from './purchase-schema';
import {canonicalSerialKey, resolveSerialUnit, transitionSerialUnit} from './serial-identity';
import {sumSalePaise, prorateSaleReturnComponents, prorateSaleReturnPaise} from './sales-calculations';
import {
  CreateCustomerReturnSchema,
  CreateCustomerReturnInput,
} from './sales-schema';
import {
  assertSalePostingDay,
} from './sales-posting';
import {
  col,
  nextTenantSequence,
  executeIdempotentTransaction,
} from './purchase-service';
import type {InvoiceDocument} from './sales-service';

export type CustomerReturnDocument = {
  _id: string;
  tenantId: string;
  returnNumber: string;
  invoiceId: string;
  invoiceNumber: string;
  invoiceLineId: string;
  customerId: string;
  customerSnapshot: {
    name: string;
    phone?: string;
  };
  productId?: string;
  productSnapshot?: {
    name: string;
    hsn: string;
  };
  quantity: number;
  serials: string[];
  date: string;
  reason: string;
  stockDisposition: 'RestockSellable' | 'Quarantine' | 'NoStock';
  settlement: 'CustomerCredit' | 'RefundNow';
  taxableBasePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  taxPaise: number;
  refundPaise: number;
  returnedCostPaise?: number;
  profitAdjustmentPaise?: number | null;
  creditToInvoice?: number;
  eligibleRefundPaise?: number;
  lotRestorations?: Array<{lotId: string; qty: number}>;
  creditAdvanceId?: string;
  createdAt: Date;
  createdBy: string;
};

async function calculateCustomerReturnCredit(db: Db, tenantId: string, invoice: InvoiceDocument, line: any, input: {quantity: number}, session?: ClientSession) {
  // Calculate prior returns on this specific line
  const lineKey = line.lineId;
  const priorReturns = await col<CustomerReturnDocument>(db, 'customerReturns')
    .find({tenantId, invoiceId: invoice._id, invoiceLineId: {$in: [line.lineId, line.clientLineKey].filter(Boolean)}}, {session})
    .toArray();

  const alreadyReturnedQuantity = priorReturns.reduce((sum, r) => sum + r.quantity, 0);
  if (alreadyReturnedQuantity + input.quantity > line.quantity) {
    throw new AppError(400, `Return quantity (${input.quantity}) exceeds remaining returnable quantity (${line.quantity - alreadyReturnedQuantity}).`);
  }

  const alreadyCredited = {
    taxableBasePaise: priorReturns.reduce((s, r) => s + (r.taxableBasePaise || 0), 0),
    cgstPaise: priorReturns.reduce((s, r) => s + (r.cgstPaise || 0), 0),
    sgstPaise: priorReturns.reduce((s, r) => s + (r.sgstPaise || 0), 0),
    igstPaise: priorReturns.reduce((s, r) => s + (r.igstPaise || 0), 0),
  };

  // Returns use the corrected entitlement, not the original face value a
  // second time. Document-wide concessions are unambiguous for one line.
  // Mixed-line commercial credits need a reviewed allocation policy first.
  const adjustments = await col(db, 'invoiceAdjustments').find({tenantId, invoiceId: invoice._id}, {session}).toArray();
  if (adjustments.some(adjustment => !Number.isSafeInteger(adjustment.totalPaise)) ||
    adjustments.reduce((sum, adjustment) => sum + adjustment.totalPaise, 0) !== ((invoice as any).adjustmentTotalPaise || 0)) {
    throw new AppError(409, 'Invoice adjustments do not reconcile with its balance. Review correction history before returning stock.');
  }
  if (adjustments.some(adjustment => !adjustment.lineId) && invoice.lines.length !== 1) {
    throw new AppError(409, 'This invoice has a whole-bill adjustment across several items. Reconcile its item-level return values before returning stock.');
  }
  const affectedAdjustments = adjustments.filter(adjustment => !adjustment.lineId || adjustment.lineId === line.lineId);
  const corrected = {
    taxableBasePaise: line.taxableBasePaise || 0, cgstPaise: line.cgstPaise || 0,
    sgstPaise: line.sgstPaise || 0, igstPaise: line.igstPaise || 0, totalPaise: line.totalPaise || 0,
  };
  for (const adjustment of affectedAdjustments) {
    for (const key of Object.keys(corrected) as (keyof typeof corrected)[]) corrected[key] += adjustment[key] || 0;
  }
  if (Object.values(corrected).some(value => !Number.isSafeInteger(value) || value < 0)) {
    throw new AppError(409, 'Corrected item value or tax needs reconciliation before a return.');
  }

  const prorated = prorateSaleReturnComponents({
    original: corrected,
    alreadyCredited,
    originalQuantity: line.quantity,
    alreadyReturnedQuantity,
    returnQuantity: input.quantity,
  });

  const priorReturnedCostPaise = priorReturns.reduce((sum, r) => sum + (r.returnedCostPaise || 0), 0);
  let returnedCostPaise = Number.isSafeInteger(line.costOfGoodsPaise)
    ? prorateSaleReturnPaise({
        originalLineTotalPaise: line.costOfGoodsPaise,
        originalQuantity: line.quantity,
        alreadyReturnedQuantity,
        alreadyCreditedPaise: priorReturnedCostPaise,
        returnQuantity: input.quantity,
      })
    : 0;
  let profitAdjustmentPaise = Number.isSafeInteger(line.costOfGoodsPaise)
    ? -(prorated.taxableBasePaise - returnedCostPaise)
    : null;
  let refundPaise = prorated.totalPaise;
  if (invoice.roundOffPaise && affectedAdjustments.length) {
    throw new AppError(409, 'This corrected item also has invoice rounding. Reconcile the return value before returning stock.');
  }
  if (invoice.roundOffPaise && (invoice.invoiceDiscountBps !== undefined || invoice.roundingPolicy === 'NearestRupee') && invoice.lineTotalPaise > 0) {
    // Distribute the final billed amount across lines, then across partial returns.
    // Cumulative integer division gives the final unit every remaining paise.
    const lineIndex = invoice.lines.indexOf(line);
    const before = invoice.lines.slice(0, lineIndex).reduce((sum: number, item: {totalPaise: number}) => sum + item.totalPaise, 0);
    refundPaise = prorateSaleReturnPaise({
      originalLineTotalPaise: documentLineLiabilityPaise(line.totalPaise, before, invoice.lineTotalPaise, invoice.totalPaise),
      originalQuantity: line.quantity,
      alreadyReturnedQuantity,
      alreadyCreditedPaise: priorReturns.reduce((sum, entry) => sum + entry.refundPaise, 0),
      returnQuantity: input.quantity,
    });
  }

  if (invoice.manualProfitPaise != null) {
    const fullyReturned = invoice.lines.every(item => (item.returnedQuantity || 0) +
      (item.lineId === line.lineId ? input.quantity : 0) >= item.quantity);
    const earlierAdjustments = await col(db, 'manualProfitAdjustments').find({tenantId,
      originalDocumentId: invoice._id}, {session}).toArray();
    profitAdjustmentPaise = manualReturnProfit(invoice.manualProfitPaise, fullyReturned, earlierAdjustments);
  }
  return {lineKey, priorReturns, alreadyReturnedQuantity, prorated, returnedCostPaise, profitAdjustmentPaise, refundPaise};
}

/** Read-only quote; the POST repeats this calculation inside its transaction. */
export async function previewCustomerReturn(db: Db, identity: Identity, raw: unknown) {
  const input = CreateCustomerReturnSchema.pick({invoiceId: true, invoiceLineId: true, quantity: true}).parse(raw);
  const invoice = await col<InvoiceDocument>(db, 'invoices').findOne({_id: input.invoiceId, tenantId: identity.tenantId, status: 'Issued', isCancelled: {$ne: true}});
  if (!invoice) throw new AppError(404, 'Issued invoice not found.');
  const line = invoice.lines.find((row: any) => row.lineId === input.invoiceLineId || row.clientLineKey === input.invoiceLineId);
  if (!line) throw new AppError(404, 'Invoice line not found.');
  const quote = await calculateCustomerReturnCredit(db, identity.tenantId, invoice, line, input);
  const returnedSerials = new Set(quote.priorReturns.flatMap(row => row.serials || []).map(canonicalSerialKey));
  const allocatedSerials: string[] = line.stockAllocations?.flatMap((row: any) => row.serials || []) || [];
  const serials = (allocatedSerials.length ? allocatedSerials : line.serials || []).filter((serial: string) => !returnedSerials.has(canonicalSerialKey(serial)));
  const duePaise = invoice.duePaise || 0;
  return {invoiceId: invoice._id, invoiceLineId: line.lineId, quantity: input.quantity, invoiceVersion: invoice.version,
    invoiceNumber: invoice.invoiceNumber, invoiceDuePaise: duePaise, refundPaise: quote.refundPaise,
    creditToDuePaise: Math.min(quote.refundPaise, duePaise), eligibleSurplusPaise: Math.max(0, quote.refundPaise - duePaise),
    remainingDuePaise: Math.max(0, duePaise - quote.refundPaise),
    returnableQuantity: line.quantity - quote.alreadyReturnedQuantity, serials,
    taxableBasePaise: quote.prorated.taxableBasePaise, taxPaise: quote.prorated.taxPaise};
}

export async function createCustomerReturn(
  db: Db,
  identity: Identity,
  raw: unknown
) {
  const input = CreateCustomerReturnSchema.parse(raw);
  const tenantId = identity.tenantId;

  return executeIdempotentTransaction(
    db,
    identity,
    input.idempotencyKey,
    'createCustomerReturn',
    input.invoiceId,
    input,
    async (session: ClientSession) => {
      await assertSalePostingDay(db, tenantId, input.date, session);

      const invoice = await col<InvoiceDocument>(db, 'invoices').findOne(
        {_id: input.invoiceId, tenantId, status: 'Issued', isCancelled: {$ne: true}},
        {session}
      );
      if (!invoice) throw new AppError(404, 'Issued invoice not found.');
      if (input.expectedInvoiceVersion !== undefined && input.expectedInvoiceVersion !== invoice.version) throw new AppError(409, 'Invoice changed. Refresh the return preview before confirming.');

      // Find the specific line
      const line = (invoice.lines || []).find(
        (l: any) => l.lineId === input.invoiceLineId || l.clientLineKey === input.invoiceLineId
      );
      if (!line) throw new AppError(404, 'Invoice line not found.');

      // Customer financial lock & serialization
      const customer = await col(db, 'customers').findOneAndUpdate(
        {_id: invoice.customerId, tenantId, status: 'Active'},
        {$inc: {financialVersion: 1}},
        {session, returnDocument: 'after'}
      );
      if (!customer) throw new AppError(404, 'Customer not found or archived.');

      const quote = await calculateCustomerReturnCredit(db, tenantId, invoice, line, input, session);
      const {lineKey, priorReturns, alreadyReturnedQuantity, prorated, refundPaise} = quote;
      let returnedCostPaise = quote.returnedCostPaise;
      let profitAdjustmentPaise = quote.profitAdjustmentPaise;
      const now = new Date();
      const year = input.date.slice(0, 4);
      const returnId = uid('CRN');
      const returnNumber = await nextTenantSequence(db, tenantId, 'Return', year, 'RTN', session);

      // Restorations must be backed by this exact invoice line's issued allocations.
      const lotRestorations: Array<{lotId: string; qty: number}> = [];
      const serialDocs: any[] = [];
      const canonicalSerials = (input.serials || []).map(canonicalSerialKey);
      if (new Set(canonicalSerials).size !== canonicalSerials.length) {
        throw new AppError(400, 'Return serial numbers must be distinct.');
      }

      const isPhysical = (line.lineType === 'Product' || line.lineType === 'ConsumedPart') && line.productId;
      const isConsumedPart = line.lineType === 'ConsumedPart';

      if (isPhysical) {
        if (input.stockDisposition === 'NoStock') {
          throw new AppError(400, 'Choose sellable or defective stock for a physical product or consumed part return.');
        }

        const tracked = !!line.productSnapshot?.isSerialTracked;
        if (tracked ? canonicalSerials.length !== input.quantity : canonicalSerials.length !== 0) {
          throw new AppError(400, tracked ? 'Select every returned serial number.' : 'This product does not track serial numbers.');
        }

        let allocations = line.stockAllocations ?? [];
        if (!allocations.length && isConsumedPart) {
          let lotId = line.lotId;
          let sers = line.serials || [];
          if ((!lotId || !sers.length) && line.serviceJobId && line.partId) {
            const jobDoc = await col(db, 'serviceJobs').findOne({_id: line.serviceJobId, tenantId}, {session});
            const partDoc = (jobDoc?.parts || []).find((p: any) => p.partId === line.partId);
            if (partDoc) {
              lotId = lotId || partDoc.lotId;
              if (!sers.length && partDoc.serials?.length) sers = partDoc.serials;
            }
          }
          if (lotId) {
            allocations = [{lotId, quantity: line.quantity, serials: sers}];
          }
        }

        const issuedPerLot = new Map<string, number>();
        const issuedSerialLots = new Map<string, string>();
        for (const allocation of allocations) {
          issuedPerLot.set(allocation.lotId, (issuedPerLot.get(allocation.lotId) ?? 0) + allocation.quantity);
          for (const serial of allocation.serials ?? []) {
            issuedSerialLots.set(canonicalSerialKey(serial), allocation.lotId);
          }
        }

        const returnedPerLot = new Map<string, number>();
        for (const prior of priorReturns) {
          if (!prior.lotRestorations?.length) {
            throw new AppError(409, 'An earlier return has no source-lot history. Reconcile that record before returning more stock.');
          }
          for (const restored of prior.lotRestorations) {
            returnedPerLot.set(restored.lotId, (returnedPerLot.get(restored.lotId) ?? 0) + restored.qty);
          }
        }

        if (tracked) {
          const lots = new Map<string, number>();
          for (const rawSerial of (input.serials || [])) {
            let resolved;
            try {
              resolved = await resolveSerialUnit(db, session, tenantId, rawSerial, {
                productId: line.productId,
                expectedStatus: isConsumedPart ? 'ConsumedInService' : 'Sold',
                expectedInvoiceId: isConsumedPart ? undefined : invoice._id,
              });
            } catch (err: any) {
              if (err instanceof AppError && err.status === 404) {
                throw new AppError(400, `Serial "${rawSerial}" does not exist or was not billed on this invoice.`);
              }
              throw err;
            }
            const {unit, version} = resolved;
            if (!isConsumedPart && unit.invoiceLineId && unit.invoiceLineId !== line.lineId) {
              throw new AppError(400, `Serial ${rawSerial} was not sold on this invoice line or is not available for return.`);
            }
            if (isConsumedPart && line.serviceJobId && unit.serviceJobId && unit.serviceJobId !== line.serviceJobId) {
              throw new AppError(400, `Serial ${rawSerial} belongs to a different service job.`);
            }
            if (unit.replacedBySerial) {
              throw new AppError(409, `Serial ${rawSerial} was already replaced under warranty and cannot be returned directly.`);
            }

            const lotId = unit.lotId;
            if (!lotId) {
              throw new AppError(409, `Serial ${rawSerial} has no traceable source stock lot.`);
            }
            serialDocs.push({unit, version});
            lots.set(lotId, (lots.get(lotId) ?? 0) + 1);
          }
          for (const [lotId, qty] of lots) {
            lotRestorations.push({lotId, qty});
          }
        } else {
          let remaining = input.quantity;
          for (const [lotId, issued] of issuedPerLot) {
            const available = issued - (returnedPerLot.get(lotId) ?? 0);
            if (available < 0) throw new AppError(409, 'Source-lot return history is inconsistent.');
            const qty = Math.min(remaining, available);
            if (qty > 0) lotRestorations.push({lotId, qty});
            remaining -= qty;
          }
          if (remaining !== 0) {
            throw new AppError(409, 'Issued source lots cannot cover this return. No stock was changed.');
          }
        }

        // New invoices persist exact cost on every stock allocation. Use those
        // source-lot costs for a partial return; averaging a mixed-cost line would
        // distort both inventory value and profit. Legacy invoices keep the safe
        // line-level proration above.
        const allocationCostByLot = new Map<string, {quantity: number; costPaise: number; exact: boolean}>();
        for (const allocation of allocations) {
          const current = allocationCostByLot.get(allocation.lotId) || {quantity: 0, costPaise: 0, exact: true};
          current.quantity += allocation.quantity;
          if (Number.isSafeInteger((allocation as any).costOfGoodsPaise)) current.costPaise += (allocation as any).costOfGoodsPaise;
          else current.exact = false;
          allocationCostByLot.set(allocation.lotId, current);
        }
        if (lotRestorations.length && lotRestorations.every(({lotId}) => allocationCostByLot.get(lotId)?.exact)) {
          let exactReturnedCost = 0;
          for (const {lotId, qty} of lotRestorations) {
            const source = allocationCostByLot.get(lotId)!;
            exactReturnedCost += cumulativeCostSlice(
              source.costPaise,
              source.quantity,
              returnedPerLot.get(lotId) || 0,
              qty
            );
          }
          returnedCostPaise = exactReturnedCost;
          profitAdjustmentPaise = -(prorated.taxableBasePaise - returnedCostPaise);
        }

        const restock = input.stockDisposition === 'RestockSellable';
        for (const {lotId, qty} of lotRestorations) {
          if (isConsumedPart) {
            const checkLot = await col(db, 'stockLots').findOne({_id: lotId, tenantId, productId: line.productId}, {session});
            if (!checkLot || (checkLot.quantityConsumed ?? 0) < qty) {
              throw new AppError(409, 'Return exceeds the quantity consumed from this source lot.');
            }
            const result = await col(db, 'stockLots').updateOne(
              {_id: lotId, tenantId, productId: line.productId, quantityConsumed: {$gte: qty}},
              {
                $inc: {
                  quantityConsumed: -qty,
                  quantitySellable: restock ? qty : 0,
                  quantityRemaining: restock ? qty : 0,
                  quantityDefective: restock ? 0 : qty,
                  version: 1,
                },
                $set: {updatedAt: now},
              },
              {session}
            );
            if (result.matchedCount !== 1) throw new AppError(409, 'Consumed stock changed. Reload before returning.');

            await col(db, 'stockMovements').insertOne(
              {
                _id: uid('STM'),
                tenantId,
                productId: line.productId,
                lotId,
                date: input.date,
                type: restock ? 'SaleReturnRestock' : 'SaleReturnDefective',
                qty,
                onHandDelta: qty,
                sellableDelta: restock ? qty : 0,
                defectiveDelta: restock ? 0 : qty,
                consumedDelta: -qty,
                reference: returnNumber,
                invoiceId: invoice._id,
                invoiceLineId: line.lineId,
                returnId,
                createdAt: now,
                createdBy: identity.userId,
              },
              {session}
            );
          } else {
            if (qty + (returnedPerLot.get(lotId) ?? 0) > (issuedPerLot.get(lotId) ?? 0)) {
              // If it's a warranty replacement unit return, verify quantitySold on lot
              const checkLot = await col(db, 'stockLots').findOne({_id: lotId, tenantId, productId: line.productId}, {session});
              if (!checkLot || checkLot.quantitySold < qty) {
                throw new AppError(409, 'Return exceeds the quantity sold from this source lot.');
              }
            }
            const result = await col(db, 'stockLots').updateOne(
              {_id: lotId, tenantId, productId: line.productId, quantitySold: {$gte: qty}},
              {
                $inc: {
                  quantitySold: -qty,
                  quantitySellable: restock ? qty : 0,
                  quantityRemaining: restock ? qty : 0,
                  quantityDefective: restock ? 0 : qty,
                  version: 1,
                },
                $set: {updatedAt: now},
              },
              {session}
            );
            if (result.matchedCount !== 1) throw new AppError(409, 'Sold stock changed. Reload before returning.');

            await col(db, 'stockMovements').insertOne(
              {
                _id: uid('STM'),
                tenantId,
                productId: line.productId,
                lotId,
                date: input.date,
                type: restock ? 'SaleReturnRestock' : 'SaleReturnDefective',
                qty,
                onHandDelta: qty,
                sellableDelta: restock ? qty : 0,
                defectiveDelta: restock ? 0 : qty,
                soldDelta: -qty,
                reference: returnNumber,
                invoiceId: invoice._id,
                invoiceLineId: line.lineId,
                returnId,
                createdAt: now,
                createdBy: identity.userId,
              },
              {session}
            );
          }
        }

        for (const item of serialDocs) {
          if (isConsumedPart) {
            await transitionSerialUnit(db, session, item.unit._id, {
              transition: 'CustomerReturn',
              expected: {
                tenantId,
                productId: line.productId,
                lotId: item.unit.lotId,
                status: 'ConsumedInService',
                version: item.version,
              },
              nextState: {
                status: restock ? 'InStock' : 'Defective',
                lastReturnId: returnId,
                serviceJobId: null,
                reservationId: null,
                invoiceId: null,
                soldInvoiceId: null,
                invoiceLineId: null,
              },
            });
          } else {
            await transitionSerialUnit(db, session, item.unit._id, {
              transition: 'CustomerReturn',
              expected: {
                tenantId,
                productId: line.productId,
                lotId: item.unit.lotId,
                status: 'Sold',
                invoiceId: invoice._id,
                invoiceLineId: line.lineId,
                version: item.version,
              },
              nextState: {
                status: restock ? 'InStock' : 'Defective',
                lastReturnId: returnId,
                reservationId: null,
                invoiceId: null,
                soldInvoiceId: null,
                invoiceLineId: null,
              },
            });
          }
        }

        if (isConsumedPart && line.serviceJobId && line.partId) {
          await col(db, 'serviceJobs').updateOne(
            {_id: line.serviceJobId, tenantId, 'parts.partId': line.partId},
            {
              $set: {
                'parts.$.returned': true,
                'parts.$.returnId': returnId,
                updatedAt: now,
              },
            },
            {session}
          );
        }

        // Warranty adjustments
        if (tracked) {
          await col(db, 'warranties').updateMany(
            {
              tenantId,
              invoiceId: invoice._id,
              invoiceLineId: line.lineId,
              $or: [
                {serial: {$in: canonicalSerials}},
                {serialNumber: {$in: canonicalSerials}},
                {serial: {$in: input.serials || []}},
                {serialNumber: {$in: input.serials || []}},
              ],
            },
            {
              $set: {status: 'Returned', returnId, returnedAt: now, updatedAt: now},
              $inc: {version: 1},
            },
            {session}
          );
        } else {
          const warranties = await col(db, 'warranties').find(
            {tenantId, invoiceId: invoice._id, invoiceLineId: line.lineId, status: {$in: ['Active', 'Expired', 'Claimed']}},
            {session}
          ).sort({createdAt: 1, _id: 1}).toArray();
          const currentQuantities = warranties.map(warranty =>
            warranty.remainingQuantity ?? warranty.quantity ?? line.quantity);
          const remainingQuantities = allocateWarrantyReturn(currentQuantities, input.quantity);
          for (let index = 0; index < warranties.length; index++) {
            if (remainingQuantities[index] === currentQuantities[index]) continue;
            const warranty = warranties[index];
            const remainingQuantity = remainingQuantities[index];
            await col(db, 'warranties').updateOne(
              {_id: warranty._id, tenantId},
              {
                $set: {
                  remainingQuantity,
                  status: remainingQuantity === 0 ? 'Returned' : warranty.status,
                  ...(remainingQuantity === 0 ? {returnedAt: now} : {}),
                  returnId,
                  updatedAt: now,
                },
                $inc: {version: 1},
              },
              {session}
            );
          }
        }
      } else if (input.stockDisposition !== 'NoStock' || input.serials.length) {
        throw new AppError(400, 'Service and charge credits must use No stock and no serials.');
      }

      if (invoice.manualProfitPaise != null) profitAdjustmentPaise = quote.profitAdjustmentPaise;
      // Financial Settlement: Unpaid-due-first settlement contract
      const invDue = invoice.duePaise || 0;
      const creditToInvoice = Math.min(refundPaise, invDue);
      const eligibleRefundPaise = refundPaise - creditToInvoice;

      if (creditToInvoice > 0) {
        const newDue = invDue - creditToInvoice;
        const paymentStatus = newDue === 0 ? 'Paid' : 'PartlyPaid';
        // Note: credit decreases duePaise and increases allocatedCreditPaise, NOT allocatedPaidPaise.
        await col(db, 'invoices').updateOne(
          {_id: invoice._id, tenantId},
          {
            $inc: {
              duePaise: -creditToInvoice,
              allocatedCreditPaise: creditToInvoice,
              version: 1,
            },
            $set: {paymentStatus, updatedAt: now},
          },
          {session}
        );

        await col(db, 'customerAllocations').insertOne(
          {
            _id: uid('CAL'),
            tenantId,
            customerId: invoice.customerId,
            targetType: 'Invoice',
            targetId: invoice._id,
            invoiceId: invoice._id,
            sourceType: 'ReturnCredit',
            sourceId: returnId,
            amountPaise: creditToInvoice,
            allocatedPaise: creditToInvoice,
            isReversal: false,
            effectiveDate: input.date,
            date: input.date,
            createdAt: now,
            createdBy: identity.userId,
          },
          {session}
        );
      }

      if (input.settlement === 'CustomerCredit' && input.refundComponents.length) {
        throw new AppError(400, 'Customer credit cannot include a cash or bank refund.');
      }
      for (const component of input.refundComponents) {
        if ((component.account === 'Cash') !== (component.method === 'Cash')) {
          throw new AppError(400, 'Cash payments use Cash; UPI and bank transfer use Bank.');
        }
      }

      let creditAdvanceId: string | undefined;

      if (input.settlement === 'CustomerCredit') {
        if (eligibleRefundPaise > 0) {
          creditAdvanceId = uid('ADV');
          const advanceNumber = await nextTenantSequence(db, tenantId, 'Advance', year, 'ADV', session);
          await col(db, 'customerAdvances').insertOne(
            {
              _id: creditAdvanceId,
              tenantId,
              advanceNumber,
              customerId: invoice.customerId,
              customerSnapshot: {
                name: customer.name,
                phone: customer.phone,
              },
              sourceType: 'CreditNote',
              sourceId: returnId,
              date: input.date,
              originalAmountPaise: eligibleRefundPaise,
              remainingAmountPaise: eligibleRefundPaise,
              status: 'Available',
              version: 1,
              createdAt: now,
              createdBy: identity.userId,
            },
            {session}
          );
        }
      } else if (input.settlement === 'RefundNow') {
        const totalRefundPaid = sumSalePaise(input.refundComponents.map(c => c.amountPaise));
        if (totalRefundPaid !== eligibleRefundPaise) {
          throw new AppError(
            400,
            `Refund payments (${totalRefundPaid / 100}) must equal eligible cash refund (${eligibleRefundPaise / 100}) after offsetting unpaid due of ${creditToInvoice / 100}.`
          );
        }

        for (const comp of input.refundComponents) {
          const accResult = await col(db, 'tenantAccountBalances').updateOne(
            {
              tenantId,
              account: comp.account,
              balancePaise: {$gte: comp.amountPaise},
            },
            {
              $inc: {balancePaise: -comp.amountPaise, version: 1},
              $set: {updatedAt: now},
            },
            {session}
          );
          if (accResult.matchedCount !== 1) {
            throw new AppError(409, `Insufficient funds in ${comp.account} to pay customer refund.`);
          }

          await col(db, 'accountMovements').insertOne(
            {
              _id: uid('ACM'),
              tenantId,
              account: comp.account,
              date: input.date,
              qty: -comp.amountPaise,
              reason: 'Customer return refund',
              reference: returnNumber,
              sourceType: 'CustomerReturnRefund',
              sourceId: returnId,
              createdAt: now,
              createdBy: identity.userId,
            },
            {session}
          );

          const rfdId = uid('CRF');
          const refundNumber = await nextTenantSequence(db, tenantId, 'Refund', year, 'RFD', session);
          await col(db, 'customerRefunds').insertOne(
            {
              _id: rfdId,
              tenantId,
              refundNumber,
              customerId: invoice.customerId,
              returnId,
              account: comp.account,
              amountPaise: comp.amountPaise,
              refundDate: input.date,
              reason: input.reason || 'Customer return refund',
              isReversed: false,
              createdAt: now,
              createdBy: identity.userId,
            },
            {session}
          );
        }
      }

      // Maintain operational returnedQuantity and creditedReturnPaise projections on invoice & line
      await col(db, 'invoices').updateOne(
        {_id: invoice._id, tenantId, 'lines.lineId': line.lineId},
        {
          $inc: {
            returnedQuantity: input.quantity,
            creditedReturnPaise: refundPaise,
            'lines.$.returnedQuantity': input.quantity,
            'lines.$.creditedReturnPaise': refundPaise,
            version: 1,
          },
          $set: {updatedAt: now},
        },
        {session}
      );

      const returnRecord: CustomerReturnDocument = {
        _id: returnId,
        tenantId,
        returnNumber,
        invoiceId: invoice._id,
        invoiceNumber: invoice.invoiceNumber || invoice._id,
        invoiceLineId: lineKey,
        customerId: invoice.customerId,
        customerSnapshot: {
          name: customer.name,
          phone: customer.phone,
        },
        productId: line.productId,
        productSnapshot: line.productSnapshot,
        quantity: input.quantity,
        serials: input.serials,
        date: input.date,
        reason: input.reason,
        stockDisposition: input.stockDisposition,
        settlement: input.settlement,
        taxableBasePaise: prorated.taxableBasePaise,
        cgstPaise: prorated.cgstPaise,
        sgstPaise: prorated.sgstPaise,
        igstPaise: prorated.igstPaise,
        taxPaise: prorated.taxPaise,
        refundPaise,
        returnedCostPaise,
        profitAdjustmentPaise,
        creditToInvoice,
        eligibleRefundPaise,
        lotRestorations,
        creditAdvanceId,
        createdAt: now,
        createdBy: identity.userId,
      };

      await col<CustomerReturnDocument>(db, 'customerReturns').insertOne(returnRecord, {session});

      // Keep original profit and post every new return on its actual date.
      const existingAdj = await col(db, 'manualProfitAdjustments').findOne(
        {tenantId, triggerType: 'CustomerReturn', triggerReference: returnId},
        {session}
      );
      if (!existingAdj) {
        await col(db, 'manualProfitAdjustments').insertOne(
          {
            _id: uid('MPA'),
            tenantId,
            date: input.date,
            originalDocumentType: 'Invoice',
            originalDocumentId: invoice._id,
            originalDocumentNumber: invoice.invoiceNumber || invoice._id,
            triggerType: 'CustomerReturn',
            triggerReference: returnId,
            signedAdjustmentPaise: profitAdjustmentPaise,
            status: profitAdjustmentPaise === null ? 'Pending' : 'Automatic',
            reason: `Customer return ${returnNumber} on earlier invoice ${invoice.invoiceNumber || invoice._id}`,
            createdAt: now,
            createdBy: identity.userId,
          },
          {session}
        );
      }

      await recordAudit(db, {
        identity,
        action: 'Create',
        entityType: 'customerReturn',
        entityId: returnId,
        detail: `Return ${returnNumber} of ${refundPaise / 100}`,
        after: {returnNumber, refundPaise, creditToInvoice, eligibleRefundPaise},
      }, session);

      return returnRecord;
    }
  );
}

export async function listCustomerReturns(
  db: Db,
  identity: Identity,
  query: any = {}
) {
  const tenantId = identity.tenantId;
  const filter: Record<string, any> = {tenantId};
  if (query.customerId) filter.customerId = query.customerId;
  if (query.invoiceId) filter.invoiceId = query.invoiceId;
  if (query.productId) filter.productId = query.productId;
  if (query.dateFrom || query.dateTo) {
    filter.date = {
      ...(query.dateFrom && {$gte: query.dateFrom}),
      ...(query.dateTo && {$lte: query.dateTo}),
    };
  }

  const page = Math.max(1, parseInt(query.page || '1', 10));
  const limit = Math.min(100, Math.max(1, parseInt(query.limit || '20', 10)));

  const [items, total] = await Promise.all([
    col<CustomerReturnDocument>(db, 'customerReturns')
      .find(filter)
      .sort({date: -1, createdAt: -1})
      .skip((page - 1) * limit)
      .limit(limit)
      .toArray(),
    col(db, 'customerReturns').countDocuments(filter),
  ]);

  return {items, total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit))};
}
