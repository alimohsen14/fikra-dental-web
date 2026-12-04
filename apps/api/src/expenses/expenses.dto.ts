import { z } from 'zod';
import { fullChequeSchema } from '../cheques/cheques.dto.js';

export const idSchema = z.uuid();
const MAX_MONEY = 100_000_000; // 1,000,000 shekels, in agorot
const emptyToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const emptyToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);
const instant = z.string().datetime({ offset: true }).transform((s) => new Date(s));
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const money = z.number().int().min(1).max(MAX_MONEY);
const method = z.enum(['CASH']); // two ways to pay only: cash, or a cheque (a cheque has its own endpoints)
const text = (max: number) => z.preprocess(emptyToUndefined, z.string().trim().max(max).optional());

export const createCategorySchema = z.object({ name: z.string().trim().min(2).max(60) }).strict();
export const updateCategorySchema = z
  .object({ name: z.string().trim().min(2).max(60).optional(), isActive: z.boolean().optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'nothing to change' });

export const createSupplierSchema = z.object({ name: z.string().trim().min(2).max(100), phone: text(30), notes: text(500) }).strict();
export const updateSupplierSchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    phone: z.preprocess(emptyToNull, z.string().trim().max(30).nullable().optional()),
    notes: z.preprocess(emptyToNull, z.string().trim().max(500).nullable().optional()),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'nothing to change' });

/**
 * One payment on a bill, split between ways of paying: some cash, cheques we write now, and/or cheques patients gave us handed over.
 * When the cheques are bigger than what is owed, the supplier gives the rest back (`change`): as cash and/or as a cheque we receive.
 * What counts on the bill = cash + cheques - change.
 */
const partsShape = {
  cash: money.optional(),
  cheques: z.array(fullChequeSchema).min(1).max(5).optional(),
  handOverChequeIds: z.array(idSchema).min(1).max(20).optional(),
  change: z
    .object({ cash: money.optional(), cheque: fullChequeSchema.optional() })
    .strict()
    .refine((c) => c.cash !== undefined || c.cheque !== undefined, { message: 'change is empty' })
    .optional(),
};
type Parts = { cash?: number; cheques?: unknown[]; handOverChequeIds?: unknown[]; change?: unknown };
const hasPart = (p: Parts) => p.cash !== undefined || p.cheques !== undefined || p.handOverChequeIds !== undefined;
const changeOnlyWithCheques = (p: Parts) => !p.change || p.cheques !== undefined || p.handOverChequeIds !== undefined;
export const paymentPartsSchema = z
  .object(partsShape)
  .strict()
  .refine(hasPart, { message: 'nothing paid' })
  .refine(changeOnlyWithCheques, { message: 'change is only given back on a cheque' });

/** `paidAmount` left out = paid in full on the spot; 0 = bought on credit (we owe it). `payment` = paid on the spot in parts (cash + cheques), instead of paidAmount/method. */
export const createExpenseSchema = z
  .object({
    categoryId: idSchema,
    supplierId: idSchema.optional(),
    description: text(500),
    amount: money,
    incurredAt: instant,
    paidAmount: z.number().int().min(0).max(MAX_MONEY).optional(),
    method: method.optional(),
    payment: paymentPartsSchema.optional(),
  })
  .strict()
  .refine((v) => !v.payment || (v.paidAmount === undefined && v.method === undefined), { message: 'payment or paidAmount, not both' });

/** A payment in parts on an existing bill. */
export const splitPaymentSchema = z
  .object({ ...partsShape, paidAt: instant, note: text(300) })
  .strict()
  .refine(hasPart, { message: 'nothing paid' })
  .refine(changeOnlyWithCheques, { message: 'change is only given back on a cheque' });

export const updateExpenseSchema = z
  .object({
    categoryId: idSchema.optional(),
    supplierId: idSchema.nullable().optional(),
    description: z.preprocess(emptyToNull, z.string().trim().max(500).nullable().optional()),
    amount: money.optional(),
    incurredAt: instant.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'nothing to change' });

export const expensePaymentSchema = z.object({ amount: money, method, paidAt: instant, note: text(300) }).strict();
export const voidSchema = z.object({ reason: z.string().trim().min(2).max(300) }).strict();

/**
 * Goods given back to the supplier. The value comes off what is still owed on the bill first; `refund` says how the supplier settled the
 * part we had already paid for (only needed when there is such a part): cash back, a cheque to us, or credit kept with them.
 */
export const createReturnSchema = z
  .object({
    amount: money,
    returnedAt: instant,
    reason: z.string().trim().min(2).max(300),
    refund: z
      .discriminatedUnion('method', [
        z.object({ method: z.literal('CASH') }).strict(),
        z.object({ method: z.literal('CREDIT') }).strict(),
        z.object({ method: z.literal('CHEQUE'), cheque: fullChequeSchema }).strict(),
      ])
      .optional(),
  })
  .strict();

/** Our credit with the supplier (from returns) used to pay (part of) this bill. */
export const useCreditSchema = z.object({ amount: money, usedAt: instant }).strict();

export const listExpensesQuerySchema = z
  .object({
    from: date.optional(),
    to: date.optional(), // included
    supplierId: idSchema.optional(),
    categoryId: idSchema.optional(),
    unpaid: z.enum(['1']).optional(),
  })
  .strict();

export const summaryQuerySchema = z.object({ period: z.enum(['day', 'week', 'month', 'year']), date }).strict();

export const monthsQuerySchema = z
  .object({ count: z.coerce.number().int().min(2).max(24).optional(), year: z.coerce.number().int().min(2000).max(2100).optional() })
  .strict()
  .refine((q) => !(q.count && q.year), { message: 'count or year, not both' });

export type CreateExpenseDto = z.infer<typeof createExpenseSchema>;
export type UpdateExpenseDto = z.infer<typeof updateExpenseSchema>;
export type PaymentPartsDto = z.infer<typeof paymentPartsSchema>;
export type SplitPaymentDto = z.infer<typeof splitPaymentSchema>;
export type ExpensePaymentDto = z.infer<typeof expensePaymentSchema>;
export type CreateReturnDto = z.infer<typeof createReturnSchema>;
export type UseCreditDto = z.infer<typeof useCreditSchema>;
export type ListExpensesQuery = z.infer<typeof listExpensesQuerySchema>;
