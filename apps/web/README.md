# Fikra Dental Web (`apps/web`)

React 19 + Vite 8 + Tailwind CSS 4 + React Router 8. Arabic, right-to-left (`<html lang="ar" dir="rtl">`).
Setup is in the [root README](../../README.md); the rules are in [AGENTS.md](../../AGENTS.md).

## Scripts

| Command (`pnpm --filter web <script>`) | What it does |
|---|---|
| `dev` | Dev server on http://localhost:5173 |
| `build` | Type check (`tsc -b`) + production build to `dist/` |
| `test` | Unit tests (`src/**/*.test.ts`) |
| `lint` | Oxlint |
| `preview` | Serve the production build |

Setting: `VITE_API_URL` (default `http://localhost:3000`). The dev server also accepts `*.trycloudflare.com` hosts,
for testing on a phone through a temporary tunnel.

## Folder map

```
src/
├── main.tsx, App.tsx      entry point and ALL routes (with role checks per route group)
├── index.css              Tailwind + theme tokens (bg-brand, text-ink, text-muted, ...)
├── auth/                  AuthContext (session state), RequireAuth (route guard by role), paths, password rules
├── layouts/               ClinicLayout and AdminLayout (sidebar items depend on role), Sidebar
├── pages/                 one file per screen; pages/admin/ = platform admin panel
├── components/            shared UI: Modal, DateField, MonthCalendar, TimePicker, ToothChart, PhoneField,
│                          PatientPicker, AppointmentDialog, DayGrid (appointments timetable), AccountStatement, XrayGallery, ... ; ui.tsx = basic pieces
├── lib/                   API calls and pure logic per feature (appointments.ts, treatments.ts, cheques.ts, ...),
│                          each with a *.test.ts next to it
└── theme/                 ThemeScope: paints the page with the clinic's color (Fikra blue for login/admin)
```

## Screens

| Route | Who | Screen |
|---|---|---|
| `/login`, `/change-password`, `/accept-terms`, `/terms` | everyone | Login (+2FA for admin), forced password change, terms |
| `/book/:token` | patient (public) | Self-booking page from the WhatsApp link |
| `/admin`, `/admin/clinics/new`, `/admin/clinics/:id`, `/admin/cash`, `/admin/cheques` | PLATFORM_ADMIN | Clinics, billing, WhatsApp, storage, platform cash and cheques |
| `/home`, `/appointments`, `/patients`, `/patients/new`, `/patients/:id` | OWNER, DOCTOR, SECRETARY | Home, appointments (day/week, timetable or list), patients |
| `/treatments`, `/treatments/:id`, `/balances`, `/cheques` | clinic users (menu items shown by permission) | Treatments, patient balances, cheques |
| `/treatments/new`, `/treatments/:id/edit`, `/treatment-types`, `/my-income` | OWNER, DOCTOR | Treatment forms and types, doctor income |
| `/expenses`, `/salaries`, `/analysis`, `/team`, `/hours`, `/settings` | OWNER | Back office and clinic settings |

The route checks in `App.tsx` and the hidden menu items are only for comfort. The API checks every permission again.

## Conventions

- **API calls:** always through `request()` in `lib/api.ts`. It adds the access token, retries once after refreshing
  an expired token, and turns errors into `ApiError` with the Arabic message from the server.
- **Session:** kept in memory only (`lib/session.ts`), never in localStorage. After a reload it comes back from the
  httpOnly refresh cookie.
- **Loading data:** `useLoad(fn, deps)` in `lib/useLoad.ts` gives `{ data, error, loading, reload }`.
- **After a save:** navigate with `flashState('...')` (`lib/flash.ts`) to show a one-time banner on the next page.
- **Logic goes in `lib/`** as pure functions with tests; pages stay thin.
- **Dates and times:** clinic time (Asia/Hebron), 12-hour AM/PM display, month names; use the helpers in
  `lib/format.ts`, `lib/schedule.ts` and `lib/datePicker.ts`.
- **Money:** amounts arrive in agorot (integers); format with the helpers in `lib/format.ts`.
- **Test mode:** when the API runs with `WHATSAPP_PROVIDER=dummy`, `useTestMode()` is true and screens show buttons
  to simulate patient replies and incoming WhatsApp messages.
- **Text:** all user-facing text is Arabic. Code, names and comments are English.
