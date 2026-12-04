import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types.js';
import { assertNoDuplicates, chequeData, shekels } from '../cheques/bill-payment.js';
import { PrismaService } from '../database/prisma.service.js';
import { localDate } from '../scheduling/clinic-time.js';
import { TenantPrismaService } from '../tenant/tenant-prisma.service.js';
import type { CreateReturnDto, UseCreditDto } from './expenses.dto.js';
import { ExpensesService } from './expenses.service.js';
import { billFigures } from './period.js';
import { assertRefundsCovered, lockBill, lockSupplier, supplierCredit, voidReturns } from './returns.js';

const GRACE_MS = 5 * 60_000; // clock differences between the browser and the server
const NOT_FOUND = 'المصروف غير موجود';

/**
 * Returns to a supplier (goods given back) and the credit they leave with the supplier. The bill and its payments stay as they were;
 * a return is its own row, voided (never deleted) when it was wrong. See returns.ts for how the figures work.
 */
@Injectable()
export class ExpenseReturnsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantPrismaService,
    private readonly expenses: ExpensesService,
  ) {}

  private async tz(clinicId: string): Promise<string> {
    return (await this.prisma.clinic.findUniqueOrThrow({ where: { id: clinicId }, select: { timezone: true } })).timezone;
  }

  /** Not in the future, and not before the day of the bill. */
  private async assertDay(clinicId: string, at: Date, billDay: Date, what: string) {
    if (at.getTime() > Date.now() + GRACE_MS) throw new BadRequestException(`تاريخ ${what} في المستقبل`);
    const tz = await this.tz(clinicId);
    if (localDate(at, tz) < localDate(billDay, tz)) throw new BadRequestException(`تاريخ ${what} قبل تاريخ الفاتورة`);
  }

  async create(user: AuthUser, expenseId: string, dto: CreateReturnDto) {
    const clinicId = user.clinicId!;
    const bill = await this.tenant.db.expense.findUnique({ where: { id: expenseId }, select: { incurredAt: true, supplier: { select: { name: true } } } });
    if (!bill) throw new NotFoundException(NOT_FOUND);
    await this.assertDay(clinicId, dto.returnedAt, bill.incurredAt, 'المرتجع');
    const refundChequeId = await this.prisma.$transaction(async (tx) => {
      const e = await lockBill(tx, clinicId, expenseId);
      if (e.status !== 'ACTIVE') throw new ConflictException('المصروف ملغي');
      const f = billFigures(e);
      if (dto.amount > f.net) throw new BadRequestException(`المرتجع أكبر من قيمة البضاعة على الفاتورة (${shekels(f.net)} ₪)`);
      // what was still owed absorbs the return first; the rest we had already paid, so the supplier owes it back to us
      const refundAmount = Math.max(0, dto.amount - f.remaining);
      if (refundAmount === 0 && dto.refund) throw new BadRequestException('المرتجع كله يُخصم من المتبقي على الفاتورة: لا يوجد مبلغ يرجع لك');
      if (refundAmount > 0 && !dto.refund) throw new BadRequestException(`دفعت ثمن ${shekels(refundAmount)} ₪ من هذه البضاعة: حدّد كيف رجعت لك (نقداً أو شك أو رصيد عند المورد)`);
      const method = refundAmount > 0 ? dto.refund!.method : null;
      if ((method === 'CHEQUE' || method === 'CREDIT') && !e.supplierId) throw new BadRequestException('اختر الجهة (المورد) على الفاتورة أولاً');
      if (dto.refund?.method === 'CHEQUE' && dto.refund.cheque.amount !== refundAmount) throw new BadRequestException(`مبلغ شك المورد يجب أن يساوي المبلغ الراجع (${shekels(refundAmount)} ₪)`);
      const r = await tx.expenseReturn.create({
        data: { clinicId, expenseId, amount: dto.amount, refundAmount, refundMethod: method, returnedAt: dto.returnedAt, reason: dto.reason, createdByUserId: user.id },
      });
      let chequeId: string | null = null;
      if (dto.refund?.method === 'CHEQUE') {
        const c = dto.refund.cheque;
        await assertNoDuplicates(tx, clinicId, [c], 'INCOMING');
        const made = await tx.cheque.create({
          data: { clinicId, direction: 'INCOMING', ...chequeData(c), drawerName: c.drawerName ?? bill.supplier?.name ?? null, expenseReturnId: r.id, createdByUserId: user.id },
          select: { id: true },
        });
        chequeId = made.id;
        await tx.auditLog.create({ data: { clinicId, actorUserId: user.id, action: 'CHEQUE_REFUND_RECEIVED', entityType: 'Cheque', entityId: made.id, after: { expenseId, amount: c.amount, dueDate: c.dueDate } } });
      }
      await tx.auditLog.create({
        data: { clinicId, actorUserId: user.id, action: 'EXPENSE_RETURN_CREATED', entityType: 'ExpenseReturn', entityId: r.id, after: { expenseId, amount: dto.amount, refundAmount, refundMethod: method, reason: dto.reason } },
      });
      return chequeId;
    });
    return { ...(await this.expenses.get(expenseId)), refundChequeId };
  }

  async void(user: AuthUser, returnId: string, reason: string) {
    const clinicId = user.clinicId!;
    const r = await this.tenant.db.expenseReturn.findUnique({ where: { id: returnId }, select: { expenseId: true } });
    if (!r) throw new NotFoundException('المرتجع غير موجود');
    await this.prisma.$transaction(async (tx) => {
      const e = await lockBill(tx, clinicId, r.expenseId);
      if (e.supplierId) await lockSupplier(tx, clinicId, e.supplierId);
      await voidReturns(tx, { clinicId, userId: user.id, supplierId: e.supplierId, reason }, [returnId]);
    });
    return this.expenses.get(r.expenseId);
  }

  /** Pays (part of) a bill with our credit at its supplier. No money moves, so it is not an expense of the day. */
  async useCredit(user: AuthUser, expenseId: string, dto: UseCreditDto) {
    const clinicId = user.clinicId!;
    const bill = await this.tenant.db.expense.findUnique({ where: { id: expenseId }, select: { incurredAt: true } });
    if (!bill) throw new NotFoundException(NOT_FOUND);
    if (dto.usedAt.getTime() > Date.now() + GRACE_MS) throw new BadRequestException('التاريخ في المستقبل');
    await this.prisma.$transaction(async (tx) => {
      const e = await lockBill(tx, clinicId, expenseId);
      if (e.status !== 'ACTIVE') throw new ConflictException('المصروف ملغي');
      if (!e.supplierId) throw new BadRequestException('هذه الفاتورة بلا جهة: الرصيد يُستخدم على فواتير المورد نفسه');
      await lockSupplier(tx, clinicId, e.supplierId);
      if (dto.amount > billFigures(e).remaining) throw new BadRequestException('المبلغ أكبر من المتبقي على المصروف');
      const credit = await supplierCredit(tx, clinicId, e.supplierId);
      if (dto.amount > credit) throw new BadRequestException(`رصيدك عند هذا المورد ${shekels(credit)} ₪ فقط`);
      const u = await tx.supplierCreditUse.create({ data: { clinicId, supplierId: e.supplierId, expenseId, amount: dto.amount, usedAt: dto.usedAt, createdByUserId: user.id } });
      await tx.auditLog.create({ data: { clinicId, actorUserId: user.id, action: 'SUPPLIER_CREDIT_USED', entityType: 'SupplierCreditUse', entityId: u.id, after: { expenseId, amount: dto.amount } } });
    });
    return this.expenses.get(expenseId);
  }

  async voidCreditUse(user: AuthUser, id: string, reason: string) {
    const clinicId = user.clinicId!;
    const u = await this.tenant.db.supplierCreditUse.findUnique({ where: { id }, select: { expenseId: true, amount: true } });
    if (!u) throw new NotFoundException('غير موجود');
    await this.prisma.$transaction(async (tx) => {
      await lockBill(tx, clinicId, u.expenseId);
      const done = await tx.supplierCreditUse.updateMany({ where: { id, clinicId, status: 'ACTIVE' }, data: { status: 'VOIDED', voidedAt: new Date(), voidReason: reason, voidedByUserId: user.id } });
      if (done.count !== 1) throw new ConflictException('ملغي من قبل');
      await assertRefundsCovered(tx, clinicId, u.expenseId);
      await tx.auditLog.create({ data: { clinicId, actorUserId: user.id, action: 'SUPPLIER_CREDIT_USE_VOIDED', entityType: 'SupplierCreditUse', entityId: id, before: { amount: u.amount }, after: { reason } } });
    });
    return this.expenses.get(u.expenseId);
  }
}
