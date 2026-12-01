# Set up Hulog

Local setup, smoke checks, and owner-operated hosting for the Hulog PWA.
[`docs/SPEC.md`](docs/SPEC.md) is the product behavior authority; this guide
covers setup and verification. For current phone-only gaps, see the
[`docs/ROADMAP.md#open-items-from-10`](docs/ROADMAP.md#open-items-from-10).

## Local development

For a fresh checkout, run the app from the repository root with the
following commands. Use Node.js LTS with npm:

```sh
npm ci
npm run dev
```

Open the URL Vite prints (normally `http://localhost:5173`). The dev script
binds to `0.0.0.0`; a phone on the same Wi-Fi can use the computer's local IPv4
address as described in [Phone smoke check](#phone-smoke-check). Without
Supabase environment variables, choose **Go solo on this device**. That mode
keeps its records in that browser on that device; it does not sign in or sync
with another member.

To run automated app checks, use the scripts declared in `package.json`:

```sh
npm run verify
npm run build
```

`verify` runs ESLint and Vitest. The local database suite is separate; its
commands and Docker prerequisites are in [Local Supabase setup](#local-supabase-setup).

## Local Supabase setup

Use this path when you need backend-backed local flows. It requires Node.js
LTS/npm and Docker Desktop with its Linux engine running. This starts a local
stack; it does not configure or change hosted Supabase, Google OAuth, or Vercel.

1. From the repository root, copy the example environment and start local
   Supabase:

   ```powershell
   Copy-Item .env.example .env
   npx supabase start
   ```

   Run `npx supabase status` and use its local API URL and anon/publishable key
   for `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in `.env`. Never put a
   service-role key in a `VITE_` variable.
2. For local Google sign-in only, use the Google Web application credentials
   from [owner-operated Supabase and Google OAuth setup](#supabase-and-google-oauth).
   In `supabase/config.toml`, enable `[auth.external.google]` and set its client
   ID. Put the client secret in the root `.env` as
   `SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET`. Restart local Supabase with
   `npx supabase stop` followed by `npx supabase start` so it reads the config.
   Local redirect URLs allow localhost and 127.0.0.1; this alone does not enable
   phone-based Google sign-in over a LAN IP. Email/password and other providers
   are not exposed by the application.
3. Run `npm run dev` and open `http://localhost:5173`.
4. For checks, run `npm run verify`, `npm run build`,
   `npx supabase migration up --local`, then `npx supabase test db`. The
   transition test replays SQL stored by the local migration CLI. SQL tests
   create disposable users; the date override is transaction-scoped and rolled
   back. The concurrent-claim test commits dedicated fixtures for two database
   connections and cleans them up.
5. When finished, run `npx supabase stop` to stop the containers and preserve
   local data.

`npx supabase db reset` reapplies migrations and **erases local database data**;
use it only on a disposable local instance. The project has no seed data.

## Owner-only cloud setup

Use this section for initial hosting, provider configuration, and manual push
setup. The project's AGENTS.md governs routine migration and release authority.

### Supabase and Google OAuth

1. Create a free Supabase project. Keep its database password private.
2. In Google Cloud Console, configure an OAuth consent screen and Web application
   OAuth client. Add test users while the consent screen is in testing mode.
   Google client credentials are server secrets, not browser environment variables.
3. In Supabase Authentication → Providers → Google, enable Google and enter the
   client ID and secret. Use the callback URL displayed there as a Google
   authorized redirect URI (cloud: `https://<project-ref>.supabase.co/auth/v1/callback`;
   local: `http://127.0.0.1:54321/auth/v1/callback`). Disable unused auth providers
   and email sign-up for this Google-only app.
4. In Authentication → URL Configuration, set Site URL to your deployed origin.
   Allow `https://<your-host>/**` plus `http://localhost:5173/**` during development.
   Hulog redirects to the original invite path following Google sign-in.
5. Log in with `npx supabase login`, link with
   `npx supabase link --project-ref <project-ref>`, inspect pending migrations with
   `npx supabase db push --dry-run`, then apply them with `npx supabase db push`.
   Alternatively run the migration SQL in the project's SQL Editor, in order.
6. Set the frontend environment variables to the cloud project URL and anon or
   publishable key, then rebuild. RLS and RPC permissions govern browser access.

See Supabase's [Google provider guide](https://supabase.com/docs/guides/auth/social-login/auth-google)
and [redirect URL guide](https://supabase.com/docs/guides/auth/redirect-urls).

### Vercel and the Git remote

This checkout already tracks `origin`. For initial Vercel setup, import the
existing GitHub repository with the Vite preset, build command `npm run build`,
and output directory `dist`. Set both `VITE_` variables. `vercel.json`
rewrites nested paths such as `/join/<token>` to the SPA entry point.
Add the deployed URL to Supabase's allowed redirects before inviting a partner.
For Netlify, `public/_redirects` supplies the equivalent SPA fallback.
Use HTTPS in production for service workers and clipboard support.

### Web Push

Shortcut: `scripts/setup-push.ps1 -ProjectRef <project-ref>` (after
`npx supabase login`) generates the VAPID keys and cron secret, sets them as
Edge Function secrets, deploys `notify`, copies the filled-in step 3 SQL to the
clipboard, and prints the public key for `VITE_VAPID_PUBLIC_KEY`. You still
apply the step 2 migration, run the copied SQL, and set the frontend key
yourself. The manual steps follow.

1. Generate a VAPID keypair with `npx web-push generate-vapid-keys`. Copy the
   public key to `VITE_VAPID_PUBLIC_KEY` in the frontend environment. Keep the
   private key server-side only; never add it to `.env`, source files, or any
   `VITE_` variable. Set the matching Edge Function secrets:

   ```sh
   npx supabase secrets set NOTIFY_CRON_SECRET='replace-with-a-random-long-secret' VAPID_SUBJECT='mailto:contact@example.com' VAPID_PUBLIC_KEY='replace-with-vapid-public-key' VAPID_PRIVATE_KEY='replace-with-vapid-private-key'
   ```

   `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided to Edge Functions
   by Supabase. Do not expose or put the service role key in the frontend.

2. Apply the notification migration after the base migration and manually
   deploy the `notify` Edge Function.
3. In the hosted project's SQL Editor, enable `pg_cron`, `pg_net`, and Vault,
   then schedule the function. Replace placeholders in the SQL editor; do not
   commit real values:

   ```sql
   create extension if not exists supabase_vault with schema vault;
   create extension if not exists pg_cron with schema extensions;
   create extension if not exists pg_net with schema extensions;
   select vault.create_secret('<project-url>', 'hulog_project_url');
   select vault.create_secret('<same random-long-secret as NOTIFY_CRON_SECRET>', 'hulog_notify_cron_secret');

   select cron.schedule(
     'hulog-notify-every-15-minutes',
     '*/15 * * * *',
     $$
       select net.http_post(
         url := (select decrypted_secret from vault.decrypted_secrets where name = 'hulog_project_url') || '/functions/v1/notify',
         headers := jsonb_build_object(
           'Content-Type', 'application/json',
           'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'hulog_notify_cron_secret')
         ),
         body := '{}'::jsonb
       );
     $$
   );
   ```

   The function authenticates the bearer secret itself with `verify_jwt` off.
   Keep the cron secret in Function secrets and Vault. See the
   [specification](docs/SPEC.md#6-web-push) for delivery rules.

4. On iOS Safari, install Hulog with Share -> Add to Home Screen, then open the
   Home Screen app before enabling push. The app shows these instructions in
   Safari instead of requesting permission there.

See Supabase's [Edge Function scheduling](https://supabase.com/docs/guides/functions/schedule-functions),
[function secrets](https://supabase.com/docs/guides/functions/secrets), and
[function configuration](https://supabase.com/docs/guides/functions/function-configuration)
guides for the hosted controls used above.

## Manual smoke check

After a change, check the app on a real phone with the [phone smoke check](#phone-smoke-check).
For the shared workflow below, use two Google accounts in separate browser profiles at a 360px viewport.

1. A creates a group and an invite. B opens the QR or link, signs in, and
   requests membership. A sees B's name and email and accepts. Verify the
   waiting screen updates. Check a used or revoked invite and a third account
   are rejected.
2. A proposes a round starting today or tomorrow with receiver B. B accepts.
   Each records a payment and confirms the other's. Check the pot and progress.
3. Edit a confirmed payment for each member and verify the pending state,
   Changes badge, and partner reconfirmation. Soft-delete a mistaken entry.
   Verify the current receiver can hand off a live round and the next proposal
   defaults to the other receiver.
4. For a closed round, verify Got it or automatic receipt for the wallet holder.
   When there is a debt, record, confirm, correct, and delete a repayment.
5. Export CSV from Group and check the four core files and centavo amounts.
   Sign out and in again. Install the PWA and reload a nested route.
6. For offline and feature-specific phone checks, see the [roadmap](docs/ROADMAP.md#open-items-from-10).
7. On a supported HTTPS browser, open Group, set a Manila reminder time, then
   enable and disable notifications. Delivery requires the hosted setup above.

## Phone smoke check

### Check the local layout and device-only mode

Prerequisites: the computer and phone are on the same trusted Wi-Fi, the app is
running with `npm run dev`, and the computer firewall permits the Vite server on
the private network. In PowerShell on the computer, run `ipconfig` and find its
Wi-Fi IPv4 address. On the phone, open `http://<computer-ipv4>:5173` (replace
the placeholder with that address). If it does not load, check the Wi-Fi and
private-network firewall rule; do not expose the dev server to a public network.

1. Choose **Go solo on this device** if Supabase is not configured. This is
   device-local solo data, not a shared account or partner-sync test.
2. Check the page at phone width, navigation, forms, scrolling, and touch
   targets. Hulog's layout target is 360px wide; also check the phone's actual
   viewport if narrower.
3. Reload and confirm device-only state remains in that phone's browser. Do
   not use this LAN HTTP check to judge PWA installation, service workers,
   clipboard, Google sign-in, sync, or push: those flows need a secure HTTPS
   context and, for sign-in/sync/push, an owner-configured backend.

### Check the installed PWA and online flows

Use an owner-provided HTTPS test deployment and test account for Google
sign-in, group/invite sync, installation, and push. Follow
[owner-only cloud setup](#owner-only-cloud-setup); this guide does not authorize
hosted configuration or deployment. On iOS, open the HTTPS site in Safari,
choose Share → Add to Home Screen, then launch Hulog from the Home Screen before
checking push permission. On supported Android browsers, use the browser's
install option. After installation, reload a nested route and check that the
app opens correctly. For two-member record flows, follow
[Manual smoke check](#manual-smoke-check) with test data, not real financial
records. Phone acceptance remains unverified until an owner performs these
checks on a physical device.
