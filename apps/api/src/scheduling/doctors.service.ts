import { Injectable, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types.js';
import { PrismaService } from '../database/prisma.service.js';
import { TenantPrismaService } from '../tenant/tenant-prisma.service.js';
import { localTime } from './clinic-time.js';
import type { WorkingPeriodsDto } from './scheduling.dto.js';

@Injectable()
export class DoctorsService {
  constructor(
    private readonly tenant: TenantPrismaService,
    private readonly prisma: PrismaService, // only to read the clinic's time zone
  ) {}

  /** Owner and secretaries see every active doctor; a doctor sees only themselves. */
  list(user: AuthUser) {
    return this.tenant.db.doctor.findMany({
      where: { isActive: true, ...(user.role === 'DOCTOR' ? { userId: user.id } : {}) },
      orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        fullName: true,
        specialty: true,
        userId: true,
        workingPeriods: {
          orderBy: [{ weekday: 'asc' }, { startMinute: 'asc' }],
          select: { id: true, weekday: true, startMinute: true, endMinute: true },
        },
      },
    });
  }

  /**
   * Replaces a doctor's whole weekly schedule. The new rows are created first and the old ones are
   * deleted after, so a failure half-way can never leave the doctor with no hours at all.
   * Booked appointments are never moved or cancelled automatically: `outsideHours` says how many upcoming ones no longer
   * fit the new hours, so the screen can tell the owner to move them.
   */
  async setWorkingPeriods(user: AuthUser, doctorId: string, dto: WorkingPeriodsDto) {
    const doctor = await this.tenant.db.doctor.findUnique({ where: { id: doctorId }, select: { id: true } });
    if (!doctor) throw new NotFoundException('الدكتور غير موجود');
    const old = await this.tenant.db.doctorWorkingPeriod.findMany({ where: { doctorId }, select: { id: true } });
    if (dto.periods.length > 0) {
      await this.tenant.db.doctorWorkingPeriod.createMany({ data: dto.periods.map((p) => ({ ...p, doctorId })) as never });
    }
    if (old.length > 0) {
      await this.tenant.db.doctorWorkingPeriod.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
    }
    const periods = await this.tenant.db.doctorWorkingPeriod.findMany({
      where: { doctorId },
      orderBy: [{ weekday: 'asc' }, { startMinute: 'asc' }],
      select: { id: true, weekday: true, startMinute: true, endMinute: true },
    });
    return { periods, outsideHours: await this.upcomingOutside(user.clinicId!, doctorId, periods) };
  }

  private async upcomingOutside(clinicId: string, doctorId: string, periods: { weekday: number; startMinute: number; endMinute: number }[]): Promise<number> {
    const clinic = await this.prisma.clinic.findUnique({ where: { id: clinicId }, select: { timezone: true } });
    const tz = clinic?.timezone ?? 'Asia/Hebron';
    const upcoming = await this.tenant.db.appointment.findMany({
      where: { doctorId, status: { in: ['PENDING', 'CONFIRMED'] }, startsAt: { gte: new Date() } },
      select: { startsAt: true, endsAt: true },
    });
    return upcoming.filter((a) => {
      const local = localTime(a.startsAt, tz);
      const minutes = Math.round((a.endsAt.getTime() - a.startsAt.getTime()) / 60_000);
      return !periods.some((p) => p.weekday === local.weekday && p.startMinute <= local.minute && local.minute + minutes <= p.endMinute);
    }).length;
  }
}
