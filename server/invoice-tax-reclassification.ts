import 'server-only';
import type {Db} from 'mongodb';
import {AppError} from './db';
import type {Identity} from './security';
import {assertInvoiceCorrectionPermission} from './invoice-corrections';
import {col, executeIdempotentTransaction, nextTenantSequence} from './purchase-service';
import {assertSalePostingDay} from './sales-posting';
import {todayInKolkata} from './purchase-schema';
import {recordAudit} from './audit';
import {uid} from '../lib/domain';

/** Change GST treatment with a new dated event, never edit the old concession. */
export async function reclassifyInvoiceAdjustmentTax(db: Db, identity: Identity, invoiceId: string, input: {
  sourceAdjustmentId: string; lineId: string; expectedVersion: number; reason: string; idempotencyKey: string;
}) {
  if (!input.sourceAdjustmentId || !input.lineId || input.reason.trim().length < 3 || input.reason.length > 1000 ||
    !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0 || input.idempotencyKey.length < 8 || input.idempotencyKey.length > 128) {
    throw new AppError(400, 'Select a correction, item and reason for GST recalculation.');
  }
  await assertInvoiceCorrectionPermission(db, identity);
  const result = await executeIdempotentTransaction(db, identity, input.idempotencyKey, 'InvoiceTaxReclassification', invoiceId, input, async session => {
    await assertInvoiceCorrectionPermission(db, identity, session);
    const date = todayInKolkata();
    await assertSalePostingDay(db, identity.tenantId, date, session);
    const invoice = await col(db, 'invoices').findOne({_id: invoiceId, tenantId: identity.tenantId}, {session});
    if (!invoice || invoice.status !== 'Issued' || invoice.isCancelled) throw new AppError(409, 'Select an active issued invoice.');
    if (invoice.version !== input.expectedVersion) throw new AppError(409, 'Invoice changed. Reload before recalculating GST.');
    const line = invoice.lines.find((row: any) => row.lineId === input.lineId);
    if (!line || line.taxTreatment !== 'Taxable' || !(line.taxBasisPoints > 0) || line.returnedQuantity > 0) {
      throw new AppError(409, 'Choose an original taxable item without returns.');
    }
    const history = await col(db, 'invoiceAdjustments').find({tenantId: identity.tenantId, invoiceId}, {session}).toArray();
    const source = history.find(row => row._id === input.sourceAdjustmentId);
    if (!source || source.taxPolicy !== 'Commercial' || (source.lineId ? source.lineId !== line.lineId : invoice.lines.length !== 1)) {
      throw new AppError(409, 'This financial adjustment cannot be assigned to the selected item.');
    }
    if (history.some(row => row.sourceAdjustmentId === source._id)) throw new AppError(409, 'GST was already recalculated for this correction.');
    const converted = new Set(history.filter(row => row.kind === 'TaxReclassification').map(row => row.sourceAdjustmentId));
    if (history.some(row => row._id !== source._id && row.taxPolicy === 'Commercial' && !converted.has(row._id) &&
      (!row.lineId || row.lineId === line.lineId))) throw new AppError(409, 'Other financial adjustments need item-level reconciliation first.');
    if (history.reduce((sum, row) => sum + row.totalPaise, 0) !== (invoice.adjustmentTotalPaise || 0)) throw new AppError(409, 'Invoice history needs reconciliation.');
    const current = {...line};
    for (const row of history.filter(row => row.lineId === line.lineId || (!row.lineId && invoice.lines.length === 1))) {
      for (const key of ['totalPaise', 'taxableBasePaise', 'taxPaise', 'cgstPaise', 'sgstPaise', 'igstPaise']) current[key] = (current[key] || 0) + (row[key] || 0);
    }
    const base = Math.round(current.totalPaise * 10000 / (10000 + line.taxBasisPoints));
    const tax = current.totalPaise - base;
    const cgst = invoice.taxMode === 'Inter-state' ? 0 : Math.round(tax / 2);
    const sgst = invoice.taxMode === 'Inter-state' ? 0 : tax - cgst;
    const igst = invoice.taxMode === 'Inter-state' ? tax : 0;
    const delta = {totalPaise: 0, taxableBasePaise: base - current.taxableBasePaise, taxPaise: tax - current.taxPaise,
      cgstPaise: cgst - current.cgstPaise, sgstPaise: sgst - current.sgstPaise, igstPaise: igst - current.igstPaise};
    if (![base, tax, cgst, sgst, igst, current.totalPaise].every(value => Number.isSafeInteger(value) && value >= 0) ||
      delta.taxableBasePaise + delta.taxPaise !== 0 || delta.cgstPaise + delta.sgstPaise + delta.igstPaise !== delta.taxPaise) {
      throw new AppError(409, 'Corrected tax components do not reconcile.');
    }
    const now = new Date(), adjustmentId = uid('IAD');
    const adjustmentNumber = await nextTenantSequence(db, identity.tenantId, 'CreditNote', date.slice(0, 4), 'ADJ', session);
    const event = {_id: adjustmentId, tenantId: identity.tenantId, invoiceId, invoiceNumber: invoice.invoiceNumber,
      customerId: invoice.customerId, date, adjustmentNumber, kind: 'TaxReclassification', taxPolicy: 'Taxable',
      sourceAdjustmentId: source._id, lineId: line.lineId, reason: input.reason.trim(), ...delta,
      profitAdjustmentPaise: delta.taxableBasePaise, beforeVersion: invoice.version, afterVersion: invoice.version + 1,
      createdAt: now, createdBy: identity.userId};
    const increments: Record<string, number> = {version: 1, adjustmentTaxablePaise: delta.taxableBasePaise,
      adjustmentTaxPaise: delta.taxPaise, adjustmentCgstPaise: delta.cgstPaise, adjustmentSgstPaise: delta.sgstPaise,
      adjustmentIgstPaise: delta.igstPaise, 'lines.$[line].taxAdjustmentTotalPaise': source.totalPaise};
    if (!source.lineId) increments['lines.$[line].adjustmentTotalPaise'] = source.totalPaise;
    const changed = await col(db, 'invoices').updateOne({_id: invoiceId, tenantId: identity.tenantId, version: invoice.version},
      {$inc: increments, $set: {updatedAt: now, updatedBy: identity.userId}}, {session, arrayFilters: [{'line.lineId': line.lineId}]});
    if (changed.modifiedCount !== 1) throw new AppError(409, 'Invoice changed during GST recalculation.');
    await col(db, 'invoiceAdjustments').insertOne(event, {session});
    await col(db, 'manualProfitAdjustments').insertOne({_id: uid('MPA'), tenantId: identity.tenantId, date,
      originalDocumentType: 'Invoice', originalDocumentId: invoiceId, originalDocumentNumber: invoice.invoiceNumber,
      triggerType: 'InvoiceTaxReclassification', triggerReference: adjustmentId, signedAdjustmentPaise: delta.taxableBasePaise,
      status: 'Automatic', reason: input.reason.trim(), createdAt: now, createdBy: identity.userId}, {session});
    await recordAudit(db, {identity, action: 'InvoiceTaxReclassification', entityType: 'invoice', entityId: invoiceId,
      detail: `${adjustmentNumber}: GST recalculated within the existing invoice value. ${input.reason}`,
      before: {sourceAdjustmentId: source._id, duePaise: invoice.duePaise}, after: {adjustmentId, duePaise: invoice.duePaise}}, session);
    return {success: true, adjustmentId, adjustmentNumber, date, duePaise: invoice.duePaise, totalPaise: current.totalPaise};
  });
  return result;
}
