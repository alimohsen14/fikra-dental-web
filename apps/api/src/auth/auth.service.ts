import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import QRCode from 'qrcode';
import { TERMS_VERSION, isTermsRequired } from '../legal/terms.js';
import type { Role } from '../generated/prisma/client.js';
import { PrismaService } from '../database/prisma.service.js';
import {
  LOCKOUT_MINUTES,
  MAX_FAILED_LOGINS,
  REFRESH_REUSE_GRACE_SECONDS,
  REFRESH_TOKEN_TTL_DAYS,
} from './auth.constants.js';
import type { AuthUser, ClinicBrand } from './auth.types.js';
import { ACCESS_DENIED_MESSAGES, checkClinicAccess } from './clinic-access.js';
import type { SubscriptionWarning } from './clinic-access.js';
import { PasswordService } from './password.service.js';
import { TokenService } from './token.service.js';
import { TotpService } from './totp.service.js';

const GENERIC_LOGIN_ERROR = 'اسم المستخدم أو كلمة المرور غير صحيحة';
const TWO_FACTOR_ERROR = 'رمز التحقق غير صحيح';
const DAY_MS = 24 * 60 * 60 * 1000;

/** Platform admins must pass a second step: the 6-digit code from their authenticator app. */
export interface TwoFactorChallenge {
  twoFactorRequired: true;
  challengeToken: string;
}

/**
 * A new platform admin (a partner added from the panel) logs in for the first time: the password was right, now they scan this QR
 * code with an authenticator app and send the first 6-digit code to POST /auth/2fa/setup. Only while the temporary password is
 * still in use, so a stolen session can never move someone's two-factor to another phone.
 */
export interface TwoFactorSetup {
  twoFactorSetupRequired: true;
  challengeToken: string;
  secret: string; // for typing into the app by hand when the QR code cannot be scanned
  qrSvg: string;
}

// Clinic fields loaded with the user: access check (status, end date) and branding for the web app.
const CLINIC_SELECT = {
  name: true,
  themeColor: true,
  logoUrl: true,
  status: true,
  subscriptionEndsAt: true,
} as const;

export interface IssuedSession {
  accessToken: string;
  refreshToken: string; // raw value, goes into the httpOnly cookie
  mustChangePassword: boolean;
  termsRequired: boolean; // the owner has not accepted the current terms
  subscriptionWarning: SubscriptionWarning | null; // owner only
  user: { id: string; fullName: string; role: string; clinicId: string | null; canManagePayments: boolean };
  clinic: ClinicBrand | null;
}

/** A temporary password (set by an admin) that was not changed in time no longer opens anything. */
function temporaryPasswordExpired(user: { mustChangePassword: boolean; temporaryPasswordExpiresAt: Date | null }, now = new Date()): boolean {
  return user.mustChangePassword && user.temporaryPasswordExpiresAt !== null && user.temporaryPasswordExpiresAt < now;
}

@Injectable()
export class AuthService {
  // Used to burn the same CPU time when the username does not exist (prevents user enumeration by timing).
  private dummyHash: Promise<string>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly tokens: TokenService,
    private readonly totp: TotpService,
  ) {
    this.dummyHash = this.passwords.hash('not-a-real-password');
  }

  async login(username: string, password: string): Promise<IssuedSession | TwoFactorChallenge | TwoFactorSetup> {
    const user = await this.prisma.user.findUnique({
      where: { username: username.trim().toLowerCase() },
      include: { clinic: { select: CLINIC_SELECT } },
    });

    if (!user) {
      await this.passwords.verify(password, await this.dummyHash);
      throw new UnauthorizedException(GENERIC_LOGIN_ERROR);
    }

    const now = new Date();
    if (user.lockedUntil && user.lockedUntil > now) {
      throw new UnauthorizedException(GENERIC_LOGIN_ERROR);
    }

    const ok = await this.passwords.verify(password, user.passwordHash);
    if (!ok) {
      await this.registerFailure(user.id);
      throw new UnauthorizedException(GENERIC_LOGIN_ERROR);
    }

    // Correct password, but the account may not be allowed in. Same generic error on purpose.
    if (!user.isActive || temporaryPasswordExpired(user, now)) {
      throw new UnauthorizedException(GENERIC_LOGIN_ERROR);
    }
    // The password is right, so it is safe to tell the person why they cannot enter.
    const access = checkClinicAccess(user.clinic, now);
    if (!access.allowed) {
      throw new ForbiddenException({ code: access.reason, message: ACCESS_DENIED_MESSAGES[access.reason] });
    }

    if (user.role === 'PLATFORM_ADMIN') {
      if (!user.totpEnabledAt && user.mustChangePassword) return this.startTwoFactorSetup(user);
      if (!user.totpEnabledAt || !user.totpSecret) {
        throw new ForbiddenException({
          code: 'TWO_FACTOR_NOT_SET_UP',
          message: 'حساب مدير المنصة بلا تحقق بخطوتين، أنشئه من جديد عبر السكربت',
        });
      }
      // The failed-attempt counter is NOT reset here, only after the code is accepted.
      // Otherwise someone who knows the password could guess codes forever.
      return { twoFactorRequired: true, challengeToken: await this.tokens.signChallenge(user.id) };
    }

    await this.prisma.user.update({
      where: { id: user.id },
      data: { failedLoginCount: 0, lockedUntil: null },
    });

    return this.issueSession(user, crypto.randomUUID(), access.warning);
  }

  /** Step 2 for platform admins: the 6-digit app code, or one of the 8 backup recovery codes. */
  async verifyTwoFactor(challengeToken: string, code: string): Promise<IssuedSession> {
    const userId = await this.tokens.verifyChallenge(challengeToken);
    if (!userId) throw new UnauthorizedException(TWO_FACTOR_ERROR);

    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    const now = new Date();
    if (
      !user ||
      !user.isActive ||
      user.role !== 'PLATFORM_ADMIN' ||
      !user.totpSecret ||
      !user.totpEnabledAt ||
      (user.lockedUntil && user.lockedUntil > now)
    ) {
      throw new UnauthorizedException(TWO_FACTOR_ERROR);
    }

    const accepted = /^\d{6}$/.test(code.trim())
      ? await this.acceptAppCode(user.id, user.totpSecret, code.trim(), user.totpLastStep)
      : await this.acceptRecoveryCode(user.id, code);
    if (!accepted) {
      await this.registerFailure(user.id);
      throw new UnauthorizedException(TWO_FACTOR_ERROR);
    }

    await this.prisma.user.update({
      where: { id: user.id },
      data: { failedLoginCount: 0, lockedUntil: null },
    });
    await this.prisma.auditLog.create({
      data: {
        clinicId: null,
        actorUserId: user.id,
        action: 'PLATFORM_ADMIN_LOGIN',
        entityType: 'User',
        entityId: user.id,
      },
    });
    return this.issueSession({ ...user, clinic: null }, crypto.randomUUID(), null);
  }

  /**
   * Step 2 of a new platform admin's first login: the first code from the app proves the QR code was scanned. Two-factor is on from
   * now, and the 8 recovery codes are returned ONCE. The temporary password must still be changed after this.
   */
  async completeTwoFactorSetup(challengeToken: string, code: string): Promise<IssuedSession & { recoveryCodes: string[] }> {
    const userId = await this.tokens.verifyChallenge(challengeToken, 'mfa-setup');
    if (!userId) throw new UnauthorizedException(TWO_FACTOR_ERROR);

    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    const now = new Date();
    if (
      !user ||
      !user.isActive ||
      user.role !== 'PLATFORM_ADMIN' ||
      !user.totpSecret ||
      user.totpEnabledAt ||
      !user.mustChangePassword ||
      temporaryPasswordExpired(user, now) ||
      (user.lockedUntil && user.lockedUntil > now)
    ) {
      throw new UnauthorizedException(TWO_FACTOR_ERROR);
    }
    if (!/^\d{6}$/.test(code.trim()) || !(await this.acceptAppCode(user.id, user.totpSecret, code.trim(), user.totpLastStep))) {
      await this.registerFailure(user.id);
      throw new UnauthorizedException(TWO_FACTOR_ERROR);
    }

    const recoveryCodes = this.totp.newRecoveryCodes();
    const updated = await this.prisma.$transaction(async (tx) => {
      // Only one request can turn it on (two tabs sending a code at the same moment).
      const claimed = await tx.user.updateMany({
        where: { id: user.id, totpEnabledAt: null, totpSecret: user.totpSecret },
        data: { totpEnabledAt: now, failedLoginCount: 0, lockedUntil: null },
      });
      if (claimed.count === 0) throw new UnauthorizedException(TWO_FACTOR_ERROR);
      await tx.recoveryCode.deleteMany({ where: { userId: user.id } });
      await tx.recoveryCode.createMany({ data: recoveryCodes.map((c) => ({ userId: user.id, codeHash: this.totp.hashRecoveryCode(c) })) });
      await tx.auditLog.create({
        data: { clinicId: null, actorUserId: user.id, action: 'TWO_FACTOR_ENABLED', entityType: 'User', entityId: user.id },
      });
      return tx.user.findUniqueOrThrow({ where: { id: user.id } });
    });
    const session = await this.issueSession({ ...updated, clinic: null }, crypto.randomUUID(), null);
    return { ...session, recoveryCodes };
  }

  async refresh(rawToken: string): Promise<IssuedSession> {
    const hash = this.tokens.hashRefresh(rawToken);
    const stored = await this.prisma.refreshToken.findUnique({ where: { tokenHash: hash } });
    if (!stored) throw new UnauthorizedException();

    if (stored.expiresAt < new Date()) throw new UnauthorizedException();
    if (stored.revokedAt) {
      // Several tabs opened at the same moment all send the same cookie: the first one rotates it, the others arrive a moment
      // later with the token just replaced. That is not theft, so they get a session in the same chain. Anything else (an old
      // token, or a chain that was logged out) is treated as theft and the whole chain dies.
      if (!(await this.isConcurrentRotation(stored.familyId, stored.revokedAt))) {
        await this.revokeFamily(stored.familyId);
        throw new UnauthorizedException();
      }
    } else {
      // Atomic claim: only one request can rotate a given token.
      const claimed = await this.prisma.refreshToken.updateMany({
        where: { id: stored.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (claimed.count === 0) {
        const again = await this.prisma.refreshToken.findUnique({ where: { id: stored.id }, select: { revokedAt: true } });
        if (!again?.revokedAt || !(await this.isConcurrentRotation(stored.familyId, again.revokedAt))) {
          await this.revokeFamily(stored.familyId);
          throw new UnauthorizedException();
        }
      }
    }

    const user = await this.prisma.user.findUnique({
      where: { id: stored.userId },
      include: { clinic: { select: CLINIC_SELECT } },
    });
    const access = user ? checkClinicAccess(user.clinic) : null;
    // a temporary password that expired while a session stayed open ends that session too: the admin must issue a new one
    if (!user || !user.isActive || temporaryPasswordExpired(user) || !access?.allowed) {
      await this.revokeFamily(stored.familyId);
      throw new UnauthorizedException();
    }

    return this.issueSession(user, stored.familyId, access.warning);
  }

  async logout(rawToken: string | undefined): Promise<void> {
    if (!rawToken) return;
    const stored = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: this.tokens.hashRefresh(rawToken) },
    });
    if (stored) await this.revokeFamily(stored.familyId);
  }

  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<IssuedSession> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { clinic: { select: CLINIC_SELECT } },
    });
    if (!user || temporaryPasswordExpired(user)) throw new UnauthorizedException();

    const ok = await this.passwords.verify(currentPassword, user.passwordHash);
    if (!ok) throw new BadRequestException('كلمة المرور الحالية غير صحيحة');

    if (currentPassword === newPassword) {
      throw new BadRequestException('يجب أن تختلف كلمة المرور الجديدة عن الحالية');
    }
    const policyError = this.passwords.validatePolicy(newPassword, user.username);
    if (policyError) throw new BadRequestException(policyError);

    const passwordHash = await this.passwords.hash(newPassword);
    const updated = await this.prisma.$transaction(async (tx) => {
      const u = await tx.user.update({
        where: { id: user.id },
        data: {
          passwordHash,
          mustChangePassword: false,
          passwordChangedAt: new Date(),
          temporaryPasswordExpiresAt: null,
          failedLoginCount: 0,
          lockedUntil: null,
        },
      });
      // Every other device/session must log in again with the new password.
      await tx.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      // Never store passwords or hashes in the audit log.
      await tx.auditLog.create({
        data: {
          clinicId: user.clinicId,
          actorUserId: user.id,
          action: 'PASSWORD_CHANGED',
          entityType: 'User',
          entityId: user.id,
        },
      });
      return u;
    });

    const access = checkClinicAccess(user.clinic);
    return this.issueSession({ ...updated, clinic: user.clinic }, crypto.randomUUID(), access.allowed ? access.warning : null);
  }

  // ------------------------------------------------------------ helpers

  /** The secret is kept (encrypted) from the first try, so logging in again shows the same QR code until the setup is done. */
  private async startTwoFactorSetup(user: { id: string; username: string; totpSecret: string | null }): Promise<TwoFactorSetup> {
    let secret: string;
    if (user.totpSecret) {
      secret = this.totp.decrypt(user.totpSecret);
    } else {
      secret = this.totp.newSecret();
      await this.prisma.user.update({ where: { id: user.id }, data: { totpSecret: this.totp.encrypt(secret), totpLastStep: null } });
    }
    const uri = this.totp.uri(secret, user.username);
    return {
      twoFactorSetupRequired: true,
      challengeToken: await this.tokens.signChallenge(user.id, 'mfa-setup'),
      secret,
      qrSvg: await QRCode.toString(uri, { type: 'svg', margin: 1 }),
    };
  }

  private async acceptAppCode(
    userId: string,
    encryptedSecret: string,
    code: string,
    lastStep: number | null,
  ): Promise<boolean> {
    const step = this.totp.verify(this.totp.decrypt(encryptedSecret), code);
    if (step === null || (lastStep !== null && step <= lastStep)) return false; // wrong, or already used
    // Atomic: if two requests try the same code at once, only one wins.
    const claimed = await this.prisma.user.updateMany({
      where: { id: userId, OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }] },
      data: { totpLastStep: step },
    });
    return claimed.count === 1;
  }

  private async acceptRecoveryCode(userId: string, code: string): Promise<boolean> {
    const used = await this.prisma.recoveryCode.updateMany({
      where: { userId, codeHash: this.totp.hashRecoveryCode(code), usedAt: null },
      data: { usedAt: new Date() },
    });
    return used.count === 1;
  }

  private async registerFailure(userId: string): Promise<void> {
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { failedLoginCount: { increment: 1 } },
      select: { failedLoginCount: true },
    });
    if (updated.failedLoginCount >= MAX_FAILED_LOGINS) {
      await this.prisma.user.update({
        where: { id: userId },
        data: {
          failedLoginCount: 0,
          lockedUntil: new Date(Date.now() + LOCKOUT_MINUTES * 60 * 1000),
        },
      });
    }
  }

  /** The owner accepts the current terms: kept on the user, and in the audit log with when, from where, and which text. */
  async acceptTerms(user: AuthUser, version: string, ip: string | null, userAgent: string | null): Promise<void> {
    if (version !== TERMS_VERSION) throw new BadRequestException('نسخة الشروط قديمة، حدّث الصفحة ثم حاول مرة أخرى');
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: user.id }, data: { termsAcceptedVersion: version, termsAcceptedAt: now } }),
      this.prisma.auditLog.create({
        data: {
          clinicId: user.clinicId,
          actorUserId: user.id,
          action: 'TERMS_ACCEPTED',
          entityType: 'User',
          entityId: user.id,
          after: { version, acceptedAt: now.toISOString(), ip, userAgent: userAgent?.slice(0, 300) ?? null },
        },
      }),
    ]);
  }

  /** The token was replaced only seconds ago and its chain is still alive (a newer token was issued and not revoked). */
  private async isConcurrentRotation(familyId: string, revokedAt: Date): Promise<boolean> {
    if (Date.now() - revokedAt.getTime() > REFRESH_REUSE_GRACE_SECONDS * 1000) return false;
    const live = await this.prisma.refreshToken.count({ where: { familyId, revokedAt: null, expiresAt: { gt: new Date() } } });
    return live > 0;
  }

  private async revokeFamily(familyId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private async issueSession(
    user: {
      id: string;
      fullName: string;
      role: Role;
      clinicId: string | null;
      canManagePayments: boolean;
      mustChangePassword: boolean;
      termsAcceptedVersion: string | null;
      clinic: { name: string; themeColor: string | null; logoUrl: string | null } | null;
    },
    familyId: string,
    warning: SubscriptionWarning | null,
  ): Promise<IssuedSession> {
    const accessToken = await this.tokens.signAccess({
      sub: user.id,
      role: user.role,
      clinicId: user.clinicId,
      mcp: user.mustChangePassword,
    });
    const refresh = this.tokens.newRefreshToken();
    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        familyId,
        tokenHash: refresh.hash,
        expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * DAY_MS),
      },
    });
    return {
      accessToken,
      refreshToken: refresh.raw,
      mustChangePassword: user.mustChangePassword,
      termsRequired: isTermsRequired(user),
      subscriptionWarning: user.role === 'OWNER' ? warning : null,
      user: { id: user.id, fullName: user.fullName, role: user.role, clinicId: user.clinicId, canManagePayments: user.canManagePayments },
      clinic:
        user.clinic && user.clinicId
          ? { id: user.clinicId, name: user.clinic.name, themeColor: user.clinic.themeColor, logoUrl: user.clinic.logoUrl }
          : null,
    };
  }
}
