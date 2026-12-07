import type { TenantClient } from '../tenant/tenant-prisma.service.js';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnsupportedMediaTypeException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types.js';
import { detectImage } from '../clinic/logo.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { localDate } from '../scheduling/clinic-time.js';
import { TenantPrismaService } from '../tenant/tenant-prisma.service.js';
import { paidTotal } from '../treatments/money.js';
import { billRemaining } from '../expenses/period.js';
import { assertPaidOnOrAfterBill, assertRefundsCovered, lockBill } from '../expenses/returns.js';
import { payBillInParts } from './bill-payment.js';
import { releaseChequesOf } from './cash-income.js';
import type { CreateChequeDto, CreateOutgoingChequeDto, EndorseChequesDto, ListChequesQuery, UpdateChequeDto } from './cheques.dto.js';
import { ChequeStorage } from './cheques.storage.js';

type Tx = TenantClient;

export const CHEQUE_MAX_BYTES = 10 * 1024 * 1024;
const GRACE_MS = 5 * 60_000; // clock differences between the browser and the server
const NOT_FOUND = 'الشك غير موجود';

const SELECT = {
  id: true,
  direction: true,
  status: true,
  amount: true,
  dueDate: true,
  chequeNumber: true,
  bankName: true,
  accountNumber: true,
  drawerName: true,
  drawerPhone: true,
  notes: true,
  image: true,
  patientId: true,
  treatmentId: true,
  paymentId: true,
  expensePaymentId: true,
  changeForPaymentId: true,
  endorsedAt: true,
  cashedAt: true,
  returnedAt: true,
  returnReason: true,
  cancelReason: true,
  cancelledAt: true,
  createdAt: true,
  patient: { select: { id: true, fullName: true } },
  treatment: { select: { id: true, description: true, doctorId: true } },
  // the bill this cheque pays (outgoing) or was handed over for (endorsed): owner only, bills are the owner's
  expensePayment: { select: { expense: { select: { id: true, description: true, category: { select: { name: true } }, supplier: { select: { id: true, name: true } } } } } },
  // an incoming cheque a supplier gave back as change, when we paid a bill with a cheque bigger than it (owner only)
  changeFor: { select: { expense: { select: { id: true, description: true, category: { select: { name: true } }, supplier: { select: { id: true, name: true } } } } } },
  // an incoming cheque a supplier wrote us for goods we gave back (owner only)
  expenseReturnId: true,
  refundFor: { select: { expense: { select: { id: true, description: true, category: { select: { name: true } }, supplier: { select: { id: true, name: true } } } } } },
} satisfies Prisma.ChequeSelect;

type Row = Prisma.ChequeGetPayload<{ select: typeof SELECT }>;

const day = (d: Date | null): string | null => (d ? d.toISOString().slice(0, 10) : null);
const isComplete = (c: { amount: number | null; dueDate: Date | null }) => c.amount !== null && c.dueDate !== null;

/**
 * Cheques. An incoming cheque is a kind of payment: when it is complete (amount + due date) it owns a Payment of method CHEQUE, so the
 * patient's balance drops at once. It only becomes clinic cash income when it is cashed. A cheque saved without amount or due date is
 * "incomplete": no payment yet, and the clinic keeps being reminded. Same permissions as payments (owner or the payments key; a doctor
 * only on treatments registered under their own name). Nothing is ever deleted: a bad one is returned (voids its payment) or cancelled.
 */
@Injectable()
export class ChequesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantPrismaService,
    private readonly storage: ChequeStorage,
  ) {}

  // ---------------------------------------------------------------- helpers
  private async tz(clinicId: string): Promise<string> {
    return (await this.prisma.clinic.findUniqueOrThrow({ where: { id: clinicId }, select: { timezone: true } })).timezone;
  }

  private async ownDoctorId(user: AuthUser): Promise<string | null> {
    if (user.role !== 'DOCTOR') return null;
    const own = await this.tenant.db.doctor.findFirst({ where: { userId: user.id }, select: { id: true } });
    if (!own) throw new ForbiddenException();
    return own.id;
  }

  /** A doctor sees and handles only cheques of treatments registered under their own name. */
  private async scope(user: AuthUser): Promise<Prisma.ChequeWhereInput> {
    if (user.role === 'OWNER') return {};
    const own = await this.ownDoctorId(user);
    // bills (and so the cheques that pay them) are the owner's: everyone else only meets the cheques patients gave
    // (a cheque a supplier gave back as change belongs to a bill too, so it is the owner's)
    return own ? { direction: 'INCOMING', treatment: { is: { doctorId: own } } } : { direction: 'INCOMING', changeForPaymentId: null, expenseReturnId: null };
  }

  private async assertDoctorOwns(user: AuthUser, doctorId: string) {
    const own = await this.ownDoctorId(user);
    if (own && own !== doctorId) throw new ForbiddenException('هذا العلاج غير مسجل باسمك');
  }

  private present(c: Row, today: string, isOwner: boolean) {
    const { image, treatment, expensePayment, expensePaymentId, changeFor, changeForPaymentId, refundFor, expenseReturnId, ...rest } = c;
    const due = day(c.dueDate);
    const bill = isOwner ? (expensePayment?.expense ?? changeFor?.expense ?? refundFor?.expense) : undefined;
    return {
      ...rest,
      // what it paid for (owner only): the bill, and who it was paid to (for change: the bill it came back from)
      bill: bill ? { id: bill.id, description: bill.description, category: bill.category.name, supplier: bill.supplier } : null,
      forBill: expensePaymentId !== null,
      /** A cheque the supplier gave back as change on a bill we paid with a bigger cheque. */
      isChange: changeForPaymentId !== null,
      /** A cheque the supplier wrote us for goods we gave back. */
      isRefund: expenseReturnId !== null,
      dueDate: due,
      amount: c.amount,
      treatment: treatment ? { id: treatment.id, description: treatment.description } : null,
      hasImage: image !== null,
      incomplete: c.status === 'PENDING' && !isComplete(c),
      // for a cheque still in hand: has its day come?
      due: c.status === 'PENDING' && due ? (due < today ? 'overdue' : due === today ? 'today' : 'later') : null,
    };
  }

  private async load(user: AuthUser, id: string): Promise<Row> {
    const row = await this.tenant.db.cheque.findFirst({ where: { id, ...(await this.scope(user)) }, select: SELECT });
    if (!row) throw new NotFoundException(NOT_FOUND);
    if (row.treatment) await this.assertDoctorOwns(user, row.treatment.doctorId);
    return row;
  }

  /** Locks the treatment row until this transaction ends, so two requests can never both pass the same check. */
  private async lock(tx: Tx, clinicId: string, id: string) {
    const touched = await tx.treatment.updateMany({ where: { id, clinicId }, data: { updatedAt: new Date() } });
    if (touched.count !== 1) throw new NotFoundException('العلاج غير موجود');
    return tx.treatment.findFirstOrThrow({ where: { id, clinicId }, include: { payments: true } });
  }

  /** The same physical cheque must not be recorded twice (same number on the same account). A returned one may come back. */
  private async assertNotDuplicate(chequeNumber: string | null | undefined, accountNumber: string | null | undefined, bankName: string | null | undefined, exceptId?: string, direction: 'INCOMING' | 'OUTGOING' = 'INCOMING') {
    if (!chequeNumber || !accountNumber) return;
    const dup = await this.tenant.db.cheque.findFirst({
      where: { direction, chequeNumber, accountNumber, ...(bankName ? { bankName } : {}), status: { in: ['PENDING', 'CASHED'] }, ...(exceptId ? { id: { not: exceptId } } : {}) },
      select: { id: true },
    });
    if (dup) throw new ConflictException('هذا الشك (نفس الرقم والحساب) مسجل من قبل');
  }

  // ---------------------------------------------------------------- create
  async createIncoming(user: AuthUser, treatmentId: string, dto: CreateChequeDto) {
    const clinicId = user.clinicId!;
    const t = await this.tenant.db.treatment.findUnique({ where: { id: treatmentId }, select: { id: true, patientId: true, doctorId: true, status: true } });
    if (!t) throw new NotFoundException('العلاج غير موجود');
    await this.assertDoctorOwns(user, t.doctorId);
    await this.assertNotDuplicate(dto.chequeNumber, dto.accountNumber, dto.bankName);
    const complete = dto.amount !== undefined && dto.dueDate !== undefined;
    const id = await this.tenant.transaction(async (tx) => {
      const locked = await this.lock(tx, clinicId, treatmentId);
      if (locked.status !== 'OPEN') throw new ConflictException(locked.status === 'CLOSED' ? 'العلاج مغلق' : 'العلاج ملغي');
      if (dto.amount !== undefined && dto.amount > locked.totalCost - paidTotal(locked.payments)) throw new BadRequestException('المبلغ أكبر من المتبقي على العلاج');
      const c = await tx.cheque.create({
        data: {
          clinicId,
          direction: 'INCOMING',
          patientId: t.patientId,
          treatmentId,
          amount: dto.amount ?? null,
          dueDate: dto.dueDate ? new Date(`${dto.dueDate}T00:00:00Z`) : null,
          chequeNumber: dto.chequeNumber ?? null,
          bankName: dto.bankName ?? null,
          accountNumber: dto.accountNumber ?? null,
          drawerName: dto.drawerName ?? null,
          drawerPhone: dto.drawerPhone ?? null,
          notes: dto.notes ?? null,
          createdByUserId: user.id,
        },
        select: { id: true },
      });
      if (complete) {
        const p = await tx.payment.create({ data: { clinicId, patientId: t.patientId, treatmentId, amount: dto.amount!, method: 'CHEQUE', paidAt: new Date(), createdByUserId: user.id } });
        await tx.cheque.update({ where: { id: c.id }, data: { paymentId: p.id } });
        await tx.auditLog.create({ data: { clinicId, actorUserId: user.id, action: 'PAYMENT_CREATED', entityType: 'Payment', entityId: p.id, after: { treatmentId, amount: dto.amount, method: 'CHEQUE', chequeId: c.id } } });
      }
      await tx.auditLog.create({ data: { clinicId, actorUserId: user.id, action: 'CHEQUE_CREATED', entityType: 'Cheque', entityId: c.id, after: { treatmentId, amount: dto.amount ?? null, dueDate: dto.dueDate ?? null, complete } } });
      return c.id;
    });
    return this.get(user, id);
  }

  // ---------------------------------------------------------------- edit (only while it is still in hand)
  async update(user: AuthUser, id: string, dto: UpdateChequeDto) {
    const clinicId = user.clinicId!;
    const before = await this.load(user, id);
    if (before.direction === 'OUTGOING' || before.changeForPaymentId || before.expenseReturnId) return this.updateOutgoing(user, id, before, dto);
    if (before.status !== 'PENDING') throw new ConflictException('لا يمكن تعديل شك بعد صرفه أو ارتجاعه');
    if (!before.treatmentId || !before.patientId) throw new ConflictException('الشك غير مربوط بعلاج');
    await this.assertNotDuplicate(dto.chequeNumber === undefined ? before.chequeNumber : dto.chequeNumber, dto.accountNumber === undefined ? before.accountNumber : dto.accountNumber, dto.bankName === undefined ? before.bankName : dto.bankName, id);
    const treatmentId = before.treatmentId;
    const patientId = before.patientId;
    await this.tenant.transaction(async (tx) => {
      const t = await this.lock(tx, clinicId, treatmentId);
      const current = await tx.cheque.findFirstOrThrow({ where: { id, clinicId }, select: { status: true, amount: true, dueDate: true, paymentId: true } });
      if (current.status !== 'PENDING') throw new ConflictException('لا يمكن تعديل شك بعد صرفه أو ارتجاعه');
      const amount = dto.amount ?? current.amount;
      const dueDate = dto.dueDate ? new Date(`${dto.dueDate}T00:00:00Z`) : current.dueDate;
      const amountChanged = dto.amount !== undefined && dto.amount !== current.amount;
      if (amountChanged || (!current.paymentId && amount !== null && dueDate !== null)) {
        if (t.status !== 'OPEN') throw new ConflictException('العلاج غير مفتوح');
        const paidWithoutThis = paidTotal(t.payments.filter((p) => p.id !== current.paymentId));
        if (amount! > t.totalCost - paidWithoutThis) throw new BadRequestException('المبلغ أكبر من المتبقي على العلاج');
      }
      let paymentId = current.paymentId;
      if (paymentId) {
        if (amountChanged) await tx.payment.updateMany({ where: { id: paymentId, clinicId, status: 'ACTIVE' }, data: { amount: dto.amount } });
      } else if (amount !== null && dueDate !== null) {
        const p = await tx.payment.create({ data: { clinicId, patientId, treatmentId, amount, method: 'CHEQUE', paidAt: new Date(), createdByUserId: user.id } });
        paymentId = p.id;
        await tx.auditLog.create({ data: { clinicId, actorUserId: user.id, action: 'PAYMENT_CREATED', entityType: 'Payment', entityId: p.id, after: { treatmentId, amount, method: 'CHEQUE', chequeId: id } } });
      }
      const { amount: _a, dueDate: _d, ...texts } = dto;
      const moved = await tx.cheque.updateMany({
        where: { id, clinicId, status: 'PENDING' },
        data: { ...texts, ...(dto.amount !== undefined ? { amount: dto.amount } : {}), ...(dto.dueDate ? { dueDate } : {}), paymentId },
      });
      if (moved.count !== 1) throw new ConflictException('لا يمكن تعديل شك بعد صرفه أو ارتجاعه');
      await tx.auditLog.create({
        data: { clinicId, actorUserId: user.id, action: 'CHEQUE_UPDATED', entityType: 'Cheque', entityId: id, before: { amount: current.amount, dueDate: day(current.dueDate) }, after: { amount, dueDate: day(dueDate) } },
      });
    });
    return this.get(user, id);
  }

  // ---------------------------------------------------------------- cashed / returned / cancelled
  async cash(user: AuthUser, id: string, cashedAt: Date | undefined) {
    const clinicId = user.clinicId!;
    const c = await this.load(user, id);
    if (c.status !== 'PENDING') throw new ConflictException('هذا الشك ليس بانتظار الصرف');
    if (!isComplete(c)) throw new ConflictException('أكمل المبلغ وتاريخ الصرف أولاً');
    if (cashedAt && cashedAt.getTime() > Date.now() + GRACE_MS) throw new BadRequestException('تاريخ الصرف في المستقبل');
    const when = cashedAt ?? new Date();
    // A cheque cannot be cashed before the day it reached (or left) the clinic: that would put money into an earlier, already closed month.
    const origin = await this.tenant.db.cheque.findFirstOrThrow({
      where: { id, clinicId },
      select: { createdAt: true, payment: { select: { paidAt: true } }, expensePayment: { select: { paidAt: true } }, changeFor: { select: { paidAt: true } }, refundFor: { select: { returnedAt: true } } },
    });
    const received = [origin.createdAt, origin.payment?.paidAt, origin.expensePayment?.paidAt, origin.changeFor?.paidAt, origin.refundFor?.returnedAt].filter((d): d is Date => !!d).reduce((a, b) => (a < b ? a : b));
    const tz = await this.tz(clinicId);
    if (localDate(when, tz) < localDate(received, tz)) throw new BadRequestException('تاريخ الصرف قبل تاريخ استلام الشك');
    await this.tenant.transaction(async (tx) => {
      const done = await tx.cheque.updateMany({ where: { id, clinicId, status: 'PENDING' }, data: { status: 'CASHED', cashedAt: when } });
      if (done.count !== 1) throw new ConflictException('هذا الشك ليس بانتظار الصرف');
      await tx.auditLog.create({ data: { clinicId, actorUserId: user.id, action: 'CHEQUE_CASHED', entityType: 'Cheque', entityId: id, after: { amount: c.amount, cashedAt: when.toISOString() } } });
    });
    return this.get(user, id);
  }

  /** A returned cheque is not money: its payment is voided (the patient owes it again) and the treatment reopens if it had closed. */
  async returnCheque(user: AuthUser, id: string, reason: string | undefined) {
    const clinicId = user.clinicId!;
    const c = await this.load(user, id);
    if (c.direction === 'OUTGOING') throw new BadRequestException('الشك الصادر يُلغى ولا يُرجَع');
    if (c.status !== 'PENDING') throw new ConflictException('يمكن إرجاع الشك قبل صرفه فقط');
    if (c.changeForPaymentId) return this.returnChange(user, id, c, reason);
    if (c.expenseReturnId) return this.returnRefund(user, id, c, reason);
    await this.tenant.transaction(async (tx) => {
      const t = c.treatmentId ? await this.lock(tx, clinicId, c.treatmentId) : null;
      const done = await tx.cheque.updateMany({ where: { id, clinicId, status: 'PENDING' }, data: { status: 'RETURNED', returnedAt: new Date(), returnReason: reason ?? null } });
      if (done.count !== 1) throw new ConflictException('يمكن إرجاع الشك قبل صرفه فقط');
      if (c.paymentId) {
        await tx.payment.updateMany({ where: { id: c.paymentId, clinicId, status: 'ACTIVE' }, data: { status: 'VOIDED', voidedAt: new Date(), voidReason: 'شك مرتجع', voidedByUserId: user.id } });
        if (t && t.status === 'CLOSED') await tx.treatment.update({ where: { id: t.id }, data: { status: 'OPEN', closedAt: null } });
        await tx.auditLog.create({ data: { clinicId, actorUserId: user.id, action: 'PAYMENT_VOIDED', entityType: 'Payment', entityId: c.paymentId, before: { amount: c.amount }, after: { reason: 'شك مرتجع', chequeId: id } } });
      }
      await tx.auditLog.create({ data: { clinicId, actorUserId: user.id, action: 'CHEQUE_RETURNED', entityType: 'Cheque', entityId: id, after: { reason: reason ?? null } } });
    });
    return this.get(user, id);
  }

  /** Cancel a cheque entered by mistake or replaced: needs a reason; if it had a payment, that payment is voided. (A cheque the bank sent back is "returned" instead.) */
  async cancel(user: AuthUser, id: string, reason: string) {
    const clinicId = user.clinicId!;
    const c = await this.load(user, id);
    if (c.direction === 'OUTGOING') return this.cancelOutgoing(user, id, c, reason);
    if (c.status !== 'PENDING') throw new ConflictException('يمكن إلغاء الشك قبل صرفه فقط');
    // the change a supplier gave back is part of a bill payment: cancelling it alone would leave that payment counting too little
    if (c.changeForPaymentId) throw new ConflictException('هذا شك باقٍ من مورد: إن ارتدّ سجّله مرتجعاً، وإن كان خطأً ألغِ دفعة المصروف وسجّلها من جديد');
    if (c.expenseReturnId) throw new ConflictException('هذا شك من مورد عن بضاعة أرجعتها: إن ارتدّ سجّله مرتجعاً، وإن كان خطأً ألغِ مرتجع البضاعة وسجّله من جديد');
    await this.tenant.transaction(async (tx) => {
      const t = c.treatmentId ? await this.lock(tx, clinicId, c.treatmentId) : null;
      const done = await tx.cheque.updateMany({ where: { id, clinicId, status: 'PENDING' }, data: { status: 'CANCELLED', cancelReason: reason, cancelledAt: new Date() } });
      if (done.count !== 1) throw new ConflictException('يمكن إلغاء الشك قبل صرفه فقط');
      // a cancelled cheque is not money: its payment is voided (the patient owes it again), like a returned one
      if (c.paymentId) {
        await tx.payment.updateMany({ where: { id: c.paymentId, clinicId, status: 'ACTIVE' }, data: { status: 'VOIDED', voidedAt: new Date(), voidReason: `شك ملغي: ${reason}`, voidedByUserId: user.id } });
        if (t && t.status === 'CLOSED') await tx.treatment.update({ where: { id: t.id }, data: { status: 'OPEN', closedAt: null } });
        await tx.auditLog.create({ data: { clinicId, actorUserId: user.id, action: 'PAYMENT_VOIDED', entityType: 'Payment', entityId: c.paymentId, before: { amount: c.amount }, after: { reason: `شك ملغي: ${reason}`, chequeId: id } } });
      }
      await tx.auditLog.create({ data: { clinicId, actorUserId: user.id, action: 'CHEQUE_CANCELLED', entityType: 'Cheque', entityId: id, after: { reason } } });
    });
    return this.get(user, id);
  }


  // ---------------------------------------------------------------- paying a bill with a cheque (the owner's side)
  /** Locks the bill row until this transaction ends, so two requests can never both pass the same check. */
  private lockExpense(tx: Tx, clinicId: string, id: string) {
    return lockBill(tx, clinicId, id);
  }

  private assertPaidAt(paidAt: Date) {
    if (paidAt.getTime() > Date.now() + GRACE_MS) throw new BadRequestException('تاريخ الدفعة في المستقبل');
  }

  /** The clinic writes a cheque to pay (part of) a bill. The bill is paid down at once and it counts as an expense of the day it was handed over; the day it will be cashed is kept for information. */
  async issueForExpense(user: AuthUser, expenseId: string, dto: CreateOutgoingChequeDto) {
    const clinicId = user.clinicId!;
    const { paidAt: at, ...cheque } = dto;
    const paidAt = at ?? new Date();
    this.assertPaidAt(paidAt);
    const r = await this.tenant.transaction(async (tx) => {
      const e = await this.lockExpense(tx, clinicId, expenseId);
      if (e.status !== 'ACTIVE') throw new ConflictException('المصروف ملغي');
      assertPaidOnOrAfterBill(await this.tz(clinicId), e.incurredAt, paidAt);
      return payBillInParts(tx, { clinicId, userId: user.id, expenseId, paidAt, left: billRemaining(e) }, { cheques: [cheque] });
    });
    return this.get(user, r.issuedChequeIds[0]!);
  }

  /**
   * Cheques patients gave us (still in hand) are handed over to pay a bill: one or several, together not more than what is left of it.
   * They leave "not cashed yet", become "handed on" (an outgoing cheque), and count as income AND as expense of that day, so the profit does not move.
   */
  async handOverForExpense(user: AuthUser, expenseId: string, dto: EndorseChequesDto) {
    const clinicId = user.clinicId!;
    const paidAt = dto.paidAt ?? new Date();
    this.assertPaidAt(paidAt);
    const ids = [...new Set(dto.chequeIds)];
    const r = await this.tenant.transaction(async (tx) => {
      const e = await this.lockExpense(tx, clinicId, expenseId);
      if (e.status !== 'ACTIVE') throw new ConflictException('المصروف ملغي');
      assertPaidOnOrAfterBill(await this.tz(clinicId), e.incurredAt, paidAt);
      return payBillInParts(tx, { clinicId, userId: user.id, expenseId, paidAt, left: billRemaining(e) }, { handOverChequeIds: ids });
    });
    return { count: ids.length, total: r.applied };
  }

  /**
   * A change cheque the supplier gave back bounced: we did not get that money back, so the bill payment really cost that much more.
   * The payment grows by the cheque's amount (it may now be more than the bill: the supplier owes us the difference).
   */
  private async returnChange(user: AuthUser, id: string, c: Row, reason: string | undefined) {
    const clinicId = user.clinicId!;
    if (user.role !== 'OWNER') throw new ForbiddenException();
    const payment = await this.tenant.db.expensePayment.findUnique({ where: { id: c.changeForPaymentId! }, select: { expenseId: true } });
    if (!payment) throw new NotFoundException('الدفعة غير موجودة');
    await this.tenant.transaction(async (tx) => {
      await this.lockExpense(tx, clinicId, payment.expenseId);
      const done = await tx.cheque.updateMany({ where: { id, clinicId, status: 'PENDING' }, data: { status: 'RETURNED', returnedAt: new Date(), returnReason: reason ?? null } });
      if (done.count !== 1) throw new ConflictException('يمكن إرجاع الشك قبل صرفه فقط');
      const grown = await tx.expensePayment.updateMany({ where: { id: c.changeForPaymentId!, clinicId, status: 'ACTIVE' }, data: { amount: { increment: c.amount ?? 0 } } });
      await tx.auditLog.create({
        data: { clinicId, actorUserId: user.id, action: 'CHEQUE_RETURNED', entityType: 'Cheque', entityId: id, after: { reason: reason ?? null, changeFor: c.changeForPaymentId, paymentGrewBy: grown.count === 1 ? c.amount : 0 } },
      });
    });
    return this.get(user, id);
  }

  /**
   * A supplier's cheque for returned goods bounced: we still have not got that money back, so it stays owed to us as credit with that
   * supplier (to use on their next bills). Owner only.
   */
  private async returnRefund(user: AuthUser, id: string, c: Row, reason: string | undefined) {
    const clinicId = user.clinicId!;
    if (user.role !== 'OWNER') throw new ForbiddenException();
    const r = await this.tenant.db.expenseReturn.findUnique({ where: { id: c.expenseReturnId! }, select: { expenseId: true } });
    if (!r) throw new NotFoundException('المرتجع غير موجود');
    await this.tenant.transaction(async (tx) => {
      await this.lockExpense(tx, clinicId, r.expenseId);
      const done = await tx.cheque.updateMany({ where: { id, clinicId, status: 'PENDING' }, data: { status: 'RETURNED', returnedAt: new Date(), returnReason: reason ?? null } });
      if (done.count !== 1) throw new ConflictException('يمكن إرجاع الشك قبل صرفه فقط');
      await tx.expenseReturn.updateMany({ where: { id: c.expenseReturnId!, clinicId, status: 'ACTIVE', refundMethod: 'CHEQUE' }, data: { refundMethod: 'CREDIT' } });
      await tx.auditLog.create({
        data: { clinicId, actorUserId: user.id, action: 'CHEQUE_RETURNED', entityType: 'Cheque', entityId: id, after: { reason: reason ?? null, expenseReturnId: c.expenseReturnId, becameCredit: c.amount } },
      });
    });
    return this.get(user, id);
  }

  private async updateOutgoing(user: AuthUser, id: string, before: Row, dto: UpdateChequeDto) {
    const clinicId = user.clinicId!;
    if (user.role !== 'OWNER') throw new ForbiddenException();
    if (before.status !== 'PENDING') throw new ConflictException('لا يمكن تعديل شك بعد صرفه أو إلغائه');
    if (dto.amount !== undefined && dto.amount !== before.amount)
      throw new BadRequestException(
        before.direction === 'OUTGOING'
          ? 'لا يمكن تغيير مبلغ شك صادر: ألغِه واكتب شكاً جديداً'
          : before.expenseReturnId
            ? 'لا يمكن تغيير مبلغ شك المورد: ألغِ المرتجع وسجّله من جديد'
            : 'لا يمكن تغيير مبلغ شك الباقي: ألغِ دفعة المصروف وسجّلها من جديد',
      );
    await this.assertNotDuplicate(dto.chequeNumber === undefined ? before.chequeNumber : dto.chequeNumber, dto.accountNumber === undefined ? before.accountNumber : dto.accountNumber, dto.bankName === undefined ? before.bankName : dto.bankName, id, before.direction);
    const { amount: _a, dueDate, ...texts } = dto;
    await this.tenant.transaction(async (tx) => {
      const moved = await tx.cheque.updateMany({ where: { id, clinicId, status: 'PENDING' }, data: { ...texts, ...(dueDate ? { dueDate: new Date(`${dueDate}T00:00:00Z`) } : {}) } });
      if (moved.count !== 1) throw new ConflictException('لا يمكن تعديل شك بعد صرفه أو إلغائه');
      await tx.auditLog.create({ data: { clinicId, actorUserId: user.id, action: 'CHEQUE_UPDATED', entityType: 'Cheque', entityId: id, before: { dueDate: day(before.dueDate) }, after: { dueDate: dueDate ?? day(before.dueDate) } } });
    });
    return this.get(user, id);
  }

  /** Cancelling a cheque we wrote: its payment on the bill is voided (the bill is owed again). Only while it has not been cashed. */
  private async cancelOutgoing(user: AuthUser, id: string, c: Row, reason: string) {
    const clinicId = user.clinicId!;
    if (user.role !== 'OWNER') throw new ForbiddenException();
    if (c.status !== 'PENDING' || !c.expensePaymentId) throw new ConflictException('لا يمكن إلغاء هذا الشك');
    const payment = await this.tenant.db.expensePayment.findUnique({ where: { id: c.expensePaymentId }, select: { expenseId: true } });
    if (!payment) throw new NotFoundException('الدفعة غير موجودة');
    await this.tenant.transaction(async (tx) => {
      await this.lockExpense(tx, clinicId, payment.expenseId);
      const done = await tx.cheque.updateMany({ where: { id, clinicId, status: 'PENDING' }, data: { status: 'CANCELLED', cancelReason: reason, cancelledAt: new Date() } });
      if (done.count !== 1) throw new ConflictException('لا يمكن إلغاء هذا الشك');
      await tx.expensePayment.updateMany({ where: { id: c.expensePaymentId!, clinicId, status: 'ACTIVE' }, data: { status: 'VOIDED', voidedAt: new Date(), voidReason: `شك صادر مُلغى: ${reason}`, voidedByUserId: user.id } });
      // the payment may hold other cheques too (a payment in parts): they let go with it, and so does any change the supplier gave back
      await releaseChequesOf(tx, clinicId, [c.expensePaymentId!], `شك صادر آخر في الدفعة نفسها مُلغى: ${reason}`);
      await assertRefundsCovered(tx, clinicId, payment.expenseId);
      await tx.auditLog.create({ data: { clinicId, actorUserId: user.id, action: 'CHEQUE_CANCELLED', entityType: 'Cheque', entityId: id, after: { expensePaymentId: c.expensePaymentId, reason } } });
    });
    return this.get(user, id);
  }

  // ---------------------------------------------------------------- reading
  async get(user: AuthUser, id: string) {
    const today = localDate(new Date(), await this.tz(user.clinicId!));
    const row = await this.load(user, id);
    return { ...this.present(row, today, user.role === 'OWNER'), origin: await this.origin(user, id) };
  }

  /**
   * Where one cheque came from, for its detail window: who added it and when, the patient payment and treatment behind a patient's cheque,
   * and (owner only, bills are the owner's) the bill it paid or came back from, with the bill payment or the goods return behind it.
   */
  private async origin(user: AuthUser, id: string) {
    const isOwner = user.role === 'OWNER';
    const billSelect = { select: { id: true, amount: true, incurredAt: true, status: true } } as const;
    const o = await this.tenant.db.cheque.findFirstOrThrow({
      where: { id },
      select: {
        createdByUserId: true,
        patient: { select: { phone: true } },
        payment: { select: { paidAt: true, status: true } },
        treatment: {
          select: {
            description: true,
            totalCost: true,
            status: true,
            startedAt: true,
            doctor: { select: { fullName: true } },
            teeth: { select: { treatmentType: { select: { name: true, parent: { select: { name: true } } } } } },
          },
        },
        expensePayment: { select: { paidAt: true, amount: true, status: true, expense: billSelect } },
        changeFor: { select: { paidAt: true, amount: true, status: true, expense: billSelect } },
        refundFor: { select: { returnedAt: true, amount: true, refundAmount: true, reason: true, status: true, expense: billSelect } },
      },
    });
    const addedBy = await this.tenant.db.user.findUnique({ where: { id: o.createdByUserId }, select: { fullName: true } });
    const t = o.treatment;
    const billPayment = isOwner ? (o.expensePayment ?? o.changeFor) : null;
    const bill = isOwner ? (billPayment?.expense ?? o.refundFor?.expense ?? null) : null;
    return {
      addedBy: addedBy?.fullName ?? null,
      patientPhone: o.patient?.phone ?? null,
      /** The patient payment this cheque made (incoming from a patient). */
      payment: o.payment ? { paidAt: o.payment.paidAt, status: o.payment.status } : null,
      treatment: t
        ? {
            description: t.description,
            types: [...new Set(t.teeth.map((x) => (x.treatmentType.parent ? `${x.treatmentType.parent.name} › ${x.treatmentType.name}` : x.treatmentType.name)))],
            doctor: t.doctor.fullName,
            totalCost: t.totalCost,
            status: t.status,
            startedAt: t.startedAt,
          }
        : null,
      bill: bill ? { amount: bill.amount, incurredAt: bill.incurredAt, status: bill.status } : null,
      /** The bill payment it was written for, handed over for, or (change) came back from. */
      billPayment: billPayment ? { paidAt: billPayment.paidAt, amount: billPayment.amount, status: billPayment.status } : null,
      /** The goods return a supplier paid us back for with this cheque. */
      goodsReturn:
        isOwner && o.refundFor ? { returnedAt: o.refundFor.returnedAt, amount: o.refundFor.amount, refundAmount: o.refundFor.refundAmount, reason: o.refundFor.reason, status: o.refundFor.status } : null,
    };
  }

  async list(user: AuthUser, q: ListChequesQuery) {
    const scope = await this.scope(user);
    const today = localDate(new Date(), await this.tz(user.clinicId!));
    const filters: Prisma.ChequeWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(q.dueDate ? { dueDate: new Date(`${q.dueDate}T00:00:00Z`) } : {}),
      ...(q.treatmentId ? { treatmentId: q.treatmentId } : {}),
      ...(q.patientId ? { patientId: q.patientId } : {}),
      ...(q.incomplete ? { status: 'PENDING', OR: [{ amount: null }, { dueDate: null }] } : {}),
      ...(q.q
        ? {
            AND: [
              {
                OR: [
                  { drawerName: { contains: q.q, mode: 'insensitive' } },
                  { chequeNumber: { contains: q.q } },
                  { bankName: { contains: q.q, mode: 'insensitive' } },
                  { patient: { is: { fullName: { contains: q.q, mode: 'insensitive' } } } },
                  // what we paid with it (the owner only ever has these: others' scope shows incoming cheques, whose bill is hidden anyway)
                  ...(user.role === 'OWNER'
                    ? [
                        { expensePayment: { is: { expense: { is: { supplier: { is: { name: { contains: q.q, mode: 'insensitive' as const } } } } } } } },
                        { changeFor: { is: { expense: { is: { supplier: { is: { name: { contains: q.q, mode: 'insensitive' as const } } } } } } } },
                        { refundFor: { is: { expense: { is: { supplier: { is: { name: { contains: q.q, mode: 'insensitive' as const } } } } } } } },
                      ]
                    : []),
                ],
              },
            ],
          }
        : {}),
    };
    // the "outgoing" tab also holds the incoming cheques we handed over to pay a bill (owner only)
    const dir: Prisma.ChequeWhereInput = !q.direction ? {} : q.direction === 'OUTGOING' && user.role === 'OWNER' ? { OR: [{ direction: 'OUTGOING' }, { status: 'ENDORSED' }] } : { direction: q.direction };
    const where: Prisma.ChequeWhereInput = { AND: [scope, filters, dir] }; // the scope can never be widened by a filter
    const items = await this.tenant.db.cheque.findMany({
      where,
      select: SELECT,
      // the newest added first
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 300,
    });
    return { items: items.map((c) => this.present(c, today, user.role === 'OWNER')),
      totals: await this.totals(scope, 'INCOMING', today),
      // what we wrote ourselves to pay bills: the owner's only
      outgoing: user.role === 'OWNER' ? await this.totals(scope, 'OUTGOING', today) : null,
    };
  }

  /** The "cheques box": what is still in hand, what was cashed, what came back; plus what needs attention today. */
  private async totals(scope: Prisma.ChequeWhereInput, direction: 'INCOMING' | 'OUTGOING', today: string) {
    const base: Prisma.ChequeWhereInput = { ...scope, direction };
    const [pending, finished] = await Promise.all([
      this.tenant.db.cheque.findMany({ where: { ...base, status: 'PENDING' }, select: { amount: true, dueDate: true } }),
      this.tenant.db.cheque.groupBy({ by: ['status'], where: { ...base, status: { in: ['CASHED', 'RETURNED', 'ENDORSED'] } }, _sum: { amount: true }, _count: true }),
    ]);
    const box = { count: 0, amount: 0 };
    const out = { pending: { ...box }, overdue: { ...box }, dueToday: { ...box }, cashed: { ...box }, returned: { ...box }, endorsed: { ...box }, incomplete: 0 };
    for (const p of pending) {
      if (p.amount === null || p.dueDate === null) {
        out.incomplete += 1;
        continue;
      }
      out.pending.count += 1;
      out.pending.amount += p.amount;
      const due = day(p.dueDate)!;
      const bucket = due < today ? out.overdue : due === today ? out.dueToday : null;
      if (bucket) {
        bucket.count += 1;
        bucket.amount += p.amount;
      }
    }
    for (const g of finished) {
      const bucket = g.status === 'CASHED' ? out.cashed : g.status === 'RETURNED' ? out.returned : out.endorsed;
      bucket.count = g._count;
      bucket.amount = g._sum.amount ?? 0;
    }
    return out;
  }

  /** For the home page: only what needs attention. */
  async summary(user: AuthUser) {
    const today = localDate(new Date(), await this.tz(user.clinicId!));
    const scope = await this.scope(user);
    const t = await this.totals(scope, 'INCOMING', today);
    const o = user.role === 'OWNER' ? await this.totals(scope, 'OUTGOING', today) : null;
    return { incomplete: t.incomplete, dueToday: t.dueToday, overdue: t.overdue, pending: t.pending, outgoing: o ? { dueToday: o.dueToday, overdue: o.overdue, pending: o.pending } : null };
  }

  // ---------------------------------------------------------------- photo
  async setImage(user: AuthUser, id: string, data: Buffer) {
    const clinicId = user.clinicId!;
    const c = await this.load(user, id);
    if (c.status !== 'PENDING') throw new ConflictException('لا يمكن تغيير صورة الشك بعد صرفه أو ارتجاعه');
    const kind = detectImage(data);
    if (!kind) throw new UnsupportedMediaTypeException('يجب أن يكون الملف صورة (JPG أو PNG أو WEBP)');
    const file = await this.storage.save(clinicId, data, kind);
    const old = await this.tenant.db.cheque.findUnique({ where: { id }, select: { image: true } });
    try {
      await this.tenant.transaction(async (tx) => {
        await tx.cheque.updateMany({ where: { id, clinicId }, data: { image: file, imageMime: kind.mime, imageSize: data.length } });
        await tx.auditLog.create({ data: { clinicId, actorUserId: user.id, action: 'CHEQUE_IMAGE_SET', entityType: 'Cheque', entityId: id, after: { size: data.length } } });
      });
    } catch (e) {
      await this.storage.remove(file); // the database refused: do not leave an orphan file
      throw e;
    }
    if (old?.image) await this.storage.remove(old.image);
    return this.get(user, id);
  }

  /** The photo is only ever sent to a logged-in user of the SAME clinic who may see this cheque: the stored name is never a link. */
  async imageOf(user: AuthUser, id: string) {
    await this.load(user, id);
    const c = await this.tenant.db.cheque.findUnique({ where: { id }, select: { image: true, imageMime: true } });
    const path = c?.image ? this.storage.pathOf(c.image) : null;
    if (!c || !path || !c.imageMime) throw new NotFoundException('لا توجد صورة لهذا الشك');
    return { path, mime: c.imageMime };
  }
}
