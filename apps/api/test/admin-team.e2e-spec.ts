import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import * as OTPAuth from 'otpauth';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PasswordService } from '../src/auth/password.service.js';
import { TokenService } from '../src/auth/token.service.js';
import { PrismaService } from '../src/database/prisma.service.js';

const appCode = (secret: string, offsetSeconds = 0) =>
  new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret), digits: 6, period: 30 }).generate({
    timestamp: Date.now() + offsetSeconds * 1000,
  });

// Real database. The partners (several platform admins): accounts made from the panel, their first login with two-factor setup,
// and every admin action showing which partner did it.
describe('Platform admin partners (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const tag = randomUUID().slice(0, 8);
  const password = 'Test-Pass-12345';
  const clinicIds: string[] = [];
  const adminIds: string[] = [];
  let ali: { id: string; token: string };
  let nizar: { id: string; token: string };
  let ownerToken: string;
  const http = () => request(app.getHttpServer());
  const as = (token: string, r: request.Test) => r.set('Authorization', `Bearer ${token}`);

  async function makeAdmin(name: string) {
    const u = await prisma.user.create({
      data: { username: `${name}_${tag}`, passwordHash: await app.get(PasswordService).hash(password), fullName: name, role: 'PLATFORM_ADMIN' },
    });
    adminIds.push(u.id);
    return { id: u.id, token: await app.get(TokenService).signAccess({ sub: u.id, role: 'PLATFORM_ADMIN', clinicId: null, mcp: false }) };
  }

  /** Adds a partner from the panel and runs their whole first login. Returns their session token. */
  async function addPartnerAndLogIn(by: string, name: string) {
    const username = `${name}_${tag}`.toLowerCase();
    const created = await as(by, http().post('/admin/team').send({ fullName: name, username })).expect(201);
    adminIds.push(created.body.admin.id);
    const temp = created.body.temporaryPassword as string;

    const step1 = await http().post('/auth/login').send({ username, password: temp }).expect(200);
    expect(step1.body.twoFactorSetupRequired).toBe(true);
    expect(step1.body.accessToken).toBeUndefined();
    expect(step1.body.qrSvg).toContain('<svg');
    const secret = step1.body.secret as string;

    const step2 = await http().post('/auth/2fa/setup').send({ challengeToken: step1.body.challengeToken, code: appCode(secret) }).expect(200);
    expect(step2.body.recoveryCodes).toHaveLength(8);
    expect(step2.body.mustChangePassword).toBe(true);
    return { id: created.body.admin.id as string, username, temp, secret, token: step2.body.accessToken as string, recovery: step2.body.recoveryCodes as string[] };
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);
    ali = await makeAdmin('ali');
    nizar = await makeAdmin('nizar');

    const clinic = await prisma.clinic.create({ data: { name: `plain-${tag}` } });
    clinicIds.push(clinic.id);
    const owner = await prisma.user.create({
      data: { username: `owner_${tag}`, passwordHash: 'x', fullName: 'Owner', role: 'OWNER', clinicId: clinic.id },
    });
    ownerToken = await app.get(TokenService).signAccess({ sub: owner.id, role: 'OWNER', clinicId: clinic.id, mcp: false });
  }, 60_000);

  afterAll(async () => {
    await prisma.auditLog.deleteMany({ where: { OR: [{ clinicId: { in: clinicIds } }, { actorUserId: { in: adminIds } }, { entityId: { in: adminIds } }] } });
    await prisma.subscriptionCheque.deleteMany({ where: { clinicId: { in: clinicIds } } });
    await prisma.subscriptionPayment.deleteMany({ where: { clinicId: { in: clinicIds } } });
    await prisma.subscriptionPeriod.deleteMany({ where: { clinicId: { in: clinicIds } } });
    await prisma.doctor.deleteMany({ where: { clinicId: { in: clinicIds } } });
    await prisma.user.deleteMany({ where: { OR: [{ clinicId: { in: clinicIds } }, { username: { endsWith: `_${tag}` } }] } });
    await prisma.clinic.deleteMany({ where: { id: { in: clinicIds } } });
    await app.close();
  });

  it('only platform admins manage the partners: no token = 401, a clinic owner = 403', async () => {
    const routes: [string, string][] = [
      ['get', '/admin/team'],
      ['post', '/admin/team'],
      ['post', `/admin/team/${nizar.id}/deactivate`],
      ['post', `/admin/team/${nizar.id}/activate`],
      ['post', `/admin/team/${nizar.id}/reset-login`],
    ];
    for (const [method, path] of routes) {
      await (http() as any)[method](path).expect(401);
      await (http() as any)[method](path).set('Authorization', `Bearer ${ownerToken}`).send({}).expect(403);
    }
  });

  it('a partner added from the panel sets up two-factor at the first login, then must change the password', async () => {
    const p = await addPartnerAndLogIn(ali.token, 'Mohammed');
    // still on the temporary password: the panel is closed until it is changed
    await as(p.token, http().get('/admin/clinics')).expect(403);
    await as(p.token, http().post('/auth/change-password').send({ currentPassword: p.temp, newPassword: 'Mohammed-New-Pass-99' })).expect(200);

    // from now on: the normal two-step login with the app code
    const again = await http().post('/auth/login').send({ username: p.username, password: 'Mohammed-New-Pass-99' }).expect(200);
    expect(again.body.twoFactorRequired).toBe(true);
    const done = await http().post('/auth/2fa/verify').send({ challengeToken: again.body.challengeToken, code: appCode(p.secret, 30) }).expect(200);
    await as(done.body.accessToken, http().get('/admin/clinics')).expect(200);
    // a recovery code from the setup works too
    const third = await http().post('/auth/login').send({ username: p.username, password: 'Mohammed-New-Pass-99' }).expect(200);
    await http().post('/auth/2fa/verify').send({ challengeToken: third.body.challengeToken, code: p.recovery[0] }).expect(200);

    const team = await as(ali.token, http().get('/admin/team')).expect(200);
    const row = team.body.items.find((a: any) => a.id === p.id);
    expect(row).toMatchObject({ fullName: 'Mohammed', isActive: true, twoFactorEnabled: true, setupDone: true, createdBy: { id: ali.id } });
    expect(JSON.stringify(team.body)).not.toMatch(/passwordHash|totpSecret/);
  });

  it('the setup step is safe: wrong code, a normal challenge, or a second setup are all refused', async () => {
    const username = `sami_${tag}`;
    const created = await as(ali.token, http().post('/admin/team').send({ fullName: 'Sami', username })).expect(201);
    adminIds.push(created.body.admin.id);
    const temp = created.body.temporaryPassword;
    const first = await http().post('/auth/login').send({ username, password: temp }).expect(200);
    // logging in again shows the SAME secret, so a QR code already scanned keeps working
    const second = await http().post('/auth/login').send({ username, password: temp }).expect(200);
    expect(second.body.secret).toBe(first.body.secret);

    await http().post('/auth/2fa/setup').send({ challengeToken: first.body.challengeToken, code: '000000' }).expect(401);
    // the setup challenge is not a "verify" challenge, and is not a login token
    await http().post('/auth/2fa/verify').send({ challengeToken: first.body.challengeToken, code: appCode(first.body.secret) }).expect(401);
    await http().get('/auth/me').set('Authorization', `Bearer ${first.body.challengeToken}`).expect(401);

    await http().post('/auth/2fa/setup').send({ challengeToken: second.body.challengeToken, code: appCode(first.body.secret) }).expect(200);
    // once on, the setup can never run again (two-factor cannot be moved to another phone this way)
    await http().post('/auth/2fa/setup').send({ challengeToken: first.body.challengeToken, code: appCode(first.body.secret, 30) }).expect(401);
    const after = await http().post('/auth/login').send({ username, password: temp }).expect(200);
    expect(after.body.twoFactorRequired).toBe(true);
    expect(after.body.secret).toBeUndefined();
  });

  it('rejects a taken username and bad input', async () => {
    await as(ali.token, http().post('/admin/team').send({ fullName: 'Again', username: `nizar_${tag}` })).expect(409);
    await as(ali.token, http().post('/admin/team').send({ fullName: 'X', username: 'ok_name' })).expect(400);
    await as(ali.token, http().post('/admin/team').send({ fullName: 'Bad Name', username: 'Has Space' })).expect(400);
    await as(ali.token, http().post('/admin/team').send({ fullName: 'Role', username: `r_${tag}`, role: 'OWNER' })).expect(400);
  });

  it('deactivating a partner ends their access at once; you cannot deactivate yourself', async () => {
    const p = await makeAdmin('temp');
    await as(p.token, http().get('/admin/team')).expect(200);
    await as(ali.token, http().post(`/admin/team/${p.id}/deactivate`)).expect(200);
    await as(p.token, http().get('/admin/team')).expect(401);
    await http().post('/auth/login').send({ username: `temp_${tag}`, password }).expect(401);
    await as(ali.token, http().post(`/admin/team/${p.id}/activate`)).expect(200);
    await as(p.token, http().get('/admin/team')).expect(200);

    await as(ali.token, http().post(`/admin/team/${ali.id}/deactivate`)).expect(400);
    await as(ali.token, http().post(`/admin/team/${ali.id}/reset-login`)).expect(400);
    // only platform admins: a clinic owner's id is not a partner
    const owner = await prisma.user.findUniqueOrThrow({ where: { username: `owner_${tag}` } });
    await as(ali.token, http().post(`/admin/team/${owner.id}/deactivate`)).expect(404);
  });

  it('reset login: new temporary password, old password and old two-factor stop working, setup runs again', async () => {
    const p = await addPartnerAndLogIn(ali.token, 'Lost');
    const reset = await as(nizar.token, http().post(`/admin/team/${p.id}/reset-login`)).expect(200);
    await as(p.token, http().get('/admin/team')).expect(403); // back on a temporary password
    await http().post('/auth/login').send({ username: p.username, password: p.temp }).expect(401);
    const login = await http().post('/auth/login').send({ username: p.username, password: reset.body.temporaryPassword }).expect(200);
    expect(login.body.twoFactorSetupRequired).toBe(true);
    expect(login.body.secret).not.toBe(p.secret);
    expect(await prisma.recoveryCode.count({ where: { userId: p.id, usedAt: null } })).toBe(0);
  });

  it('shows which partner opened a clinic, recorded or voided a payment, and cashed a cheque', async () => {
    const created = await as(ali.token, http().post('/admin/clinics').send({
      name: `who-${tag}`,
      subscription: { months: 1, price: 30000 },
      owner: { fullName: 'Dr Who', username: `who_${tag}` },
    })).expect(201);
    const id = created.body.clinic.id as string;
    clinicIds.push(id);

    const one = await as(ali.token, http().get(`/admin/clinics/${id}`)).expect(200);
    expect(one.body.createdBy).toEqual({ id: ali.id, username: `ali_${tag}`, fullName: 'ali' });
    const list = await as(nizar.token, http().get('/admin/clinics').query({ q: `who-${tag}` })).expect(200);
    expect(list.body.items[0].createdBy.id).toBe(ali.id);

    await as(nizar.token, http().post(`/admin/clinics/${id}/payments`).send({ amount: 10000 })).expect(201);
    const cheque = await as(ali.token, http().post(`/admin/clinics/${id}/payments`).send({ amount: 5000, method: 'CHEQUE', cheque: { dueDate: '2026-01-01' } })).expect(201);
    let billing = (await as(ali.token, http().get(`/admin/clinics/${id}/billing`)).expect(200)).body;
    const cash = billing.periods[0].payments.find((x: any) => x.method === 'CASH');
    expect(billing.periods[0].createdBy.id).toBe(ali.id);
    expect(cash.createdBy.id).toBe(nizar.id);
    expect(billing.periods[0].payments.find((x: any) => x.method === 'CHEQUE').createdBy.id).toBe(ali.id);

    await as(ali.token, http().post(`/admin/clinics/${id}/payments/${cash.id}/void`).send({ reason: 'wrong amount' })).expect(200);
    billing = (await as(ali.token, http().get(`/admin/clinics/${id}/billing`)).expect(200)).body;
    const voided = billing.periods[0].payments.find((x: any) => x.id === cash.id);
    expect(voided.createdBy.id).toBe(nizar.id);
    expect(voided.voidedBy.id).toBe(ali.id);

    const chequeId = cheque.body.createdChequeId as string;
    const cashed = await as(nizar.token, http().post(`/admin/cheques/${chequeId}/cash`)).expect(200);
    expect(cashed.body.createdBy.id).toBe(ali.id);
    expect(cashed.body.cashedBy.id).toBe(nizar.id);
    expect(cashed.body.returnedBy).toBeNull();
    const page = await as(ali.token, http().get('/admin/cash').query({ clinicId: id, from: '2026-01-01' })).expect(200);
    expect(page.body.items[0]).toMatchObject({ recordedBy: { id: ali.id }, cashedBy: { id: nizar.id } });

    // the activity log, for one partner
    const log = await as(ali.token, http().get('/admin/audit').query({ actorId: nizar.id })).expect(200);
    const actions = log.body.items.map((r: any) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['SUBSCRIPTION_PAYMENT_ADDED', 'SUBSCRIPTION_CHEQUE_CASHED']));
    expect(log.body.items.every((r: any) => r.actor.id === nizar.id)).toBe(true);
    expect(log.body.items.find((r: any) => r.action === 'SUBSCRIPTION_PAYMENT_ADDED').clinicName).toBe(`who-${tag}`);
  });

  it('platformOnly leaves out what clinic staff did', async () => {
    const owner = await prisma.user.findUniqueOrThrow({ where: { username: `owner_${tag}` } });
    await prisma.auditLog.create({ data: { clinicId: clinicIds[0], actorUserId: owner.id, action: 'PATIENT_CREATED', entityType: 'Patient', entityId: randomUUID() } });
    const all = await as(ali.token, http().get('/admin/audit').query({ clinicId: clinicIds[0] })).expect(200);
    expect(all.body.items.some((r: any) => r.action === 'PATIENT_CREATED')).toBe(true);
    const mine = await as(ali.token, http().get('/admin/audit').query({ clinicId: clinicIds[0], platformOnly: 'true' })).expect(200);
    expect(mine.body.items.some((r: any) => r.action === 'PATIENT_CREATED')).toBe(false);
  });
});
