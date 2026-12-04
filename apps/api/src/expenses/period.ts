import { addDaysTo, weekdayOfDate } from '../scheduling/clinic-time.js';

export type Period = 'day' | 'week' | 'month' | 'year';

/** Calendar days: `from` included, `to` excluded. The week starts on Saturday, as in Palestine. */
export function periodRange(period: Period, date: string): { from: string; to: string } {
  const [y, m] = date.split('-').map(Number) as [number, number];
  switch (period) {
    case 'day':
      return { from: date, to: addDaysTo(date, 1) };
    case 'week': {
      const back = (weekdayOfDate(date) + 1) % 7; // Sat 0, Sun 1, ... Fri 6
      const from = addDaysTo(date, -back);
      return { from, to: addDaysTo(from, 7) };
    }
    case 'month': {
      const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
      return { from: `${y}-${String(m).padStart(2, '0')}-01`, to: next };
    }
    case 'year':
      return { from: `${y}-01-01`, to: `${y + 1}-01-01` };
  }
}

export interface PaymentLike {
  amount: number;
  status: 'ACTIVE' | 'VOIDED';
}
export const paidTotal = (payments: PaymentLike[]): number => payments.reduce((t, p) => (p.status === 'ACTIVE' ? t + p.amount : t), 0);
export const remainingOf = (amount: number, payments: PaymentLike[]): number => Math.max(0, amount - paidTotal(payments));

export interface ReturnLike {
  amount: number;
  refundAmount: number;
  status: 'ACTIVE' | 'VOIDED';
}
export interface BillLike {
  amount: number;
  payments: PaymentLike[];
  returns?: ReturnLike[];
  creditUses?: PaymentLike[];
}

/**
 * The figures of one bill, counting only active rows:
 * - returned: value of the goods given back; net = what the bill is really worth now (amount - returned);
 * - refunded: the part of the returns we had already paid for, given back to us (cash, cheque or credit with the supplier);
 * - creditUsed: our credit with the supplier used on this bill (it pays like money, but no money moves);
 * - remaining: what is still owed = net - paid + refunded - creditUsed (never below 0).
 */
export function billFigures(b: BillLike) {
  const returns = (b.returns ?? []).filter((r) => r.status === 'ACTIVE');
  const paid = paidTotal(b.payments);
  const returned = returns.reduce((t, r) => t + r.amount, 0);
  const refunded = returns.reduce((t, r) => t + r.refundAmount, 0);
  const creditUsed = paidTotal(b.creditUses ?? []);
  const net = b.amount - returned;
  return { paid, returned, refunded, creditUsed, net, remaining: Math.max(0, net - paid + refunded - creditUsed) };
}
export const billRemaining = (b: BillLike): number => billFigures(b).remaining;

/** "2026-11" moved by whole months (negative = back). */
export function shiftMonth(month: string, steps: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const t = y * 12 + (m - 1) + steps;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}
