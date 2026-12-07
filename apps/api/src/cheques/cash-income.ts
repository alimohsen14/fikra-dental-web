import type { TenantClient } from '../tenant/tenant-prisma.service.js';
import { ConflictException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';

/**
 * Clinic income from patients. A cash/card/transfer payment counts on the day it was paid. A cheque payment lowers the patient's balance
 * at once but only counts as income from the day the cheque is CASHED, or the day it is handed on to pay a bill (ENDORSED: it was used as
 * money, and the bill it paid is an expense of the same day). A pending or returned cheque is not money.
 */
export function cashIncomeWhere(range: { gte: Date; lt: Date }): Prisma.PaymentWhereInput {
  return {
    status: 'ACTIVE',
    OR: [
      { method: { not: 'CHEQUE' }, paidAt: range },
      { method: 'CHEQUE', cheque: { is: { status: 'CASHED', cashedAt: range } } },
      { method: 'CHEQUE', cheque: { is: { status: 'ENDORSED', endorsedAt: range } } },
    ],
  };
}

/** The day a payment counts as income (null: not yet). Use together with `cheque: { select: { cashedAt: true, endorsedAt: true, status: true } }`. */
export const cashAt = (p: { method: string; paidAt: Date; cheque?: { status?: string; cashedAt: Date | null; endorsedAt?: Date | null } | null }): Date | null =>
  p.method === 'CHEQUE' ? (p.cheque?.status === 'ENDORSED' ? (p.cheque.endorsedAt ?? null) : (p.cheque?.cashedAt ?? null)) : p.paidAt;

/**
 * When a bill payment is voided (or the bill is), the cheques behind it let go: a handed-on cheque is back in hand, one we wrote is cancelled,
 * and a cheque the supplier gave back as change (not cashed yet) is cancelled too (we hand it back to them).
 */
export async function releaseChequesOf(tx: TenantClient, clinicId: string, expensePaymentIds: string[], reason = 'أُلغيت دفعة المصروف'): Promise<void> {
  if (expensePaymentIds.length === 0) return;
  // Money that already moved through the bank cannot be "un-paid" by voiding the bill payment: a cheque we wrote that was cashed,
  // or a change cheque the supplier gave us that we cashed. The owner must sort that out with the supplier first.
  const moved = await tx.cheque.count({
    where: { clinicId, status: 'CASHED', OR: [{ expensePaymentId: { in: expensePaymentIds }, direction: 'OUTGOING' }, { changeForPaymentId: { in: expensePaymentIds } }] },
  });
  if (moved > 0) throw new ConflictException('لا يمكن إلغاء هذه الدفعة: فيها شك انصرف فعلاً من البنك');
  await tx.cheque.updateMany({ where: { clinicId, expensePaymentId: { in: expensePaymentIds }, direction: 'INCOMING', status: 'ENDORSED' }, data: { status: 'PENDING', endorsedAt: null, expensePaymentId: null } });
  await tx.cheque.updateMany({
    where: { clinicId, expensePaymentId: { in: expensePaymentIds }, direction: 'OUTGOING', status: 'PENDING' },
    data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: reason },
  });
  await tx.cheque.updateMany({
    where: { clinicId, changeForPaymentId: { in: expensePaymentIds }, direction: 'INCOMING', status: 'PENDING' },
    data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: 'أُلغيت دفعة المصروف التي جاء عليها هذا الباقي' },
  });
}
