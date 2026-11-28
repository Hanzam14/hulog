-- Hulog P2 hardening
--   P2-1  cap on daily amount (table check + propose_cycle validation)
--   P2-2  denied/removed users can start over (create_group / claim_invite)
--   P2-3  Google-only sign-in enforced server-side when a provider is known
--   P2-4  wishlist items with an active goal spend cannot be deleted

-- ---------------------------------------------------------------------------
-- P2-1: daily amount cap (1,000,000,000 centavos)
-- Trigger on INSERT or UPDATE OF daily_amount_centavos allows status-only
-- transitions on any legacy rows while blocking new/edited over-cap amounts.
-- ---------------------------------------------------------------------------
alter table public.cycles drop constraint if exists cycles_daily_amount_cap_check;

create or replace function private.enforce_cycle_daily_amount_cap()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
 if new.daily_amount_centavos is null or new.daily_amount_centavos <= 0 or new.daily_amount_centavos > 1000000000 then
  raise exception 'Daily amount exceeds cap or is invalid';
 end if;
 return new;
end $$;

drop trigger if exists cycles_daily_amount_cap_trig on public.cycles;
create trigger cycles_daily_amount_cap_trig
  before insert or update of daily_amount_centavos on public.cycles
  for each row execute function private.enforce_cycle_daily_amount_cap();

revoke all on function private.enforce_cycle_daily_amount_cap() from public, anon, authenticated;

create or replace function public.propose_cycle(
  p_daily_amount_centavos bigint,
  p_num_days integer,
  p_start_date date default null,
  p_receiver_id uuid default null,
  p_wallet_id uuid default null
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
 g uuid := private.require_group();
 receiver uuid;
 previous uuid;
 cid uuid;
 s date := coalesce(p_start_date, hulog_today() + 1);
 v_wallet wallets;
 chosen_wallet uuid;
begin
 if p_daily_amount_centavos is null or p_daily_amount_centavos <= 0 or p_daily_amount_centavos > 1000000000 then
  raise exception 'Daily amount exceeds cap or is invalid';
 end if;
 perform 1 from groups where id = g for update;
 if exists(select 1 from cycles where group_id = g and (status = 'proposed' or (status = 'accepted' and hulog_today() <= end_date))) then
  raise exception 'A live cycle already exists';
 end if;
 if s < hulog_today() then raise exception 'Start date must be today or later'; end if;
 select receiver_id into previous from cycles where group_id = g and status = 'accepted' order by accepted_at desc, created_at desc limit 1;
 if p_receiver_id is not null then receiver := p_receiver_id;
 elsif previous is null then select owner_id into receiver from groups where id = g;
 else select user_id into receiver from memberships where group_id = g and status = 'active' and user_id <> previous; end if;
 if receiver is null or not exists(select 1 from memberships where group_id = g and user_id = receiver and status = 'active') then
  raise exception 'Receiver must be active in your group';
 end if;

 if p_wallet_id is not null then
  select * into v_wallet from public.wallets where id = p_wallet_id and group_id = g;
  if not found then raise exception 'Wallet not found in group'; end if;
  if v_wallet.archived_at is not null then raise exception 'Wallet is archived'; end if;
  if not exists(select 1 from public.memberships where group_id = g and user_id = v_wallet.holder_id and status = 'active') then
   raise exception 'Wallet holder is not active';
  end if;
  chosen_wallet := v_wallet.id;
 else
  select id into chosen_wallet from public.wallets
  where group_id = g and holder_id = auth.uid() and archived_at is null
  order by created_at asc limit 1;

  if chosen_wallet is null then
   select wal.id into chosen_wallet from public.wallets wal
   join public.memberships m on m.group_id = wal.group_id and m.user_id = wal.holder_id and m.status = 'active'
   where wal.group_id = g and wal.archived_at is null
   order by wal.created_at asc limit 1;
  end if;
  if chosen_wallet is null then raise exception 'No active wallet available'; end if;
 end if;

 insert into cycles(group_id, daily_amount_centavos, num_days, start_date, end_date, receiver_id, proposed_by, status, wallet_id)
 values(g, p_daily_amount_centavos, p_num_days, s, s + p_num_days - 1, receiver, auth.uid(), 'proposed', chosen_wallet)
 returning id into cid;
 return cid;
end $$;

-- ---------------------------------------------------------------------------
-- P2-2 / P2-3: create_group and claim_invite
-- A null provider is allowed so bare auth.users fixtures keep working.
-- ---------------------------------------------------------------------------
create or replace function public.create_group(p_name text, p_pot_location text default '')
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
 g uuid;
 label text;
 v_provider text;
 v_providers jsonb;
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 if auth.jwt() ? 'amr' then
  if jsonb_typeof(auth.jwt()->'amr') <> 'array' or not exists (
   select 1 from jsonb_array_elements(auth.jwt()->'amr') e
   where e->>'method' = 'oauth'
  ) then
   raise exception 'Google sign-in required';
  end if;
 end if;
 v_provider := coalesce(nullif(auth.jwt()->'app_metadata'->>'provider', ''), (select nullif(raw_app_meta_data->>'provider', '') from auth.users where id = auth.uid()));
 v_providers := coalesce(auth.jwt()->'app_metadata'->'providers', (select raw_app_meta_data->'providers' from auth.users where id = auth.uid()));
 if (v_provider is not null and v_provider <> 'google')
    or (v_providers is not null and jsonb_typeof(v_providers) <> 'null'
        and (jsonb_typeof(v_providers) <> 'array'
             or not coalesce(v_providers @> '["google"]'::jsonb, false)
             or exists (select 1 from jsonb_array_elements_text(v_providers) p where p is null or p not in ('google', 'email')))) then
  raise exception 'Google sign-in required';
 end if;
 delete from public.memberships where user_id = auth.uid() and status in ('denied', 'removed');
 if exists(select 1 from memberships where user_id = auth.uid()) then raise exception 'Already has a membership'; end if;
 if nullif(trim(p_name),'') is null then raise exception 'Group name required'; end if;
 insert into groups(name,owner_id,pot_location) values(trim(p_name),auth.uid(),coalesce(p_pot_location,'')) returning id into g;
 insert into memberships(group_id,user_id,status) values(g,auth.uid(),'active');
 label := coalesce(nullif(btrim(p_pot_location), ''), 'Main Pot');
 insert into public.wallets(group_id, holder_id, label, created_by) values(g, auth.uid(), label, auth.uid());
 return g;
end $$;

create or replace function public.claim_invite(p_token text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
 g uuid;
 v_provider text;
 v_providers jsonb;
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 if auth.jwt() ? 'amr' then
  if jsonb_typeof(auth.jwt()->'amr') <> 'array' or not exists (
   select 1 from jsonb_array_elements(auth.jwt()->'amr') e
   where e->>'method' = 'oauth'
  ) then
   raise exception 'Google sign-in required';
  end if;
 end if;
 v_provider := coalesce(nullif(auth.jwt()->'app_metadata'->>'provider', ''), (select nullif(raw_app_meta_data->>'provider', '') from auth.users where id = auth.uid()));
 v_providers := coalesce(auth.jwt()->'app_metadata'->'providers', (select raw_app_meta_data->'providers' from auth.users where id = auth.uid()));
 if (v_provider is not null and v_provider <> 'google')
    or (v_providers is not null and jsonb_typeof(v_providers) <> 'null'
        and (jsonb_typeof(v_providers) <> 'array'
             or not coalesce(v_providers @> '["google"]'::jsonb, false)
             or exists (select 1 from jsonb_array_elements_text(v_providers) p where p is null or p not in ('google', 'email')))) then
  raise exception 'Google sign-in required';
 end if;
 delete from public.memberships where user_id = auth.uid() and status in ('denied', 'removed');
 if exists(select 1 from memberships where user_id = auth.uid()) then raise exception 'Already has a membership'; end if;
 update invites set used_by=auth.uid(),used_at=now() where token_hash=encode(extensions.digest(p_token,'sha256'),'hex') and used_at is null and revoked_at is null and expires_at>now() returning group_id into g;
 if g is null then raise exception 'Invite invalid or used'; end if;
 insert into memberships(group_id,user_id,status) values(g,auth.uid(),'pending');
end $$;

-- ---------------------------------------------------------------------------
-- P2-4: block deleting a wishlist item that still has an active goal spend
-- ---------------------------------------------------------------------------
create or replace function public.delete_wishlist_item(p_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare w wishlist_items := private.lock_wishlist_item(p_id);
begin
 if exists(
  select 1 from public.savings_spends ss
  join public.savings_goals sg on sg.id = ss.goal_id
  where ss.wishlist_item_id = w.id and ss.voided_at is null and sg.withdrawn_at is not null
 ) then
  raise exception 'Cannot delete an item bought from a withdrawn goal';
 end if;
 if exists(select 1 from public.savings_spends where wishlist_item_id = w.id and voided_at is null) then
  raise exception 'Unmark bought before deleting';
 end if;
 update wishlist_items set deleted_at=now(),updated_at=now() where id=w.id;
end $$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke all on function public.propose_cycle(bigint, integer, date, uuid, uuid) from public, anon;
revoke all on function public.create_group(text, text) from public, anon;
revoke all on function public.claim_invite(text) from public, anon;
revoke all on function public.delete_wishlist_item(uuid) from public, anon;

grant execute on function public.propose_cycle(bigint, integer, date, uuid, uuid) to authenticated;
grant execute on function public.create_group(text, text) to authenticated;
grant execute on function public.claim_invite(text) to authenticated;
grant execute on function public.delete_wishlist_item(uuid) to authenticated;
