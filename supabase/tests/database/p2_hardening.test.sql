-- pgTAP: P2 hardening (daily cap, re-join after denial, Google-only, wishlist delete guard)
--
-- Assumptions (adjust if fixtures differ):
--   * inserting a bare auth.users row is enough (profiles created by trigger, if required)
--   * add_wishlist_item(text, bigint, text, uuid) accepts ('name', price, '', null)
--   * the P2-4 goal spend is inserted with FK triggers disabled
--     (session_replication_role = replica) so no full goal setup is needed
--
-- User ids (suffix):
--   ...0001 owner (google)       ...0002 joiner to be denied (google)
--   ...0003 email provider       ...0004 second denied user (google)
--   ...0005 email provider       ...0006 google claimer
--   ...0007 google in raw meta, email in JWT

begin;
select plan(31);

-- fixtures -------------------------------------------------------------------
insert into auth.users(id, email, raw_app_meta_data) values
  ('00000000-0000-4000-8000-000000000001', 'p2-owner@example.test',  '{"provider":"google"}'),
  ('00000000-0000-4000-8000-000000000002', 'p2-denied@example.test', '{"provider":"google"}'),
  ('00000000-0000-4000-8000-000000000003', 'p2-email1@example.test', '{"provider":"email"}'),
  ('00000000-0000-4000-8000-000000000004', 'p2-denied2@example.test','{"provider":"google"}'),
  ('00000000-0000-4000-8000-000000000005', 'p2-email2@example.test', '{"provider":"email"}'),
  ('00000000-0000-4000-8000-000000000006', 'p2-google@example.test', '{"provider":"google"}'),
  ('00000000-0000-4000-8000-000000000007', 'p2-mixed@example.test',  '{"provider":"google"}');

-- owner creates the group ------------------------------------------------------
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}';
set local role authenticated;

select lives_ok(
  $$select public.create_group('P2 group', '')$$,
  'google owner can create a group'
);

reset role;
do $$ begin
  perform set_config('t.g', (select group_id::text from public.memberships
                              where user_id = '00000000-0000-4000-8000-000000000001'), true);
end $$;

-- P2-1: daily amount cap -------------------------------------------------------
select ok(
  exists(select 1 from pg_trigger
          where tgname = 'cycles_daily_amount_cap_trig'
            and tgrelid = 'public.cycles'::regclass),
  'P2-1 cycles_daily_amount_cap_trig exists'
);

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}';
set local role authenticated;

select throws_ok(
  $$select public.propose_cycle(1000000001::bigint, 5, null, null, null)$$,
  'P0001', 'Daily amount exceeds cap or is invalid',
  'P2-1 huge daily amount is rejected'
);
select throws_ok(
  $$select public.propose_cycle(0::bigint, 5, null, null, null)$$,
  'P0001', 'Daily amount exceeds cap or is invalid',
  'P2-1 zero daily amount is rejected'
);
select throws_ok(
  $$select public.propose_cycle(null::bigint, 5, null, null, null)$$,
  'P0001', 'Daily amount exceeds cap or is invalid',
  'P2-1 null daily amount is rejected'
);
select lives_ok(
  $$select count(*) from public.cycle_summary$$,
  'P2-1 cycle_summary remains healthy'
);

reset role;
set local session_replication_role = replica;
insert into public.cycles(id, group_id, daily_amount_centavos, num_days, start_date, end_date, receiver_id, proposed_by, status, wallet_id)
values ('00000000-0000-4000-8000-000000000099', current_setting('t.g')::uuid, 1000000001, 1, current_date, current_date, '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 'proposed', (select id from public.wallets where group_id = current_setting('t.g')::uuid limit 1));
set local session_replication_role = origin;

select lives_ok(
  $$update public.cycles set status = 'cancelled' where id = '00000000-0000-4000-8000-000000000099'$$,
  'P2-1 status-only update on legacy over-cap cycle succeeds'
);
select throws_ok(
  $$update public.cycles set daily_amount_centavos = 1000000002 where id = '00000000-0000-4000-8000-000000000099'$$,
  'P0001', 'Daily amount exceeds cap or is invalid',
  'P2-1 direct over-cap daily_amount_centavos update fails'
);

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}';
set local role authenticated;

-- P2-2: denied user can re-claim a new invite ----------------------------------
do $$ begin perform set_config('t.inv1', public.create_invite(), true); end $$;

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000002","role":"authenticated"}';
select lives_ok(
  format($f$select public.claim_invite(%L)$f$, current_setting('t.inv1')),
  'P2-2 joiner claims first invite'
);

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}';
select lives_ok(
  $$select public.review_member('00000000-0000-4000-8000-000000000002', false)$$,
  'P2-2 owner denies the joiner'
);

reset role;
select is(
  (select status from public.memberships where user_id = '00000000-0000-4000-8000-000000000002'),
  'denied',
  'P2-2 joiner is denied'
);

set local role authenticated;
do $$ begin perform set_config('t.inv2', public.create_invite(), true); end $$;

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000002","role":"authenticated"}';
select lives_ok(
  format($f$select public.claim_invite(%L)$f$, current_setting('t.inv2')),
  'P2-2 denied user can re-claim a new invite'
);

reset role;
select is(
  (select status from public.memberships where user_id = '00000000-0000-4000-8000-000000000002'),
  'pending',
  'P2-2 re-claim leaves a pending membership'
);

-- P2-2: denied user can create a group -----------------------------------------
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}';
set local role authenticated;
do $$ begin perform set_config('t.inv3', public.create_invite(), true); end $$;

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000004","role":"authenticated"}';
select lives_ok(
  format($f$select public.claim_invite(%L)$f$, current_setting('t.inv3')),
  'P2-2 second user claims invite'
);

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}';
select lives_ok(
  $$select public.review_member('00000000-0000-4000-8000-000000000004', false)$$,
  'P2-2 owner denies the second user'
);

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000004","role":"authenticated"}';
select lives_ok(
  $$select public.create_group('Fresh start', '')$$,
  'P2-2 denied user can create a group'
);

reset role;
select is(
  (select status from public.memberships where user_id = '00000000-0000-4000-8000-000000000004'),
  'active',
  'P2-2 denied user is now an active owner'
);

-- P2-3: Google-only ------------------------------------------------------------
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}';
set local role authenticated;
do $$ begin perform set_config('t.inv4', public.create_invite(), true); end $$;

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000003","role":"authenticated"}';
select throws_ok(
  $$select public.create_group('Email group', '')$$,
  'P0001', 'Google sign-in required',
  'P2-3 email-provider user cannot create a group'
);

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000005","role":"authenticated"}';
select throws_ok(
  format($f$select public.claim_invite(%L)$f$, current_setting('t.inv4')),
  'P0001', 'Google sign-in required',
  'P2-3 email-provider user cannot claim an invite'
);

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000006","role":"authenticated"}';
select lives_ok(
  format($f$select public.claim_invite(%L)$f$, current_setting('t.inv4')),
  'P2-3 google user can claim the same invite'
);

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000007","role":"authenticated","app_metadata":{"provider":"email"}}';
select throws_ok(
  $$select public.create_group('Mixed group', '')$$,
  'P0001', 'Google sign-in required',
  'P2-3 JWT provider takes precedence over raw_app_meta_data'
);

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000006","role":"authenticated","app_metadata":{"provider":"google"},"amr":[{"method":"password"}]}';
select throws_ok(
  $$select public.create_group('Password session on Google account', '')$$,
  'P0001', 'Google sign-in required',
  'P2-3 password amr session is rejected even on a Google-first account'
);

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000005","role":"authenticated","app_metadata":{"provider":"google","providers":["google","github"]},"amr":[{"method":"oauth"}]}';
select throws_ok(
  $$select public.create_group('Multi-OAuth account', '')$$,
  'P0001', 'Google sign-in required',
  'P2-3 oauth amr session with another OAuth provider linked is rejected'
);

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000005","role":"authenticated","app_metadata":{"provider":"google","providers":[]},"amr":[{"method":"oauth"}]}';
select throws_ok(
  $$select public.create_group('Empty providers list', '')$$,
  'P0001', 'Google sign-in required',
  'P2-3 empty app_metadata.providers list is rejected'
);

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000005","role":"authenticated","app_metadata":{"provider":"google","providers":["google",null]},"amr":[{"method":"oauth"}]}';
select throws_ok(
  $$select public.create_group('Null element providers', '')$$,
  'P0001', 'Google sign-in required',
  'P2-3 null element in app_metadata.providers is rejected'
);

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000005","role":"authenticated","app_metadata":{"provider":"google","providers":["email","google"]},"amr":[{"method":"oauth"}]}';
select lives_ok(
  $$select public.create_group('Google oauth session', '')$$,
  'P2-3 google oauth amr session without other OAuth providers is allowed'
);

-- P2-4: wishlist delete guard --------------------------------------------------
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}';
set local role authenticated;
select public.review_member('00000000-0000-4000-8000-000000000006', true);
do $$
declare
  v_wallet uuid;
  v_goal uuid;
  v_item uuid;
begin
  select id into v_wallet from public.wallets where group_id = current_setting('t.g')::uuid limit 1;
  v_goal := public.propose_savings_goal('P2 Goal', 'flexible', v_wallet, current_date, null, null, null, 200000, current_date + 30);
  perform set_config('t.goal', v_goal::text, true);
end $$;

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000006","role":"authenticated"}';
select public.respond_savings_goal(current_setting('t.goal')::uuid, 'accept');

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}';
do $$
declare
  v_contrib uuid;
begin
  v_contrib := public.record_savings_contribution(current_setting('t.goal')::uuid, null, 100000);
  perform set_config('t.contrib', v_contrib::text, true);
end $$;

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000006","role":"authenticated"}';
select public.confirm_savings_contribution(current_setting('t.contrib')::uuid);

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}';
do $$
declare
  v_item uuid;
begin
  v_item := public.add_wishlist_item('P2 item', 100000, '', current_setting('t.goal')::uuid);
  perform set_config('t.item', v_item::text, true);
end $$;

select public.set_wishlist_bought(current_setting('t.item')::uuid, true, true);

select throws_ok(
  format($f$select public.delete_wishlist_item(%L::uuid)$f$, current_setting('t.item')),
  'P0001', 'Unmark bought before deleting',
  'P2-4 cannot delete an item with an active goal spend'
);
select lives_ok(
  format($f$select public.set_wishlist_bought(%L::uuid, false, false)$f$, current_setting('t.item')),
  'P2-4 unmarking bought voids the spend'
);
select lives_ok(
  format($f$select public.delete_wishlist_item(%L::uuid)$f$, current_setting('t.item')),
  'P2-4 item can be deleted after unmarking bought'
);

-- P2-4 withdrawn-goal spend blocks delete with dedicated message
do $$
declare
  v_item2 uuid;
begin
  v_item2 := public.add_wishlist_item('P2 withdrawn item', 100000, '', current_setting('t.goal')::uuid);
  perform set_config('t.item2', v_item2::text, true);
end $$;
select public.set_wishlist_bought(current_setting('t.item2')::uuid, true, true);
reset role;
update public.savings_goals set withdrawn_at = now(), withdrawn_by = '00000000-0000-4000-8000-000000000001' where id = current_setting('t.goal')::uuid;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}';
set local role authenticated;
select throws_ok(
  format($f$select public.delete_wishlist_item(%L::uuid)$f$, current_setting('t.item2')),
  'P0001', 'Cannot delete an item bought from a withdrawn goal',
  'P2-4 withdrawn-goal spend gives dedicated error message'
);

reset role;
select isnt(
  (select deleted_at from public.wishlist_items where id = current_setting('t.item')::uuid),
  null,
  'P2-4 item is soft-deleted'
);

select * from finish();
rollback;
