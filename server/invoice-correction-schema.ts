import {z} from 'zod';

export const InvoiceCorrectionSchema = z.object({
  action: z.enum(['preview', 'apply']),
  amountAdjustmentPaise: z.number().int().min(-10000000000).max(10000000000).refine(value => value !== 0, 'Enter a nonzero adjustment.'),
  taxPolicy: z.enum(['Commercial', 'Taxable']),
  lineId: z.string().min(1).max(200).optional(),
  reason: z.string().trim().min(3).max(1000),
  expectedVersion: z.number().int().min(0),
  idempotencyKey: z.string().min(8).max(128).optional(),
}).strict().superRefine((value, context) => {
  if (value.action === 'apply' && !value.idempotencyKey) context.addIssue({code: 'custom', path: ['idempotencyKey'], message: 'A retry key is required.'});
  if (value.taxPolicy === 'Taxable' && !value.lineId) context.addIssue({code: 'custom', path: ['lineId'], message: 'Select the affected invoice item.'});
});
export type InvoiceCorrectionInput = z.infer<typeof InvoiceCorrectionSchema>;
