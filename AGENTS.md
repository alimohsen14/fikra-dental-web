# Fikra Dental Web - Agent Instructions

Read this before changing anything. It is written for AI coding assistants and for developers.

Multi-tenant web system for dental clinics, sold as a subscription. Many clinics share one platform; each clinic
sees only its own data. Arabic (RTL) UI by default. Overview and setup: [README.md](README.md). Backend details:
[apps/api/README.md](apps/api/README.md). Frontend details: [apps/web/README.md](apps/web/README.md).

The full product spec is not in the repo yet (`docs/` only holds `deploy.md`). Until it is, this file is the source of truth for
decisions. If something is unclear, or this file and the owner's request disagree, ask the owner.

## Current state

- All product phases up to self-booking, expenses, salaries, X-rays, cheques and subscriptions are built and tested.
- **Production:** one server (Hetzner, Ubuntu) set up by hand with [docs/deploy.md](docs/deploy.md): Postgres in
  Docker (`docker-compose.prod.yml`, bound to 127.0.0.1), the API as a systemd service on 127.0.0.1:3000 behind Caddy
  (HTTPS), web as static files. Files in `deploy/`. No Dockerfiles for the apps and no CI; do not add them unless asked.
- **WhatsApp:** the Meta provider works with ONE number from the environment (`META_WA_*`). Per-clinic numbers are
  saved encrypted (`ClinicWhatsapp`) but not used for sending yet; this will be done when the Meta business setup is
  ready. Do not change it unless asked.
- **Files** (logos, X-rays, cheque photos) are on the local disk under `UPLOAD_DIR`. Planned for production:
  S3-compatible private storage (DigitalOcean Spaces).
- `packages/shared` is empty; types are defined separately in the API and the web app.

## Stack

- Monorepo (pnpm workspaces): `apps/api`, `apps/web`, `packages/shared` (reserved).
- API: NestJS 12 (ESM) + TypeScript, Prisma 7 (`prisma-client` generator, output `src/generated/prisma`,
  `@prisma/adapter-pg`), Zod, Vitest, Oxlint.
- DB: PostgreSQL 16 via Docker Compose (`docker compose up -d`, port 5432).
- Web: React 19 + Vite 8 + TypeScript, Tailwind CSS 4, React Router 8, Vitest, Oxlint.
- WhatsApp: WhatsApp Cloud API (Meta). Fixed templates only. NO AI chatbot.
- Imports inside the API use the `.js` extension (ESM), e.g. `import { X } from './x.service.js'`.

## Commands

```bash
pnpm install                                   # from repo root
pnpm --filter api exec prisma generate         # after install and after every schema change
pnpm --filter api start:dev                    # API  :3000
pnpm --filter web dev                          # Web  :5173

pnpm --filter api test && pnpm --filter api test:e2e && pnpm --filter api lint && pnpm --filter api build
pnpm --filter web test && pnpm --filter web lint && pnpm --filter web build

pnpm --filter api exec prisma migrate dev --name <what_changed>   # new migration
pnpm --filter api seed:demo                                       # demo data (empty DB)
```

Before saying a change is done, run the tests, lint and build of every app you touched. The e2e tests need the
database running and `apps/api/.env` filled (see `.env.example`).

## Where things go

- New API feature: a folder in `apps/api/src/<feature>/` with `module`, `controller`, `service`, `dto` (Zod), and
  register the module in `app.module.ts`. Add `test/<feature>.e2e-spec.ts`.
- Settings: read `process.env` ONLY in `apps/api/src/config/env.ts`, and add the setting to `.env.example`.
- New web screen: `apps/web/src/pages/<Name>Page.tsx`, route in `App.tsx`, menu item in `layouts/ClinicLayout.tsx`
  (or `AdminLayout.tsx`). API calls and logic in `apps/web/src/lib/<feature>.ts` with a `<feature>.test.ts`.

## Non-negotiable rules

1. **Tenant isolation.** Every tenant table has `clinicId`. `clinicId` comes from the authenticated token, never from
   request input. Clinic data is read and written only through `TenantPrismaService.db` (`tenant.db`), which adds the
   clinic filter automatically and runs as the restricted `fikra_app` role. PostgreSQL Row Level Security is the
   second layer. For a new tenant table: add it to `TENANT_MODELS` in `src/tenant/tenant-scope.ts`, and in its
   migration enable RLS, create the `tenant_isolation` policy and `GRANT ... TO fikra_app` (copy the pattern from
   `prisma/migrations/20261111120000_xrays/migration.sql`). Every feature needs a test proving clinic A cannot read
   or write clinic B's data. Steps that must succeed or fail together (lock a row, check, write, audit) use
   `tenant.transaction(async (tx) => ...)`: one database transaction with both layers; never `this.prisma.$transaction`
   for clinic data. The raw `PrismaService` (owner role, bypasses RLS) is only for login/tokens and staff accounts
   (usernames are unique across clinics), the `Clinic` row itself (settings, logo, time zone), the platform admin
   panel, the WhatsApp webhook and background sender (they work across clinics) and the public booking link.
2. **Roles.** PLATFORM_ADMIN, OWNER, DOCTOR, SECRETARY, plus a separate `canManagePayments` permission.
   PLATFORM_ADMIN never sees patient data. There is one PLATFORM_ADMIN account per partner (added from `/admin/team`,
   two-factor set up at their first login); platform actions record who did them (`createdByUserId` etc. and `AuditLog`). Check permissions on the server, never only in the UI: every route needs
   `@Roles(...)` (default deny), money routes add `@RequiresPayments()`. Patient records are shared by the whole
   clinic (name and phone are required, because WhatsApp depends on them). Secretaries see patients and appointments
   but no money.
3. **Money.** Integers in the smallest currency unit (agorot). Never float. Default currency ILS, set per clinic.
   Balances and debts are computed from payments, never stored.
4. **Payments are never deleted.** A wrong payment is voided with a written reason and stays visible. A payment
   cannot exceed the remaining balance. Log financial edits in `AuditLog`.
5. **No hard delete** of patients, doctors or staff that have appointments, treatments or payments. Archive or
   deactivate them.
6. **Time.** Store UTC, display Asia/Hebron (use `scheduling/clinic-time.ts` in the API). The UI shows 12-hour
   AM/PM times and month names. Reminders depend on exact times.
7. **Phones.** Normalize to international format (`common/phone.ts`). Default +970, also +972 and other country
   codes. Duplicate numbers warn but do not block (families share phones). National ID is optional; if present it is
   unique per clinic.
8. **Secrets.** Never commit `.env` or real keys. Only `.env.example` with dummy values. WhatsApp tokens are stored
   encrypted on the server and never reach the frontend.

## Domain rules

- Appointment statuses: PENDING, CONFIRMED, COMPLETED, CANCELLED. NEVER auto-cancel or auto-delete an appointment.
  "Overdue" (unconfirmed and in the past) is a derived flag, not a status. Moving a confirmed appointment makes it
  pending again and re-sends the confirmation. A completed appointment frees its slot.
- Prevent double booking per doctor at the database level.
- Messages: if the appointment is more than 24h away (`AUTO_CONFIRM_WINDOW_HOURS`), it waits as pending and the
  confirm message (yes/no) goes out exactly 24h before. If 24h or less, it is confirmed automatically and no message is
  sent. Log every message. Ignore a late "yes" for a cancelled appointment. Reschedule recomputes pending messages.
- Treatment = one treatment type + one or more teeth + notes + ONE total cost + ONE session count. No per-tooth
  price. Several types in one visit = several treatments. Teeth use FDI numbers: 11-48 permanent, 51-85 for the 20 baby teeth.
- A treatment closes only when it is fully paid AND at least one session is completed; sessions not done are dropped
  (the doctor may finish early).
- Payment methods: cash or cheque only. Cheques can be cashed, returned or cancelled (cancel needs a reason).
- Dates of payments and expenses cannot be in the future.
- Returns to a supplier (goods given back): a separate row on the bill, original payments untouched. The value first
  comes off what is still owed; the part already paid comes back as cash (counts on the return day), a supplier's
  cheque (counts when cashed; if it bounces it becomes credit) or credit with the supplier, used on their later bills
  (no money moves, so it is not an expense). A return is voided with a reason, never deleted.
- Self-booking via WhatsApp: personal one-time link tied to the sender's number; new-patient data lives in a
  temporary booking request and becomes a patient only when the appointment is confirmed.
- Subscriptions: an expired clinic keeps working for 3 grace days with a warning, then login is blocked. A suspended
  clinic is blocked at once. Owners must accept the current terms version before using the system.
- X-rays: max 5 MB per image (shrunk on upload), per-clinic storage limit (2 GB default, set by the platform admin).

## Working agreement

- Work in small steps. Finish and verify one thing before the next. Keep commits small and meaningful.
- Explain what you are building and where each file goes. The owner must be able to follow the code.
- Do not invent features or change decisions. If something is unclear, ask.
- Say why before adding a dependency. Do not add services or tools not in the stack above.
- Do not touch secrets, production settings or deployment unless asked.
- User-facing text is Arabic. Code, identifiers and comments are English.
