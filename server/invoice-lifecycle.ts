
import {invoiceCancellationBlockReason} from '@/lib/invoice-cancellation-policy';
import {nearestRupeeRoundOffPaise} from '@/lib/document-rounding';
import 'server-only';
import {Db} from 'mongodb';
import {z} from 'zod';
import {AppError} from './db';
import {Identity} from './security';
import {col, executeIdempotentTransaction, nextTenantSequence} from './purchase-service';
import {assertInvoiceCorrectionPermission} from './invoice-corrections';
import {assertSalePostingDay} from './sales-posting';
import {deriveFinancialYear, todayInKolkata} from './purchase-schema';
import {canReuseCancelledNumber, documentInvoiceNumber} from '@/lib/reused-invoice-number';
import {resolveSerialUnit, transitionSerialUnit} from './serial-identity';
import {recordAudit} from './audit';
import {reverseCustomerAllocation} from './customer-ledger';
import {uid} from '../lib/domain';

export const CancelIssuedInvoiceSchema = z.object({
  expectedVersion: z.number().int().min(0), reason: z.string().trim().min(3).max(1000),
  goodsNotDelivered: z.literal(true), idempotencyKey: z.string().min(8).max(128),
}).strict();
export const ReplacementInvoiceSchema = z.object({
  reuseNumberConfirmed: z.literal(true).optional(),
  expectedVersion: z.number().int().min(0), idempotencyKey: z.string().min(8).max(128),
}).strict();
export const FollowUpInvoiceSchema = z.object({
  expectedVersion: z.number().int().min(0), purpose: z.enum(['AdditionalItems', 'Exchange']),
  returnId: z.string().min(1).max(200).optional(), reason: z.string().trim().min(3).max(1000),
  idempotencyKey: z.string().min(8).max(128),
}).strict().refine(value => value.purpose !== 'Exchange' || Boolean(value.returnId), {message: 'Select the recorded return for this exchange.'});

/** Cancel a mistaken undelivered sale and release any reconciled payments. */
export async function cancelIssuedInvoice(db: Db, identity: Identity, id: string, input: z.infer<typeof CancelIssuedInvoiceSchema>) {
  await assertInvoiceCorrectionPermission(db, identity);
  return executeIdempotentTransaction(db, identity, input.idempotencyKey, 'InvoiceCancellation', id, input, async session => {
    await assertInvoiceCorrectionPermission(db, identity, session);
    const date = todayInKolkata();
    await assertSalePostingDay(db, identity.tenantId, date, session);
    const invoice = await col(db, 'invoices').findOne({_id: id, tenantId: identity.tenantId}, {session});
    if (!invoice) throw new AppError(404, 'Invoice not found.');
    if (invoice.status !== 'Issued' || invoice.isCancelled || invoice.version !== input.expectedVersion) throw new AppError(409, 'Invoice changed or is already cancelled. Reload first.');
    if (['totalPaise', 'taxableBasePaise', 'taxPaise', 'cgstPaise', 'sgstPaise', 'igstPaise'].some(key =>
      !Number.isSafeInteger(invoice[key]) || invoice[key] < 0) ||
      invoice.cgstPaise + invoice.sgstPaise + invoice.igstPaise !== invoice.taxPaise ||
      !Number.isSafeInteger(invoice.roundOffPaise ?? 0) ||
      invoice.taxableBasePaise + invoice.taxPaise + (invoice.roundOffPaise ?? 0) !== invoice.totalPaise) {
      throw new AppError(409, 'Original invoice totals or tax components need reconciliation before cancellation.');
    }
    if (!Array.isArray(invoice.lines) || !invoice.lines.length) {
      throw new AppError(409, 'Original invoice items are missing. Reconcile the bill before cancellation.');
    }
    if (invoice.serviceJobId || invoice.lines.some((line: any) => line.lineType === 'ConsumedPart' || line.serviceJobId)) {
      throw new AppError(409, 'This invoice has service work or consumed parts. Review its job and return history before correction.');
    }
    // A transaction session cannot safely run parallel driver operations.
    const allocations = await col(db, 'customerAllocations').find({
      tenantId: identity.tenantId, targetType: 'Invoice', targetId: id, isReversal: false, isReversed: {$ne: true},
    }, {session}).toArray();
    const returns = await col(db, 'customerReturns').countDocuments({tenantId: identity.tenantId, invoiceId: id}, {session});
    const adjustments = await col(db, 'invoiceAdjustments').countDocuments({tenantId: identity.tenantId, invoiceId: id}, {session});
    const warrantyClaims = await col(db, 'warranties').countDocuments({tenantId: identity.tenantId, invoiceId: id, status: 'Claimed'}, {session});
    const cancellationReason = invoiceCancellationBlockReason(invoice, {allocations, returns, adjustments, warrantyClaims});
    if (cancellationReason) throw new AppError(409, cancellationReason);
    const profit = invoice.manualProfitPaise ?? invoice.calculatedProfitPaise;
    if (!Number.isSafeInteger(profit)) throw new AppError(409, 'Resolve the original invoice cost/profit before cancelling it.');
    const customer = await col(db, 'customers').findOneAndUpdate({_id: invoice.customerId, tenantId: identity.tenantId},
      {$inc: {financialVersion: 1}}, {session, returnDocument: 'after'});
    if (!customer) throw new AppError(409, 'Customer history needs reconciliation.');
    const now = new Date();
    const cancellationId = uid('IAD');
    const adjustmentNumber = await nextTenantSequence(db, identity.tenantId, 'CreditNote', date.slice(0, 4), 'CAN', session);
    for (const line of invoice.lines) {
      if (line.lineType !== 'Product') continue;
      if (typeof line.productSnapshot?.isSerialTracked !== 'boolean') {
        throw new AppError(409, 'Original product tracking details are missing. Reconcile the invoice before cancelling.');
      }
      const allocations = line.stockAllocations || [];
      if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0 || allocations.some((a: any) => !Number.isSafeInteger(a.quantity) || a.quantity <= 0) ||
        allocations.reduce((sum: number, allocation: any) => sum + allocation.quantity, 0) !== line.quantity) throw new AppError(409, 'Original stock allocations need reconciliation.');
      for (const allocation of allocations) {
        const lot = await col(db, 'stockLots').findOne({_id: allocation.lotId, tenantId: identity.tenantId, productId: line.productId}, {session});
        if (!lot || ['quantitySold', 'quantityRemaining', 'quantitySellable', 'version'].some(key =>
          !Number.isSafeInteger(lot[key]) || lot[key] < 0) ||
          !Number.isSafeInteger(lot.quantityRemaining + allocation.quantity) ||
          !Number.isSafeInteger(lot.quantitySellable + allocation.quantity)) {
          throw new AppError(409, 'Original stock lot balances are missing or invalid. Reconcile them before cancellation.');
        }
        if (line.productSnapshot?.isSerialTracked && (allocation.serials || []).length !== allocation.quantity) {
          throw new AppError(409, 'Original serialized stock is incomplete. Reconcile its exact serials before cancelling.');
        }
        for (const serial of allocation.serials || []) {
          const {unit, version} = await resolveSerialUnit(db, session, identity.tenantId, serial, {
            productId: line.productId, lotId: allocation.lotId, expectedStatus: 'Sold', expectedInvoiceId: id,
          });
          if (unit.warrantyClaimId || unit.replacesSerial || unit.replacedBySerial) throw new AppError(409, 'A serial has warranty replacement history. Review that claim first.');
          await transitionSerialUnit(db, session, unit._id, {
            transition: 'CustomerReturn', expected: {tenantId: identity.tenantId, productId: line.productId,
              lotId: allocation.lotId, status: 'Sold', invoiceId: id, invoiceLineId: line.lineId, version},
            nextState: {status: 'InStock', invoiceId: null, soldInvoiceId: null, invoiceLineId: null, soldAt: null},
          });
        }
        const changed = await col(db, 'stockLots').updateOne({_id: allocation.lotId, tenantId: identity.tenantId,
          productId: line.productId, version: lot.version, quantitySold: {$gte: allocation.quantity}},
          {$inc: {quantitySold: -allocation.quantity, quantityRemaining: allocation.quantity,
            quantitySellable: allocation.quantity, version: 1}, $set: {updatedAt: now}}, {session});
        if (changed.matchedCount !== 1) throw new AppError(409, 'Original stock changed. Reload and reconcile before cancelling.');
        await col(db, 'stockMovements').insertOne({_id: uid('STM'), tenantId: identity.tenantId, date,
          productId: line.productId, lotId: allocation.lotId, invoiceId: id, invoiceLineId: line.lineId,
          type: 'InvoiceCancellation', qty: allocation.quantity, onHandDelta: allocation.quantity,
          sellableDelta: allocation.quantity, soldDelta: -allocation.quantity,
          reference: adjustmentNumber, createdAt: now, createdBy: identity.userId}, {session});
      }
    }
    const releasedBalancePaise = invoice.allocatedPaidPaise ?? 0;
    // These reversals join this transaction and leave the original cash and bank receipts intact.
    for (const allocation of allocations) {
      await reverseCustomerAllocation(db, identity, {
        allocationId: allocation._id, reason: input.reason, idempotencyKey: cancellationId,
      });
    }
    const updated = await col(db, 'invoices').updateOne({_id: id, tenantId: identity.tenantId,
      version: input.expectedVersion + allocations.length, duePaise: invoice.totalPaise, isCancelled: {$ne: true}},
      {$set: {isCancelled: true, cancelledAt: now, cancellationId, cancelReason: input.reason, duePaise: 0,
        paymentStatus: 'Cancelled', updatedAt: now, updatedBy: identity.userId},
      $inc: {adjustmentTotalPaise: -invoice.totalPaise, version: 1}}, {session});
    if (updated.matchedCount !== 1) throw new AppError(409, 'Invoice changed during cancellation.');
    // Retaining Issued preserves the original dated sale and permanently reserves its number.
    await col(db, 'invoiceAdjustments').insertOne({_id: cancellationId, tenantId: identity.tenantId,
      invoiceId: id, invoiceNumber: invoice.invoiceNumber, customerId: invoice.customerId, date,
      adjustmentNumber, kind: 'Cancellation', reason: input.reason, totalPaise: -invoice.totalPaise,
      taxableBasePaise: -invoice.taxableBasePaise, taxPaise: -invoice.taxPaise,
      cgstPaise: -invoice.cgstPaise, sgstPaise: -invoice.sgstPaise, igstPaise: -invoice.igstPaise,
      profitAdjustmentPaise: -profit, releasedBalancePaise, createdAt: now, createdBy: identity.userId}, {session});
    await col(db, 'manualProfitAdjustments').insertOne({_id: uid('MPA'), tenantId: identity.tenantId, date,
      originalDocumentType: 'Invoice', originalDocumentId: id, originalDocumentNumber: invoice.invoiceNumber,
      triggerType: 'InvoiceCancellation', triggerReference: cancellationId, signedAdjustmentPaise: -profit,
      status: 'Automatic', reason: input.reason, createdAt: now, createdBy: identity.userId}, {session});
    await col(db, 'warranties').updateMany({tenantId: identity.tenantId, invoiceId: id},
      {$set: {status: 'Returned', remainingQuantity: 0, cancellationId, updatedAt: now}, $inc: {version: 1}}, {session});
    await recordAudit(db, {identity, action: 'InvoiceCancellation', entityType: 'invoice', entityId: id,
      detail: `${adjustmentNumber}: undelivered invoice cancelled. ${input.reason}`}, session);
    return {success: true, invoiceId: id, adjustmentNumber, releasedBalancePaise};
  });
}

export async function createReplacementDraft(db: Db, identity: Identity, id: string, input: z.infer<typeof ReplacementInvoiceSchema>) {
  await assertInvoiceCorrectionPermission(db, identity);
  return executeIdempotentTransaction(db, identity, input.idempotencyKey, 'InvoiceReplacementDraft', id, input, async session => {
    await assertInvoiceCorrectionPermission(db, identity, session);
    await assertSalePostingDay(db, identity.tenantId, todayInKolkata(), session);
    const original = await col(db, 'invoices').findOne({_id: id, tenantId: identity.tenantId}, {session});
    if (!original || !original.isCancelled) throw new AppError(409, 'Cancel the eligible mistaken invoice before creating a replacement.');
    if (original.version !== input.expectedVersion) throw new AppError(409, 'Invoice changed. Reload first.');
    if (original.replacementInvoiceId) {
      const existing = await col(db, 'invoices').findOne({_id: original.replacementInvoiceId, tenantId: identity.tenantId}, {session});
      if (!existing) throw new AppError(409, 'The linked replacement is missing. Reconcile it before creating another.');
      if (existing.status !== 'Cancelled' || existing.invoiceNumber || existing.issuedAt || existing.issuedSnapshot) {
        return {success: true, invoiceId: existing._id, status: existing.isCancelled ? 'Cancelled' : existing.status, invoiceNumber: existing.invoiceNumber, reusedLink: true};
      }
    }
    const now = new Date();
    const draftId = uid('INV');
    if (input.reuseNumberConfirmed && !canReuseCancelledNumber(original, deriveFinancialYear(todayInKolkata()))) {
      throw new AppError(409, 'This number is unavailable for reuse. Create a draft with the next number.');
    }
    const numberReuse = input.reuseNumberConfirmed ? {
      number: original.invoiceNumber, attestedBy: identity.userId, attestedAt: now,
    } : null;
    const lineTotalPaise = original.taxableBasePaise + original.taxPaise;
    const roundOffPaise = nearestRupeeRoundOffPaise(lineTotalPaise);
    const draft = {...original, _id: draftId, version: 1, status: 'Draft', isCancelled: false,
      roundingPolicy: 'NearestRupee', lineTotalPaise, roundOffPaise, totalPaise: lineTotalPaise + roundOffPaise,
      invoiceDate: todayInKolkata(), dueDate: undefined, invoiceNumber: undefined, financialYear: undefined,
      issuedSnapshot: undefined, issuedAt: undefined, issuedBy: undefined, cancelledAt: undefined,
      cancellationId: undefined, cancelReason: undefined, adjustmentTotalPaise: 0,
      adjustmentTaxablePaise: 0, adjustmentTaxPaise: 0, adjustmentCgstPaise: 0,
      adjustmentSgstPaise: 0, adjustmentIgstPaise: 0, paymentStatus: 'Unpaid',
      originalTotalPaise: 0, duePaise: 0, allocatedPaidPaise: 0, allocatedReceiptPaise: 0,
      allocatedAdvancePaise: 0, allocatedCreditPaise: 0, creditedReturnPaise: 0,
      replacesInvoiceId: id, replacementInvoiceId: undefined, archivedInvoiceNumber: undefined, numberReusedByInvoiceId: undefined, numberReuse, manualProfitPaise: null, calculatedProfitPaise: null,
      notes: numberReuse ? original.notes || '' : `Replaces ${documentInvoiceNumber(original)}. ${original.notes || ''}`,
      lines: original.lines.map((line: any) => ({...line, stockAllocations: [], serials: [], returnedQuantity: 0,
        adjustmentTotalPaise: 0, taxAdjustmentTotalPaise: 0,
        creditedReturnPaise: 0, costOfGoodsPaise: null, calculatedProfitPaise: null})),
      createdAt: now, createdBy: identity.userId, updatedAt: now, updatedBy: identity.userId};
    await col(db, 'invoices').insertOne(draft, {session});
    const updated = await col(db, 'invoices').updateOne({_id: id, tenantId: identity.tenantId, version: input.expectedVersion},
      {$set: {replacementInvoiceId: draftId, updatedAt: now}, $inc: {version: 1}}, {session});
    if (updated.matchedCount !== 1) throw new AppError(409, 'Replacement already changed. Reload.');
    if (original.sourceQuotationId) {
      const linkedQuotation = await col(db, 'quotations').updateOne({_id: original.sourceQuotationId,
        tenantId: identity.tenantId, customerId: original.customerId, convertedToInvoiceId: original.replacementInvoiceId || id, status: 'Converted'},
        {$set: {convertedToInvoiceId: draftId, updatedAt: now}, $inc: {version: 1}}, {session});
      if (linkedQuotation.matchedCount !== 1) throw new AppError(409, 'The original quotation linkage changed. Reconcile it before creating a replacement.');
    }
    await recordAudit(db, {identity, action: 'InvoiceReplacementDraft', entityType: 'invoice', entityId: id,
      detail: `Created replacement draft ${draftId}; stock must be selected again.${numberReuse ? ` GST, IRN and number eligibility manually confirmed for ${numberReuse.number}.` : ''}`}, session);
    return {success: true, invoiceId: draftId, status: 'Draft'};
  });
}

/** A persisted follow-up draft makes a physical exchange resumable. Returns and
 * replacement issue remain explicit operations; creating this draft moves no stock/money. */
export async function createFollowUpDraft(db: Db, identity: Identity, id: string, input: z.infer<typeof FollowUpInvoiceSchema>) {
  await assertInvoiceCorrectionPermission(db, identity);
  return executeIdempotentTransaction(db, identity, input.idempotencyKey, 'InvoiceFollowUpDraft', id, input, async session => {
    await assertInvoiceCorrectionPermission(db, identity, session);
    await assertSalePostingDay(db, identity.tenantId, todayInKolkata(), session);
    const original = await col(db, 'invoices').findOne({_id: id, tenantId: identity.tenantId}, {session});
    if (!original || original.status !== 'Issued' || original.isCancelled || original.version !== input.expectedVersion) {
      throw new AppError(409, 'The original invoice changed or is cancelled. Reload first.');
    }
    const customer = await col(db, 'customers').findOne({_id: original.customerId, tenantId: identity.tenantId, status: 'Active'}, {session});
    if (!customer) throw new AppError(409, 'Restore the customer before creating a follow-up sale.');
    let returned: any;
    if (input.purpose === 'Exchange') {
      returned = await col(db, 'customerReturns').findOne({_id: input.returnId, tenantId: identity.tenantId, invoiceId: id}, {session});
      if (!returned) throw new AppError(409, 'Record the actual product return on this invoice first.');
      if (returned.followUpInvoiceId) {
        const existing = await col(db, 'invoices').findOne({_id: returned.followUpInvoiceId, tenantId: identity.tenantId}, {session});
        if (!existing) throw new AppError(409, 'The linked exchange sale is missing. Reconcile it before creating another.');
        if (existing.status !== 'Cancelled' || existing.invoiceNumber || existing.issuedAt || existing.issuedSnapshot) {
          return {success: true, invoiceId: existing._id, status: existing.isCancelled ? 'Cancelled' : existing.status, invoiceNumber: existing.invoiceNumber, reusedLink: true};
        }
      }
    }
    const now = new Date();
    const draftId = uid('INV');
    // Copy only document presentation/customer defaults, never stock, financial
    // projections, service ownership, quotations or historical payment references.
    const draft: any = {_id: draftId, tenantId: identity.tenantId, version: 1, status: 'Draft',
      invoiceDate: todayInKolkata(), customerId: original.customerId, customerSnapshot: original.customerSnapshot,
      billTo: original.billTo, shipTo: original.shipTo, invoiceKind: original.invoiceKind,
      businessCategory: original.businessCategory, inclusive: original.inclusive, taxMode: original.taxMode,
      placeOfSupply: original.placeOfSupply, templateId: original.templateId, templateRevision: original.templateRevision,
      relatedInvoiceId: id, relatedReturnId: returned?._id, correctionPurpose: input.purpose,
      notes: `${input.purpose === 'Exchange' ? 'Exchange for' : 'Additional items for'} ${original.invoiceNumber}. ${input.reason}`,
      lines: [], totalPaise: 0, taxableBasePaise: 0, taxPaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0,
      roundingPolicy: 'NearestRupee', roundOffPaise: 0, originalTotalPaise: 0, duePaise: 0, allocatedReceiptPaise: 0, allocatedCreditPaise: 0,
      createdAt: now, createdBy: identity.userId, updatedAt: now, updatedBy: identity.userId};
    await col(db, 'invoices').insertOne(draft, {session});
    if (returned) {
      const linked = await col(db, 'customerReturns').updateOne({_id: returned._id, tenantId: identity.tenantId,
        followUpInvoiceId: returned.followUpInvoiceId || {$exists: false}}, {$set: {followUpInvoiceId: draftId}}, {session});
      if (linked.matchedCount !== 1) throw new AppError(409, 'This return already has a replacement sale. Reload it.');
    }
    const updated = await col(db, 'invoices').updateOne({_id: id, tenantId: identity.tenantId, version: input.expectedVersion},
      {$inc: {version: 1}, $set: {updatedAt: now}}, {session});
    if (updated.matchedCount !== 1) throw new AppError(409, 'The original invoice changed. Reload first.');
    await recordAudit(db, {identity, action: 'InvoiceFollowUpDraft', entityType: 'invoice', entityId: id,
      detail: `${input.purpose}: linked draft ${draftId}. ${input.reason}`}, session);
    return {success: true, invoiceId: draftId, status: 'Draft'};
  });
}
