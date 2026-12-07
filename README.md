# Fikra Dental

A multi-tenant web system for dental clinics, sold as a subscription (SaaS). Many clinics share one platform and
each clinic sees only its own data. The UI is Arabic and right-to-left (RTL).

> Working with an AI assistant? Point it at [AGENTS.md](AGENTS.md) first. It holds the rules the code must follow.

**Status:** ready for a first production server. Step-by-step server setup (Arabic): [docs/deploy.md](docs/deploy.md).
CI and the real WhatsApp (Meta) connection come later.

---

## What it does

| Area | What the clinic gets |
|---|---|
| Patients | Shared clinic patient file, phone in international format, optional national ID, archive instead of delete |
| Appointments | Day/week as an hourly timetable (30-minute rows) or as a list, per doctor, working hours, statuses (pending, confirmed, completed, cancelled), no double booking |
| WhatsApp | Confirmation message (yes/no) exactly 24h before; closer appointments confirm automatically; full message log |
| Self-booking | Patient writes to the clinic on WhatsApp, gets a personal one-time link, picks a day and time |
| Treatments | One treatment type + teeth on a tooth chart (baby teeth 1-20) + one total price + sessions |
| Money | Payments (cash or cheque), void with a reason (never delete), balances computed from payments, account statement |
| Cheques | Incoming and outgoing, photo, cash / return / cancel with reason, hand-over to suppliers |
| Back office | Expenses and suppliers, salaries, analysis page, "my income" for doctors |
| X-rays | Upload per treatment, images shrunk on upload, 5 MB per image, storage limit per clinic (2 GB default) |
| Platform admin | Create / suspend clinics, subscriptions and their payments, storage limits, WhatsApp settings, audit log |

### Roles

| Role | Sees |
|---|---|
| `PLATFORM_ADMIN` | The platform panel (`/admin`). One account per partner; every action shows who did it. Never patient data. Login needs 2FA (authenticator app). |
| `OWNER` | Everything in their clinic, including team, salaries, expenses, analysis, hours and settings. Usually also a doctor. |
| `DOCTOR` | Patients, appointments, treatments, treatment types, their own income. |
| `SECRETARY` | Patients and appointments. No money, unless given the `canManagePayments` permission. |

---

## Tech stack

| Part | Tech |
|---|---|
| Monorepo | pnpm workspaces (`apps/*`, `packages/*`), pnpm 10, Node 22 |
| API (`apps/api`) | NestJS 12 (ESM), TypeScript, Prisma 7 with `@prisma/adapter-pg`, Zod validation, JWT + refresh cookie, bcrypt, helmet, throttler |
| Database | PostgreSQL 16 (Docker Compose), Row Level Security between clinics |
| Web (`apps/web`) | React 19, Vite 8, Tailwind CSS 4, React Router 8, IBM Plex Sans Arabic font |
| Tests | Vitest (unit tests in both apps, e2e tests for the API against a real database) |
| Lint | Oxlint |

---

## Repository layout

```
fikra-dental-web/
├── AGENTS.md              rules for anyone (human or AI) changing the code
├── docker-compose.yml     PostgreSQL 16 for local development
├── docker-compose.prod.yml  PostgreSQL 16 on the production server (port bound to 127.0.0.1)
├── .env.example           every setting, with dummy values
├── apps/
│   ├── api/               NestJS backend      -> see apps/api/README.md
│   └── web/               React frontend      -> see apps/web/README.md
├── packages/shared/       reserved for shared types (empty for now)
├── deploy/                production server files (Caddy, systemd, backup, update)
└── docs/                  deploy.md (server setup guide); reserved for the product spec
```

---

## Run it locally

Needs: Node 22+, pnpm 10 (`corepack enable`), Docker.

```bash
# 1. install
pnpm install

# 2. settings: one copy for docker compose, one for the API
cp .env.example .env
cp .env.example apps/api/.env
#    then put a key in TOTP_ENCRYPTION_KEY inside apps/api/.env:
openssl rand -base64 32

# 3. database
docker compose up -d
pnpm --filter api exec prisma generate          # builds the Prisma client into apps/api/src/generated
pnpm --filter api exec prisma migrate deploy    # creates the tables, RLS policies and the fikra_app role
docker exec -it fikra-db psql -U fikra -d fikra_dental \
  -c "ALTER ROLE fikra_app PASSWORD 'fikra_app_dev_password';"   # once; must match TENANT_DATABASE_URL

# 4. demo data (optional, on an empty database)
pnpm --filter api seed:demo        # 5 clinics in different states, every user type; password: Demo-Pass-12345

# 5. the first platform admin account (asks you to scan a QR code with an authenticator app).
#    Partners are added later from the panel (الشركاء); they scan their QR code at their first login.
pnpm --filter api admin:create ali "Ali Mohsen"

# 6. start
pnpm --filter api start:dev        # API on http://localhost:3000  (check: /health)
pnpm --filter web dev              # Web on http://localhost:5173
```

The demo seed prints the user names it created (for example `noor_owner`, `noor_sec`, `amal_owner`) and some ready
booking links.

**Reset the database** (deletes everything, then re-applies all migrations):

```bash
pnpm --filter api exec prisma migrate reset --force
```

---

## Tests and checks

```bash
pnpm --filter api test        # API unit tests (no database needed)
pnpm --filter api test:e2e    # API end-to-end tests (needs the database from step 3)
pnpm --filter api lint
pnpm --filter api build

pnpm --filter web test        # web unit tests
pnpm --filter web lint
pnpm --filter web build       # type check + production build
```

The e2e config switches off the 24h window, the message scheduler and the terms check, and the tests that need them
switch them back on themselves.

---

## Not done yet (known, planned)

- Deployment, Dockerfiles, CI: added in the deployment phase.
- WhatsApp: the Meta provider works, but sends from ONE number set in the environment. Per-clinic numbers (already
  stored encrypted in `ClinicWhatsapp`) will be wired in once the Meta business setup is ready.
- Files are stored on the local disk (`UPLOAD_DIR`). The plan for production is S3-compatible storage (DigitalOcean Spaces).
- `packages/shared` is empty.
