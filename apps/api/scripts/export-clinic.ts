// Makes the same zip as the owner's "تنزيل نسخة من بياناتي" button (an Excel file + X-rays and cheque photos), for ONE
// clinic, on the server. For when the owner cannot download it themselves, e.g. they need their data as it was in a
// nightly backup. Only that clinic's rows end up in the file (same tenant.db + Row Level Security as the button).
//
//   pnpm --filter api export:clinic "<clinic name or id>"                      # from the live database
//   pnpm --filter api export:clinic "<clinic name or id>" --db restore_test    # from a backup restored into restore_test
//   ... --uploads /opt/fikra-data/backups/uploads_<date>   # pictures of that night instead of the live folder (read only)
//   ... --out /opt/fikra-data/exports     # where to write the zip (default: the current folder)
//
// The file holds patient data: send it to the owner only, then delete it. See docs/deploy.md (backups).
import 'dotenv/config';
import { createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

function usage(problem?: string): never {
  if (problem) console.error(`\n${problem}`);
  console.error('\nUsage: pnpm --filter api export:clinic "<clinic name or id>" [--db <database>] [--uploads <folder>] [--out <folder>]\n');
  process.exit(1);
}

const args = process.argv.slice(2);
const options: Record<string, string> = {};
const positional: string[] = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i]!;
  if (a.startsWith('--')) {
    const value = args[++i];
    if (!['--db', '--uploads', '--out'].includes(a) || !value) usage(`Unknown or empty option: ${a}`);
    options[a.slice(2)] = value;
  } else positional.push(a);
}
const wanted = positional.join(' ').trim();
if (!wanted) usage('Which clinic? Give its name (or part of it) or its id.');
if (options.db && !/^[a-zA-Z0-9_]+$/.test(options.db)) usage('--db: a database name (letters, digits, _).');

/** The same connection string, pointing at another database on the same server. */
function withDatabase(url: string | undefined, db: string): string {
  if (!url) usage('DATABASE_URL / TENANT_DATABASE_URL are not set. Run this from the repo with apps/api/.env in place.');
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
}

// Point the settings at the backup BEFORE the services are created: they read them once, in src/config/env.ts.
if (options.db) {
  process.env.DATABASE_URL = withDatabase(process.env.DATABASE_URL, options.db);
  process.env.TENANT_DATABASE_URL = withDatabase(process.env.TENANT_DATABASE_URL, options.db);
}
if (options.uploads) process.env.UPLOAD_DIR = resolve(options.uploads);

async function main() {
  const { PrismaService } = await import('../src/database/prisma.service.js');
  const { TenantPrismaService } = await import('../src/tenant/tenant-prisma.service.js');
  const { tenantStorage } = await import('../src/tenant/tenant-context.js');
  const { XrayStorage } = await import('../src/xrays/xrays.storage.js');
  const { ChequeStorage } = await import('../src/cheques/cheques.storage.js');
  const { LogoStorage } = await import('../src/clinic/logo.storage.js');
  const { ClinicExportService } = await import('../src/clinic/clinic-export.service.js');

  const prisma = new PrismaService();
  const tenant = new TenantPrismaService();
  try {
    const isId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(wanted);
    const clinics = await prisma.clinic.findMany({
      where: isId ? { id: wanted } : { name: { contains: wanted, mode: 'insensitive' } },
      select: { id: true, name: true },
    });
    if (clinics.length === 0) usage(`No clinic matches "${wanted}"${options.db ? ` in database ${options.db}` : ''}.`);
    if (clinics.length > 1) {
      console.error(`\n"${wanted}" matches ${clinics.length} clinics. Run again with the id:`);
      for (const c of clinics) console.error(`  ${c.id}  ${c.name}`);
      process.exit(1);
    }
    const clinic = clinics[0]!;

    const service = new ClinicExportService(prisma, tenant, new XrayStorage(), new ChequeStorage(), new LogoStorage());
    const { fileName, zip } = await tenantStorage.run({ clinicId: clinic.id }, () => service.build(clinic.id, null));

    const outDir = resolve(options.out ?? '.');
    await mkdir(outDir, { recursive: true });
    const out = join(outDir, fileName.replace(/\.zip$/, `-${clinic.id.slice(0, 8)}.zip`));
    await new Promise<void>((done, fail) => {
      const file = createWriteStream(out, { mode: 0o600 }); // patient data: readable by this user only
      zip.outputStream.on('error', fail);
      file.on('error', fail).on('finish', done);
      zip.outputStream.pipe(file);
    });

    console.log(`\nClinic:  ${clinic.name}`);
    console.log(`From:    ${options.db ? `database ${options.db}` : 'the live database'}${options.uploads ? `, pictures from ${process.env.UPLOAD_DIR}` : ''}`);
    console.log(`Written: ${out}`);
    console.log('\nIt holds patient data: send it to the clinic owner only, then delete it from the server.\n');
  } finally {
    await prisma.$disconnect();
    await tenant.onModuleDestroy();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
