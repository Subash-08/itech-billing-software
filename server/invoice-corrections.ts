
import {canReuseCancelledNumber} from '@/lib/reused-invoice-number';
import {deriveFinancialYear} from './purchase-schema';
import {invoiceCancellationBlockReason} from '@/lib/invoice-cancellation-policy';
import 'server-only';
import {Db, ClientSession} from 'mongodb';
import {AppError} from './db';
import {Identity} from './security';
import {authObjectId} from './better-auth';
import {col, executeIdempotentTransaction, nextTenantSequence} from './purchase-service';
import {assertSalePostingDay} from './sales-posting';
import {todayInKolkata} from './purchase-schema';
import {recordAudit} from './audit';
import {uid} from '../lib/domain';
import {effectiveInvoiceTotalPaise, invoicePaymentStatus} from '../lib/invoice-liability';
import {InvoiceCorrectionInput} from './invoice-correction-schema';

export async function canCorrectInvoices(db: Db, identity: Identity) {
  return Boolean(await db.collection<any>('authUsers').findOne({_id: authObjectId(identity.userId), tenantId: identity.tenantId,
    verified: true, disabled: false, invoiceCorrectionsAllowed: true}, {projection: {_id: 1}}));
}

export async function assertInvoiceCorrectionPermission(db: Db, identity: Identity, session?: ClientSession) {
  const user = await db.collection<any>('authUsers').findOne({_id: authObjectId(identity.userId), tenantId: identity.tenantId,
    verified: true, disabled: false, invoiceCorrectionsAllowed: true}, {session, projection: {_id: 1}});
  if (!user) throw new AppError(403, 'Ask your account administrator to enable invoice corrections for your account.');
}

function calculatePreview(invoice: any, input: InvoiceCorrectionInput) {
  if (invoice.status !== 'Issued' || invoice.isCancelled || invoice.cancelledAt) throw new AppError(409, 'Only an active issued invoice can be corrected.');
  if ((invoice.version ?? 0) !== input.expectedVersion) throw new AppError(409, 'The invoice changed. Reload and review the correction again.');
  const effectiveBefore = effectiveInvoiceTotalPaise(invoice);
  const effectiveAfter = effectiveBefore + input.amountAdjustmentPaise;
  if (!Number.isSafeInteger(effectiveAfter) || effectiveAfter < (invoice.creditedReturnPaise ?? 0)) throw new AppError(400, 'The reduction exceeds the remaining invoice value after returns.');
  const line = input.lineId ? invoice.lines.find((item: any) => item.lineId === input.lineId) : null;
  if (input.lineId && !line) throw new AppError(400, 'The selected invoice item is unavailable.');
  if (line && (line.returnedQuantity ?? 0) > 0) throw new AppError(409, 'This item already has a return. Reconcile its return credit before a price correction.');
  let taxPaise = 0;
  let cgstPaise = 0;
  let sgstPaise = 0;
  let igstPaise = 0;
  if (input.taxPolicy === 'Taxable') {
    if (!line || line.taxTreatment !== 'Taxable' || !line.taxBasisPoints) throw new AppError(400, 'Select a taxable original item for a tax adjustment.');
    const previous = line.taxAdjustmentTotalPaise ?? 0;
    if (line.totalPaise + (line.adjustmentTotalPaise ?? 0) + input.amountAdjustmentPaise < 0) throw new AppError(400, 'The reduction exceeds this item value.');
    const nextBase = Math.round((line.totalPaise + previous + input.amountAdjustmentPaise) * 10000 / (10000 + line.taxBasisPoints));
    const oldBase = Math.round((line.totalPaise + previous) * 10000 / (10000 + line.taxBasisPoints));
    taxPaise = input.amountAdjustmentPaise - (nextBase - oldBase);
    if (invoice.taxMode === 'Inter-state') igstPaise = taxPaise;
    else {
      const oldTax = line.totalPaise + previous - oldBase;
      const nextTax = line.totalPaise + previous + input.amountAdjustmentPaise - nextBase;
      cgstPaise = Math.round(nextTax / 2) - Math.round(oldTax / 2);
      sgstPaise = taxPaise - cgstPaise;
    }
  }
  const taxableBasePaise = input.amountAdjustmentPaise - taxPaise;
  const due = invoice.duePaise;
  if (!Number.isSafeInteger(due) || due < 0 || due > effectiveBefore - (invoice.creditedReturnPaise ?? 0)) throw new AppError(409, 'Invoice balance requires reconciliation before correction.');
  return {originalTotalPaise: invoice.originalTotalPaise ?? invoice.totalPaise, effectiveBeforePaise: effectiveBefore,
    effectiveAfterPaise: effectiveAfter, totalPaise: input.amountAdjustmentPaise, taxableBasePaise, taxPaise,
    cgstPaise, sgstPaise, igstPaise, profitAdjustmentPaise: taxableBasePaise,
    dueBeforePaise: due, dueAfterPaise: Math.max(0, due + input.amountAdjustmentPaise),
    customerCreditPaise: Math.max(0, -(due + input.amountAdjustmentPaise)), stockQuantityChange: 0};
}

export async function getInvoiceCorrections(db: Db, identity: Identity, id: string) {
  const invoice = await col(db, 'invoices').findOne({_id: id, tenantId: identity.tenantId});
  if (!invoice) throw new AppError(404, 'Invoice not found.');
  const [adjustments, allowed, relatedInvoices, returns, allocations, warrantyClaim, originalInvoice] = await Promise.all([
    col(db, 'invoiceAdjustments').find({tenantId: identity.tenantId, invoiceId: id}).sort({createdAt: -1}).limit(201).toArray(),
    canCorrectInvoices(db, identity),
    col(db, 'invoices').find({tenantId: identity.tenantId, $or: [{relatedInvoiceId: id}, {replacesInvoiceId: id}]},
      {projection: {_id: 1, status: 1, isCancelled: 1, invoiceNumber: 1, archivedInvoiceNumber: 1, issuedAt: 1, correctionPurpose: 1, relatedReturnId: 1}}).sort({createdAt: -1}).limit(100).toArray(),
    col(db, 'customerReturns').find({tenantId: identity.tenantId, invoiceId: id},
      {projection: {_id: 1, returnNumber: 1, date: 1, followUpInvoiceId: 1}}).sort({createdAt: -1}).limit(100).toArray(),
    col(db, 'customerAllocations').find({tenantId: identity.tenantId, targetType: 'Invoice', targetId: id,
      isReversal: false, isReversed: {$ne: true}}, {projection: {customerId: 1, sourceType: 1, amountPaise: 1}}).toArray(),
    col(db, 'warranties').findOne({tenantId: identity.tenantId, invoiceId: id, status: 'Claimed'}, {projection: {_id: 1}}),
    invoice.relatedInvoiceId || invoice.replacesInvoiceId
      ? col(db, 'invoices').findOne({_id: invoice.relatedInvoiceId || invoice.replacesInvoiceId, tenantId: identity.tenantId}, {projection: {_id: 1, invoiceNumber: 1, archivedInvoiceNumber: 1}})
      : Promise.resolve(null),
  ]);
  const cancelBlockedReason = invoiceCancellationBlockReason(invoice, {allocations, returns: returns.length,
    adjustments: adjustments.length, warrantyClaims: warrantyClaim ? 1 : 0});
  const profitVisible = Boolean(identity.profitUntil && identity.profitUntil > new Date());
  return {adjustments: adjustments.slice(0, 200).map(record => profitVisible ? record : {...record, profitAdjustmentPaise: null}),
    historyTruncated: adjustments.length > 200,
    canCorrect: allowed, canCancel: allowed && !cancelBlockedReason, cancelBlockedReason,
    canReuseNumber: allowed && canReuseCancelledNumber(invoice, deriveFinancialYear(todayInKolkata())),
    releasableBalancePaise: allowed && !cancelBlockedReason ? invoice.allocatedPaidPaise ?? 0 : 0,
    originalInvoice, effectiveTotalPaise: effectiveInvoiceTotalPaise(invoice),
    relatedInvoices: relatedInvoices.map(invoice => ({...invoice, status: invoice.isCancelled ? 'Cancelled' : invoice.status, invoiceNumber: invoice.invoiceNumber || invoice.archivedInvoiceNumber})), returns};
}

export async function correctInvoice(db: Db, identity: Identity, id: string, input: InvoiceCorrectionInput) {
  await assertInvoiceCorrectionPermission(db, identity);
  const load = async (session?: ClientSession) => {
    const invoice = await col(db, 'invoices').findOne({_id: id, tenantId: identity.tenantId}, {session});
    if (!invoice) throw new AppError(404, 'Invoice not found.');
    return invoice;
  };
  const visible = (preview: ReturnType<typeof calculatePreview>) => ({...preview,
    profitAdjustmentPaise: identity.profitUntil && identity.profitUntil > new Date() ? preview.profitAdjustmentPaise : null});
  if (input.action === 'preview') return {preview: visible(calculatePreview(await load(), input))};
  const result = await executeIdempotentTransaction(db, identity, input.idempotencyKey!, 'InvoiceCorrection', id, input, async session => {
    await assertInvoiceCorrectionPermission(db, identity, session);
    const date = todayInKolkata();
    await assertSalePostingDay(db, identity.tenantId, date, session);
    const invoice = await load(session);
    const customer = await col(db, 'customers').findOneAndUpdate({_id: invoice.customerId, tenantId: identity.tenantId, status: 'Active'},
      {$inc: {financialVersion: 1}}, {session, returnDocument: 'after'});
    if (!customer) throw new AppError(409, 'Customer is archived or unavailable. Restore the customer before correcting this invoice.');
    const preview = calculatePreview(invoice, input);
    const adjustmentId = uid('IAD');
    const adjustmentNumber = await nextTenantSequence(db, identity.tenantId, 'CreditNote', date.slice(0, 4), 'ADJ', session);
    const now = new Date();
    let creditAdvanceId: string | undefined;
    if (preview.customerCreditPaise) {
      creditAdvanceId = uid('ADV');
      const advanceNumber = await nextTenantSequence(db, identity.tenantId, 'Advance', date.slice(0, 4), 'ADV', session);
      await col(db, 'customerAdvances').insertOne({_id: creditAdvanceId, tenantId: identity.tenantId, customerId: invoice.customerId,
        customerSnapshot: {name: customer.name, phone: customer.phone}, advanceNumber, sourceType: 'CreditNote', sourceId: adjustmentId,
        date, originalAmountPaise: preview.customerCreditPaise, remainingAmountPaise: preview.customerCreditPaise,
        status: 'Available', version: 1, createdAt: now, createdBy: identity.userId}, {session});
    }
    const increments: Record<string, number> = {adjustmentTotalPaise: preview.totalPaise, adjustmentTaxablePaise: preview.taxableBasePaise,
      adjustmentTaxPaise: preview.taxPaise, adjustmentCgstPaise: preview.cgstPaise, adjustmentSgstPaise: preview.sgstPaise,
      adjustmentIgstPaise: preview.igstPaise, version: 1};
    if (input.lineId) increments['lines.$[line].adjustmentTotalPaise'] = preview.totalPaise;
    if (input.taxPolicy === 'Taxable') increments['lines.$[line].taxAdjustmentTotalPaise'] = preview.totalPaise;
    const changed = await col(db, 'invoices').updateOne({_id: id, tenantId: identity.tenantId, version: invoice.version, status: 'Issued'},
      {$inc: increments, $set: {duePaise: preview.dueAfterPaise, paymentStatus: invoicePaymentStatus({...invoice, duePaise: preview.dueAfterPaise, adjustmentTotalPaise: (invoice.adjustmentTotalPaise || 0) + preview.totalPaise}), updatedAt: now, updatedBy: identity.userId}},
      {session, ...(input.lineId ? {arrayFilters: [{'line.lineId': input.lineId}]} : {})});
    if (changed.matchedCount !== 1) throw new AppError(409, 'Invoice changed. Review the correction again.');
    const event = {_id: adjustmentId, tenantId: identity.tenantId, invoiceId: id, invoiceNumber: invoice.invoiceNumber,
      customerId: invoice.customerId, adjustmentNumber, date, reason: input.reason, taxPolicy: input.taxPolicy,
      lineId: input.lineId, ...preview, creditAdvanceId, beforeVersion: invoice.version, afterVersion: (invoice.version ?? 0) + 1,
      createdAt: now, createdBy: identity.userId};
    await col(db, 'invoiceAdjustments').insertOne(event, {session});
    await col(db, 'manualProfitAdjustments').insertOne({_id: uid('MPA'), tenantId: identity.tenantId, date,
      originalDocumentType: 'Invoice', originalDocumentId: id, originalDocumentNumber: invoice.invoiceNumber,
      triggerType: 'InvoiceCorrection', triggerReference: adjustmentId, signedAdjustmentPaise: preview.profitAdjustmentPaise,
      status: 'Automatic', reason: input.reason, createdAt: now, createdBy: identity.userId}, {session});
    await recordAudit(db, {identity, action: 'InvoiceCorrection', entityType: 'invoice', entityId: id,
      detail: `${adjustmentNumber}: ${input.reason}`, after: {duePaise: preview.dueAfterPaise}}, session);
    return {success: true, adjustmentId, adjustmentNumber, preview};
  });
  return {...result, preview: visible(result.preview)};
}
