import 'server-only';
import {z} from 'zod';
import type {Db} from 'mongodb';
import {AppError} from './db';
import type {Identity} from './security';
import {col, executeIdempotentTransaction} from './purchase-service';
import {assertSalePostingDay} from './sales-posting';
import {lockBusinessDay} from './business-day';
import {todayInKolkata} from './purchase-schema';
import {recordAudit} from './audit';
import {uid} from '../lib/domain';
import {receiptAccountChange} from '../lib/receipt-account-change';

const ChangeSchema = z.object({
  receiptId: z.string().trim().min(1).max(128),
  expectedVersion: z.number().int().nonnegative(),
  componentIndex: z.number().int().min(0).max(99),
  account: z.enum(['Cash', 'Bank']),
  method: z.enum(['Cash', 'UPI', 'BankTransfer', 'Card']),
  reason: z.string().trim().min(1).max(500),
  idempotencyKey: z.string().trim().min(1).max(128),
});

export async function changeReceiptAccount(db: Db, identity: Identity, raw: unknown) {
  const input = ChangeSchema.parse(raw);
  const tenantId = identity.tenantId;
  return executeIdempotentTransaction(db, identity, input.idempotencyKey, 'receipt.changeAccount', input.receiptId, input, async session => {
    await assertSalePostingDay(db, tenantId, todayInKolkata(), session);
    const receipt = await col(db, 'customerReceipts').findOne({_id: input.receiptId, tenantId}, {session});
    if (!receipt || receipt.isReversed) throw new AppError(409, 'Receipt is missing or reversed. Refresh the payment history.');
    if (!receipt.date || receipt.date > todayInKolkata()) throw new AppError(409, 'Receipt date cannot be changed or be in the future.');
    await lockBusinessDay(db, session, tenantId, {date: receipt.date});
    if ((receipt.accountVersion || 0) !== input.expectedVersion) throw new AppError(409, 'This payment changed. Refresh and try again.');
    const total = (receipt.components || []).reduce((sum: number, component: any) => sum + component.amountPaise, 0);
    if (!Number.isSafeInteger(total) || total !== receipt.totalAmountPaise) throw new AppError(409, 'Receipt components do not match its total. Review this receipt before changing it.');
    let change;
    try {change = receiptAccountChange(receipt.components || [], input.componentIndex, input.account, input.method);}
    catch (error) {throw new AppError(400, error instanceof Error ? error.message : 'Invalid payment change.');}
    const customer = await col(db, 'customers').findOneAndUpdate({_id: receipt.customerId, tenantId},
      {$inc: {financialVersion: 1}}, {session, returnDocument: 'after'});
    if (!customer) throw new AppError(404, 'Customer not found.');
    const now = new Date();
    for (const movement of change.movements) {
      const balance = await col(db, 'tenantAccountBalances').updateOne({tenantId, account: movement.account,
        balancePaise: movement.qty < 0 ? {$gte: -movement.qty} : {$gte: 0, $lte: Number.MAX_SAFE_INTEGER - movement.qty}},
        {$inc: {balancePaise: movement.qty, version: 1}, $set: {updatedAt: now}}, {session});
      if (balance.matchedCount !== 1) throw new AppError(409, `Insufficient or invalid ${movement.account} balance. No payment changes were saved.`);
      await col(db, 'accountMovements').insertOne({_id: uid('ACM'), tenantId, ...movement, date: receipt.date,
        sourceType: 'CustomerReceipt', sourceId: receipt._id, receiptAccountCorrection: true,
        paymentMethod: movement.qty < 0 ? receipt.components[input.componentIndex].method : input.method,
        reason: 'Receipt account correction: ' + input.reason, reference: receipt.receiptNumber,
        createdAt: now, createdBy: identity.userId}, {session});
    }
    const changed = await col(db, 'customerReceipts').updateOne({_id: receipt._id, tenantId, isReversed: {$ne: true},
      ...(receipt.accountVersion === undefined ? {accountVersion: {$exists: false}} : {accountVersion: input.expectedVersion})},
      {$set: {components: change.components, updatedAt: now, updatedBy: identity.userId}, $inc: {accountVersion: 1}}, {session});
    if (changed.matchedCount !== 1) throw new AppError(409, 'Payment changed while saving. Refresh and try again.');
    await recordAudit(db, {identity, action: 'ReceiptAccountCorrection', entityType: 'customerReceipt', entityId: receipt._id,
      before: {receiptNumber: receipt.receiptNumber, components: receipt.components}, after: {receiptNumber: receipt.receiptNumber, components: change.components},
      detail: `${receipt.receiptNumber}: component ${input.componentIndex + 1} ${receipt.components[input.componentIndex].account}/${receipt.components[input.componentIndex].method} to ${input.account}/${input.method}. ${input.reason}`}, session);
    return {success: true, receiptId: receipt._id, accountVersion: input.expectedVersion + 1};
  });
}
