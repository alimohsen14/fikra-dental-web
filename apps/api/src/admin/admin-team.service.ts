import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { z } from 'zod';
import { TEMP_PASSWORD_TTL_DAYS } from '../auth/auth.constants.js';
import { PasswordService } from '../auth/password.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { loadActors } from './actors.js';
import type { createAdminSchema } from './admin.dto.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const isUniqueViolation = (e: unknown) => (e as { code?: string })?.code === 'P2002';

/**
 * The platform's own accounts: one PLATFORM_ADMIN login per partner, so every action in the panel shows who did it.
 * A new partner gets a temporary password; at the first login they set up two-factor (QR code) and then change the password.
 * Accounts are never deleted (their name stays on what they did): they are deactivated.
 */
@Injectable()
export class AdminTeamService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
  ) {}

  async list() {
    const admins = await this.prisma.user.findMany({
      where: { role: 'PLATFORM_ADMIN' },
      orderBy: { createdAt: 'asc' },
      select: { id: true, username: true, fullName: true, isActive: true, mustChangePassword: true, totpEnabledAt: true, createdAt: true },
    });
    // who added each one: the audit log has it (the very first admin was made with the server script)
    const created = await this.prisma.auditLog.findMany({
      where: { action: 'PLATFORM_ADMIN_CREATED', entityType: 'User', entityId: { in: admins.map((a) => a.id) } },
      select: { entityId: true, actorUserId: true },
    });
    const creatorOf = new Map(created.map((c) => [c.entityId, c.actorUserId]));
    const lastLogins = await this.prisma.auditLog.groupBy({
      by: ['actorUserId'],
      where: { action: 'PLATFORM_ADMIN_LOGIN', actorUserId: { in: admins.map((a) => a.id) } },
      _max: { createdAt: true },
    });
    const lastLoginOf = new Map(lastLogins.map((l) => [l.actorUserId, l._max.createdAt]));
    const actor = await loadActors(this.prisma, [...creatorOf.values()]);
    return {
      items: admins.map(({ totpEnabledAt, ...a }) => {
        const by = creatorOf.get(a.id);
        return {
          ...a,
          twoFactorEnabled: totpEnabledAt !== null,
          // set up = scanned the QR code and changed the temporary password
          setupDone: totpEnabledAt !== null && !a.mustChangePassword,
          createdBy: by && by !== a.id ? actor(by) : null,
          lastLoginAt: lastLoginOf.get(a.id) ?? null,
        };
      }),
    };
  }

  /** A new partner account. The temporary password is shown ONCE. */
  async create(actorId: string, dto: z.infer<typeof createAdminSchema>) {
    if (await this.prisma.user.findUnique({ where: { username: dto.username }, select: { id: true } })) {
      throw new ConflictException('اسم المستخدم مستخدم من قبل');
    }
    const temporaryPassword = this.passwords.generateTemporary();
    const expires = new Date(Date.now() + TEMP_PASSWORD_TTL_DAYS * DAY_MS);
    try {
      const user = await this.prisma.$transaction(async (tx) => {
        const u = await tx.user.create({
          data: {
            username: dto.username,
            fullName: dto.fullName,
            role: 'PLATFORM_ADMIN',
            passwordHash: await this.passwords.hash(temporaryPassword),
            mustChangePassword: true,
            temporaryPasswordExpiresAt: expires,
          },
        });
        await tx.auditLog.create({
          data: { actorUserId: actorId, action: 'PLATFORM_ADMIN_CREATED', entityType: 'User', entityId: u.id, after: { username: u.username, fullName: u.fullName } },
        });
        return u;
      });
      return { admin: { id: user.id, username: user.username, fullName: user.fullName }, temporaryPassword, temporaryPasswordExpiresAt: expires };
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException('اسم المستخدم مستخدم من قبل');
      throw e;
    }
  }

  /** Deactivated: cannot log in, and open sessions end on their next request. Their name stays on everything they did. */
  async setActive(actorId: string, id: string, active: boolean) {
    const target = await this.mustFind(id);
    if (target.id === actorId) throw new BadRequestException('لا يمكنك إيقاف حسابك أو تغييره من هنا');
    if (target.isActive === active) return this.list();
    if (!active) {
      const others = await this.prisma.user.count({ where: { role: 'PLATFORM_ADMIN', isActive: true, id: { not: id } } });
      if (others === 0) throw new BadRequestException('يجب أن يبقى مدير واحد فعّال على الأقل');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id }, data: { isActive: active } });
      if (!active) await tx.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.auditLog.create({
        data: { actorUserId: actorId, action: active ? 'PLATFORM_ADMIN_ACTIVATED' : 'PLATFORM_ADMIN_DEACTIVATED', entityType: 'User', entityId: id },
      });
    });
    return this.list();
  }

  /**
   * A partner forgot the password or lost the phone: a new temporary password, and two-factor is set up again at the next login
   * (old secret and recovery codes stop working). Shown ONCE. Not for your own account.
   */
  async resetLogin(actorId: string, id: string) {
    const target = await this.mustFind(id);
    if (target.id === actorId) throw new BadRequestException('لا يمكنك إعادة تعيين حسابك أنت، اطلب ذلك من شريك آخر');
    const temporaryPassword = this.passwords.generateTemporary();
    const expires = new Date(Date.now() + TEMP_PASSWORD_TTL_DAYS * DAY_MS);
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id },
        data: {
          passwordHash: await this.passwords.hash(temporaryPassword),
          mustChangePassword: true,
          temporaryPasswordExpiresAt: expires,
          failedLoginCount: 0,
          lockedUntil: null,
          totpSecret: null,
          totpEnabledAt: null,
          totpLastStep: null,
        },
      });
      await tx.recoveryCode.deleteMany({ where: { userId: id } });
      await tx.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.auditLog.create({ data: { actorUserId: actorId, action: 'PLATFORM_ADMIN_LOGIN_RESET', entityType: 'User', entityId: id } });
    });
    return { admin: { id: target.id, username: target.username, fullName: target.fullName }, temporaryPassword, temporaryPasswordExpiresAt: expires };
  }

  private async mustFind(id: string) {
    const u = await this.prisma.user.findFirst({ where: { id, role: 'PLATFORM_ADMIN' }, select: { id: true, username: true, fullName: true, isActive: true } });
    if (!u) throw new NotFoundException('الحساب غير موجود');
    return u;
  }
}
