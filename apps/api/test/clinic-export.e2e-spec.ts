import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import yauzl from 'yauzl';
import { AppModule } from '../src/app.module.js';
import { PasswordService } from '../src/auth/password.service.js';
import { TokenService } from '../src/auth/token.service.js';
import { PrismaService } from '../src/database/prisma.service.js';
import type { Role } from '../src/generated/prisma/client.js';
import { XrayStorage } from '../src/xrays/xrays.storage.js';

/** Every file of a zip: path -> bytes. */
function unzip(data: Buffer): Promise<Map<string, Buffer>> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(data, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(err);
      const files = new Map<string, Buffer>();
      zip.on('entry', (entry: yauzl.Entry) => {
        zip.openReadStream(entry, (e, stream) => {
          if (e) return reject(e);
          const chunks: Buffer[] = [];
          stream.on('data', (c: Buffer) => chunks.push(c));
          stream.on('end', () => {
            files.set(entry.fileName, Buffer.concat(chunks));
            zip.readEntry();
          });
        });
      });
      zip.on('end', () => resolve(files));
      zip.on('error', reject);
      zip.readEntry();
    });
  });
}

/** All the text of an .xlsx (every sheet, plus the tab names). */
async function xlsxText(data: Buffer): Promise<string> {
  const parts = await unzip(data);
  return [...parts].filter(([p]) => p.startsWith('xl/')).map(([, b]) => b.toString('utf8')).join('\n');
}

// Real database. Creates its own clinics/users with random names and deletes them at the end.
describe('Clinic data export for the owner (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const tag = randomUUID().slice(0, 8);
  const clinicIds: string[] = [];
  let adminId: string;
  const http = () => request(app.getHttpServer());
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const binary = (res: request.Response, cb: (err: Error | null, body: Buffer) => void) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  };

  async function makeClinic(name: string) {
    const clinic = await prisma.clinic.create({ data: { name: `${name}-${tag}` } });
    clinicIds.push(clinic.id);
    const hash = await app.get(PasswordService).hash('Test-Pass-12345');
    const users = {} as Record<'OWNER' | 'DOCTOR' | 'SECRETARY' | 'KEYHOLDER', { id: string; token: string }>;
    const defs: [keyof typeof users, Role, boolean][] = [['OWNER', 'OWNER', true], ['DOCTOR', 'DOCTOR', false], ['SECRETARY', 'SECRETARY', false], ['KEYHOLDER', 'SECRETARY', true]];
    for (const [key, role, canManagePayments] of defs) {
      const username = `${name}_${key}_${tag}`.toLowerCase();
      const u = await prisma.user.create({ data: { username, passwordHash: hash, fullName: username, role, clinicId: clinic.id, canManagePayments } });
      users[key] = { id: u.id, token: await app.get(TokenService).signAccess({ sub: u.id, role, clinicId: clinic.id, mcp: false }) };
    }
    await prisma.doctor.create({ data: { clinicId: clinic.id, userId: users.OWNER.id, fullName: `Doctor ${name}` } });
    const patient = await prisma.patient.create({ data: { clinicId: clinic.id, fullName: `مريض ${name} ${tag}`, phone: '+970599000111' } });
    const type = await prisma.treatmentType.create({ data: { clinicId: clinic.id, name: 'حشوة' } });

    // A treatment of 250 ILS with 100 paid, and one X-ray on it.
    const o = users.OWNER.token;
    const t = (
      await http()
        .post('/treatments')
        .set(bearer(o))
        .send({ patientId: patient.id, teeth: [{ toothCode: 16, treatmentTypeId: type.id }], totalCost: 25_000, plannedSessions: 1 })
        .expect(201)
    ).body as { id: string };
    await http().post(`/treatments/${t.id}/payments`).set(bearer(o)).send({ amount: 10_000, method: 'CASH', paidAt: new Date().toISOString() }).expect(201);
    const img = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`xray of ${name} ${tag}`)]);
    await http().post(`/treatments/${t.id}/xrays`).set(bearer(o)).set('Content-Type', 'image/png').send(img).expect(201);
    return { id: clinic.id, users, patient, img };
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);
    const admin = await prisma.user.create({
      data: { username: `padmin_${tag}`, passwordHash: await app.get(PasswordService).hash('Test-Pass-12345'), fullName: 'Admin', role: 'PLATFORM_ADMIN' },
    });
    adminId = admin.id;
  }, 60_000);

  afterAll(async () => {
    const w = { clinicId: { in: clinicIds } };
    for (const s of await prisma.xRay.findMany({ where: w, select: { file: true } })) await app.get(XrayStorage).remove(s.file);
    await prisma.xRay.deleteMany({ where: w });
    await prisma.payment.deleteMany({ where: w });
    await prisma.session.deleteMany({ where: w });
    await prisma.treatmentTooth.deleteMany({ where: w });
    await prisma.treatment.deleteMany({ where: w });
    await prisma.treatmentType.deleteMany({ where: w });
    await prisma.auditLog.deleteMany({ where: { OR: [w, { actorUserId: adminId }] } });
    await prisma.patient.deleteMany({ where: w });
    await prisma.doctor.deleteMany({ where: w });
    await prisma.user.deleteMany({ where: { OR: [w, { id: adminId }] } });
    await prisma.clinic.deleteMany({ where: { id: { in: clinicIds } } });
    await app.close();
  });

  it("the owner downloads a zip with an Excel file and the X-rays of their own clinic only, never another clinic's", async () => {
    const a = await makeClinic('expa');
    const b = await makeClinic('expb');

    const res = await http().get('/clinic/export').set(bearer(a.users.OWNER.token)).buffer(true).parse(binary).expect(200);
    expect(res.headers['content-type']).toContain('application/zip');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="fikra-\d{4}-\d{2}-\d{2}\.zip"$/);

    const files = await unzip(res.body as Buffer);
    const names = [...files.keys()];
    const xlsxName = names.find((n) => n.endsWith('.xlsx'))!;
    expect(xlsxName).toMatch(/^بيانات العيادة \d{4}-\d{2}-\d{2}\.xlsx$/);

    // the spreadsheet: clinic A's patient and money (agorot shown as shekels), nothing of clinic B
    const text = await xlsxText(files.get(xlsxName)!);
    expect(text).toContain(a.patient.fullName);
    expect(text).toContain('+970599000111');
    expect(text).toContain('<v>250</v>'); // total cost
    expect(text).toContain('<v>100</v>'); // paid
    expect(text).toContain('<v>150</v>'); // still owed
    expect(text).not.toContain(b.patient.fullName);
    expect(text).not.toContain(`Doctor expb`);
    expect(text).not.toContain('passwordHash');
    for (const tab of ['المرضى', 'المواعيد', 'العلاجات', 'دفعات المرضى', 'الشيكات', 'المصاريف', 'الرواتب', 'الأشعة']) expect(text).toContain(`name="${tab}"`);

    // the pictures: A's X-ray, in a folder named after the patient, byte for byte; B's is not there
    const xrays = names.filter((n) => n.startsWith('xrays/'));
    expect(xrays).toHaveLength(1);
    expect(xrays[0]).toContain(a.patient.fullName);
    expect(Buffer.compare(files.get(xrays[0])!, a.img)).toBe(0);
    for (const f of files.values()) expect(f.includes(Buffer.from(`xray of expb`))).toBe(false);

    expect(await prisma.auditLog.count({ where: { clinicId: a.id, action: 'CLINIC_DATA_EXPORTED', actorUserId: a.users.OWNER.id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { clinicId: b.id, action: 'CLINIC_DATA_EXPORTED' } })).toBe(0);
  });

  it('only the owner may download it: not doctors, secretaries (even with the payments permission) or the platform admin', async () => {
    const c = await makeClinic('exproles');
    for (const who of ['DOCTOR', 'SECRETARY', 'KEYHOLDER'] as const) {
      await http().get('/clinic/export').set(bearer(c.users[who].token)).expect(403);
    }
    const adminToken = await app.get(TokenService).signAccess({ sub: adminId, role: 'PLATFORM_ADMIN', clinicId: null, mcp: false });
    await http().get('/clinic/export').set(bearer(adminToken)).expect(403);
    await http().get('/clinic/export').expect(401);
    expect(await prisma.auditLog.count({ where: { clinicId: c.id, action: 'CLINIC_DATA_EXPORTED' } })).toBe(0);
  });
});
