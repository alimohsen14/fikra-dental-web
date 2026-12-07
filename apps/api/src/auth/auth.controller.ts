import { Body, Controller, Get, HttpCode, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { CookieOptions, Request, Response } from 'express';
import { isProduction } from '../config/env.js';
import { REFRESH_COOKIE, REFRESH_TOKEN_TTL_DAYS } from './auth.constants.js';
import { AllowMustChange, CurrentUser, Public } from './auth.decorators.js';
import { acceptTermsSchema, changePasswordSchema, loginSchema, parseBody, twoFactorSchema } from './auth.dto.js';
import { AuthService } from './auth.service.js';
import { AnyRole, Roles } from './roles.decorator.js';
import type { IssuedSession } from './auth.service.js';
import type { AuthUser } from './auth.types.js';

function cookieOptions(): CookieOptions {
  return {
    httpOnly: true, // JavaScript in the page can never read it
    secure: isProduction(), // HTTPS only in production
    sameSite: 'strict',
    path: '/auth', // only sent to the auth routes
  };
}

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } }) // per IP; per-account lockout is in the service
  @Post('login')
  @HttpCode(200)
  async login(@Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const dto = parseBody(loginSchema, body);
    const result = await this.auth.login(dto.username, dto.password);
    // Platform admins get a challenge instead of a session: step 2 is POST /auth/2fa/verify
    // (or POST /auth/2fa/setup on a new admin's first login).
    if ('twoFactorRequired' in result || 'twoFactorSetupRequired' in result) return result;
    return this.respond(res, result);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('2fa/verify')
  @HttpCode(200)
  async verifyTwoFactor(@Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const dto = parseBody(twoFactorSchema, body);
    return this.respond(res, await this.auth.verifyTwoFactor(dto.challengeToken, dto.code));
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('2fa/setup')
  @HttpCode(200)
  async setupTwoFactor(@Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const dto = parseBody(twoFactorSchema, body);
    const { recoveryCodes, ...session } = await this.auth.completeTwoFactorSetup(dto.challengeToken, dto.code);
    return { ...this.respond(res, session), recoveryCodes }; // shown ONCE
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('refresh')
  @HttpCode(200)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const raw = (req.cookies as Record<string, string> | undefined)?.[REFRESH_COOKIE];
    if (!raw) throw new UnauthorizedException();
    try {
      return this.respond(res, await this.auth.refresh(raw));
    } catch (e) {
      res.clearCookie(REFRESH_COOKIE, cookieOptions());
      throw e;
    }
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const raw = (req.cookies as Record<string, string> | undefined)?.[REFRESH_COOKIE];
    await this.auth.logout(raw);
    res.clearCookie(REFRESH_COOKIE, cookieOptions());
  }

  /** Who am I? Lets the web app restore the screen (and the owner's banner) after a page reload. */
  @AllowMustChange()
  @AnyRole()
  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return {
      user: {
        id: user.id,
        fullName: user.fullName,
        role: user.role,
        clinicId: user.clinicId,
        canManagePayments: user.canManagePayments,
      },
      clinic: user.clinic,
      mustChangePassword: user.mustChangePassword,
      termsRequired: user.termsRequired,
      subscriptionWarning: user.subscriptionWarning,
    };
  }

  @AllowMustChange()
  @AnyRole()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('change-password')
  @HttpCode(200)
  async changePassword(
    @CurrentUser() user: AuthUser,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const dto = parseBody(changePasswordSchema, body);
    const session = await this.auth.changePassword(user.id, dto.currentPassword, dto.newPassword);
    return this.respond(res, session);
  }

  /** The clinic owner accepts the current terms. Allowed while the terms are still pending (that is the point). */
  @AllowMustChange()
  @Roles('OWNER')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('accept-terms')
  @HttpCode(204)
  async acceptTerms(@CurrentUser() user: AuthUser, @Body() body: unknown, @Req() req: Request) {
    const dto = parseBody(acceptTermsSchema, body);
    await this.auth.acceptTerms(user, dto.version, req.ip ?? null, req.headers['user-agent'] ?? null);
  }

  private respond(res: Response, s: IssuedSession) {
    res.cookie(REFRESH_COOKIE, s.refreshToken, {
      ...cookieOptions(),
      maxAge: REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
    });
    return {
      accessToken: s.accessToken,
      mustChangePassword: s.mustChangePassword,
      termsRequired: s.termsRequired,
      subscriptionWarning: s.subscriptionWarning,
      user: s.user,
      clinic: s.clinic,
    };
  }
}
