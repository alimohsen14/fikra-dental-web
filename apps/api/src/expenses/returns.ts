import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { localDate } from '../scheduling/clinic-time.js';
import { billFigures } from './period.js';

type Tx = Prisma.TransactionClient;

/**
 * Helpers for returns to a supplier, used inside the caller's transaction (by the expenses and the cheques code).
 *
 * How a return works: the value of the goods given back first comes off what is still owed on the bill. If we had already paid
 * for (part of) them, the supplier settles that part (`refundAmount`): cash back, a cheque to us, or credit kept with them that
 * we use later on another of their bills (SupplierCreditUse). The original payments are never touched.
 */

/** Locks the bill row until the transaction ends and reads it with everything that decides what is owed on it. */
export async function lockBill(tx: Tx, clinicId: string, id: string) {
  const touched = await tx.expense.updateMany({ where: { id, clinicId }, data: { updatedAt: new Date() } });
  if (touched.count !== 1) throw new NotFoundException('المصروف غير موجود');
  return tx.expense.findFirstOrThrow({ where: { id, clinicId }, include: { payments: true, returns: true, creditUses: true } });
}

/** A payment cannot be dated before the day of the bill it pays (clinic time): it would count in a period before the bill existed. */
export async function assertPaidOnOrAfterBill(tx: Tx, clinicId: string, incurredAt: Date, paidAt: Date) {
  const tz = (await tx.clinic.findUniqueOrThrow({ where: { id: clinicId }, select: { timezone: true } })).timezone;
  if (localDate(paidAt, tz) < localDate(incurredAt, tz)) throw new BadRequestException('تاريخ الدفعة قبل تاريخ الفاتورة');
}

/** Locks the supplier row, so two requests can never spend the same credit. */
export async function lockSupplier(tx: Tx, clinicId: string, supplierId: string) {
  // writing the same name back takes the row lock (no raw SQL on clinic tables)
  const s = await tx.supplier.findFirst({ where: { id: supplierId, clinicId }, select: { name: true } });
  if (!s) throw new NotFoundException('الجهة غير موجودة');
  await tx.supplier.updateMany({ where: { id: supplierId, clinicId }, data: { name: s.name } });
}

/** Our credit with a supplier: returns they settled as credit, minus the credit already used on their bills. */
export async function supplierCredit(db: Tx, clinicId: string, supplierId: string): Promise<number> {
  const [given, used] = await Promise.all([
    db.expenseReturn.aggregate({ where: { clinicId, status: 'ACTIVE', refundMethod: 'CREDIT', expense: { is: { supplierId, status: 'ACTIVE' } } }, _sum: { refundAmount: true } }),
    db.supplierCreditUse.aggregate({ where: { clinicId, supplierId, status: 'ACTIVE' }, _sum: { amount: true } }),
  ]);
  return (given._sum.refundAmount ?? 0) - (used._sum.amount ?? 0);
}

/** Credit per supplier (only suppliers that have some). */
export async function creditsBySupplier(db: Tx, clinicId: string): Promise<Map<string, number>> {
  const [given, used] = await Promise.all([
    db.expenseReturn.findMany({
      where: { clinicId, status: 'ACTIVE', refundMethod: 'CREDIT', expense: { is: { status: 'ACTIVE', supplierId: { not: null } } } },
      select: { refundAmount: true, expense: { select: { supplierId: true } } },
    }),
    db.supplierCreditUse.groupBy({ by: ['supplierId'], where: { clinicId, status: 'ACTIVE' }, _sum: { amount: true } }),
  ]);
  const out = new Map<string, number>();
  for (const r of given) out.set(r.expense.supplierId!, (out.get(r.expense.supplierId!) ?? 0) + r.refundAmount);
  for (const u of used) out.set(u.supplierId, (out.get(u.supplierId) ?? 0) - (u._sum.amount ?? 0));
  for (const [k, v] of out) if (v === 0) out.delete(k);
  return out;
}

/**
 * After a payment or a credit use is voided: we cannot have been paid back more than we paid. Call it after the change, inside the
 * same transaction (throwing rolls the change back).
 */
export async function assertRefundsCovered(tx: Tx, clinicId: string, expenseId: string) {
  const e = await tx.expense.findFirstOrThrow({ where: { id: expenseId, clinicId }, include: { payments: true, returns: true, creditUses: true } });
  const f = billFigures(e);
  if (f.refunded > f.paid + f.creditUsed) throw new ConflictException('على هذه الفاتورة مرتجع رجع لك ثمنه: ألغِ المرتجع أولاً');
}

/**
 * Voids returns (all of them belong to one bill). Refused when the supplier's cheque for one of them was already cashed or handed on,
 * or when the credit it gave was already used. A supplier's cheque still in hand is cancelled (we give it back).
 */
export async function voidReturns(
  tx: Tx,
  ctx: { clinicId: string; userId: string; supplierId: string | null; reason: string; creditFreedOnBill?: number },
  ids: string[],
) {
  if (ids.length === 0) return;
  const { clinicId } = ctx;
  const rows = await tx.expenseReturn.findMany({ where: { id: { in: ids }, clinicId, status: 'ACTIVE' }, select: { id: true, refundAmount: true, refundMethod: true } });
  if (rows.length !== ids.length) throw new ConflictException('هذا المرتجع ملغي من قبل');
  const moved = await tx.cheque.count({ where: { clinicId, expenseReturnId: { in: ids }, status: { in: ['CASHED', 'ENDORSED'] } } });
  if (moved > 0) throw new ConflictException('لا يمكن إلغاء المرتجع: شك المورد انصرف أو تحوّل لدفع فاتورة');
  const credit = rows.filter((r) => r.refundMethod === 'CREDIT').reduce((t, r) => t + r.refundAmount, 0);
  if (credit > 0 && ctx.supplierId) {
    const left = (await supplierCredit(tx, clinicId, ctx.supplierId)) + (ctx.creditFreedOnBill ?? 0) - credit;
    if (left < 0) throw new ConflictException('رصيدك عند المورد من هذا المرتجع مستخدم على فاتورة أخرى: ألغِ استخدام الرصيد أولاً');
  }
  const now = new Date();
  await tx.expenseReturn.updateMany({ where: { id: { in: ids }, clinicId, status: 'ACTIVE' }, data: { status: 'VOIDED', voidedAt: now, voidReason: ctx.reason, voidedByUserId: ctx.userId } });
  await tx.cheque.updateMany({
    where: { clinicId, expenseReturnId: { in: ids }, status: 'PENDING' },
    data: { status: 'CANCELLED', cancelledAt: now, cancelReason: `أُلغي المرتجع: ${ctx.reason}` },
  });
  for (const r of rows) {
    await tx.auditLog.create({ data: { clinicId, actorUserId: ctx.userId, action: 'EXPENSE_RETURN_VOIDED', entityType: 'ExpenseReturn', entityId: r.id, after: { reason: ctx.reason } } as never });
  }
}

/**
 * Money a supplier gave back for returned goods, by the day it reached us: cash on the day of the return, a cheque on the day it was
 * cashed (or handed on to pay a bill). Credit is not money. `range` limits the day.
 */
export async function refundsReceived(db: Tx, clinicId: string, range: { gte: Date; lt: Date }) {
  const select = { id: true, refundAmount: true, reason: true, expense: { select: { categoryId: true, description: true, category: { select: { name: true } }, supplier: { select: { name: true } } } } } as const;
  const [cash, cheques] = await Promise.all([
    db.expenseReturn.findMany({ where: { clinicId, status: 'ACTIVE', refundMethod: 'CASH', refundAmount: { gt: 0 }, returnedAt: range }, select: { ...select, returnedAt: true } }),
    db.cheque.findMany({
      where: {
        clinicId,
        refundFor: { is: { status: 'ACTIVE' } },
        OR: [{ status: 'CASHED', cashedAt: range }, { status: 'ENDORSED', endorsedAt: range }],
      },
      select: { id: true, amount: true, status: true, cashedAt: true, endorsedAt: true, refundFor: { select } },
    }),
  ]);
  type Ret = (typeof cash)[number];
  const row = (r: Omit<Ret, 'returnedAt'>, id: string, amount: number, at: Date, method: 'CASH' | 'CHEQUE') => ({
    id,
    returnId: r.id,
    amount,
    at,
    method,
    reason: r.reason,
    categoryId: r.expense.categoryId,
    category: r.expense.category.name,
    supplier: r.expense.supplier?.name ?? null,
    description: r.expense.description,
  });
  return [
    ...cash.map((r) => row(r, r.id, r.refundAmount, r.returnedAt, 'CASH')),
    ...cheques.map((c) => row(c.refundFor!, c.id, c.amount ?? 0, (c.status === 'CASHED' ? c.cashedAt : c.endorsedAt)!, 'CHEQUE')),
  ];
}
