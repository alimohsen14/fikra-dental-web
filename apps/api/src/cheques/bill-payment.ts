import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import type { FullChequeDto } from './cheques.dto.js';

type Tx = Prisma.TransactionClient;

/** One payment on a bill, split between ways of paying (see paymentPartsSchema in expenses.dto.ts). */
export interface BillPaymentParts {
  cash?: number;
  cheques?: FullChequeDto[];
  handOverChequeIds?: string[];
  change?: { cash?: number; cheque?: FullChequeDto };
}

export interface BillPaymentContext {
  clinicId: string;
  userId: string;
  expenseId: string;
  paidAt: Date;
  note?: string | null;
  /** What is still owed on the bill (read inside the same transaction, after locking the bill). */
  left: number;
  /** Shown as the drawer of a change cheque when none was typed. */
  supplierName?: string | null;
}

export interface BillPaymentResult {
  /** What counts on the bill (and as an expense): cash + cheques - change. */
  applied: number;
  /** Cheques we wrote now, in the order they were sent. */
  issuedChequeIds: string[];
  /** The cheque the supplier gave back as change, if any (an incoming cheque). */
  changeChequeId: string | null;
}

const sum = (xs: number[]) => xs.reduce((t, x) => t + x, 0);
export const shekels = (agorot: number) => (agorot / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });
export const chequeData = (c: FullChequeDto) => ({
  amount: c.amount,
  dueDate: new Date(`${c.dueDate}T00:00:00Z`),
  chequeNumber: c.chequeNumber ?? null,
  bankName: c.bankName ?? null,
  accountNumber: c.accountNumber ?? null,
  drawerName: c.drawerName ?? null,
  drawerPhone: c.drawerPhone ?? null,
  notes: c.notes ?? null,
});

/** The same physical cheque must not be recorded twice (same number on the same account), neither in the database nor in one request. */
export async function assertNoDuplicates(tx: Tx, clinicId: string, list: FullChequeDto[], direction: 'INCOMING' | 'OUTGOING') {
  const seen = new Set<string>();
  for (const c of list) {
    if (!c.chequeNumber || !c.accountNumber) continue;
    const key = `${c.chequeNumber}|${c.accountNumber}|${c.bankName ?? ''}`;
    if (seen.has(key)) throw new ConflictException('نفس الشك (نفس الرقم والحساب) مكتوب مرتين');
    seen.add(key);
    const dup = await tx.cheque.findFirst({
      where: { clinicId, direction, chequeNumber: c.chequeNumber, accountNumber: c.accountNumber, ...(c.bankName ? { bankName: c.bankName } : {}), status: { in: ['PENDING', 'CASHED'] } },
      select: { id: true },
    });
    if (dup) throw new ConflictException('هذا الشك (نفس الرقم والحساب) مسجل من قبل');
  }
}

/**
 * Pays (part of) a bill in one go, inside the caller's transaction (the bill must already be locked):
 * - the cash part becomes one CASH payment;
 * - all cheques (ones we write now + patients' cheques handed over) become ONE cheque payment. If together they are bigger than what
 *   is applied, the supplier gave the rest back: as cash (`changeCash` on that payment) and/or as a cheque we receive (an INCOMING
 *   cheque pointing at that payment). The payment's amount is only what counts on the bill, so the expense and the profit stay right.
 * Nothing is written unless every part is valid; what counts on the bill can never be more than what is left of it.
 */
export async function payBillInParts(tx: Tx, ctx: BillPaymentContext, parts: BillPaymentParts): Promise<BillPaymentResult> {
  const { clinicId, userId, expenseId, paidAt } = ctx;
  const written = parts.cheques ?? [];
  const ids = [...new Set(parts.handOverChequeIds ?? [])];
  const cash = parts.cash ?? 0;
  const changeCash = parts.change?.cash ?? 0;
  const changeCheque = parts.change?.cheque;

  await assertNoDuplicates(tx, clinicId, written, 'OUTGOING');
  if (changeCheque) await assertNoDuplicates(tx, clinicId, [changeCheque], 'INCOMING');

  const handed = ids.length
    ? await tx.cheque.findMany({ where: { id: { in: ids }, clinicId, direction: 'INCOMING', status: 'PENDING', amount: { not: null }, dueDate: { not: null } }, select: { id: true, amount: true } })
    : [];
  if (handed.length !== ids.length) throw new ConflictException('بعض الشكات غير متاحة للتحويل (انصرفت أو أُرجعت أو لم تكتمل بياناتها)');

  const chequesFace = sum(written.map((c) => c.amount)) + sum(handed.map((c) => c.amount!));
  const change = changeCash + (changeCheque?.amount ?? 0);
  if (change > 0 && change >= chequesFace) throw new BadRequestException('الباقي الذي أرجعه التاجر يجب أن يكون أقل من قيمة الشكات');
  const onCheques = chequesFace - change;
  const applied = cash + onCheques;
  if (applied <= 0) throw new BadRequestException('لا يوجد مبلغ مدفوع');
  if (applied > ctx.left) {
    const over = applied - ctx.left;
    if (chequesFace > 0) throw new BadRequestException(`المدفوع أكبر من المتبقي على المصروف بـ ${shekels(over)} ₪. سجّل الباقي الذي أرجعه التاجر (نقداً أو شك وارد)`);
    throw new BadRequestException('المبلغ أكبر من المتبقي على المصروف');
  }

  const audit = (action: string, entityType: string, entityId: string, after: object) =>
    tx.auditLog.create({ data: { clinicId, actorUserId: userId, action, entityType, entityId, after } as never });

  if (cash > 0) {
    const p = await tx.expensePayment.create({ data: { clinicId, expenseId, amount: cash, method: 'CASH', paidAt, note: ctx.note ?? null, createdByUserId: userId } });
    await audit('EXPENSE_PAYMENT_CREATED', 'ExpensePayment', p.id, { expenseId, amount: cash, method: 'CASH' });
  }

  const issuedChequeIds: string[] = [];
  let changeChequeId: string | null = null;
  if (chequesFace > 0) {
    const p = await tx.expensePayment.create({
      data: { clinicId, expenseId, amount: onCheques, changeCash, method: 'CHEQUE', paidAt, note: cash > 0 ? null : (ctx.note ?? null), createdByUserId: userId },
    });
    for (const c of written) {
      const made = await tx.cheque.create({ data: { clinicId, direction: 'OUTGOING', ...chequeData(c), expensePaymentId: p.id, createdByUserId: userId }, select: { id: true } });
      issuedChequeIds.push(made.id);
      await audit('CHEQUE_ISSUED', 'Cheque', made.id, { expenseId, amount: c.amount, dueDate: c.dueDate });
    }
    if (ids.length) {
      const moved = await tx.cheque.updateMany({ where: { id: { in: ids }, clinicId, status: 'PENDING' }, data: { status: 'ENDORSED', endorsedAt: paidAt, expensePaymentId: p.id } });
      if (moved.count !== ids.length) throw new ConflictException('بعض الشكات تغيّرت حالتها للتو، حاول مرة أخرى');
      for (const c of handed) await audit('CHEQUE_ENDORSED', 'Cheque', c.id, { expenseId, amount: c.amount });
    }
    if (changeCheque) {
      const made = await tx.cheque.create({
        data: { clinicId, direction: 'INCOMING', ...chequeData(changeCheque), drawerName: changeCheque.drawerName ?? ctx.supplierName ?? null, changeForPaymentId: p.id, createdByUserId: userId },
        select: { id: true },
      });
      changeChequeId = made.id;
      await audit('CHEQUE_CHANGE_RECEIVED', 'Cheque', made.id, { expenseId, amount: changeCheque.amount, dueDate: changeCheque.dueDate });
    }
    await audit('EXPENSE_PAYMENT_CREATED', 'ExpensePayment', p.id, {
      expenseId,
      amount: onCheques,
      method: 'CHEQUE',
      chequesFace,
      ...(issuedChequeIds.length ? { chequeIds: issuedChequeIds } : {}),
      ...(ids.length ? { handedOverChequeIds: ids } : {}),
      ...(change > 0 ? { change: { cash: changeCash, chequeId: changeChequeId, cheque: changeCheque?.amount ?? 0 } } : {}),
    });
  }
  return { applied, issuedChequeIds, changeChequeId };
}
