import { JwtService } from '@nestjs/jwt';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import { TokenService } from './token.service.js';
import { UserThrottlerGuard } from './user-throttler.guard.js';

const jwt = new JwtService({ secret: 'test-secret', signOptions: { algorithm: 'HS256' }, verifyOptions: { algorithms: ['HS256'] } });
const tokens = new TokenService(jwt);
const guard = new UserThrottlerGuard({ throttlers: [{ ttl: 60_000, limit: 120 }] }, { increment: async () => ({ totalHits: 1, timeToExpire: 60, isBlocked: false, timeToBlockExpire: 0 }) }, new Reflector(), tokens);
const tracker = (req: Record<string, unknown>) => (guard as unknown as { getTracker(r: Record<string, unknown>): Promise<string> }).getTracker(req);

describe('UserThrottlerGuard tracker', () => {
  it('counts a signed-in user by user id, so staff behind one IP do not share a limit', async () => {
    const a = await tokens.signAccess({ sub: 'user-a', role: 'SECRETARY', clinicId: 'c1', mcp: false } as never);
    const b = await tokens.signAccess({ sub: 'user-b', role: 'OWNER', clinicId: 'c1', mcp: false } as never);
    expect(await tracker({ ip: '1.1.1.1', headers: { authorization: `Bearer ${a}` } })).toBe('user:user-a');
    expect(await tracker({ ip: '1.1.1.1', headers: { authorization: `Bearer ${b}` } })).toBe('user:user-b');
  });

  it('falls back to the IP without a token, or with a forged one', async () => {
    const forged = await new JwtService({ secret: 'other' }).signAsync({ sub: 'evil' });
    expect(await tracker({ ip: '2.2.2.2', headers: {} })).toBe('ip:2.2.2.2');
    expect(await tracker({ ip: '2.2.2.2', headers: { authorization: `Bearer ${forged}` } })).toBe('ip:2.2.2.2');
    expect(await tracker({ ip: '2.2.2.2', headers: { authorization: 'Bearer garbage' } })).toBe('ip:2.2.2.2');
  });
});
