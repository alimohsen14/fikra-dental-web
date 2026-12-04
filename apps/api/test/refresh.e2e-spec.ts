import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PasswordService } from '../src/auth/password.service.js';
import { PrismaService } from '../src/database/prisma.service.js';

// Real database. Creates its own clinic/user with random names and deletes them at the end.
describe('Refresh token rotation (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const tag = randomUUID().slice(0, 8);
  const password = 'Test-Pass-12345';
  const clinicIds: string[] = [];
  const http = () => request(app.getHttpServer());

  /** Logs in and returns the refresh cookie ("fikra_rt=..."), as a browser would keep it. */
  async function loginCookie(name: string): Promise<{ cookie: string; userId: string }> {
    const clinic = await prisma.clinic.create({ data: { name: `${name}-${tag}` } });
    clinicIds.push(clinic.id);
    const username = `${name}_${tag}`.toLowerCase();
    const u = await prisma.user.create({ data: { username, passwordHash: await app.get(PasswordService).hash(password), fullName: username, role: 'DOCTOR', clinicId: clinic.id } });
    const res = await http().post('/auth/login').send({ username, password }).expect(200);
    const set = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
    return { cookie: set.find((c) => c.startsWith('fikra_rt='))!.split(';')[0]!, userId: u.id };
  }
  const refresh = (cookie: string) => http().post('/auth/refresh').set('Cookie', cookie);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);
  }, 60_000);

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { clinicId: { in: clinicIds } } });
    await prisma.clinic.deleteMany({ where: { id: { in: clinicIds } } });
    await app.close();
  });

  it('several tabs refreshing with the same cookie at the same moment all stay logged in', async () => {
    const { cookie, userId } = await loginCookie('tabs');
    const results = await Promise.all([refresh(cookie), refresh(cookie), refresh(cookie)]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    // the chain is alive: the newest tokens still work
    expect(await prisma.refreshToken.count({ where: { userId, revokedAt: null } })).toBeGreaterThan(0);
    const newest = ([] as string[]).concat(results[2]!.headers['set-cookie'] ?? []).find((c) => c.startsWith('fikra_rt='))!.split(';')[0]!;
    await refresh(newest).expect(200);
  });

  it('an old replaced token used again is theft: the whole chain is logged out', async () => {
    const { cookie, userId } = await loginCookie('theft');
    const first = await refresh(cookie).expect(200);
    const next = ([] as string[]).concat(first.headers['set-cookie'] ?? []).find((c) => c.startsWith('fikra_rt='))!.split(';')[0]!;
    // pretend the old one was replaced a minute ago
    await prisma.refreshToken.updateMany({ where: { userId, revokedAt: { not: null } }, data: { revokedAt: new Date(Date.now() - 60_000) } });
    await refresh(cookie).expect(401);
    await refresh(next).expect(401); // the newer one died with it
    expect(await prisma.refreshToken.count({ where: { userId, revokedAt: null } })).toBe(0);
  });

  it('a temporary password that ran out while the session was open: refresh and password change are refused', async () => {
    const { cookie, userId } = await loginCookie('temp');
    await prisma.user.update({ where: { id: userId }, data: { mustChangePassword: true, temporaryPasswordExpiresAt: new Date(Date.now() + 60_000) } });
    const first = await refresh(cookie).expect(200); // still valid
    const access = String(first.body.accessToken);
    const next = ([] as string[]).concat(first.headers['set-cookie'] ?? []).find((c) => c.startsWith('fikra_rt='))!.split(';')[0]!;
    await prisma.user.update({ where: { id: userId }, data: { temporaryPasswordExpiresAt: new Date(Date.now() - 60_000) } });
    await http().post('/auth/change-password').set('Authorization', `Bearer ${access}`).send({ currentPassword: password, newPassword: 'Brand-New-Pass-987' }).expect(401);
    await refresh(next).expect(401);
    expect(await prisma.refreshToken.count({ where: { userId, revokedAt: null } })).toBe(0);
  });

  it('after logout, the token that was just used cannot bring the session back', async () => {
    const { cookie } = await loginCookie('logout');
    const first = await refresh(cookie).expect(200);
    const next = ([] as string[]).concat(first.headers['set-cookie'] ?? []).find((c) => c.startsWith('fikra_rt='))!.split(';')[0]!;
    await http().post('/auth/logout').set('Cookie', next).expect(204);
    await refresh(cookie).expect(401); // replaced seconds ago, but its chain is logged out
    await refresh(next).expect(401);
  });
});
