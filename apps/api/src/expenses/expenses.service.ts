import type { TenantClient } from '../tenant/tenant-prisma.service.js';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types.js';
import { payBillInParts } from '../cheques/bill-payment.js';
import { cashAt, cashIncomeWhere, releaseChequesOf } from '../cheques/cash-income.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { addDaysTo, instantAt, localDate } from '../scheduling/clinic-time.js';
import { TenantPrismaService } from '../tenant/tenant-prisma.service.js';
import type { CreateExpenseDto, ExpensePaymentDto, ListExpensesQuery, SplitPaymentDto, UpdateExpenseDto } from './expenses.dto.js';
import { billFigures, billRemaining, periodRange, shiftMonth } from './period.js';
import { assertPaidOnOrAfterBill, assertRefundsCovered, creditsBySupplier, lockBill, lockSupplier, refundsReceived, voidReturns } from './returns.js';
import type { Period } from './period.js';

type Tx = TenantClient;

const GRACE_MS = 5 * 60_000; // clock differences between the browser and the server
const NOT_FOUND = 'المصروف غير موجود';
const TAKEN = 'هذا الاسم موجود من قبل';
const isUniqueViolation = (e: unknown) => typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002';

export const DEFAULT_CATEGORIES = ['رواتب', 'إيجار', 'كهرباء', 'ماء', 'مشتريات ومواد', 'مختبر', 'صيانة', 'اتصالات وإنترنت', 'أخرى'];

const SELECT = {
  id: true,
  categoryId: true,
  supplierId: true,
  description: true,
  amount: true,
  incurredAt: true,
  status: true,
  voidedAt: true,
  voidReason: true,
  createdAt: true,
  category: { select: { id: true, name: true } },
  supplier: { select: { id: true, name: true } },
  payments: {
    orderBy: [{ paidAt: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      amount: true,
      method: true,
      paidAt: true,
      note: true,
      status: true,
      voidedAt: true,
      voidReason: true,
      changeCash: true,
      cheques: { select: { id: true, direction: true, status: true, amount: true, dueDate: true, chequeNumber: true } },
      // what the supplier gave back by cheque when the cheques were bigger than what was owed
      changeCheques: { select: { id: true, direction: true, status: true, amount: true, dueDate: true, chequeNumber: true } },
    },
  },
  // goods given back to the supplier, and how the part we had paid came back
  returns: {
    orderBy: [{ returnedAt: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      amount: true,
      refundAmount: true,
      refundMethod: true,
      returnedAt: true,
      reason: true,
      status: true,
      voidReason: true,
      cheques: { select: { id: true, direction: true, status: true, amount: true, dueDate: true, chequeNumber: true } },
    },
  },
  // our credit with the supplier used on this bill
  creditUses: { orderBy: [{ usedAt: 'asc' }, { createdAt: 'asc' }], select: { id: true, amount: true, usedAt: true, status: true, voidReason: true } },
} satisfies Prisma.ExpenseSelect;

type Row = Prisma.ExpenseGetPayload<{ select: typeof SELECT }>;

/** What is still owed on a bill (after returns and credit); a voided bill owes nothing. */
function present(row: Row) {
  const f = billFigures(row);
  return { ...row, paid: f.paid, returned: f.returned, refunded: f.refunded, creditUsed: f.creditUsed, remaining: row.status === 'ACTIVE' ? f.remaining : 0 };
}

/** The owner's expenses: bills, who they are owed to, and the money paid on them. Nothing here is ever deleted. */
@Injectable()
export class ExpensesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantPrismaService,
  ) {}

  private async tz(clinicId: string): Promise<string> {
    return (await this.prisma.clinic.findUniqueOrThrow({ where: { id: clinicId }, select: { timezone: true } })).timezone;
  }

  // ---------------------------------------------------------------- categories
  categories() {
    return this.tenant.db.expenseCategory.findMany({ orderBy: [{ name: 'asc' }, { id: 'asc' }], select: { id: true, name: true, isActive: true } });
  }

  async createCategory(name: string) {
    try {
      return await this.tenant.db.expenseCategory.create({ data: { name } as never, select: { id: true, name: true, isActive: true } });
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException(TAKEN);
      throw e;
    }
  }

  async updateCategory(id: string, dto: { name?: string; isActive?: boolean }) {
    if (!(await this.tenant.db.expenseCategory.findUnique({ where: { id }, select: { id: true } }))) throw new NotFoundException('النوع غير موجود');
    try {
      return await this.tenant.db.expenseCategory.update({ where: { id }, data: dto, select: { id: true, name: true, isActive: true } });
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException(TAKEN);
      throw e;
    }
  }

  /** The ready list; names already there are skipped, so pressing it twice changes nothing. */
  async addDefaultCategories(clinicId: string) {
    await this.tenant.db.expenseCategory.createMany({ data: DEFAULT_CATEGORIES.map((name) => ({ clinicId, name })), skipDuplicates: true });
    return this.categories();
  }

  // ---------------------------------------------------------------- suppliers and what we owe them
  /** Money still owed per supplier (active bills only). Bills without a supplier are grouped under null. */
  async debts() {
    const rows = await this.tenant.db.expense.findMany({
      where: { status: 'ACTIVE' },
      select: {
        supplierId: true,
        amount: true,
        payments: { select: { amount: true, status: true } },
        returns: { select: { amount: true, refundAmount: true, status: true } },
        creditUses: { select: { amount: true, status: true } },
      },
    });
    const owed = new Map<string | null, number>();
    for (const r of rows) {
      const left = billRemaining(r);
      if (left > 0) owed.set(r.supplierId, (owed.get(r.supplierId) ?? 0) + left);
    }
    return owed;
  }

  /** `credit`: what the supplier owes us back from returns, to use on their next bills. */
  async suppliers(user: AuthUser) {
    const [list, owed, credits] = await Promise.all([
      this.tenant.db.supplier.findMany({ orderBy: [{ name: 'asc' }, { id: 'asc' }], select: { id: true, name: true, phone: true, notes: true, isActive: true } }),
      this.debts(),
      creditsBySupplier(this.tenant.db as unknown as Tx, user.clinicId!),
    ]);
    const suppliers = list.map((s) => ({ ...s, owed: owed.get(s.id) ?? 0, credit: credits.get(s.id) ?? 0 })).sort((a, b) => b.owed - a.owed || a.name.localeCompare(b.name, 'ar'));
    const unassigned = owed.get(null) ?? 0;
    return { suppliers, owedTotal: suppliers.reduce((t, s) => t + s.owed, 0) + unassigned, owedUnassigned: unassigned };
  }

  async createSupplier(dto: { name: string; phone?: string; notes?: string }) {
    try {
      const s = await this.tenant.db.supplier.create({ data: { name: dto.name, phone: dto.phone ?? null, notes: dto.notes ?? null } as never, select: { id: true, name: true, phone: true, notes: true, isActive: true } });
      return { ...s, owed: 0, credit: 0 };
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException(TAKEN);
      throw e;
    }
  }

  async updateSupplier(clinicId: string, id: string, dto: { name?: string; phone?: string | null; notes?: string | null; isActive?: boolean }) {
    if (!(await this.tenant.db.supplier.findUnique({ where: { id }, select: { id: true } }))) throw new NotFoundException('الجهة غير موجودة');
    try {
      const s = await this.tenant.db.supplier.update({ where: { id }, data: dto, select: { id: true, name: true, phone: true, notes: true, isActive: true } });
      return { ...s, owed: (await this.debts()).get(id) ?? 0, credit: (await creditsBySupplier(this.tenant.db as unknown as Tx, clinicId)).get(id) ?? 0 };
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException(TAKEN);
      throw e;
    }
  }

  // ---------------------------------------------------------------- bills
  private async usableCategory(id: string) {
    const c = await this.tenant.db.expenseCategory.findUnique({ where: { id }, select: { isActive: true } });
    if (!c) throw new NotFoundException('النوع غير موجود');
    if (!c.isActive) throw new BadRequestException('هذا النوع موقوف');
  }

  private async usableSupplier(id: string) {
    const s = await this.tenant.db.supplier.findUnique({ where: { id }, select: { isActive: true, name: true } });
    if (!s) throw new NotFoundException('الجهة غير موجودة');
    if (!s.isActive) throw new BadRequestException('هذه الجهة موقوفة');
    return s;
  }

  async list(user: AuthUser, q: ListExpensesQuery) {
    const tz = await this.tz(user.clinicId!);
    const rows = await this.tenant.db.expense.findMany({
      where: {
        ...(q.from || q.to ? { incurredAt: { ...(q.from ? { gte: instantAt(q.from, 0, tz) } : {}), ...(q.to ? { lt: instantAt(addDaysTo(q.to, 1), 0, tz) } : {}) } } : {}),
        ...(q.supplierId ? { supplierId: q.supplierId } : {}),
        ...(q.categoryId ? { categoryId: q.categoryId } : {}),
      },
      orderBy: [{ incurredAt: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
      take: 500,
      select: SELECT,
    });
    const out = rows.map(present);
    return q.unpaid ? out.filter((e) => e.remaining > 0) : out;
  }

  async get(id: string) {
    const row = await this.tenant.db.expense.findUnique({ where: { id }, select: SELECT });
    if (!row) throw new NotFoundException(NOT_FOUND);
    return present(row);
  }

  async create(user: AuthUser, dto: CreateExpenseDto) {
    const clinicId = user.clinicId!;
    if (dto.incurredAt.getTime() > Date.now() + GRACE_MS) throw new BadRequestException('تاريخ المصروف في المستقبل');
    await this.usableCategory(dto.categoryId);
    const supplier = dto.supplierId ? await this.usableSupplier(dto.supplierId) : null;
    // paid in parts (cash + cheques, maybe with change given back): checked and written by payBillInParts
    const paid = dto.payment ? 0 : (dto.paidAmount ?? dto.amount);
    if (paid > dto.amount) throw new BadRequestException('المدفوع أكبر من مبلغ المصروف');
    const { id, issuedChequeIds, changeChequeId } = await this.tenant.transaction(async (tx) => {
      const e = await tx.expense.create({
        data: { clinicId, categoryId: dto.categoryId, supplierId: dto.supplierId ?? null, description: dto.description ?? null, amount: dto.amount, incurredAt: dto.incurredAt, createdByUserId: user.id },
      });
      if (paid > 0) {
        await tx.expensePayment.create({ data: { clinicId, expenseId: e.id, amount: paid, method: dto.method ?? 'CASH', paidAt: dto.incurredAt, createdByUserId: user.id } });
      }
      const parts = dto.payment
        ? await payBillInParts(tx, { clinicId, userId: user.id, expenseId: e.id, paidAt: dto.incurredAt, left: dto.amount, supplierName: supplier?.name }, dto.payment)
        : { applied: paid, issuedChequeIds: [], changeChequeId: null };
      await this.audit(tx, clinicId, user.id, 'EXPENSE_CREATED', e.id, { after: { amount: dto.amount, paid: parts.applied, categoryId: dto.categoryId, supplierId: dto.supplierId ?? null } });
      return { id: e.id, issuedChequeIds: parts.issuedChequeIds, changeChequeId: parts.changeChequeId };
    });
    return { ...(await this.get(id)), issuedChequeIds, changeChequeId };
  }

  async update(user: AuthUser, id: string, dto: UpdateExpenseDto) {
    const clinicId = user.clinicId!;
    if (!(await this.tenant.db.expense.findUnique({ where: { id }, select: { id: true } }))) throw new NotFoundException(NOT_FOUND);
    if (dto.categoryId) await this.usableCategory(dto.categoryId);
    if (dto.supplierId) await this.usableSupplier(dto.supplierId);
    if (dto.incurredAt && dto.incurredAt.getTime() > Date.now() + GRACE_MS) throw new BadRequestException('تاريخ المصروف في المستقبل');
    await this.tenant.transaction(async (tx) => {
      const e = await lockBill(tx, clinicId, id);
      if (e.status !== 'ACTIVE') throw new ConflictException('المصروف ملغي');
      if (dto.amount !== undefined) {
        const f = billFigures({ ...e, amount: dto.amount });
        if (f.net < 0 || f.net - f.paid + f.refunded - f.creditUsed < 0) throw new BadRequestException(f.returned > 0 ? 'المبلغ أقل من المدفوع والمرتجع' : 'المبلغ أقل من المدفوع');
      }
      // returns and credit belong to the supplier of the bill
      const tied = e.returns.some((r) => r.status === 'ACTIVE') || e.creditUses.some((u) => u.status === 'ACTIVE');
      if (dto.supplierId !== undefined && dto.supplierId !== e.supplierId && tied) throw new ConflictException('على الفاتورة مرتجع أو رصيد مستخدم: لا يمكن تغيير الجهة');
      await tx.expense.update({ where: { id }, data: dto });
      await this.audit(tx, clinicId, user.id, 'EXPENSE_UPDATED', id, { before: { amount: e.amount, categoryId: e.categoryId, supplierId: e.supplierId }, after: dto });
    });
    return this.get(id);
  }

  /** A wrong bill is voided with a reason, together with the payments made on it; it stays visible. */
  async void(user: AuthUser, id: string, reason: string) {
    const clinicId = user.clinicId!;
    if (!(await this.tenant.db.expense.findUnique({ where: { id }, select: { id: true } }))) throw new NotFoundException(NOT_FOUND);
    await this.tenant.transaction(async (tx) => {
      const e = await lockBill(tx, clinicId, id);
      if (e.status !== 'ACTIVE') throw new ConflictException('المصروف ملغي من قبل');
      // returns first (they may refuse: a supplier's cheque already cashed, or credit already used elsewhere); credit used on this bill goes back to the supplier
      if (e.supplierId) await lockSupplier(tx, clinicId, e.supplierId);
      const usedHere = e.creditUses.filter((u) => u.status === 'ACTIVE');
      await voidReturns(
        tx,
        { clinicId, userId: user.id, supplierId: e.supplierId, reason: `أُلغي المصروف: ${reason}`, creditFreedOnBill: usedHere.reduce((t, u) => t + u.amount, 0) },
        e.returns.filter((r) => r.status === 'ACTIVE').map((r) => r.id),
      );
      await tx.supplierCreditUse.updateMany({ where: { expenseId: id, clinicId, status: 'ACTIVE' }, data: { status: 'VOIDED', voidedAt: new Date(), voidReason: `أُلغي المصروف: ${reason}`, voidedByUserId: user.id } });
      const done = await tx.expense.updateMany({ where: { id, clinicId, status: 'ACTIVE' }, data: { status: 'VOIDED', voidedAt: new Date(), voidReason: reason, voidedByUserId: user.id } });
      if (done.count !== 1) throw new ConflictException('المصروف ملغي من قبل');
      await tx.expensePayment.updateMany({
        where: { expenseId: id, clinicId, status: 'ACTIVE' },
        data: { status: 'VOIDED', voidedAt: new Date(), voidReason: `أُلغي المصروف: ${reason}`, voidedByUserId: user.id },
      });
      await releaseChequesOf(tx, clinicId, e.payments.filter((p) => p.status === 'ACTIVE').map((p) => p.id), `أُلغي المصروف: ${reason}`);
      await this.audit(tx, clinicId, user.id, 'EXPENSE_VOIDED', id, { before: { amount: e.amount, paid: billFigures(e).paid }, after: { reason } });
    });
    return this.get(id);
  }

  async addPayment(user: AuthUser, id: string, dto: ExpensePaymentDto) {
    const clinicId = user.clinicId!;
    if (!(await this.tenant.db.expense.findUnique({ where: { id }, select: { id: true } }))) throw new NotFoundException(NOT_FOUND);
    if (dto.paidAt.getTime() > Date.now() + GRACE_MS) throw new BadRequestException('تاريخ الدفعة في المستقبل');
    await this.tenant.transaction(async (tx) => {
      const e = await lockBill(tx, clinicId, id);
      if (e.status !== 'ACTIVE') throw new ConflictException('المصروف ملغي');
      assertPaidOnOrAfterBill(await this.tz(clinicId), e.incurredAt, dto.paidAt);
      if (dto.amount > billRemaining(e)) throw new BadRequestException('المبلغ أكبر من المتبقي على المصروف');
      const p = await tx.expensePayment.create({ data: { clinicId, expenseId: id, amount: dto.amount, method: dto.method, paidAt: dto.paidAt, note: dto.note ?? null, createdByUserId: user.id } });
      await this.audit(tx, clinicId, user.id, 'EXPENSE_PAYMENT_CREATED', p.id, { after: { expenseId: id, amount: dto.amount, method: dto.method } });
    });
    return this.get(id);
  }

  /**
   * One payment split between cash and cheques (ones we write now and/or patients' cheques handed over). When the cheques are bigger
   * than what is owed, the supplier's change (cash and/or an incoming cheque) is recorded too, and only the difference counts on the bill.
   */
  async splitPayment(user: AuthUser, id: string, dto: SplitPaymentDto) {
    const clinicId = user.clinicId!;
    const bill = await this.tenant.db.expense.findUnique({ where: { id }, select: { id: true, supplier: { select: { name: true } } } });
    if (!bill) throw new NotFoundException(NOT_FOUND);
    if (dto.paidAt.getTime() > Date.now() + GRACE_MS) throw new BadRequestException('تاريخ الدفعة في المستقبل');
    const { paidAt, note, ...parts } = dto;
    const r = await this.tenant.transaction(async (tx) => {
      const e = await lockBill(tx, clinicId, id);
      if (e.status !== 'ACTIVE') throw new ConflictException('المصروف ملغي');
      assertPaidOnOrAfterBill(await this.tz(clinicId), e.incurredAt, paidAt);
      return payBillInParts(tx, { clinicId, userId: user.id, expenseId: id, paidAt, note, left: billRemaining(e), supplierName: bill.supplier?.name }, parts);
    });
    return { ...(await this.get(id)), issuedChequeIds: r.issuedChequeIds, changeChequeId: r.changeChequeId };
  }

  async voidPayment(user: AuthUser, paymentId: string, reason: string) {
    const clinicId = user.clinicId!;
    const p = await this.tenant.db.expensePayment.findUnique({ where: { id: paymentId }, select: { id: true, expenseId: true, amount: true } });
    if (!p) throw new NotFoundException('الدفعة غير موجودة');
    await this.tenant.transaction(async (tx) => {
      await lockBill(tx, clinicId, p.expenseId);
      const done = await tx.expensePayment.updateMany({ where: { id: paymentId, clinicId, status: 'ACTIVE' }, data: { status: 'VOIDED', voidedAt: new Date(), voidReason: reason, voidedByUserId: user.id } });
      if (done.count !== 1) throw new ConflictException('هذه الدفعة ملغية من قبل');
      await releaseChequesOf(tx, clinicId, [paymentId], `أُلغيت دفعة المصروف: ${reason}`);
      await assertRefundsCovered(tx, clinicId, p.expenseId);
      await this.audit(tx, clinicId, user.id, 'EXPENSE_PAYMENT_VOIDED', paymentId, { before: { amount: p.amount, expenseId: p.expenseId }, after: { reason } });
    });
    return this.get(p.expenseId);
  }

  // ---------------------------------------------------------------- one period (day, week, month, year)
  /**
   * Income is what patients paid in the period; expenses are what the clinic actually paid out in it
   * (by the day the money left), so profit is plain cash in minus cash out. Bills not paid yet are shown as debt.
   */
  /**
   * Every payment that left the clinic in the period, newest first: bill payments, salaries and advances (voided ones are left out),
   * plus money suppliers gave back for returned goods (kind REFUND: money in, it lowers the expenses of the period).
   */
  async paidOut(user: AuthUser, period: Period, date: string) {
    if (Number.isNaN(Date.parse(`${date}T00:00:00Z`))) throw new BadRequestException('تاريخ غير صالح');
    const tz = await this.tz(user.clinicId!);
    const r = periodRange(period, date);
    const range = { gte: instantAt(r.from, 0, tz), lt: instantAt(r.to, 0, tz) };
    const [bills, salaries, refunds] = await Promise.all([
      this.tenant.db.expensePayment.findMany({
        where: { status: 'ACTIVE', paidAt: range },
        select: { id: true, amount: true, method: true, paidAt: true, note: true, expense: { select: { description: true, category: { select: { name: true } }, supplier: { select: { name: true } } } } },
      }),
      this.tenant.db.salaryPayment.findMany({
        where: { status: 'ACTIVE', paidAt: range },
        select: { id: true, kind: true, amount: true, method: true, paidAt: true, note: true, entry: { select: { user: { select: { fullName: true } } } } },
      }),
      refundsReceived(this.tenant.db as unknown as Tx, user.clinicId!, range),
    ]);
    return [
      ...bills.map((p) => ({
        id: p.id,
        kind: 'BILL' as const,
        title: p.expense.category.name,
        subtitle: [p.expense.supplier?.name, p.expense.description].filter(Boolean).join(' · ') || null,
        amount: p.amount,
        method: p.method,
        paidAt: p.paidAt,
        note: p.note,
      })),
      ...salaries.map((p) => ({
        id: p.id,
        kind: p.kind,
        title: p.kind === 'ADVANCE' ? 'سلفة' : 'راتب',
        subtitle: p.entry.user.fullName,
        amount: p.amount,
        method: p.method,
        paidAt: p.paidAt,
        note: p.note,
      })),
      ...refunds.map((r) => ({
        id: r.id,
        kind: 'REFUND' as const,
        title: `مرتجع · ${r.category}`,
        subtitle: [r.supplier, r.description].filter(Boolean).join(' · ') || null,
        amount: r.amount,
        method: r.method,
        paidAt: r.at,
        note: r.reason,
      })),
    ].sort((a, b) => b.paidAt.getTime() - a.paidAt.getTime() || a.id.localeCompare(b.id));
  }

  async summary(user: AuthUser, period: Period, date: string) {
    if (Number.isNaN(Date.parse(`${date}T00:00:00Z`))) throw new BadRequestException('تاريخ غير صالح');
    const tz = await this.tz(user.clinicId!);
    const r = periodRange(period, date);
    const range = { gte: instantAt(r.from, 0, tz), lt: instantAt(r.to, 0, tz) };
    const [income, paidOut, incurred, categories, owed, salaryPaid, refunds, returns] = await Promise.all([
      this.tenant.db.payment.findMany({ where: cashIncomeWhere(range), select: { amount: true, method: true } }),
      this.tenant.db.expensePayment.findMany({ where: { status: 'ACTIVE', paidAt: range }, select: { amount: true, method: true, expense: { select: { categoryId: true } } } }),
      this.tenant.db.expense.findMany({ where: { status: 'ACTIVE', incurredAt: range }, select: { amount: true, categoryId: true } }),
      this.tenant.db.expenseCategory.findMany({ select: { id: true, name: true } }),
      this.debts(),
      this.tenant.db.salaryPayment.aggregate({ where: { status: 'ACTIVE', paidAt: range }, _sum: { amount: true } }),
      refundsReceived(this.tenant.db as unknown as Tx, user.clinicId!, range),
      // goods given back in the period lower what was bought in it
      this.tenant.db.expenseReturn.findMany({ where: { status: 'ACTIVE', returnedAt: range, expense: { is: { status: 'ACTIVE' } } }, select: { amount: true, expense: { select: { categoryId: true } } } }),
    ]);
    const salaries = salaryPaid._sum.amount ?? 0;
    const byCat = new Map<string, { incurred: number; paid: number }>();
    const slot = (id: string) => byCat.get(id) ?? byCat.set(id, { incurred: 0, paid: 0 }).get(id)!;
    for (const e of incurred) slot(e.categoryId).incurred += e.amount;
    for (const p of paidOut) slot(p.expense.categoryId).paid += p.amount;
    for (const r of returns) slot(r.expense.categoryId).incurred -= r.amount;
    for (const r of refunds) slot(r.categoryId).paid -= r.amount;
    const names = new Map(categories.map((c) => [c.id, c.name]));
    const refundsTotal = refunds.reduce((t, r) => t + r.amount, 0);
    // money back from suppliers lowers what the clinic paid out in the period
    const expensesPaid = paidOut.reduce((t, p) => t + p.amount, 0) + salaries - refundsTotal;
    const incomeTotal = income.reduce((t, p) => t + p.amount, 0);
    return {
      period,
      from: r.from,
      to: addDaysTo(r.to, -1), // the last day, included
      income: incomeTotal,
      incomeCount: income.length,
      // how much of it moved by cheque (income: cheques cashed or handed on in this period; expenses: bills paid by cheque in this period)
      incomeByCheque: income.filter((p) => p.method === 'CHEQUE').reduce((t, p) => t + p.amount, 0),
      expensesByCheque:
        paidOut.filter((p) => p.method === 'CHEQUE').reduce((t, p) => t + p.amount, 0) - refunds.filter((r) => r.method === 'CHEQUE').reduce((t, r) => t + r.amount, 0),
      expensesPaid,
      /** Money suppliers gave back for returned goods in the period (already taken off expensesPaid). */
      refunds: refundsTotal,
      /** Value of goods given back in the period (already taken off expensesIncurred). */
      returned: returns.reduce((t, r) => t + r.amount, 0),
      expensesIncurred: incurred.reduce((t, e) => t + e.amount, 0) - returns.reduce((t, r) => t + r.amount, 0) + salaries,
      profit: incomeTotal - expensesPaid,
      byCategory: [
        ...[...byCat.entries()].map(([categoryId, v]) => ({ categoryId, name: names.get(categoryId) ?? '-', ...v })),
        ...(salaries > 0 ? [{ categoryId: 'salaries', name: 'رواتب وسلف', incurred: salaries, paid: salaries }] : []),
      ].sort((a, b) => b.paid + b.incurred - (a.paid + a.incurred) || a.name.localeCompare(b.name, 'ar')),
      owedNow: [...owed.values()].reduce((t, v) => t + v, 0),
    };
  }

  /**
   * Months side by side, oldest first: either a whole calendar year (January to December, months that have not
   * come yet are empty) or the last `count` months ending with the current one. For each: what patients paid, what
   * the clinic paid out (expenses + salaries, by the day the money moved) and the difference.
   */
  async months(user: AuthUser, which: { count: number } | { year: number }) {
    const tz = await this.tz(user.clinicId!);
    const thisMonth = localDate(new Date(), tz).slice(0, 7);
    const list: string[] = [];
    if ('year' in which) for (let m = 1; m <= 12; m++) list.push(`${which.year}-${String(m).padStart(2, '0')}`);
    else for (let i = which.count - 1; i >= 0; i--) list.push(shiftMonth(thisMonth, -i));
    const last = list[list.length - 1]!;
    const range = { gte: instantAt(`${list[0]}-01`, 0, tz), lt: instantAt(shiftMonth(last, 1) + '-01', 0, tz) };
    const [income, expenses, salaries, refunds] = await Promise.all([
      this.tenant.db.payment.findMany({ where: cashIncomeWhere(range), select: { amount: true, paidAt: true, method: true, cheque: { select: { status: true, cashedAt: true, endorsedAt: true } } } }),
      this.tenant.db.expensePayment.findMany({ where: { status: 'ACTIVE', paidAt: range }, select: { amount: true, paidAt: true } }),
      this.tenant.db.salaryPayment.findMany({ where: { status: 'ACTIVE', paidAt: range }, select: { amount: true, paidAt: true } }),
      refundsReceived(this.tenant.db as unknown as Tx, user.clinicId!, range),
    ]);
    const rows = new Map(list.map((month) => [month, { month, income: 0, expensesPaid: 0, salariesPaid: 0, profit: 0 }]));
    const add = (src: { amount: number; paidAt: Date }[], key: 'income' | 'expensesPaid' | 'salariesPaid') => {
      for (const r of src) {
        const row = rows.get(localDate(r.paidAt, tz).slice(0, 7));
        if (row) row[key] += r.amount;
      }
    };
    add(income.flatMap((p) => { const at = cashAt(p); return at ? [{ amount: p.amount, paidAt: at }] : []; }), 'income');
    add(expenses, 'expensesPaid');
    add(refunds.map((r) => ({ amount: -r.amount, paidAt: r.at })), 'expensesPaid'); // money back from suppliers
    add(salaries, 'salariesPaid');
    return [...rows.values()].map((r) => ({ ...r, profit: r.income - r.expensesPaid - r.salariesPaid }));
  }

  // ---------------------------------------------------------------- internals
  private audit(tx: Tx, clinicId: string, actorUserId: string, action: string, id: string, extra: { before?: object; after?: object } = {}) {
    return tx.auditLog.create({ data: { clinicId, actorUserId, action, entityType: action.startsWith('EXPENSE_PAYMENT') ? 'ExpensePayment' : 'Expense', entityId: id, ...extra } as never });
  }
}
