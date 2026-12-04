import { Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { InjectThrottlerOptions, InjectThrottlerStorage, ThrottlerGuard, type ThrottlerModuleOptions, type ThrottlerStorage } from '@nestjs/throttler';
import { TokenService } from './token.service.js';

/**
 * Counts requests per signed-in user instead of per IP address. All the staff of one clinic usually share one internet
 * connection (one IP), so a per-IP limit made the whole clinic hit "too many requests" together on a busy morning.
 * Only a token with a valid signature counts as a user: a made-up token falls back to the IP, so nobody can dodge the
 * limit (for example on login) by sending random tokens. Requests without a token (login, refresh, the booking page) stay per IP.
 */
@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storage: ThrottlerStorage,
    reflector: Reflector,
    private readonly tokens: TokenService,
  ) {
    super(options, storage, reflector);
  }

  protected override async getTracker(req: Record<string, any>): Promise<string> {
    const header = (req.headers as Record<string, string | undefined> | undefined)?.authorization;
    if (header?.startsWith('Bearer ')) {
      const payload = await this.tokens.verifyAccess(header.slice(7));
      if (payload?.sub) return `user:${payload.sub}`;
    }
    return `ip:${await super.getTracker(req)}`;
  }
}
