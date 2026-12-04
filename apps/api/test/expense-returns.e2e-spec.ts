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
describe('Returns to a supplier: cash back, a cheque back, or credit (e2e)', () => {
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
    await prisma.supplierCreditUse.deleteMany({ where: w });
    await prisma.expenseReturn.deleteMany({ where: w });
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
    await prisma.patient.deleteMany({ where: w });
    await prisma.doctor.deleteMany({ where: w });
    await prisma.user.deleteMany({ where: w });
    await prisma.clinic.deleteMany({ where: { id: { in: clinicIds } } });
    await app.close();
  });

  const OWNER = (c: Clinic) => bearer(c.users.OWNER.token);
  const now = () => new Date().toISOString();
  const paidBill = async (c: Clinic, amount: number, paidAmount = amount, over: Record<string, unknown> = {}) =>
    (await http().post('/expenses').set(OWNER(c)).send({ categoryId: c.category, supplierId: c.supplier, amount, incurredAt: now(), paidAmount, method: 'CASH', ...over }).expect(201)).body.id as string;
  const giveBack = (c: Clinic, id: string, body: Record<string, unknown>, who: Who = 'OWNER') =>
    http().post(`/expenses/${id}/returns`).set(bearer(c.users[who].token)).send({ returnedAt: now(), reason: 'كراسي ما عجبتنا', ...body });
  const credit = async (c: Clinic) => ((await http().get('/suppliers').set(OWNER(c)).expect(200)).body.suppliers as { id: string; credit: number; owed: number }[]).find((s) => s.id === c.supplier)!;
  const paidOut = async (c: Clinic) => (await http().get(`/expenses/paid-out?period=day&date=${today()}`).set(OWNER(c)).expect(200)).body as { kind: string; amount: number; method: string }[];

  it('goods returned on an unpaid bill only lower what is owed: no money comes back', async () => {
    const c = await makeClinic('rt1');
    const e = await bill(c, 100_000);
    // nothing was paid, so asking how the money came back makes no sense
    await giveBack(c, e, { amount: 40_000, refund: { method: 'CASH' } }).expect(400);
    const after = (await giveBack(c, e, { amount: 40_000 }).expect(201)).body;
    expect(after).toMatchObject({ amount: 100_000, returned: 40_000, refunded: 0, remaining: 60_000 });
    expect(after.returns[0]).toMatchObject({ amount: 40_000, refundAmount: 0, refundMethod: null, status: 'ACTIVE' });
    expect(await summary(c)).toMatchObject({ expensesIncurred: 60_000, returned: 40_000, expensesPaid: 0, refunds: 0 });
    expect((await credit(c)).owed).toBe(60_000);
  });

  it('chairs paid in cash and given back: the cash comes back, the old payment stays, and the day shows the money back', async () => {
    const c = await makeClinic('rt2');
    const e = await paidBill(c, 100_000);
    // we paid for them: the owner must say how the money came back
    const refused = (await giveBack(c, e, { amount: 100_000 }).expect(400)).body;
    expect(JSON.stringify(refused)).toContain('1,000');
    // more than the bill is refused
    await giveBack(c, e, { amount: 100_001, refund: { method: 'CASH' } }).expect(400);
    const after = (await giveBack(c, e, { amount: 100_000, refund: { method: 'CASH' } }).expect(201)).body;
    expect(after).toMatchObject({ paid: 100_000, returned: 100_000, refunded: 100_000, remaining: 0 });
    expect(after.payments[0]).toMatchObject({ amount: 100_000, status: 'ACTIVE' });
    expect(await summary(c)).toMatchObject({ expensesPaid: 0, refunds: 100_000, expensesIncurred: 0, profit: 0 });
    expect((await paidOut(c)).find((r) => r.kind === 'REFUND')).toMatchObject({ amount: 100_000, method: 'CASH' });
    // nothing is left to return
    await giveBack(c, e, { amount: 1, refund: { method: 'CASH' } }).expect(400);
    // the payment cannot be voided while its money came back: void the return first
    await http().post(`/expense-payments/${after.payments[0].id}/void`).set(OWNER(c)).send({ reason: 'خطأ' }).expect(409);
    await http().post(`/expense-returns/${after.returns[0].id}/void`).set(OWNER(c)).send({ reason: 'خطأ' }).expect(200);
    expect(await summary(c)).toMatchObject({ expensesPaid: 100_000, refunds: 0 });
    await http().post(`/expense-payments/${after.payments[0].id}/void`).set(OWNER(c)).send({ reason: 'خطأ' }).expect(200);
  });

  it('a part-paid bill: the return first clears what is still owed, only the rest comes back', async () => {
    const c = await makeClinic('rt3');
    const e = await paidBill(c, 100_000, 30_000);
    const after = (await giveBack(c, e, { amount: 80_000, refund: { method: 'CASH' } }).expect(201)).body;
    expect(after.returns[0]).toMatchObject({ amount: 80_000, refundAmount: 10_000, refundMethod: 'CASH' });
    expect(after).toMatchObject({ remaining: 0, refunded: 10_000 });
    expect(await summary(c)).toMatchObject({ expensesPaid: 20_000 });
    // the bill cannot be lowered below what is left of it after the return
    await http().patch(`/expenses/${e}`).set(OWNER(c)).send({ amount: 79_000 }).expect(400);
  });

  it('the supplier pays back by cheque: it is money only once cashed; a bounced one becomes credit with the supplier', async () => {
    const c = await makeClinic('rt4');
    const e = await paidBill(c, 50_000);
    // the cheque must be for exactly what comes back
    await giveBack(c, e, { amount: 50_000, refund: { method: 'CHEQUE', cheque: { amount: 40_000, dueDate: inDays(3) } } }).expect(400);
    const r = (await giveBack(c, e, { amount: 50_000, refund: { method: 'CHEQUE', cheque: { amount: 50_000, dueDate: inDays(3), chequeNumber: '901' } } }).expect(201)).body;
    expect(r.refundChequeId).toBeTruthy();
    expect(await cheque(c, r.refundChequeId)).toMatchObject({ direction: 'INCOMING', status: 'PENDING', isRefund: true, drawerName: 'شركة المستلزمات' });
    // opened, it says where it came from: the bill, and the goods we gave back
    expect((await cheque(c, r.refundChequeId)).origin).toMatchObject({ bill: { amount: 50_000 }, goodsReturn: { amount: 50_000, refundAmount: 50_000, reason: 'كراسي ما عجبتنا', status: 'ACTIVE' }, billPayment: null, payment: null, treatment: null });
    expect(await summary(c)).toMatchObject({ expensesPaid: 50_000, refunds: 0 });
    // the doctor never sees it, and it cannot be cancelled alone
    await http().get(`/cheques/${r.refundChequeId}`).set(bearer(c.users.DOC.token)).expect(404);
    await http().post(`/cheques/${r.refundChequeId}/cancel`).set(OWNER(c)).send({ reason: 'خطأ' }).expect(409);
    // the bank bounces it: the money is still owed to us, as credit with the supplier
    await http().post(`/cheques/${r.refundChequeId}/return`).set(OWNER(c)).send({}).expect(200);
    expect((await credit(c)).credit).toBe(50_000);
    expect((await getBill(c, e)).returns[0]).toMatchObject({ refundMethod: 'CREDIT' });

    // a second one that gets cashed
    const e2 = await paidBill(c, 20_000);
    const r2 = (await giveBack(c, e2, { amount: 20_000, refund: { method: 'CHEQUE', cheque: { amount: 20_000, dueDate: today() } } }).expect(201)).body;
    await http().post(`/cheques/${r2.refundChequeId}/cash`).set(OWNER(c)).send({}).expect(200);
    expect(await summary(c)).toMatchObject({ refunds: 20_000, expensesPaid: 50_000 });
    // once the money moved through the bank the return cannot be voided
    await http().post(`/expense-returns/${r2.returns[0].id}/void`).set(OWNER(c)).send({ reason: 'خطأ' }).expect(409);
  });

  it('a pending supplier cheque is cancelled when its return (or the whole bill) is voided', async () => {
    const c = await makeClinic('rt5');
    const e = await paidBill(c, 30_000);
    const r = (await giveBack(c, e, { amount: 30_000, refund: { method: 'CHEQUE', cheque: { amount: 30_000, dueDate: inDays(9) } } }).expect(201)).body;
    const voided = (await http().post(`/expenses/${e}/void`).set(OWNER(c)).send({ reason: 'فاتورة خطأ' }).expect(200)).body;
    expect(voided.returns[0]).toMatchObject({ status: 'VOIDED' });
    expect(await cheque(c, r.refundChequeId)).toMatchObject({ status: 'CANCELLED' });
  });

  it('credit with the supplier pays a later bill of theirs, without counting as money paid', async () => {
    const c = await makeClinic('rt6');
    const old = await paidBill(c, 50_000);
    const r = (await giveBack(c, old, { amount: 50_000, refund: { method: 'CREDIT' } }).expect(201)).body;
    expect((await credit(c)).credit).toBe(50_000);
    expect(await summary(c)).toMatchObject({ expensesPaid: 50_000, refunds: 0 }); // credit is not cash back

    const next = await bill(c, 80_000);
    await http().post(`/expenses/${next}/use-credit`).set(OWNER(c)).send({ amount: 60_000, usedAt: now() }).expect(400); // more than the credit
    const used = (await http().post(`/expenses/${next}/use-credit`).set(OWNER(c)).send({ amount: 50_000, usedAt: now() }).expect(201)).body;
    expect(used).toMatchObject({ creditUsed: 50_000, remaining: 30_000 });
    expect((await credit(c)).credit).toBe(0);
    expect(await summary(c)).toMatchObject({ expensesPaid: 50_000 }); // still only the first cash payment
    // the return cannot be voided while its credit is in use; free it first
    await http().post(`/expense-returns/${r.returns[0].id}/void`).set(OWNER(c)).send({ reason: 'خطأ' }).expect(409);
    await http().post(`/supplier-credit-uses/${used.creditUses[0].id}/void`).set(OWNER(c)).send({ reason: 'خطأ' }).expect(200);
    await http().post(`/expense-returns/${r.returns[0].id}/void`).set(OWNER(c)).send({ reason: 'خطأ' }).expect(200);
    expect((await credit(c)).credit).toBe(0);

    // a bill with no supplier cannot take credit or a cheque back
    const loose = await paidBill(c, 10_000, 10_000, { supplierId: undefined });
    await giveBack(c, loose, { amount: 10_000, refund: { method: 'CREDIT' } }).expect(400);
  });

  it('dates: not in the future, not before the bill', async () => {
    const c = await makeClinic('rt7');
    const e = (await http().post('/expenses').set(OWNER(c)).send({ categoryId: c.category, amount: 10_000, incurredAt: new Date(Date.now() - 3 * 86_400_000).toISOString(), paidAmount: 0 }).expect(201)).body.id;
    await giveBack(c, e, { amount: 1_000, returnedAt: new Date(Date.now() + 86_400_000).toISOString() }).expect(400);
    await giveBack(c, e, { amount: 1_000, returnedAt: new Date(Date.now() - 6 * 86_400_000).toISOString() }).expect(400);
  });

  it('only the owner, and clinic A can never touch clinic B', async () => {
    const a = await makeClinic('rta');
    const b = await makeClinic('rtb');
    const e = await paidBill(a, 40_000);
    for (const who of ['DOC', 'KEYHOLDER', 'SECRETARY'] as const) await giveBack(a, e, { amount: 1_000, refund: { method: 'CASH' } }, who).expect(403);
    const r = (await giveBack(a, e, { amount: 40_000, refund: { method: 'CREDIT' } }).expect(201)).body;
    await giveBack(b, e, { amount: 1_000 }).expect(404);
    await http().post(`/expense-returns/${r.returns[0].id}/void`).set(OWNER(b)).send({ reason: 'محاولة' }).expect(404);
    await http().post(`/expenses/${e}/use-credit`).set(OWNER(b)).send({ amount: 1_000, usedAt: now() }).expect(404);
    // B's bill cannot use A's credit, even with A's supplier... B has its own supplier with no credit
    const be = await bill(b, 10_000);
    await http().post(`/expenses/${be}/use-credit`).set(OWNER(b)).send({ amount: 1_000, usedAt: now() }).expect(400);
    expect((await credit(b)).credit).toBe(0);
    expect((await credit(a)).credit).toBe(40_000);
  });
});
