# Hulog

A mobile-first PWA for tracking a two-person *paluwagan* (rotating savings) and shared savings goals. Live at **[hulog.vercel.app](https://hulog.vercel.app)**.

Hulog records money only. It never holds, transfers, or pays out funds.

<p>
  <img src="docs/screenshots/home.jpg" alt="Home screen, light theme" width="240">
  <img src="docs/screenshots/tracker.jpg" alt="Expense tracker, dark theme" width="240">
  <img src="docs/screenshots/history.jpg" alt="History screen, light theme" width="240">
</p>

## Features

- **Paluwagan rounds:** Log daily *hulog* payments with mutual confirmation, track who receives the pot next, and close a full round early.
- **Shared & personal savings:** Run shared *ipon* goals with mutual confirmation, plus personal savings goals you can keep private or share read-only.
- **Wallets & shared expenses:** Track named wallets to see who holds the cash, and split shared expenses (*abono*).
- **Built for daily phone use:** Google sign-in, offline solo mode, installable PWA, light/dark themes, and push notifications in English, Tagalog, or Taglish.

## Tech Stack

- **Frontend:** React, TypeScript, Vite, Tailwind CSS, `vite-plugin-pwa`
- **Backend:** Supabase (Postgres with RLS on every table, Google Auth, Edge Functions)
- **Hosting:** Vercel
- **Integrity:** Integer centavos for all money, `Asia/Manila` date rules, scoped security-definer RPCs deriving identity from `auth.uid()`, backed by Vitest unit tests and a pgTAP SQL test suite in `supabase/tests/`.

## Quick Start

Copy `.env.example` to `.env` (see [SETUP.md](SETUP.md) for Supabase and Google OAuth setup), then:

```bash
npm ci
npm run dev
```

Run checks with `npm run verify` (lint + unit tests) and `npm run build`. Full product rules live in [docs/SPEC.md](docs/SPEC.md).

## License

MIT (see [LICENSE](LICENSE)).
