import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PasswordService } from '../src/auth/password.service.js';
import { TokenService } from '../src/auth/token.service.js';
import { PrismaService } from '../src/database/prisma.service.js';
import type { Role } from '../src/generated/prisma/client.js';

// Real database. Creates its own clinics/users with random names and deletes them at the end.
describe('Paying a bill in parts: cash + cheques, with change given back (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const tag = randomUUID().slice(0, 8);
  const clinicIds: string[] = [];
  const http = () => request(app.getHttpServer());
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Hebron' });
  const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Hebron' });

  type Who = 'OWNER' | 'DOC' | 'KEYHOLDER' | 'SECRETARY';
  async function makeClinic(name: string) {
    const clinic = await prisma.clinic.create({ data: { name: `${name}-${tag}` } });
    clinicIds.push(clinic.id);
    const hash = await app.get(PasswordService).hash('Test-Pass-12345');
    const users = {} as Record<Who, { id: string; token: string }>;
    const defs: [Who, Role, boolean][] = [['OWNER', 'OWNER', true], ['DOC', 'DOCTOR', true], ['KEYHOLDER', 'SECRETARY', true], ['SECRETARY', 'SECRETARY', false]];
    for (const [key, role, canManagePayments] of defs) {
      const username = `${name}_${key}_${tag}`.toLowerCase();
      const u = await prisma.user.create({ data: { username, passwordHash: hash, fullName: username, role, clinicId: clinic.id, canManagePayments } });
      users[key] = { id: u.id, token: await app.get(TokenService).signAccess({ sub: u.id, role, clinicId: clinic.id, mcp: false }) };
    }
    await prisma.doctor.create({ data: { clinicId: clinic.id, userId: users.DOC.id, fullName: 'Doc One' } });
    const patient = await prisma.patient.create({ data: { clinicId: clinic.id, fullName: `Patient ${name}`, phone: '+970599000111' } });
    const type = await prisma.treatmentType.create({ data: { clinicId: clinic.id, name: 'حشوة' } });
    const category = await prisma.expenseCategory.create({ data: { clinicId: clinic.id, name: 'مشتريات' } });
    const supplier = await prisma.supplier.create({ data: { clinicId: clinic.id, name: 'شركة المستلزمات' } });
    return { id: clinic.id, users, patient: patient.id, type: type.id, category: category.id, supplier: supplier.id };
  }
  type Clinic = Awaited<ReturnType<typeof makeClinic>>;

  const bill = async (c: Clinic, amount = 80_000) =>
    (await http().post('/expenses').set(bearer(c.users.OWNER.token)).send({ categoryId: c.category, supplierId: c.supplier, amount, incurredAt: new Date().toISOString(), paidAmount: 0 }).expect(201)).body.id as string;
  const getBill = async (c: Clinic, id: string) => (await http().get(`/expenses/${id}`).set(bearer(c.users.OWNER.token)).expect(200)).body;
  const treat = async (c: Clinic, totalCost = 500_000) =>
    (await http().post('/treatments').set(bearer(c.users.DOC.token)).send({ patientId: c.patient, teeth: [{ toothCode: 16, treatmentTypeId: c.type }], totalCost, plannedSessions: 1 }).expect(201)).body.id as string;
  const patientCheque = async (c: Clinic, treatmentId: string, over: Record<string, unknown> = {}) =>
    (await http().post(`/treatments/${treatmentId}/cheques`).set(bearer(c.users.DOC.token)).send({ amount: 30_000, dueDate: inDays(7), ...over }).expect(201)).body;
  const summary = async (c: Clinic) => (await http().get(`/expenses/summary?period=day&date=${today()}`).set(bearer(c.users.OWNER.token)).expect(200)).body;
  const cheque = async (c: Clinic, id: string, who: Who = 'OWNER') => (await http().get(`/cheques/${id}`).set(bearer(c.users[who].token)).expect(200)).body;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);
  }, 60_000);

  afterAll(async () => {
    const w = { clinicId: { in: clinicIds } };
    await prisma.cheque.deleteMany({ where: w });
    await prisma.expensePayment.deleteMany({ where: w });
    await prisma.expense.deleteMany({ where: w });
    await prisma.supplier.deleteMany({ where: w });
    await prisma.expenseCategory.deleteMany({ where: w });
    await prisma.payment.deleteMany({ where: w });
    await prisma.session.deleteMany({ where: w });
    await prisma.treatmentTooth.deleteMany({ where: w });
    await prisma.treatment.deleteMany({ where: w });
    await prisma.treatmentType.deleteMany({ where: w });
    await prisma.auditLog.deleteMany({ where: w });
    await prisma.messageLog.deleteMany({ where: w });
    await prisma.appointment.deleteMany({ where: w });
    await prisma.patient.deleteMany({ where: w });
    await prisma.doctorWorkingPeriod.deleteMany({ where: w });
    await prisma.doctor.deleteMany({ where: w });
    await prisma.user.deleteMany({ where: w });
    await prisma.clinic.deleteMany({ where: { id: { in: clinicIds } } });
    await app.close();
  });

  const OWNER = (c: Clinic) => bearer(c.users.OWNER.token);
  const now = () => new Date().toISOString();
  const split = (c: Clinic, id: string, body: Record<string, unknown>, who: Who = 'OWNER') =>
    http().post(`/expenses/${id}/split-payments`).set(bearer(c.users[who].token)).send({ paidAt: now(), ...body });
  const newBill = (c: Clinic, body: Record<string, unknown>) =>
    http().post('/expenses').set(OWNER(c)).send({ categoryId: c.category, supplierId: c.supplier, incurredAt: now(), ...body });

  it('creating a bill of 400 paid 100 by a cheque we write + 300 cash: two payments, fully paid, 100 counted as cheque', async () => {
    const c = await makeClinic('sp1');
    const res = (await newBill(c, { amount: 40_000, payment: { cash: 30_000, cheques: [{ amount: 10_000, dueDate: inDays(20), chequeNumber: '77' }] } }).expect(201)).body;
    expect(res).toMatchObject({ amount: 40_000, paid: 40_000, remaining: 0 });
    expect(res.issuedChequeIds).toHaveLength(1);
    const methods = res.payments.map((p: { method: string; amount: number }) => [p.method, p.amount]).sort();
    expect(methods).toEqual([['CASH', 30_000], ['CHEQUE', 10_000]]);
    const ch = await cheque(c, res.issuedChequeIds[0]);
    expect(ch).toMatchObject({ direction: 'OUTGOING', status: 'PENDING', amount: 10_000, forBill: true });
    expect(await summary(c)).toMatchObject({ expensesPaid: 40_000, expensesByCheque: 10_000 });
  });

  it('a partial payment in parts leaves the rest owed; an existing bill can be paid later in parts too', async () => {
    const c = await makeClinic('sp2');
    const res = (await newBill(c, { amount: 100_000, payment: { cash: 20_000, cheques: [{ amount: 30_000, dueDate: inDays(10) }] } }).expect(201)).body;
    expect(res).toMatchObject({ paid: 50_000, remaining: 50_000 });
    const after = (await split(c, res.id, { cash: 10_000, cheques: [{ amount: 40_000, dueDate: inDays(40) }], note: 'الباقي' }).expect(201)).body;
    expect(after).toMatchObject({ paid: 100_000, remaining: 0 });
    // nothing more can be paid
    await split(c, res.id, { cash: 1 }).expect(400);
  });

  it('a cheque bigger than the bill: 300 of goods paid with a 500 cheque, the supplier gives 200 back in cash; only 300 counts', async () => {
    const c = await makeClinic('sp3');
    const e = await bill(c, 30_000);
    // without recording the change it is refused, and the message says by how much
    const refused = (await split(c, e, { cheques: [{ amount: 50_000, dueDate: inDays(5) }] }).expect(400)).body;
    expect(JSON.stringify(refused)).toContain('200');
    const b = (await split(c, e, { cheques: [{ amount: 50_000, dueDate: inDays(5) }], change: { cash: 20_000 } }).expect(201)).body;
    expect(b).toMatchObject({ paid: 30_000, remaining: 0 });
    expect(b.payments[0]).toMatchObject({ method: 'CHEQUE', amount: 30_000, changeCash: 20_000 });
    expect(b.payments[0].cheques[0]).toMatchObject({ direction: 'OUTGOING', amount: 50_000 });
    expect(await summary(c)).toMatchObject({ expensesPaid: 30_000, expensesByCheque: 30_000, profit: -30_000 });
    // the cheque itself keeps its real face value
    expect((await http().get('/cheques?direction=OUTGOING').set(OWNER(c)).expect(200)).body.outgoing).toMatchObject({ pending: { count: 1, amount: 50_000 } });
  });

  it('the change can come back as a cheque: it is an incoming cheque (شك وارد) tied to the bill, not income; voiding the payment cancels it', async () => {
    const c = await makeClinic('sp4');
    const res = (await newBill(c, { amount: 30_000, payment: { cheques: [{ amount: 50_000, dueDate: inDays(5) }], change: { cash: 5_000, cheque: { amount: 15_000, dueDate: inDays(9), chequeNumber: '901' } } } }).expect(201)).body;
    expect(res).toMatchObject({ paid: 30_000, remaining: 0 });
    expect(res.changeChequeId).toBeTruthy();
    const pay = res.payments[0];
    expect(pay).toMatchObject({ amount: 30_000, changeCash: 5_000 });
    expect(pay.changeCheques[0]).toMatchObject({ id: res.changeChequeId, direction: 'INCOMING', status: 'PENDING', amount: 15_000 });
    const ch = await cheque(c, res.changeChequeId);
    expect(ch).toMatchObject({ direction: 'INCOMING', status: 'PENDING', amount: 15_000, isChange: true, drawerName: 'شركة المستلزمات', patient: null });
    expect(ch.bill).toMatchObject({ id: res.id, supplier: { name: 'شركة المستلزمات' } });
    // it is in the incoming tab and box for the owner, but staff never see it (bills are the owner's)
    const incoming = (await http().get('/cheques?direction=INCOMING').set(OWNER(c)).expect(200)).body;
    expect(incoming.items.map((x: { id: string }) => x.id)).toContain(res.changeChequeId);
    expect(incoming.totals.pending).toMatchObject({ count: 1, amount: 15_000 });
    await http().get(`/cheques/${res.changeChequeId}`).set(bearer(c.users.KEYHOLDER.token)).expect(404);
    expect((await http().get('/cheques').set(bearer(c.users.KEYHOLDER.token)).expect(200)).body.items).toHaveLength(0);
    // not income: the profit is only minus the 300 that counted on the bill
    expect(await summary(c)).toMatchObject({ income: 0, expensesPaid: 30_000, profit: -30_000 });
    // cashing it does not make it income either
    await http().post(`/cheques/${res.changeChequeId}/cash`).set(OWNER(c)).send({}).expect(200);
    expect(await summary(c)).toMatchObject({ income: 0, profit: -30_000 });

    // a second bill: voiding the payment lets everything go (our cheque cancelled, the change cheque cancelled)
    const r2 = (await newBill(c, { amount: 30_000, payment: { cheques: [{ amount: 50_000, dueDate: inDays(5) }], change: { cheque: { amount: 20_000, dueDate: inDays(9) } } } }).expect(201)).body;
    await http().post(`/expense-payments/${r2.payments[0].id}/void`).set(OWNER(c)).send({ reason: 'خطأ' }).expect(200);
    expect((await cheque(c, r2.changeChequeId)).status).toBe('CANCELLED');
    expect((await cheque(c, r2.issuedChequeIds[0])).status).toBe('CANCELLED');
    expect((await getBill(c, r2.id)).remaining).toBe(30_000);
  });

  it('a change cheque that bounces makes the bill payment cost that much more; it cannot be cancelled on its own', async () => {
    const c = await makeClinic('sp4b');
    const res = (await newBill(c, { amount: 30_000, payment: { cheques: [{ amount: 50_000, dueDate: inDays(5) }], change: { cheque: { amount: 20_000, dueDate: inDays(9) } } } }).expect(201)).body;
    await http().post(`/cheques/${res.changeChequeId}/cancel`).set(OWNER(c)).send({ reason: 'خطأ بالإدخال' }).expect(409);
    await http().post(`/cheques/${res.changeChequeId}/return`).set(OWNER(c)).send({ reason: 'بدون رصيد' }).expect(200);
    expect((await cheque(c, res.changeChequeId)).status).toBe('RETURNED');
    const b = await getBill(c, res.id);
    expect(b.payments[0]).toMatchObject({ amount: 50_000, status: 'ACTIVE' }); // we really paid 500 and got nothing back
    expect(await summary(c)).toMatchObject({ expensesPaid: 50_000, profit: -50_000 });
  });

  it('a patient cheque handed over that is bigger than the bill, with change back, plus cash in the same payment', async () => {
    const c = await makeClinic('sp5');
    const t = await treat(c);
    const pc = await patientCheque(c, t, { amount: 50_000 });
    const e = await bill(c, 40_000);
    const b = (await split(c, e, { cash: 10_000, handOverChequeIds: [pc.id], change: { cash: 20_000 } }).expect(201)).body;
    expect(b).toMatchObject({ paid: 40_000, remaining: 0 });
    expect((await cheque(c, pc.id)).status).toBe('ENDORSED');
    // the patient's cheque counts as 500 income (it was used as money), the bill 400 expense, and 200 came back in cash
    expect(await summary(c)).toMatchObject({ income: 50_000, expensesPaid: 40_000, profit: 10_000 });
  });

  it('the rules: change only with cheques, smaller than the cheques, nothing paid is refused, no duplicates, owner only, other clinic 404', async () => {
    const c = await makeClinic('sp6');
    const other = await makeClinic('sp6b');
    const e = await bill(c, 30_000);
    await split(c, e, {}).expect(400);
    await split(c, e, { cash: 10_000, change: { cash: 1_000 } }).expect(400); // change without a cheque
    await split(c, e, { cheques: [{ amount: 20_000, dueDate: inDays(5) }], change: { cash: 20_000 } }).expect(400); // change = the cheque
    await split(c, e, { cash: 30_001 }).expect(400);
    await split(c, e, { cheques: [{ amount: 5_000, dueDate: inDays(5), chequeNumber: '1', accountNumber: '2' }, { amount: 5_000, dueDate: inDays(5), chequeNumber: '1', accountNumber: '2' }] }).expect(409);
    await split(c, e, { cash: 1_000 }, 'KEYHOLDER').expect(403);
    await split(c, e, { cash: 1_000 }, 'DOC').expect(403);
    await split(other, e, { cash: 1_000 }).expect(404);
    await newBill(c, { amount: 10_000, paidAmount: 5_000, payment: { cash: 5_000 } }).expect(400);
    // a failed request wrote nothing
    expect((await getBill(c, e)).payments).toHaveLength(0);
    // a patient cheque from another clinic cannot be handed over
    const pc = await patientCheque(other, await treat(other));
    await split(c, e, { handOverChequeIds: [pc.id] }).expect(409);
  });
});
