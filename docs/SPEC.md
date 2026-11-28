# Hulog product specification

Hulog is an open-source (MIT) PWA for tracking a two-person "paluwagan": both members pay a fixed amount per day into a pot for N days; at the end one member receives the whole pot; the next cycle (possibly different terms) usually goes to the other member.

The app **records** money and never holds, transfers, or pays it out. The behavior below is checked against the app and migrations in this repository (latest migration `20261128000200_p2_hardening.sql`). Hosted or device behavior without direct evidence is marked **unverified**.

## 1. Stack and constraints

- Vite + React + TypeScript, Tailwind CSS, React Router, `@supabase/supabase-js`, `vite-plugin-pwa`, `qrcode` (QR rendering). Vitest for unit tests.
- Supabase (free tier): Postgres, Auth (Google provider only), RLS on every table, SQL migrations in `supabase/migrations/`, Edge Function + `pg_cron` for v1.1 push.
- All money as **integer centavos**. All dates are **calendar dates in `Asia/Manila`**. "Today" comes only from the SQL function `hulog_today()` (= `(now() at time zone 'Asia/Manila')::date`), never the client clock, for any rule that gates a write.
- Static build with SPA fallbacks for Vercel and Netlify.
- Record the concrete need for any new dependency in the handoff.
- English, Filipino, and Taglish UI. The mobile layout targets 360px.

## 2. Roles

- **Group** has at most two active members and each user has at most one membership. The online UI requires a partner before proposing a round. Device-only solo mode also supports one-person rounds.
- **Owner** creates the group and reviews join requests. **Wallet holder** is the member recorded as holding the cash for that wallet and can be either member.
- **Member**: the other person.
- **Receiver**: chosen per cycle.

## 3. Data model

- `profiles(id = auth.users.id, display_name, avatar_url, email, nickname nullable, avatar_kind default 'initial', avatar_emoji nullable, color default 'auto')`. Nickname is trimmed, 1..24 characters; blank resets to the Google name. Avatar kind is `initial|emoji|photo`; photo needs a Google `avatar_url`. Emoji is one of 🐷 🐱 🐶 🐰 🐻 🐼 🐸 🐵 🦊 🐥 🌻 🌸 🍓 🥭 ⭐ 🌙. Color is `auto|pink|blue|green|orange|purple`.
- `groups(id, name, owner_id, pot_location text, created_at)`
- `memberships(group_id, user_id unique, status: pending|active|denied|removed, last_seen_history_at, created_at)` — owner is `active` on group creation. `user_id` unique ⇒ one group per user (a denied/removed row must be deleted or reused before joining elsewhere; v1: denied users can't join another group without the row being removed by its owner — acceptable).
- `invites(id, group_id, token_hash unique, created_by, created_at, expires_at = created_at + 24h, used_by, used_at, revoked_at)`.
- `cycles(id, group_id, daily_amount_centavos > 0, num_days 1..366, start_date, end_date (stored, set by RPC = start_date + num_days − 1; moved earlier only by early close, rule 8a), planned_end_date (null unless closed early), closed_early_by, closed_early_at, receiver_id, proposed_by, status: proposed|declined|cancelled|accepted, accepted_by, accepted_at, received_at, created_at)`.
- `payments(id, cycle_id, member_id, days int ≥ 1, amount_centavos (stored, computed by RPC = days × daily amount), status: pending|confirmed, was_confirmed bool default false, created_by, created_at, confirmed_by, confirmed_at, edited_at, deleted_at)`.
- `repayments(id, cycle_id, debtor_id, creditor_id, amount_centavos > 0, status: pending|confirmed, was_confirmed bool default false, created_by, created_at, confirmed_at, edited_at, deleted_at)`.
- `payout_withdrawals(id, group_id, cycle_id, amount_centavos > 0, withdrawal_date, note <= 140 characters, created_by, created_at, voided_by, voided_at)` — append-only evidence of money already withdrawn from a completed pot still held for its receiver. Corrections soft-void the row; cycle payments and payout fields are never rewritten.
- `history(id, group_id, actor_id, entity, entity_id, action, before jsonb, after jsonb, created_at)` — append-only, written by triggers. Feeds the in-app "Changes" list; unread = rows by the other member newer than `last_seen_history_at`.
- v1.1: `push_subscriptions(id, user_id, endpoint unique, p256dh, auth, created_at)`, `notification_prefs(user_id pk, reminder_time default '20:00', enabled bool)`, `notification_log(user_id, kind, ref_id, sent_on date, unique(user_id, kind, ref_id, sent_on))`.

### Derived (computed in SQL views/functions, never stored)

- **Cycle phase** for an `accepted` cycle, with `t = hulog_today()`:
  - `upcoming`: t < start_date
  - `open`: start_date ≤ t ≤ end_date
  - `settling`: t = end_date + 1
  - `ended`: t ≥ end_date + 2
  - A cycle is **closed** when phase ∈ {settling, ended}. There is no stored closed status and no cron for closing.
- **Live cycle** = a `proposed` cycle, or an `accepted` cycle with t ≤ end_date. At most one live cycle per group (enforced in the propose RPC under a group row lock).
- **Pot** = sum of `amount_centavos` of confirmed, non-deleted payments.
- **Expected** per member = num_days × daily amount.
- **Debt** (closed cycle, member ≠ receiver, creditor = receiver) = `max(0, expected − confirmed paid − confirmed repayments)`. The receiver's own shortfall creates no debt. Overpaid repayments never create reverse debt.
- **Payout state** (closed cycles): receiver = wallet holder → "Received" automatically. Otherwise "Waiting for Got it" until `received_at` is set or active payout withdrawals cover the confirmed pot. A payout withdrawal leaves `received_at` unset.
- **Held balance** = max(0, confirmed non-deleted pot − active payout withdrawals); `received_at` and auto-received cycles have no held balance. A payment correction that makes withdrawals exceed the corrected pot remains visible as a discrepancy.

## 4. Rules

### Security (applies to everything)

- RLS on every table. Group records are scoped to active membership, with stricter rules for personal savings and push preferences. Direct client writes are denied. Scoped `security definer` write RPCs pin the search path, revoke execution from `public` and `anon`, and explicitly grant it to `authenticated`.
- Write RPCs derive the actor from `auth.uid()` and check that the actor has access to the target row and operation.
- Derived views use `security_invoker = true`.
- `create_group` and `claim_invite` require a signed-in actor without a membership row. A pending or denied user can read their own membership status. The group owner can see the requester's name and email.
- Invite token: 32 random bytes, base64url, shown once; only SHA-256 stored.

### Rules

1. **Create group**: signed-in user (when `amr` is present, requires an `oauth` entry; when `provider` is known, requires `'google'`; when `providers` is non-null, requires an array containing `'google'` with every entry in `('google', 'email')`) with no active/pending membership row creates a group (any prior `denied`/`removed` row is cleared); becomes owner + active member.
2. **Invite**: owner creates invite → app shows `https://<host>/join/<token>` and a QR code. Owner can revoke. Expires after 24h. Creating a new invite revokes older unused ones.
3. **Join**: open link → Google sign-in → `claim_invite(token)` clears any prior `denied`/`removed` row for the user, enforces the same conditional Google OAuth checks as Rule 1 (when `amr` is present, requires an `oauth` entry; when `provider` is known, requires `'google'`; when `providers` is non-null, requires an array containing `'google'` with every entry in `('google', 'email')`) and no existing `active`/`pending` row, and does, in one statement/transaction, `update invites set used_by, used_at where token_hash = sha256(token) and used_at is null and revoked_at is null and expires_at > now()`; 0 rows → "Invite invalid or used". Success creates a `pending` membership. Owner sees "Join request from <name> (<email>)" → **Accept** (`active`) or **Deny** (`denied`). Accept locks the group row and fails if there are already 2 active members. Pending/denied users see a waiting/denied screen only.
4. **Propose cycle**: any active member, when the group has no live cycle. Fields: daily amount (₱, `1..1000000000` centavos), number of days, start date (≥ today, default tomorrow), receiver (default = the member who did not receive the most recent accepted cycle; owner for the first). Proposer can cancel; the other member can **Accept** or **Decline**. Accept allowed only while today ≤ start_date (otherwise decline and re-propose).
5. **Pay ("Hulog")**: an active member records a payment for themselves of `days` whole days. Allowed only for an `accepted` cycle while today ≤ end_date (paying ahead before start is allowed). Cap: under a lock on the cycle row, (sum of days of the member's non-deleted payments, pending or confirmed) + new days ≤ num_days. Every payment starts `pending`, including the owner’s own payments.
6. **Confirm**: the other active member (`<> coalesce(last_edited_by, member_id)`) confirms pending payments while today ≤ end_date + 1. After that, pending payments stay pending and don't count ("Unconfirmed — not counted"). Exception: a payment with `was_confirmed = true` (was confirmed, then edited back to pending) can be re-confirmed by the other active member at any time. Confirming sets `was_confirmed = true` and clears `delete_proposed_by`.
7. **Edit/delete payments (mistakes)**: any active member can change `days` or request soft-delete on any payment in the group, any time. Days cap (rule 5) still applies. Changing days on any payment sets it to `pending`, sets `last_edited_by = auth.uid()` (keeping `was_confirmed`), and clears `confirmed_by` / `confirmed_at` / `delete_proposed_by`, so the other active member must confirm the edit. Saving unchanged days is a no-op. Deleting a `pending` payment with `was_confirmed = false` soft-deletes immediately; deleting a confirmed or previously confirmed (`was_confirmed = true`) payment sets `delete_proposed_by = auth.uid()` for two-step partner confirmation via `respond_delete_payment` (`accept`/`decline`/`cancel`). Every change writes `history`.
8. **Payout**: receiver = wallet holder → received when the cycle closes. Otherwise the receiver taps **Got it** (sets `received_at`) once the cycle is closed. This acknowledges the remaining balance as received. After that RPC succeeds, celebrate with a brief canvas confetti burst in both members' resolved colors, gold, and contrasting ink. The other member celebrates on first seeing the received cycle; device-local `hulog-confetti-seen` ids prevent repeats (storage failure is tolerated). Reduced motion shows a static “Natanggap na! 🎉” sticker. The received card says “Congrats, {name}! Nasa'yo na ang hulog.”
   **Already withdrawn cash**: on an accepted, closed cycle where the wallet holder differs from the receiver and `received_at` is null, either active holder or receiver can record a positive integer-centavo withdrawal no greater than the remaining held balance. The date defaults to `hulog_today()` and must be between the cycle start and today; an optional note is limited to 140 characters. Recording does not transfer money or modify contributions, debts, `received_at`, or cycle terms. A ledger row can be soft-voided by either active holder or receiver; the actor, date, amount, note, and void remain visible in history. Full withdrawals remain correctable until the receiver confirms full receipt. The cycle summary appends `withdrawn_centavos` and `held_centavos`; custody uses the remaining held balance. Direct ledger writes are denied, and RPCs use the cycle lock.
   **Receiver hand-off**: `give_payout(p_cycle_id)` is callable only by the current receiver who is an active member, for an accepted cycle with `received_at` null and today ≤ end_date (including upcoming cycles). Under the cycle lock it sets `receiver_id` to the other active member and writes history. The next proposal still defaults to the member other than the most recent accepted receiver, including any hand-off. Hulog only changes the record; it does not transfer money.
   8a. **Close round early**: when the pot is full, either active member can end the round before `end_date` with `close_cycle_early(p_cycle_id)`, one tap plus an in-app "are you sure" step. No proposal/confirm round: a full pot means every peso was already confirmed by the other member.
   - Allowed only for an `accepted` cycle in phase `open` (start_date ≤ today ≤ end_date) with `received_at` null, called by an active member of the cycle's group.
   - **Pot full** = every active member has confirmed, non-deleted payments totalling `num_days` days (confirmed paid = expected). Because of the days cap (rule 5) this also means no pending payment remains, so nothing waits on confirmation.
   - Under the cycle row lock it re-checks the above, stores `planned_end_date = end_date`, `closed_early_by = auth.uid()`, `closed_early_at = now()`, and sets `end_date = today − 1`. Today becomes the settling day, so the round is closed at once: payments and hand-off stop, payout (rule 8) is available now, and the round is `ended` tomorrow. All other phase, debt, payout and custody rules apply unchanged to the new `end_date`. It cannot be undone.
   - History: the cycles trigger records the change (before/after); Changes shows it as "Sinara nang maaga ang round".
   - UI: the round card shows one quiet "Isara na ang round" link only while the round is open and the pot is full.
9. **Repay debt**: debtor or creditor records a repayment against a closed cycle. Cap: new amount ≤ expected − confirmed paid − (pending + confirmed non-deleted repayments) for that cycle/debtor. Creditor confirms initially (`last_edited_by is null`); after an edit (`last_edited_by is not null`), the other party (`<> last_edited_by`) confirms. Repayments are outside any pot. Edit/delete like rule 7: changing amount resets to `pending`, sets `last_edited_by = auth.uid()`, clears `confirmed_at` / `delete_proposed_by`, and preserves `was_confirmed`; same cap applies to edits. Deleting a `pending` repayment with `was_confirmed = false` soft-deletes immediately; deleting a confirmed or previously confirmed (`was_confirmed = true`) repayment sets `delete_proposed_by = auth.uid()` for two-step partner confirmation via `respond_delete_repayment`. Repayment create/edit takes the same cycle-row lock as rule 5.
10. **Caps on edits** (rules 5, 7, 9): when editing, exclude the edited row's current value from the sum before adding the new value.
11. **Export CSV**: Settings downloads cycles, payments, repayments, and payout withdrawals. It also exports wallets, shared goals and contributions, and Abono entries when present. It serializes the fetched row fields, including payment and Abono references when present.
12. **Profile**: `update_profile(p_nickname, p_avatar_kind, p_avatar_emoji, p_color)` updates only `id = auth.uid()`, validates preferences, and is granted only to authenticated users. Profiles stay select-only for clients. Google sync refreshes name/photo/email without touching preferences. Display uses nickname, then Google name; failed photos show the initial. Auto colors are owner pink / partner blue. If colors collide, owner keeps theirs and partner uses the first different color in pink, blue, green, orange, purple order.
13. **Device appearance/install**: theme is `system|light|dark` in device `localStorage` (`hulog-theme`, failure tolerated), applied before first paint; Auto follows OS changes and theme-color follows paper. Light and Dark use plain surfaces with theme-specific member colors. PWA is named **Hulog**, with portrait, maskable/touch icons, and `/hulog` + `/history` shortcuts. Android Settings offers the captured install prompt; iOS Safari shows “Share → Add to Home Screen.” Installed standalone apps hide install hints.
14. **Group metadata**: `update_group` is owner-only. The current Settings UI keeps wallet labels under Money and has no group-name or pot-location editor.
15. **App updates**: Settings shows package version + short Git hash (version only without Git), a manual update check, and “I-update ngayon” when a worker is waiting. A dismissible “May bagong version ng Hulog.” banner also offers “I-update”. Workers wait for the user's choice before activating and reloading; push handlers remain intact. Check on startup and foreground return, at most every 30 minutes automatically. Browser tabs and installed builds support updates; dev explains that updates require an installed or built app.

## 5. Screens

See the navigation and screen map in [section 10.4](#104-navigation-and-screens).

## 6. Web Push

- Web Push with VAPID; service worker via `vite-plugin-pwa` (injectManifest). Permission requested only from a button tap. One subscription per device.
- Edge Function `notify` is designed to run every 15 minutes via the hosted cron setup and dedupe via `notification_log`. Current hosted scheduling and delivery are **unverified**.
  - Reminder at the user's `reminder_time` (Manila) if the cycle is `open` and the user's paid days (pending + confirmed) < days elapsed including today.
  - "Confirm payment?" to the other active member for recent pending payments.
  - "Cycle ends tomorrow" at 09:00 on end_date − 1.
  - "Payout day" at 09:00 on end_date + 1, to both.
- iOS: show an "Add to Home Screen first" helper on iOS Safari when not in standalone mode.
- Notifications never change state.

## 7. Worked example

Owner **A**, member **B**.

**Cycle 1**: ₱50/day, 15 days, start 2026-11-01, end 2026-11-15, receiver B.

- A pays 15 days on 11-01 → pending; A cannot confirm their own payment. B confirms → confirmed (₱750).
- B pays 1 day on each of 11-01..11-13 (13 payments), A confirms each → B confirmed ₱650.
- 11-15 22:00: B pays 1 day (P14) → pending. 11-15 23:00: B pays 1 day (P15) → pending.
- 11-16 (settling): A confirms P14 → allowed. B confirmed = ₱700. B tries to pay → rejected (after end_date).
- 11-16: cycle 1 is closed. Pot = ₱1,450. Receiver B → "Waiting for Got it". B taps Got it.
- Debts: A expected ₱750, paid ₱750 → none. B is the receiver → no debt for B's shortfall.
- 11-17: A tries to confirm P15 → rejected (past settling day, never confirmed). P15 shows "Unconfirmed — not counted".

**Cycle 2**: B proposes on 11-16 (allowed: cycle 1 no longer live). ₱100/day, 10 days, start 11-20, end 11-29. Default receiver = A. A accepts on 11-17.

- A pays 10 days → pending; B confirms → ₱1,000 confirmed. B pays 4 days, then 3 days; A confirms both → B ₱700.
- 11-30: closed. Pot ₱1,700. Receiver A = owner → auto Received.
- Debt: B owes A 1,000 − 700 = ₱300 for Cycle 2.
- B records a ₱300 repayment; tries a second ₱1 repayment → rejected (cap). A confirms → debt ₱0. Cycle 3's pot is unaffected.
- **Correction after close (12-02)**: the 3-day entry was really 2. A edits it to 2 → it returns to pending (`was_confirmed`). B confirmed = ₱400 → debt = max(0, 1,000 − 400 − 300) = ₱300. History row written; B sees an unread badge. A re-confirms (allowed, `was_confirmed`) → B confirmed ₱600 → debt = ₱100.

**Hand-off example**: in a live accepted cycle with receiver A, B cannot take the payout. A chooses “Give to B” and confirms → receiver B, history records A and the receiver change. After the cycle closes the next proposal defaults to A. A received cycle, a proposed cycle, or any cycle past end_date cannot be handed off.

**Early close example**: ₱75 × 15 days, 10-07 → 10-21, receiver B. By 10-20 both members' 15 days are confirmed (pot ₱2,250 of ₱2,250). On 10-20 A taps "Isara na ang round" and confirms → `planned_end_date` 10-21, `end_date` 10-19; the round is settling today, B taps **Got it** now, and it is ended on 10-21. Rejected: a pot one day short, a round still upcoming, a received or already-closed round, and a caller who is not an active member of the group.

**Migration transition (2026-10-07)**: existing confirmed, non-deleted owner payments in accepted cycles with today ≤ end_date + 1 reset to pending, keep `was_confirmed = true`, and clear confirmation metadata. The payment audit trigger writes before/after history with null actor (system entry supported by the schema). Older cycles, partner payments, deleted payments, and unaccepted cycles stay unchanged.

Also test: invite reuse fails; expired and revoked invites fail; concurrent claims → exactly one succeeds; third member can't be accepted; denied/pending user can't read group data; non-member can't call RPCs on another group's ids; second live cycle can't be proposed; days over num_days rejected (including via edit); accept after start_date rejected; editing an originally-pending payment after the settling day does not make it confirmable.

## 8. Acceptance / verification

- `npm run build`, `npm run lint`, `npm test` pass.
- SQL rules tested against local Supabase (`npx supabase start`; Docker is installed) using pgTAP (`supabase test db`) or a Vitest integration suite calling RPCs as two different test users. For tests, `hulog_today()` is overridden only inside the disposable test database (e.g. the test setup replaces the function); production code has no test-clock flag.
- Manual smoke (in SETUP.md): sign in, create group, invite via QR, accept, propose/accept cycle, pay, confirm, export CSV.

## 9. Repository guide

See [SETUP.md](../SETUP.md) for local setup and manual checks, the [roadmap](ROADMAP.md) for open items, and the [decision log](decisions/spec-decision-log.md) for the original build brief and dated decisions. The local AGENTS.md governs execution and deployment.

## 10. Companion features

### 10.1 Named Wallets & Custody Transparency (`wallets` + `custody_summary`)

- `wallets(id, group_id, holder_id, label, archived_at, created_by, created_at)`:
  - `holder_id` is immutable and must be an active member of `group_id`.
  - `label` is trimmed, 1..40 characters, unique per `(group_id, holder_id, lower(btrim(label)))` where `archived_at is null`.
  - Migration backfills one default wallet per existing group (`holder_id = owner_id`, `label = coalesce(nullif(btrim(pot_location), ''), 'Main Pot')`) and links existing `cycles.wallet_id` to it before updating `cycle_summary`.
  - `create_wallet(p_label)`: any active member creates a wallet for `holder_id = auth.uid()`.
  - `update_wallet(p_id, p_label, p_archive default false)`: only `holder_id = auth.uid()` may rename or archive their wallet. Archiving is rejected if any unreceived or proposed cycle (`wallet_id = p_id or pending_wallet_id = p_id`) or any unwithdrawn or proposed savings goal (`wallet_id = p_id or pending_wallet_id = p_id`) references it.
- **Cycle wallet & custodian hand-off**:
  - `cycles` adds `wallet_id uuid not null references wallets(id)`, `pending_wallet_id uuid references wallets(id)`, and `wallet_proposed_by uuid references profiles(id)`.
  - `propose_cycle` accepts optional `p_wallet_id uuid default null` (defaults to the proposer's earliest non-archived wallet, or the group's earliest non-archived wallet; rejects archived wallets or wallets of inactive members).
  - The closed-cycle payout state and remaining held balance follow section 3.
  - `propose_cycle_wallet(p_cycle_id, p_wallet_id)`: allowed on an `accepted` cycle while `payout_state is distinct from 'Received'`. After `end_date`, only moves between the current holder's own non-archived wallets are allowed (only `receive_payout` ends custody). On or before `end_date`, if `new_wallet.holder_id = current_wallet.holder_id` and `auth.uid() = current_wallet.holder_id`, `wallet_id` updates immediately and clears any pending wallet proposal; otherwise `pending_wallet_id = p_wallet_id` and `wallet_proposed_by = auth.uid()` are set, requiring the other active member to call `respond_cycle_wallet(p_cycle_id, 'accept' | 'decline')` (or proposer `'cancel'`). `respond_cycle_wallet` re-verifies under the cycle lock that the target wallet is non-archived, its holder is active, and the cycle is not yet received. `receive_payout` clears `pending_wallet_id` and `wallet_proposed_by`.
- **When funds count in `custody_summary`**:
  - `custody_summary` (`security_invoker = true`) groups by `wallet_id`. It reports `paluwagan_centavos` from accepted rounds still held, net of withdrawals, and `ipon_centavos` from accepted, unwithdrawn goals (confirmed contributions less active spends, floored at zero). It also reports their sum and whether the holder is active.
  - Once a cycle is `'Received'` or a savings goal has `withdrawn_at is not null`, its funds leave `custody_summary`.
  - `payments` adds `note text not null default '' check (char_length(note) <= 140)`. Editing only `note` via `edit_payment` preserves confirmation status and writes `history`.

### 10.2 Savings Goals ("Ipon Goals" — `matched` Cadence & `flexible` Shared Pot)

- `savings_goals(id, group_id, title, goal_mode, wallet_id, pending_wallet_id, wallet_proposed_by, target_amount_centavos, step_amount_centavos, cadence_days, num_steps, start_date, end_date, proposed_by, status, accepted_by, accepted_at, withdraw_proposed_by, withdrawn_by, withdrawn_at, created_at)`:
  - `title` is trimmed, 1..60 characters.
  - `goal_mode in ('matched', 'flexible')`.
  - In `matched` mode: `step_amount_centavos between 100 and 1000000000`, `cadence_days between 1 and 90`, `num_steps between 1 and 366`, `end_date = start_date + ((num_steps - 1) * cadence_days)`, and `target_amount_centavos = step_amount_centavos * num_steps * 2` (computed by the RPC).
  - In `flexible` mode: `step_amount_centavos is null`, `cadence_days is null`, `num_steps is null`, `target_amount_centavos between 100 and 10000000000`, and `end_date >= start_date`.
  - Total span `end_date - start_date <= 1095` (max 3 years).
  - **Active goal cap (max 3)**: under the group row lock, `propose_savings_goal` rejects a new proposal if the group already has 3 goals where `(status = 'proposed' and hulog_today() <= start_date) or (status = 'accepted' and withdrawn_at is null)`. Unaccepted proposals with `hulog_today() > start_date` have derived phase `'expired'` and do not count against the cap.
  - **Accept / Decline / Cancel (`respond_savings_goal`)**: proposer can `'cancel'`; the other active member can `'accept'` (only while `hulog_today() <= start_date`) or `'decline'`.
  - **Wallet change (`propose_goal_wallet` / `respond_goal_wallet`)**: allowed while `status = 'accepted' and withdrawn_at is null`. If moving between the current holder's own non-archived wallets by the holder, updates immediately; otherwise sets `pending_wallet_id` and `wallet_proposed_by` for the other active member to accept/decline.
  - **Two-step withdrawal / closing (`propose_withdraw_goal` / `respond_withdraw_goal`)**:
    - Allowed on an `accepted` goal with `withdrawn_at is null`.
    - Blocked while any non-deleted contribution on the goal has `status = 'pending'` or `delete_proposed_by is not null`.
    - While `withdraw_proposed_by is not null`, new contributions and contribution edits/delete proposals are blocked.
    - The other active member (`<> withdraw_proposed_by`) confirms (`withdrawn_at = now(), withdrawn_by = auth.uid()`, clearing `pending_wallet_id` and `wallet_proposed_by`) or declines (`withdraw_proposed_by = null`); proposer can cancel.
- `savings_contributions(id, goal_id, member_id, steps, amount_centavos, note, status, was_confirmed, created_by, last_edited_by, delete_proposed_by, created_at, confirmed_by, confirmed_at, edited_at, deleted_at)`:
  - Recording (`record_savings_contribution`) is allowed while `goal.status = 'accepted' and goal.withdrawn_at is null and goal.withdraw_proposed_by is null` (including during `upcoming` before `start_date` and after `end_date`).
  - Under the goal row lock (`private.lock_goal`):
    - In `matched` mode: `steps >= 1`, `amount_centavos = steps * goal.step_amount_centavos`, and `(sum(steps) of the member's non-deleted contributions) + steps <= goal.num_steps`.
    - In `flexible` mode: `steps is null`, `amount_centavos > 0`, and `(sum(amount_centavos) of all non-deleted contributions on the goal) + amount_centavos <= goal.target_amount_centavos`.
  - Every contribution starts `status = 'pending'`.
  - **Confirm (`confirm_savings_contribution`)**: callable by the active member `<> coalesce(last_edited_by, created_by)` while `goal.withdrawn_at is null`. Sets `status = 'confirmed', was_confirmed = true, confirmed_by = auth.uid(), confirmed_at = now(), delete_proposed_by = null`.
  - **Edit / Delete (`edit_savings_contribution` / `respond_delete_savings_contribution`)**:
    - Editing `steps` or `amount_centavos` (excluding the edited row from the cap) sets `status = 'pending'`, `last_edited_by = auth.uid()`, clears `confirmed_by`, `confirmed_at`, and `delete_proposed_by`, and preserves `created_by` and `was_confirmed`. Editing only `note` preserves confirmation status.
    - Deleting a `pending` contribution with `was_confirmed = false` soft-deletes immediately (`deleted_at = now(), edited_at = now()`).
    - Deleting a `confirmed` or previously confirmed (`was_confirmed = true`) contribution sets `delete_proposed_by = auth.uid()`, requiring the other active member (`<> delete_proposed_by`) to confirm (`deleted_at = now()`) or decline (`delete_proposed_by = null`); proposer can cancel.

### 10.3 Shared Expense & "Abono" Tracker (`abono_entries` + `abono_summary`)

- `abono_entries(id, group_id, kind, from_member, to_member, description, total_amount_centavos, owed_amount_centavos, entry_date, note, status, was_confirmed, created_by, last_edited_by, delete_proposed_by, created_at, confirmed_by, confirmed_at, edited_at, deleted_at)`:
  - `kind in ('expense', 'settlement')` (immutable after creation).
  - `from_member <> to_member`; both must be active members in `group_id`.
  - For `'expense'`: `from_member` paid the merchant `total_amount_centavos > 0`, and `to_member` owes `from_member` `owed_amount_centavos` (`0 <= owed_amount_centavos <= total_amount_centavos`).
  - For `'settlement'`: `from_member` (the debtor) paid `to_member` (the creditor) `owed_amount_centavos = total_amount_centavos > 0`.
  - `entry_date <= hulog_today()`.
- **Net Abono Balance (`abono_summary` view, `security_invoker = true`)**:
  - Separate from Paluwagan cycle shortfall debt.
  - For active members $u$ and $v$ in a group:
    $$\text{confirmed\_net}(u \to v) = \sum_{\substack{\text{confirmed expense}\\\text{from}=v, \text{to}=u}} \text{owed} - \sum_{\substack{\text{confirmed expense}\\\text{from}=u, \text{to}=v}} \text{owed} - \sum_{\substack{\text{confirmed settlement}\\\text{from}=u, \text{to}=v}} \text{owed} + \sum_{\substack{\text{confirmed settlement}\\\text{from}=v, \text{to}=u}} \text{owed}$$
  - When `confirmed_net(u -> v) > 0`, $u$ owes $v$ that amount.
- **Settlement Cap & Mutual Confirmation**:
  - Recording or editing a `'settlement'` locks the group row and requires `new_amount + sum(pending non-deleted settlements from from_member to to_member, excluding edited row) <= confirmed_net(from_member -> to_member)`.
  - `confirm_abono_entry(p_id)`: callable only by the active member `<> coalesce(last_edited_by, created_by)`. For a `'settlement'`, re-checks under the group lock that `owed_amount_centavos <= confirmed_net(from_member -> to_member)`.
  - `edit_abono_entry` & `respond_delete_abono_entry`: changing financial fields (`from_member`, `to_member`, `description`, `total_amount_centavos`, `owed_amount_centavos`) resets `status = 'pending'`, sets `last_edited_by = auth.uid()`, clears `confirmed_by`/`confirmed_at`/`delete_proposed_by`, and preserves `created_by` and `was_confirmed`. Editing only `note` or `entry_date` preserves confirmation. Deleting a `pending` row with `was_confirmed = false` soft-deletes immediately; deleting a `confirmed` or previously confirmed (`was_confirmed = true`) row sets `delete_proposed_by = auth.uid()` for two-step partner confirmation.

### 10.4 Navigation and screens

- **Welcome and join.** Google sign-in or a device-only solo session. An invite path guides users toward sign-in and survives joining. A signed-in user without a group can create one or paste an invite. Pending, denied, and removed memberships have their own status screens.
- **Navigation.** The header has the Hulog wordmark and a Changes bell for active members, with an unread count. Bottom tabs are Home (`/`), Expenses or Gastos (`/tracker`), History (`/history`), and Group (`/settings`).
- **Home.** Shows the round pot and receiver, per-member day tallies, the Hulog or advance-logging action, links to payment records, and entries awaiting your check. Also shows Ipon, personal savings, Gastos, and Grupo summaries and a wishlist link. The current design uses raised card and button edges, thicker progress bars, and larger day coins.
- **Round detail.** Shows the calendar and payment list with allowed corrections and confirmation actions. The receiver can give the payout to their partner before the round closes. A closed round awaiting receipt shows the pot, withdrawals, and remaining held balance, with recording and undo controls when allowed. The received view keeps the withdrawal history and warns if later corrections make withdrawals exceed the pot.
- **Gastos.** Shows the Abono balance, expense and settlement forms, recurring suggestions, and an entry log with available corrections.
- **History.** Shows closed rounds, payouts, debts and repayments, and past Ipon goals. It links to the recap. **Changes** shows group audit activity.
- **Group.** Shows pending join requests to the owner, member avatars and profile controls, the online invite QR, wallets, appearance, language, notifications, applicable solo controls, install, CSV export, updates, and sign-out.

### 10.5 Personal savings

Each active member can create personal savings goals. Online goals sync through Supabase. Device-only solo goals stay on the device and are preserved across solo modes. Local legacy `[Solo]` goals migrate into the personal ledger. Hosted shared Ipon records with that prefix keep their existing contract.

- Goals are private by default. A partner in the same active group can read a shared, non-deleted goal and its non-deleted entries. Switching back to private revokes those reads. The owner alone can write, see audit snapshots, or read deleted goals for history. Personal amounts are excluded from group custody, Changes, and recap share cards.
- Goals use a trimmed 1–60 character title and a positive target. Deposits may exceed the target. Entries are deposits or withdrawals with positive amounts, a Manila date through today, and an optional note of up to 140 characters. Edits can correct the amount, date, or note. Entry kind is fixed. Entry writes and corrections take the goal lock, keep the balance between zero and 10,000,000,000 centavos, and soft-delete rows.
- The three `personal_savings_*` tables have RLS. Writes pass through `create_personal_goal`, `update_personal_goal`, `record_personal_entry`, and `update_personal_entry`. Home shows the owner's controls and any partner-shared goals as read-only.

### 10.6 Monthly recap

The client builds each Manila calendar month from visible rows. Confirmed, non-deleted rows count toward totals. Pending entries are counted separately. Payments and shared contributions use the Manila date of confirmation with creation date as fallback. Payouts use the Manila date of `received_at`. Abono and personal savings use their entry dates. Personal net is deposits less withdrawals and includes only the viewer's goals and visible partner-shared goals. The PNG share card includes group figures only and uses file sharing or download on the device.

### 10.7 Savings growth charts

Goal details and personal savings use client-side step charts with accessible text summaries. Shared Ipon counts confirmed contributions by Manila confirmation date, with creation date as fallback. Personal charts use visible entries dated by entry date and plot deposits less withdrawals. Charts show a target line and require at least two points.

### 10.8 Streaks and goal celebration

A streak counts consecutive ended rounds in which a member paid every day and owes nothing. It skips rounds the member did not participate in and shows a chip on Home from two rounds onward. Shared goal celebration uses confirmed savings against the target. A personal goal celebrates only for its owner. Celebration is remembered per device with a session fallback. Reduced motion uses a text badge.

### 10.9 Round calendar

Round detail shows a collapsible calendar for accepted open, settling, and ended rounds. It shows the stored start through end date and fills confirmed days first, then pending days, then unpaid days. Unpaid dates before today are marked missed, and today and later dates are upcoming. It uses a member toggle in shared rounds and a single calendar for the saver in a solo round.

### 10.10 Wishlist

Both members can create, edit wanted items, mark items bought, and soft-delete (items with an active goal spend must be unmarked bought before deleting; items bought from an already-withdrawn goal cannot be deleted). The shared list holds up to 30 non-deleted items. Items can link to a shared Ipon goal. Marking an item bought can record a spend from its accepted goal under the goal lock when funds are sufficient and withdrawal is idle. Undo soft-voids the spend while the goal is unwithdrawn. Goal progress uses confirmed contributions. Remaining cash and custody subtract active spends. Hosted application of the goal-spend migration is **unverified**.

### 10.11 Offline recording

New paluwagan payments, expenses, and settlements can wait in a device outbox keyed by the signed-in user. Retries reuse the client request ID. The scoped RPC returns a previously created row for a replay and evaluates new records against server rules at sync time. The app flushes on reconnection, focus, and startup, and offers retry or discard for rule errors. Queued records contribute to balances only after normal server recording and confirmation. Solo writes already stay local.

### 10.12 Year in review

Recap has Month and Year views. The year sums the twelve Manila months using monthly rules. The per-month bars add paluwagan paid, Abono spent, and shared Ipon saved. The strongest month uses the earliest in a tie. The separate PNG uses group totals only.

### 10.13 Recurring bills

Gastos suggests up to three recurring expenses by normalized description and payer. Suggestions need confirmed expenses in at least two of the previous three complete Manila months. An expense already recorded in the current month hides its suggestion, even while pending. Taking a suggestion prefills the form with the median amount and the latest split proportion. Users still submit the expense. Dismissal lasts through the current month on the device.

### 10.14 Payment proof reference

Round payments, expenses, and settlements accept an optional trimmed GCash or Maya reference of 4–40 letters, digits, spaces, or dashes. The creator can change it while pending. The other member can see it when confirming. Changing the reference alone preserves financial fields and confirmation status. Offline records carry the reference to sync. Hulog stores the text and has no provider verification.

### 10.15 Custom Abono split

Expense splits offer 50/50, all mine, all theirs, and a custom percentage from 0 to 100 with two decimal places. The share is rounded half up to the centavo, and the payer takes the remainder. Editing the share directly clears the preset. A zero share is valid and confirmable for expenses. Settlements require positive amounts. Recurring suggestions preserve a previous zero share.
