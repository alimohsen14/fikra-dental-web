import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { tenantStorage } from '../src/tenant/tenant-context.js';
import { rawOpenTransactionForTests, TenantPrismaService } from '../src/tenant/tenant-prisma.service.js';

// tenant.transaction(): several writes in one database transaction, with BOTH walls: the clinic filter (layer 1)
// and Row Level Security as the restricted fikra_app role (layer 2).
describe('TenantPrismaService.transaction', () => {
  const owner = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const tenant = new TenantPrismaService();
  const tag = randomUUID().slice(0, 8);
  let noor = '';
  let amal = '';
  let noorPatient = '';
  let amalPatient = '';
  const asClinic = <T>(clinicId: string | null, fn: () => Promise<T>) => tenantStorage.run({ clinicId }, fn);

  beforeAll(async () => {
    await tenant.onModuleInit();
    noor = (await owner.query(`INSERT INTO "Clinic"(id, name) VALUES (gen_random_uuid(), $1) RETURNING id`, [`tx-noor-${tag}`])).rows[0].id;
    amal = (await owner.query(`INSERT INTO "Clinic"(id, name) VALUES (gen_random_uuid(), $1) RETURNING id`, [`tx-amal-${tag}`])).rows[0].id;
    noorPatient = (await owner.query(`INSERT INTO "Patient"(id, "clinicId", "fullName", phone, "updatedAt") VALUES (gen_random_uuid(), $1, 'n', '+970599000011', now()) RETURNING id`, [noor])).rows[0].id;
    amalPatient = (await owner.query(`INSERT INTO "Patient"(id, "clinicId", "fullName", phone, "updatedAt") VALUES (gen_random_uuid(), $1, 'a', '+970599000012', now()) RETURNING id`, [amal])).rows[0].id;
  }, 30_000);

  afterAll(async () => {
    await owner.query(`DELETE FROM "Patient" WHERE "clinicId" = ANY($1)`, [[noor, amal]]);
    await owner.query(`DELETE FROM "Clinic" WHERE id = ANY($1)`, [[noor, amal]]);
    await owner.end();
    await tenant.onModuleDestroy();
  });

  it('refuses to start without a clinic', async () => {
    await expect(asClinic(null, () => tenant.transaction(async (tx) => tx.patient.count()))).rejects.toThrow(/Forbidden/);
  });

  it('sees only its own clinic (layer 1)', async () => {
    const ids = await asClinic(noor, () => tenant.transaction(async (tx) => (await tx.patient.findMany({ select: { id: true } })).map((p) => p.id)));
    expect(ids).toEqual([noorPatient]);
    const other = await asClinic(noor, () => tenant.transaction(async (tx) => tx.patient.updateMany({ where: { id: amalPatient }, data: { fullName: 'hijacked' } })));
    expect(other.count).toBe(0);
  });

  it('runs as fikra_app with the clinic set, so Row Level Security guards even an unfiltered query (layer 2)', async () => {
    const r = await asClinic(noor, () =>
      tenant.transaction(async () => {
        const raw = rawOpenTransactionForTests()!;
        const who = await raw.$queryRaw<{ u: string; c: string }[]>`SELECT current_user AS u, current_setting('app.clinic_id', true) AS c`;
        const seen = await raw.patient.findMany({ select: { id: true } }); // no clinic filter at all
        const hijack = await raw.patient.updateMany({ where: { id: amalPatient }, data: { fullName: 'hijacked' } });
        return { who: who[0], seen: seen.map((p) => p.id), hijacked: hijack.count };
      }),
    );
    expect(r.who).toEqual({ u: 'fikra_app', c: noor });
    expect(r.seen).toEqual([noorPatient]);
    expect(r.hijacked).toBe(0);
    const row = await owner.query(`SELECT "fullName" FROM "Patient" WHERE id = $1`, [amalPatient]);
    expect(row.rows[0].fullName).toBe('a');
  });

  it('is all or nothing: an error undoes every write made inside', async () => {
    await expect(
      asClinic(noor, () =>
        tenant.transaction(async (tx) => {
          await tx.patient.update({ where: { id: noorPatient }, data: { fullName: 'changed' } });
          throw new Error('boom');
        }),
      ),
    ).rejects.toThrow('boom');
    const row = await owner.query(`SELECT "fullName" FROM "Patient" WHERE id = $1`, [noorPatient]);
    expect(row.rows[0].fullName).toBe('n');
  });

  it('a transaction opened inside another one joins it (one commit, one rollback)', async () => {
    await expect(
      asClinic(noor, () =>
        tenant.transaction(async (tx) => {
          await tenant.transaction(async (inner) => inner.patient.update({ where: { id: noorPatient }, data: { fullName: 'inner' } }));
          expect((await tx.patient.findUniqueOrThrow({ where: { id: noorPatient } })).fullName).toBe('inner');
          throw new Error('undo both');
        }),
      ),
    ).rejects.toThrow('undo both');
    const row = await owner.query(`SELECT "fullName" FROM "Patient" WHERE id = $1`, [noorPatient]);
    expect(row.rows[0].fullName).toBe('n');
  });

  it('tenant.db used inside the callback (not only tx) runs in the same transaction', async () => {
    await expect(
      asClinic(noor, () =>
        tenant.transaction(async () => {
          await tenant.db.patient.update({ where: { id: noorPatient }, data: { fullName: 'via db' } });
          throw new Error('undo');
        }),
      ),
    ).rejects.toThrow('undo');
    const row = await owner.query(`SELECT "fullName" FROM "Patient" WHERE id = $1`, [noorPatient]);
    expect(row.rows[0].fullName).toBe('n');
  });
});
