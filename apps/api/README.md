# Fikra Dental API (`apps/api`)

NestJS 12 (ESM) backend. Setup and run steps are in the [root README](../../README.md); the rules are in
[AGENTS.md](../../AGENTS.md).

## Scripts

| Command (`pnpm --filter api <script>`) | What it does |
|---|---|
| `start:dev` | Run with watch mode on `PORT` (default 3000) |
| `build` / `start:prod` | Compile to `dist/` / run the compiled build |
| `test` | Unit tests (`src/**/*.spec.ts`), no database |
| `test:e2e` | End-to-end tests (`test/*.e2e-spec.ts`) against the real database in `.env` |
| `lint` | Oxlint, type-aware |
| `admin:create <username> ["Full Name"]` | Create the first platform admin (2FA QR code, recovery codes shown once). Partners are added from the panel (`/admin/team`) |
| `seed:demo` | Demo data for manual testing (development only, empty database) |
| `exec prisma generate` | Build the Prisma client into `src/generated/prisma` (git-ignored, run after install and after schema changes) |
| `exec prisma migrate dev --name <name>` | Create a migration after changing `prisma/schema.prisma` |
| `exec prisma migrate deploy` | Apply migrations |

The API reads `apps/api/.env` (see the root `.env.example` for every setting).

## Folder map

```
apps/api/
├── prisma/
│   ├── schema.prisma          all tables (Clinic, User, Doctor, Patient, Appointment, Treatment, Payment, Cheque, ...)
│   ├── migrations/            SQL migrations, including Row Level Security policies for every clinic table
│   ├── seed.ts                small old dev seed (password Dev12345!)
│   └── check-constraints.ts   manual script that checks database constraints reject bad data
├── scripts/
│   ├── create-platform-admin.ts
│   └── seed-demo.ts
├── src/
│   ├── main.ts                bootstrap: helmet, cookies, CORS, rawBody (WhatsApp signature)
│   ├── app.module.ts          imports every feature module
│   ├── config/env.ts          the ONLY place that reads settings from process.env
│   ├── database/              PrismaService: owner connection (DATABASE_URL), bypasses RLS
│   ├── tenant/                TenantPrismaService + clinic context (see "Tenant isolation")
│   ├── auth/                  login, 2FA, tokens, guards, roles, clinic access (subscription), terms check
│   ├── admin/                 platform admin: clinics, subscriptions, payments, cheques, cash, audit, WhatsApp settings, storage, partners (team)
│   ├── clinic/                clinic settings, logo
│   ├── staff/                 team: add, edit, deactivate, reset password
│   ├── patients/              patients, archive
│   ├── scheduling/            doctors, working periods, appointments, clinic time zone helpers
│   ├── messaging/             WhatsApp provider (dummy / meta), message log, the once-a-minute scheduler
│   ├── booking/               public self-booking link (/public/book/:token), WhatsApp webhook, free slots
│   ├── treatments/            treatment types, treatments, teeth, sessions, payments, balances, statement
│   ├── cheques/               incoming / outgoing cheques, photos
│   ├── expenses/              categories, suppliers, expenses, expense payments, returns and supplier credit
│   ├── salaries/              salary entries and payments
│   ├── income/                "my income" for doctors
│   ├── xrays/                 X-ray upload, files, storage usage
│   ├── legal/                 terms text and version
│   ├── health/                GET /health (database check)
│   └── common/                phone normalizing, digits
└── test/                      e2e tests, one file per feature
```

Each feature folder follows the same shape: `*.module.ts`, `*.controller.ts` (routes), `*.service.ts` (logic),
`*.dto.ts` (Zod schemas), and `*.spec.ts` for pure functions.

## How a request is handled

1. **ThrottlerGuard** limits requests per IP (120/min by default; login has its own stricter limit).
2. **JwtAuthGuard** reads the `Authorization: Bearer` access token (15 min). It also blocks suspended clinics and
   expired subscriptions (3 grace days, see `auth/clinic-access.ts`), a temporary password that must be changed, and
   an owner who has not accepted the terms. `@Public()` skips it.
3. **RolesGuard** is default deny: every route needs `@Roles(...)` (or `@AnyRole()` / `@Public()`).
   Money routes add `@RequiresPayments()` (OWNER or `canManagePayments`).
4. **TenantInterceptor** stores the user's `clinicId` for the whole request (AsyncLocalStorage).
5. The controller validates input with Zod (`parseBody(schema, body)`) and calls the service.
6. The service uses `tenant.db` for clinic data.

The refresh token (30 days) lives in an httpOnly cookie `fikra_rt` and is rotated on `/auth/refresh`.
After 5 wrong passwords an account is locked for 15 minutes.

## Tenant isolation (two layers)

- **Layer 1, Prisma extension** (`tenant/tenant-prisma.service.ts`, `tenant/tenant-scope.ts`): every query through
  `tenant.db` gets `clinicId` added automatically (filters, creates, updates). Models must be listed in
  `TENANT_MODELS`; a unit test compares that list with `schema.prisma`.
- **Layer 2, PostgreSQL Row Level Security**: `tenant.db` connects as the restricted `fikra_app` role
  (`TENANT_DATABASE_URL`) and sets `app.clinic_id` inside each transaction. With no clinic set it sees nothing.

**Several steps together** (money above all: lock the treatment or bill, check what is owed, write the payment and
its audit line): `tenant.transaction(async (tx) => { ... })`. It opens ONE database transaction as `fikra_app` with
`app.clinic_id` set, and every query on `tx` (or on `tenant.db` inside the callback) still gets the clinic filter.
A transaction opened inside another one joins it. Tested in `test/tenant-transaction.e2e-spec.ts`.

`PrismaService` (owner role) is only for things that are not clinic data or must cross clinics: login, tokens and
staff accounts (usernames are unique across clinics), the `Clinic` row itself (settings, logo, time zone), the
platform admin panel, the WhatsApp webhook and background sender, and the public booking link.

**Adding a new clinic table:** add `clinicId` + relation in `schema.prisma`, add the model to `TENANT_MODELS`, and in
its migration enable RLS, create the `tenant_isolation` policy and `GRANT` to `fikra_app` (copy the end of
`prisma/migrations/20261111120000_xrays/migration.sql`). Then add an e2e test that clinic A cannot read or write
clinic B's rows.

## Domain notes

- **Time:** stored in UTC, shown in `Asia/Hebron`. Use the helpers in `scheduling/clinic-time.ts`
  (`localDate`, `instantAt`, `addDaysTo`, ...). Working periods are minutes from midnight; weekday 0 = Sunday.
- **Money:** integers in agorot (1 ILS = 100). Balances are computed from payments, never stored.
- **Confirmations:** `messaging/messages.scheduler.ts` runs every minute and sends confirmations that entered their
  window (`AUTO_CONFIRM_WINDOW_HOURS`, default 24). Appointments booked inside the window are confirmed at once.
- **WhatsApp providers:** `dummy` (default) records messages without sending and turns on "test mode" in the web app
  (simulate a patient reply / incoming message). `meta` uses the WhatsApp Cloud API with the `META_WA_*` settings.
- **Files:** logos, X-rays and cheque photos are written under `UPLOAD_DIR` (`logos/`, `xrays/`, `cheques/`) and
  served only through authenticated routes.
- **Audit:** financial and admin changes write an `AuditLog` row (before / after).

## Tests

- Unit tests sit next to the code (`*.spec.ts`) and cover pure logic.
- e2e tests (`test/`) boot the whole app with supertest against the database in `.env`. The e2e config sets
  `AUTO_CONFIRM_WINDOW_HOURS=0`, `MESSAGE_SCHEDULER=off`, `TERMS_ENFORCED=false`; tests that need those rules turn
  them on themselves. Tests create their own clinics with random names, so they can run on a database with data.
- `test/rls.e2e-spec.ts` checks the database wall directly with SQL as `fikra_app`.
