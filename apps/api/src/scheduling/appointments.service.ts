import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types.js';
import { PrismaService } from '../database/prisma.service.js';
import { TenantPrismaService } from '../tenant/tenant-prisma.service.js';
import { localTime } from './clinic-time.js';
import { bookedInsideWindow, messageDueAt } from './confirm-window.js';
import { SLOT_MINUTES } from './scheduling.dto.js';
import type { CreateAppointmentDto, ListAppointmentsQuery, UpdateAppointmentDto } from './scheduling.dto.js';

const MINUTE = 60_000;
const PAST_GRACE_MINUTES = 30; // the slot that is running right now can still be booked (walk-ins)

const SELECT = {
  id: true,
  startsAt: true,
  endsAt: true,
  status: true,
  notes: true,
  cancelReason: true,
  confirmedAt: true,
  completedAt: true,
  cancelledAt: true,
  bookedByPatient: true,
  patient: { select: { id: true, fullName: true, phone: true, medicalAlerts: true, selfRegistered: true } },
  doctor: { select: { id: true, fullName: true } },
  // set when the appointment was booked as a session of an existing treatment
  session: { select: { number: true, treatmentId: true } },
  messages: { where: { kind: 'CONFIRMATION' }, select: { status: true, sentAt: true, scheduledFor: true, response: true, respondedAt: true, errorMessage: true, body: true }, take: 1 },
} as const;

interface Row {
  startsAt: Date;
  endsAt: Date;
  status: string;
  messages: { status: string }[];
}

/** What the API returns. `overdue` is derived (never stored): still unconfirmed or pending after its time passed. */
function present<T extends Row>(row: T) {
  const { messages, ...rest } = row;
  const message = messages.find((m) => m.status !== 'CANCELLED') ?? null;
  return {
    ...rest,
    confirmationMessage: message,
    // when the message will go out (only for a waiting appointment whose message was not sent yet)
    messageDueAt: row.status === 'PENDING' && !message ? messageDueAt(row.startsAt) : null,
    durationMinutes: Math.round((row.endsAt.getTime() - row.startsAt.getTime()) / MINUTE),
    overdue: (row.status === 'PENDING' || row.status === 'CONFIRMED') && row.endsAt.getTime() < Date.now(),
  };
}

// PostgreSQL refuses overlapping rows with its exclusion constraint (error 23P01). Prisma wraps that
// error, so we look for the constraint name too.
function isOverlapError(e: unknown): boolean {
  const text = JSON.stringify(e, Object.getOwnPropertyNames(e as object));
  return text.includes('appointment_no_overlap') || text.includes('23P01');
}

const BUSY = 'لدى الدكتور موعد في الوقت نفسه';

@Injectable()
export class AppointmentsService {
  constructor(
    private readonly tenant: TenantPrismaService,
    private readonly prisma: PrismaService,
  ) {}

  private async clinicTimeZone(clinicId: string): Promise<string> {
    const clinic = await this.prisma.clinic.findUnique({ where: { id: clinicId }, select: { timezone: true } });
    return clinic?.timezone ?? 'Asia/Hebron';
  }

  /** The doctor record of the logged-in doctor (null for owner / secretary). */
  private async ownDoctorId(user: AuthUser): Promise<string | null> {
    if (user.role !== 'DOCTOR') return null;
    const own = await this.tenant.db.doctor.findFirst({ where: { userId: user.id }, select: { id: true } });
    if (!own) throw new ForbiddenException();
    return own.id;
  }

  private async mustUseDoctor(user: AuthUser, doctorId: string) {
    const doctor = await this.tenant.db.doctor.findUnique({ where: { id: doctorId }, select: { id: true, userId: true, isActive: true } });
    if (!doctor) throw new NotFoundException('الدكتور غير موجود');
    // A doctor books only on their own schedule. Owner and secretary can book with any doctor.
    if (user.role === 'DOCTOR' && doctor.userId !== user.id) throw new ForbiddenException('يمكنك الحجز على وقتك أنت فقط');
    if (!doctor.isActive) throw new BadRequestException('الدكتور غير فعّال');
    return doctor;
  }

  /** The time must be in the future, inside the doctor's working hours and free. A patient booking himself must also be on the half-hour grid; staff may use any minute. */
  private async checkSlot(clinicId: string, doctorId: string, startsAt: Date, durationMinutes: number, excludeId?: string, onGrid = false) {
    const endsAt = new Date(startsAt.getTime() + durationMinutes * MINUTE);
    const tz = await this.clinicTimeZone(clinicId);
    const local = localTime(startsAt, tz);
    if (startsAt.getUTCSeconds() !== 0 || startsAt.getUTCMilliseconds() !== 0) throw new BadRequestException('وقت غير صحيح');
    if (onGrid && local.minute % SLOT_MINUTES !== 0) throw new BadRequestException('يجب أن يبدأ الموعد عند الساعة أو عند نصفها');
    if (startsAt.getTime() < Date.now() - PAST_GRACE_MINUTES * MINUTE) throw new BadRequestException('لا يمكن الحجز في وقت مضى');

    const periods = await this.tenant.db.doctorWorkingPeriod.findMany({ where: { doctorId }, select: { weekday: true, startMinute: true, endMinute: true } });
    if (periods.length === 0) throw new BadRequestException('حدد أوقات دوام الدكتور أولاً');
    const fits = periods.some((p) => p.weekday === local.weekday && p.startMinute <= local.minute && local.minute + durationMinutes <= p.endMinute);
    if (!fits) throw new BadRequestException('الوقت خارج دوام الدكتور');

    const clash = await this.tenant.db.appointment.findFirst({
      where: { doctorId, status: { in: ['PENDING', 'CONFIRMED'] }, startsAt: { lt: endsAt }, endsAt: { gt: startsAt }, ...(excludeId ? { id: { not: excludeId } } : {}) },
      select: { id: true },
    });
    if (clash) throw new ConflictException(BUSY);
    return endsAt;
  }

  async create(user: AuthUser, dto: CreateAppointmentDto, opts: { bookedByPatient?: boolean } = {}) {
    await this.mustUseDoctor(user, dto.doctorId);
    const patient = await this.tenant.db.patient.findUnique({ where: { id: dto.patientId }, select: { id: true, archivedAt: true } });
    if (!patient) throw new NotFoundException('المريض غير موجود');
    if (patient.archivedAt) throw new BadRequestException('المريض في الأرشيف، أعده أولاً');

    const endsAt = await this.checkSlot(user.clinicId!, dto.doctorId, dto.startsAt, dto.durationMinutes, undefined, opts.bookedByPatient === true);
    try {
      const row = await this.tenant.db.appointment.create({
        data: {
          patientId: dto.patientId,
          doctorId: dto.doctorId,
          startsAt: dto.startsAt,
          endsAt,
          notes: dto.notes ?? null,
          ...(opts.bookedByPatient ? { bookedByPatient: true } : {}),
          // close to the visit: nobody is going to be asked, it is confirmed from the start
          ...(bookedInsideWindow(dto.startsAt) ? { status: 'CONFIRMED', confirmedAt: new Date() } : {}),
        } as never,
        select: SELECT,
      });
      return present(row);
    } catch (e) {
      // Two people booking the same slot at the same moment: the database lets only one through.
      if (isOverlapError(e)) throw new ConflictException(BUSY);
      throw e;
    }
  }

  async list(user: AuthUser, q: ListAppointmentsQuery) {
    const own = await this.ownDoctorId(user);
    if (own && q.doctorId && q.doctorId !== own) throw new ForbiddenException();
    const rows = await this.tenant.db.appointment.findMany({
      where: {
        startsAt: { gte: q.from, lt: q.to },
        ...(own ? { doctorId: own } : q.doctorId ? { doctorId: q.doctorId } : {}),
        ...(q.status ? { status: q.status } : {}),
      },
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      select: SELECT,
      take: 2000,
    });
    return rows.map(present);
  }

  /** Loads one appointment. A doctor asking for someone else's gets "not found". */
  private async mustFind(user: AuthUser, id: string) {
    const own = await this.ownDoctorId(user);
    const row = await this.tenant.db.appointment.findFirst({ where: { id, ...(own ? { doctorId: own } : {}) }, select: { ...SELECT, doctor: { select: { id: true, fullName: true } } } });
    if (!row) throw new NotFoundException('الموعد غير موجود');
    return row;
  }

  async get(user: AuthUser, id: string) {
    return present(await this.mustFind(user, id));
  }

  async update(user: AuthUser, id: string, dto: UpdateAppointmentDto, opts: { bookedByPatient?: boolean } = {}) {
    const current = await this.mustFind(user, id);
    if (current.status !== 'PENDING' && current.status !== 'CONFIRMED') throw new ConflictException('لا يمكن تعديل موعد منتهٍ أو ملغى');

    const doctorId = dto.doctorId ?? current.doctor.id;
    if (dto.doctorId) await this.mustUseDoctor(user, dto.doctorId);
    const startsAt = dto.startsAt ?? current.startsAt;
    const duration = dto.durationMinutes ?? Math.round((current.endsAt.getTime() - current.startsAt.getTime()) / MINUTE);

    const timeChanged = dto.doctorId !== undefined || dto.startsAt !== undefined || dto.durationMinutes !== undefined;
    const moved = dto.startsAt !== undefined && dto.startsAt.getTime() !== current.startsAt.getTime();
    let endsAt = current.endsAt;
    if (timeChanged) endsAt = await this.checkSlot(user.clinicId!, doctorId, startsAt, duration, id, opts.bookedByPatient === true);

    try {
      // Only if nobody changed its status meanwhile (a "no" from the patient, a cancel, a confirm): never bring a cancelled visit back.
      const res = await this.tenant.db.appointment.updateMany({
        where: { id, status: current.status },
        data: {
          ...(timeChanged ? { doctorId, startsAt, endsAt } : {}),
          // Moved to less than 24h away: confirmed straight away, no message (same rule as a new booking), whatever it was before.
          ...(moved && bookedInsideWindow(startsAt) && current.status === 'PENDING' ? { status: 'CONFIRMED', confirmedAt: new Date() } : {}),
          // A confirmed visit moved further away is no longer confirmed: the patient is asked again about the new time.
          ...(moved && !bookedInsideWindow(startsAt) && current.status === 'CONFIRMED' ? { status: 'PENDING', confirmedAt: null } : {}),
          ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
        } as never,
      });
      if (res.count === 0) throw new ConflictException('تغيّرت حالة الموعد للتو، حدّث الصفحة وحاول مرة أخرى');
      // A new time means the old message is out of date: the next one will carry the new time.
      if (moved) await this.tenant.db.messageLog.updateMany({ where: { appointmentId: id, clinicId: user.clinicId!, status: { not: 'CANCELLED' } }, data: { status: 'CANCELLED' } });
      return this.get(user, id);
    } catch (e) {
      if (isOverlapError(e)) throw new ConflictException(BUSY);
      throw e;
    }
  }

  /** Moves an appointment to a new status only from the allowed old statuses (one atomic UPDATE: no double clicks, no races). */
  private async transition(user: AuthUser, id: string, from: ('PENDING' | 'CONFIRMED')[], data: Record<string, unknown>, refusal: string, extraWhere: Record<string, unknown> = {}) {
    await this.mustFind(user, id); // 404 for foreign / missing ids first
    const res = await this.tenant.db.appointment.updateMany({ where: { id, status: { in: from }, ...extraWhere }, data: data as never });
    if (res.count === 0) throw new ConflictException(refusal);
    return this.get(user, id);
  }

  confirm(user: AuthUser, id: string) {
    return this.transition(user, id, ['PENDING'], { status: 'CONFIRMED', confirmedAt: new Date() }, 'الموعد مؤكد من قبل، أو منتهي أو ملغى');
  }

  // There is deliberately no "complete" here: an appointment only ends when a treatment is opened for it (treatments.service).

  cancel(user: AuthUser, id: string, reason?: string) {
    return this.transition(user, id, ['PENDING', 'CONFIRMED'], { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: reason ?? null }, 'الموعد منتهي أو ملغى من قبل');
  }
}
