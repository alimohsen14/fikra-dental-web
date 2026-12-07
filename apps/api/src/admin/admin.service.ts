import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { TEMP_PASSWORD_TTL_DAYS } from '../auth/auth.constants.js';
import { checkClinicAccess } from '../auth/clinic-access.js';
import { PasswordService } from '../auth/password.service.js';
import { TotpService } from '../auth/totp.service.js';
import { TERMS_VERSION } from '../legal/terms.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Clinic, Prisma } from '../generated/prisma/client.js';
import { loadActors } from './actors.js';
import type {
  addPaymentSchema,
  auditQuerySchema,
  createClinicSchema,
  listClinicsSchema,
  renewSchema,
  statusChangeSchema,
  voidPaymentSchema,
  whatsappSchema,
} from './admin.dto.js';
import type { z } from 'zod';

const DAY_MS = 24 * 60 * 60 * 1000;

export type ClinicState = 'ACTIVE' | 'GRACE' | 'EXPIRED' | 'SUSPENDED';

/** What the admin sees for a clinic right now. Calculated, never stored. */
export function clinicState(c: Pick<Clinic, 'status' | 'subscriptionEndsAt'>, now = new Date()) {
  const access = checkClinicAccess(c, now);
  let state: ClinicState = 'ACTIVE';
  if (!access.allowed) state = access.reason === 'CLINIC_SUSPENDED' ? 'SUSPENDED' : 'EXPIRED';
  else if (access.warning) state = 'GRACE';
  return {
    state,
    graceDaysLeft: access.allowed && access.warning ? access.warning.graceDaysLeft : null,
    daysSinceEnd:
      c.subscriptionEndsAt && now > c.subscriptionEndsAt
        ? Math.floor((now.getTime() - c.subscriptionEndsAt.getTime()) / DAY_MS)
        : null,
  };
}

export function addMonths(from: Date, months: number): Date {
  const d = new Date(from);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d;
}

export type BillingStatus = 'NONE' | 'UNPAID' | 'PARTIAL' | 'PAID';

interface PaymentLike {
  amount: number;
  voidedAt: Date | null;
}

const sumActive = (payments: PaymentLike[]) => payments.reduce((t, p) => (p.voidedAt ? t : t + p.amount), 0);

function statusOf(price: number, paid: number): BillingStatus {
  if (paid >= price) return 'PAID';
  return paid > 0 ? 'PARTIAL' : 'UNPAID';
}

/** Money summary over all of a clinic's terms. Voided payments never count. */
export function billingSummary(periods: { price: number; payments: PaymentLike[] }[]) {
  if (periods.length === 0) return { status: 'NONE' as BillingStatus, totalPrice: 0, totalPaid: 0, totalRemaining: 0 };
  const totalPrice = periods.reduce((t, p) => t + p.price, 0);
  const totalPaid = periods.reduce((t, p) => t + Math.min(sumActive(p.payments), p.price), 0);
  return {
    status: statusOf(totalPrice, totalPaid),
    totalPrice,
    totalPaid,
    totalRemaining: totalPrice - totalPaid,
  };
}

const isUniqueViolation = (e: unknown) => (e as { code?: string })?.code === 'P2002';

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly crypto: TotpService, // only used for its AES-256-GCM encrypt()
  ) {}

  private tempPasswordExpiry() {
    return new Date(Date.now() + TEMP_PASSWORD_TTL_DAYS * DAY_MS);
  }

  /** Creates the clinic, its owner login and the owner's doctor record. The password is shown ONCE. */
  async createClinic(actorId: string, dto: z.infer<typeof createClinicSchema>) {
    const taken = await this.prisma.user.findUnique({ where: { username: dto.owner.username } });
    if (taken) throw new ConflictException('اسم المستخدم مستخدم من قبل');

    const temporaryPassword = this.passwords.generateTemporary();
    const passwordHash = await this.passwords.hash(temporaryPassword);
    const startsAt = new Date();
    const endsAt = dto.subscription
      ? addMonths(startsAt, dto.subscription.months)
      : (dto.subscriptionEndsAt ?? null);

    try {
      const { clinic, owner } = await this.prisma.$transaction(async (tx) => {
        const clinic = await tx.clinic.create({
          data: {
            name: dto.name,
            subscriptionEndsAt: endsAt,
            createdByUserId: actorId,
          },
        });
        if (dto.subscription) {
          await tx.subscriptionPeriod.create({
            data: {
              clinicId: clinic.id,
              months: dto.subscription.months,
              startsAt,
              endsAt: endsAt!,
              price: dto.subscription.price,
              createdByUserId: actorId,
            },
          });
        }
        const owner = await tx.user.create({
          data: {
            clinicId: clinic.id,
            username: dto.owner.username,
            passwordHash,
            fullName: dto.owner.fullName,
            phone: dto.owner.phone ?? null,
            role: 'OWNER',
            canManagePayments: true,
            mustChangePassword: true,
            temporaryPasswordExpiresAt: this.tempPasswordExpiry(),
          },
        });
        // The owner is also a doctor.
        await tx.doctor.create({
          data: {
            clinicId: clinic.id,
            userId: owner.id,
            fullName: dto.owner.fullName,
            specialty: dto.owner.specialty ?? null,
            phone: dto.owner.phone ?? null,
          },
        });
        await tx.auditLog.create({
          data: {
            clinicId: clinic.id,
            actorUserId: actorId,
            action: 'CLINIC_CREATED',
            entityType: 'Clinic',
            entityId: clinic.id,
            after: {
              name: clinic.name,
              subscriptionEndsAt: clinic.subscriptionEndsAt?.toISOString() ?? null,
              subscriptionPrice: dto.subscription?.price ?? null,
              ownerUsername: owner.username,
            },
          },
        });
        return { clinic, owner };
      });

      return {
        clinic: { id: clinic.id, name: clinic.name, subscriptionEndsAt: clinic.subscriptionEndsAt },
        owner: { id: owner.id, username: owner.username, fullName: owner.fullName },
        temporaryPassword, // shown once, never stored in plain text
        temporaryPasswordExpiresAt: owner.temporaryPasswordExpiresAt,
      };
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException('اسم المستخدم مستخدم من قبل');
      throw e;
    }
  }

  async listClinics(q: z.infer<typeof listClinicsSchema>) {
    const clinics = await this.prisma.clinic.findMany({
      where: q.q ? { name: { contains: q.q, mode: 'insensitive' } } : undefined,
      orderBy: { createdAt: 'desc' },
      include: {
        users: { where: { role: 'OWNER' }, select: { id: true, username: true, fullName: true, termsAcceptedVersion: true, termsAcceptedAt: true }, take: 1 },
        _count: { select: { users: true, patients: true } },
        subscriptionPeriods: {
          select: { price: true, payments: { select: { amount: true, voidedAt: true } } },
        },
      },
    });

    const now = new Date();
    const actor = await loadActors(this.prisma, clinics.map((c) => c.createdByUserId));
    const rows = clinics.map((c) => ({
      id: c.id,
      name: c.name,
      status: c.status,
      subscriptionEndsAt: c.subscriptionEndsAt,
      ...clinicState(c, now),
      createdAt: c.createdAt,
      createdBy: actor(c.createdByUserId), // which partner opened it
      owner: c.users[0] ?? null,
      billing: billingSummary(c.subscriptionPeriods),
      usersCount: c._count.users,
      patientsCount: c._count.patients,
    }));

    const summary = {
      total: rows.length,
      active: rows.filter((r) => r.state === 'ACTIVE').length,
      grace: rows.filter((r) => r.state === 'GRACE').length,
      expired: rows.filter((r) => r.state === 'EXPIRED').length,
      suspended: rows.filter((r) => r.state === 'SUSPENDED').length,
      unpaid: rows.filter((r) => r.billing.totalRemaining > 0).length,
    };

    // "expired" = subscription ended (still in the 3 grace days, or already blocked). Longest-expired first.
    let items = rows;
    if (q.filter === 'active') items = rows.filter((r) => r.state === 'ACTIVE');
    if (q.filter === 'suspended') items = rows.filter((r) => r.state === 'SUSPENDED');
    if (q.filter === 'unpaid') items = rows.filter((r) => r.billing.totalRemaining > 0);
    if (q.filter === 'expired') {
      items = rows
        .filter((r) => r.state === 'GRACE' || r.state === 'EXPIRED')
        .sort((a, b) => a.subscriptionEndsAt!.getTime() - b.subscriptionEndsAt!.getTime());
    }
    return { summary, items, termsVersion: TERMS_VERSION };
  }

  async getClinic(id: string) {
    const clinic = await this.prisma.clinic.findUnique({
      where: { id },
      include: {
        users: {
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            username: true,
            fullName: true,
            role: true,
            isActive: true,
            mustChangePassword: true,
            lockedUntil: true,
            termsAcceptedVersion: true,
            termsAcceptedAt: true,
            createdAt: true,
          },
        },
        _count: { select: { patients: true } },
        subscriptionPeriods: {
          select: { price: true, payments: { select: { amount: true, voidedAt: true } } },
        },
      },
    });
    if (!clinic) throw new NotFoundException('العيادة غير موجودة');
    const { _count, subscriptionPeriods, ...rest } = clinic;
    const space = await this.prisma.xRay.aggregate({ where: { clinicId: id }, _sum: { size: true }, _count: { _all: true } });
    const actor = await loadActors(this.prisma, [clinic.createdByUserId]);
    return {
      ...rest,
      createdBy: actor(clinic.createdByUserId),
      storageUsedBytes: space._sum.size ?? 0,
      xraysCount: space._count._all,
      ...clinicState(clinic),
      patientsCount: _count.patients,
      billing: billingSummary(subscriptionPeriods),
      termsVersion: TERMS_VERSION,
    };
  }

  /** The platform admin sets how much room (MB) a clinic has for X-ray pictures. A limit below what is already used is allowed: it only blocks new pictures. */
  async setStorageLimit(actorId: string, id: string, limitMb: number) {
    const before = await this.prisma.clinic.findUnique({ where: { id }, select: { storageLimitMb: true } });
    if (!before) throw new NotFoundException('العيادة غير موجودة');
    await this.prisma.$transaction(async (tx) => {
      await tx.clinic.update({ where: { id }, data: { storageLimitMb: limitMb } });
      await tx.auditLog.create({
        data: { clinicId: id, actorUserId: actorId, action: 'CLINIC_STORAGE_LIMIT_SET', entityType: 'Clinic', entityId: id, before: { storageLimitMb: before.storageLimitMb }, after: { storageLimitMb: limitMb } },
      });
    });
    return this.getClinic(id);
  }

  async setStatus(
    actorId: string,
    id: string,
    status: 'ACTIVE' | 'SUSPENDED',
    dto: z.infer<typeof statusChangeSchema>,
  ) {
    const clinic = await this.mustFind(id);
    if (clinic.status === status) return this.getClinic(id); // already in that state: nothing to do
    await this.prisma.$transaction(async (tx) => {
      await tx.clinic.update({ where: { id }, data: { status } });
      await tx.auditLog.create({
        data: {
          clinicId: id,
          actorUserId: actorId,
          action: status === 'SUSPENDED' ? 'CLINIC_SUSPENDED' : 'CLINIC_ACTIVATED',
          entityType: 'Clinic',
          entityId: id,
          before: { status: clinic.status },
          after: { status, reason: dto.reason ?? null },
        },
      });
    });
    return this.getClinic(id);
  }

  async renew(actorId: string, id: string, dto: z.infer<typeof renewSchema>) {
    const clinic = await this.mustFind(id);
    const now = new Date();
    let endsAt: Date;
    if (dto.endsAt) {
      endsAt = dto.endsAt;
    } else {
      // Extend from the current end date, or from today if the subscription already ended.
      const base = clinic.subscriptionEndsAt && clinic.subscriptionEndsAt > now ? clinic.subscriptionEndsAt : now;
      endsAt = addMonths(base, dto.months!);
    }
    if (endsAt <= now) throw new BadRequestException('يجب أن يكون تاريخ الانتهاء في المستقبل');

    // The new term starts where the old one ends (or today, if it already ended).
    const startsAt = clinic.subscriptionEndsAt && clinic.subscriptionEndsAt > now ? clinic.subscriptionEndsAt : now;
    // A billed term must come after the current one. An earlier end date only shortens the subscription: nothing to bill.
    if (dto.price !== undefined && endsAt <= startsAt) {
      throw new BadRequestException('تاريخ الانتهاء الجديد قبل نهاية الاشتراك الحالي: لتقصير الاشتراك اتركه بدون سعر');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.clinic.update({ where: { id }, data: { subscriptionEndsAt: endsAt } });
      if (dto.price !== undefined) {
        await tx.subscriptionPeriod.create({
          data: {
            clinicId: id,
            months: dto.months ?? null,
            startsAt,
            endsAt,
            price: dto.price,
            createdByUserId: actorId,
          },
        });
      }
      await tx.auditLog.create({
        data: {
          clinicId: id,
          actorUserId: actorId,
          action: 'SUBSCRIPTION_RENEWED',
          entityType: 'Clinic',
          entityId: id,
          before: { subscriptionEndsAt: clinic.subscriptionEndsAt?.toISOString() ?? null },
          after: { subscriptionEndsAt: endsAt.toISOString(), price: dto.price ?? null },
        },
      });
    });
    return this.getClinic(id);
  }

  /** New temporary password for the clinic owner (forgot password). Shown ONCE. */
  async resetOwnerPassword(actorId: string, id: string) {
    await this.mustFind(id);
    const owner = await this.prisma.user.findFirst({
      where: { clinicId: id, role: 'OWNER' },
      orderBy: { createdAt: 'asc' },
    });
    if (!owner) throw new NotFoundException('لا يوجد مالك لهذه العيادة');

    const temporaryPassword = this.passwords.generateTemporary();
    const passwordHash = await this.passwords.hash(temporaryPassword);
    const expires = this.tempPasswordExpiry();

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: owner.id },
        data: {
          passwordHash,
          mustChangePassword: true,
          temporaryPasswordExpiresAt: expires,
          failedLoginCount: 0,
          lockedUntil: null,
        },
      });
      // Old sessions end: whoever had the old password (or a stolen session) is logged out.
      await tx.refreshToken.updateMany({
        where: { userId: owner.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      // Never store passwords or hashes in the audit log.
      await tx.auditLog.create({
        data: {
          clinicId: id,
          actorUserId: actorId,
          action: 'OWNER_PASSWORD_RESET',
          entityType: 'User',
          entityId: owner.id,
        },
      });
    });

    return {
      owner: { id: owner.id, username: owner.username, fullName: owner.fullName },
      temporaryPassword,
      temporaryPasswordExpiresAt: expires,
    };
  }

  /** Every term of the clinic with its price, what was paid, what is left, and each payment. */
  async getBilling(id: string) {
    await this.mustFind(id);
    const periods = await this.prisma.subscriptionPeriod.findMany({
      where: { clinicId: id },
      orderBy: { startsAt: 'desc' },
      include: { payments: { orderBy: [{ paidAt: 'desc' }, { createdAt: 'desc' }], include: { cheque: { select: { id: true, status: true, dueDate: true, chequeNumber: true } } } } },
    });
    const actor = await loadActors(
      this.prisma,
      periods.flatMap((p) => [p.createdByUserId, ...p.payments.flatMap((x) => [x.createdByUserId, x.voidedByUserId])]),
    );
    return {
      ...billingSummary(periods),
      periods: periods.map((p) => {
        const paid = Math.min(sumActive(p.payments), p.price);
        return {
          id: p.id,
          months: p.months,
          startsAt: p.startsAt,
          endsAt: p.endsAt,
          price: p.price,
          paid,
          remaining: p.price - paid,
          status: statusOf(p.price, paid),
          createdBy: actor(p.createdByUserId), // who opened or renewed this term
          payments: p.payments.map((x) => ({
            id: x.id,
            amount: x.amount,
            paidAt: x.paidAt,
            note: x.note,
            voided: x.voidedAt !== null,
            voidedAt: x.voidedAt,
            voidReason: x.voidReason,
            voidedBy: actor(x.voidedByUserId),
            createdAt: x.createdAt,
            createdBy: actor(x.createdByUserId), // which partner recorded it
            method: x.method,
            cheque: x.cheque ? { id: x.cheque.id, status: x.cheque.status, dueDate: x.cheque.dueDate.toISOString().slice(0, 10), chequeNumber: x.cheque.chequeNumber } : null,
          })),
        };
      }),
    };
  }

  /** Records money received from a clinic (cash, transfer...). Cannot exceed what is still owed. */
  async addPayment(actorId: string, id: string, dto: z.infer<typeof addPaymentSchema>) {
    await this.mustFind(id);
    let chequeId: string | null = null;
    await this.prisma.$transaction(async (tx) => {
      const period = dto.periodId
        ? await tx.subscriptionPeriod.findFirst({ where: { id: dto.periodId, clinicId: id } })
        : await tx.subscriptionPeriod.findFirst({ where: { clinicId: id }, orderBy: { startsAt: 'desc' } });
      if (!period) {
        if (dto.periodId) throw new NotFoundException('فترة الاشتراك غير موجودة');
        throw new BadRequestException('لا توجد فترة اشتراك لهذه العيادة، جدّد الاشتراك مع تحديد السعر أولاً');
      }

      // Two payments at the same moment must not both fit into the same remaining amount.
      await tx.$queryRaw`SELECT id FROM "SubscriptionPeriod" WHERE id = ${period.id}::uuid FOR UPDATE`;
      const agg = await tx.subscriptionPayment.aggregate({
        where: { periodId: period.id, voidedAt: null },
        _sum: { amount: true },
      });
      const remaining = period.price - (agg._sum.amount ?? 0);
      if (dto.amount > remaining) {
        throw new BadRequestException(`المبلغ أكبر من المتبقي على هذه الفترة (${remaining})`);
      }

      const payment = await tx.subscriptionPayment.create({
        data: {
          periodId: period.id,
          clinicId: id,
          amount: dto.amount,
          paidAt: dto.paidAt ?? new Date(),
          note: dto.note ?? null,
          method: dto.method,
          createdByUserId: actorId,
        },
      });
      if (dto.cheque) {
        const { dueDate, ...info } = dto.cheque;
        const ch = await tx.subscriptionCheque.create({
          data: { clinicId: id, paymentId: payment.id, amount: dto.amount, dueDate: new Date(`${dueDate}T00:00:00Z`), createdByUserId: actorId, ...info },
        });
        chequeId = ch.id;
      }
      await tx.auditLog.create({
        data: {
          clinicId: id,
          actorUserId: actorId,
          action: 'SUBSCRIPTION_PAYMENT_ADDED',
          entityType: 'SubscriptionPayment',
          entityId: payment.id,
          after: { periodId: period.id, amount: payment.amount, paidAt: payment.paidAt.toISOString(), method: dto.method },
        },
      });
    });
    return { ...(await this.getBilling(id)), createdChequeId: chequeId };
  }

  /** A payment is never deleted. A wrong one is cancelled with a reason and stops counting. */
  async voidPayment(actorId: string, id: string, paymentId: string, dto: z.infer<typeof voidPaymentSchema>) {
    const payment = await this.prisma.subscriptionPayment.findFirst({ where: { id: paymentId, clinicId: id } });
    if (!payment) throw new NotFoundException('الدفعة غير موجودة');

    await this.prisma.$transaction(async (tx) => {
      // A cashed cheque is money the platform really got: voiding its payment would make it disappear from the cash page.
      if (await tx.subscriptionCheque.findFirst({ where: { paymentId, status: 'CASHED' }, select: { id: true } })) {
        throw new ConflictException('لا يمكن إلغاء هذه الدفعة: شكّها انصرف فعلاً');
      }
      const claimed = await tx.subscriptionPayment.updateMany({
        where: { id: paymentId, voidedAt: null },
        data: { voidedAt: new Date(), voidReason: dto.reason, voidedByUserId: actorId },
      });
      if (claimed.count === 0) throw new ConflictException('هذه الدفعة ملغاة من قبل');
      // the cheque behind a voided payment no longer counts (a returned one is already RETURNED)
      await tx.subscriptionCheque.updateMany({ where: { paymentId, status: 'PENDING' }, data: { status: 'CANCELLED' } });
      await tx.auditLog.create({
        data: {
          clinicId: id,
          actorUserId: actorId,
          action: 'SUBSCRIPTION_PAYMENT_VOIDED',
          entityType: 'SubscriptionPayment',
          entityId: paymentId,
          before: { amount: payment.amount },
          after: { reason: dto.reason },
        },
      });
    });
    return this.getBilling(id);
  }

  async listAudit(q: z.infer<typeof auditQuerySchema>) {
    const actorFilter: Prisma.AuditLogWhereInput[] = [];
    if (q.actorId) actorFilter.push({ actorUserId: q.actorId });
    if (q.platformOnly) {
      const admins = await this.prisma.user.findMany({ where: { role: 'PLATFORM_ADMIN' }, select: { id: true } });
      actorFilter.push({ actorUserId: { in: admins.map((a) => a.id) } });
    }
    const rows = await this.prisma.auditLog.findMany({
      where: {
        ...(q.clinicId ? { clinicId: q.clinicId } : {}),
        ...(q.before ? { createdAt: { lt: new Date(q.before) } } : {}),
        ...(actorFilter.length ? { AND: actorFilter } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: q.limit,
    });
    // the people the actions were done to (a partner account, a clinic owner) are loaded with the actors
    const userTargets = rows.filter((r) => r.entityType === 'User').map((r) => r.entityId);
    const actorIds = [...new Set([...rows.map((r) => r.actorUserId), ...userTargets].filter((x): x is string => !!x))];
    const actors = await this.prisma.user.findMany({
      where: { id: { in: actorIds } },
      select: { id: true, username: true, fullName: true, role: true },
    });
    const byId = new Map(actors.map((a) => [a.id, a]));
    const clinicIds = [...new Set(rows.map((r) => r.clinicId).filter((x): x is string => !!x))];
    const clinicNames = new Map(
      (await this.prisma.clinic.findMany({ where: { id: { in: clinicIds } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]),
    );
    return {
      items: rows.map((r) => {
        const actor = r.actorUserId ? (byId.get(r.actorUserId) ?? null) : null;
        // The platform admin never sees patient data: what happened inside a clinic shows only as "who did what, when".
        // The details stay for the platform's own actions (clinic setup, subscription, WhatsApp...).
        const ownAction = r.clinicId === null || actor?.role === 'PLATFORM_ADMIN';
        return {
          ...r,
          before: ownAction ? r.before : null,
          after: ownAction ? r.after : null,
          actor: actor ? { id: actor.id, username: actor.username, fullName: actor.fullName } : null,
          clinicName: r.clinicId ? (clinicNames.get(r.clinicId) ?? null) : null,
          targetName: r.entityType === 'User' ? (byId.get(r.entityId)?.fullName ?? null) : null,
        };
      }),
      nextBefore: rows.length === q.limit ? rows[rows.length - 1]!.createdAt.toISOString() : null,
    };
  }

  // ---------------------------------------------------------------- WhatsApp number (platform admin only)
  /** Never returns the token, only whether one is saved. */
  async getWhatsapp(id: string) {
    await this.mustFind(id);
    const w = await this.prisma.clinicWhatsapp.findUnique({ where: { clinicId: id }, select: { phoneNumberId: true, businessAccountId: true, updatedAt: true } });
    return w ? { configured: true, ...w } : { configured: false, phoneNumberId: null, businessAccountId: null, updatedAt: null };
  }

  async setWhatsapp(actorId: string, id: string, dto: z.infer<typeof whatsappSchema>) {
    await this.mustFind(id);
    const existing = await this.prisma.clinicWhatsapp.findUnique({ where: { clinicId: id }, select: { clinicId: true } });
    if (!existing && !dto.accessToken) throw new BadRequestException('يجب إدخال الرمز (التوكن) في المرة الأولى');
    const data = {
      phoneNumberId: dto.phoneNumberId,
      ...(dto.businessAccountId !== undefined ? { businessAccountId: dto.businessAccountId } : {}),
      ...(dto.accessToken ? { accessTokenEnc: this.crypto.encrypt(dto.accessToken) } : {}),
    };
    await this.prisma.$transaction(async (tx) => {
      if (existing) await tx.clinicWhatsapp.update({ where: { clinicId: id }, data });
      else await tx.clinicWhatsapp.create({ data: { clinicId: id, phoneNumberId: dto.phoneNumberId, businessAccountId: dto.businessAccountId ?? null, accessTokenEnc: this.crypto.encrypt(dto.accessToken!) } });
      // The audit log says WHAT changed, never the token itself.
      await tx.auditLog.create({
        data: { clinicId: id, actorUserId: actorId, action: 'WHATSAPP_SET', entityType: 'Clinic', entityId: id, after: { phoneNumberId: dto.phoneNumberId, tokenChanged: !!dto.accessToken } },
      });
    });
    return this.getWhatsapp(id);
  }

  async removeWhatsapp(actorId: string, id: string) {
    await this.mustFind(id);
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.clinicWhatsapp.deleteMany({ where: { clinicId: id } });
      if (r.count === 0) return;
      await tx.auditLog.create({ data: { clinicId: id, actorUserId: actorId, action: 'WHATSAPP_REMOVED', entityType: 'Clinic', entityId: id } });
    });
    return this.getWhatsapp(id);
  }

  private async mustFind(id: string) {
    const clinic = await this.prisma.clinic.findUnique({ where: { id } });
    if (!clinic) throw new NotFoundException('العيادة غير موجودة');
    return clinic;
  }
}
