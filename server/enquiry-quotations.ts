import 'server-only';
import type {Db, ClientSession} from 'mongodb';
import {z} from 'zod';
import {AppError} from './db';
import type {Identity} from './security';
import {col, executeIdempotentTransaction} from './purchase-service';
import {recordAudit} from './audit';

/** Touch the enquiry in the quotation transaction to serialize customer edits. */
export async function validateQuotationEnquiry(db: Db, tenantId: string, enquiryId: string | null | undefined, customerId: string, session?: ClientSession, allowExisting = false) {
  if (!enquiryId) return;
  const enquiry = await col(db, 'enquiries').findOneAndUpdate({_id: enquiryId, tenantId, customerId, ...(!allowExisting ? {status: {$nin: ['Won', 'Closed']}} : {})},
    {$inc: {version: 1}, $set: {updatedAt: new Date()}}, {session, returnDocument: 'after'});
  if (!enquiry) throw new AppError(409, 'Choose an open enquiry belonging to this customer. Closed or won enquiries cannot receive a new quotation.');
}

export async function enquiryQuotations(db: Db, identity: Identity, enquiryId: string, params: URLSearchParams) {
  const enquiry = await col(db, 'enquiries').findOne({_id: enquiryId, tenantId: identity.tenantId});
  if (!enquiry) throw new AppError(404, 'Enquiry not found.');
  const parsed = z.object({search: z.string().trim().max(100).default(''), page: z.coerce.number().int().min(1).max(10000).default(1)}).parse(Object.fromEntries(params));
  const available = params.get('available') === '1';
  const filter: any = {tenantId: identity.tenantId, customerId: enquiry.customerId,
    ...(available ? {sourceEnquiryId: null, status: {$in: ['Draft', 'Sent', 'Accepted']}, convertedToInvoiceId: null} : {sourceEnquiryId: enquiryId})};
  if (parsed.search) filter.$or = ['quotationNumber', 'notes'].map(field => ({[field]: {$regex: parsed.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i'}}));
  const rows = await col(db, 'quotations').find(filter, {projection: {_id: 1, quotationNumber: 1, status: 1, totalPaise: 1, version: 1}})
    .sort({createdAt: -1, _id: -1}).skip((parsed.page - 1) * 20).limit(21).toArray();
  return {enquiryVersion: enquiry.version, items: rows.slice(0, 20), hasMore: rows.length > 20};
}

const LinkSchema = z.object({quotationId: z.string().trim().min(1).max(128), expectedVersion: z.number().int().nonnegative(),
  idempotencyKey: z.string().trim().min(1).max(128)});
export async function attachEnquiryQuotation(db: Db, identity: Identity, enquiryId: string, raw: unknown) {
  const input = LinkSchema.parse(raw);
  return executeIdempotentTransaction(db, identity, input.idempotencyKey, 'enquiry.attachQuotation', enquiryId, input, async session => {
    const enquiry = await col(db, 'enquiries').findOne({_id: enquiryId, tenantId: identity.tenantId}, {session});
    if (!enquiry) throw new AppError(404, 'Enquiry not found.');
    const quote = await col(db, 'quotations').findOne({_id: input.quotationId, tenantId: identity.tenantId, customerId: enquiry.customerId}, {session});
    if (!quote) throw new AppError(404, 'Choose a quotation for the same customer.');
    if (quote.sourceEnquiryId === enquiryId) return {success: true};
    if (quote.sourceEnquiryId || quote.convertedToInvoiceId || !['Draft', 'Sent', 'Accepted'].includes(quote.status)) throw new AppError(409, 'This quotation is already linked, converted or cancelled.');
    if (quote.version !== input.expectedVersion) throw new AppError(409, 'Quotation changed. Refresh and choose it again.');
    await validateQuotationEnquiry(db, identity.tenantId, enquiryId, enquiry.customerId, session);
    const update = await col(db, 'quotations').updateOne({_id: quote._id, tenantId: identity.tenantId, version: input.expectedVersion, sourceEnquiryId: null},
      {$set: {sourceEnquiryId: enquiryId, updatedAt: new Date(), updatedBy: identity.userId}, $inc: {version: 1}}, {session});
    if (update.matchedCount !== 1) throw new AppError(409, 'Quotation changed while linking. Refresh and try again.');
    await recordAudit(db, {identity, action: 'EnquiryQuotationLinked', entityType: 'quotation', entityId: quote._id, after: {quotationNumber: quote.quotationNumber},
      detail: `Linked ${quote.quotationNumber} to enquiry ${enquiry.enquiryNumber}`}, session);
    return {success: true};
  });
}
