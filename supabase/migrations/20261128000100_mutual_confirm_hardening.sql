-- Mutual confirmation and two-step delete hardening (P1-1, P1-2, P1-3).

-- 1. Track last editor and pending delete proposal on payments and repayments.
alter table public.payments
  add column if not exists last_edited_by uuid references auth.users(id),
  add column if not exists delete_proposed_by uuid references auth.users(id);

alter table public.repayments
  add column if not exists last_edited_by uuid references auth.users(id),
  add column if not exists delete_proposed_by uuid references auth.users(id);

-- 2. P1-1: Abono & Ipon two-step delete cannot be bypassed by editing a confirmed entry first.
create or replace function public.edit_abono_entry(
 p_id uuid,
 p_from_member uuid,
 p_to_member uuid,
 p_description text,
 p_total_amount_centavos bigint,
 p_owed_amount_centavos bigint,
 p_entry_date date,
 p_note text,
 p_delete boolean,
 p_proof_ref text
) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
 g uuid := private.require_group();
 ae abono_entries;
 new_from uuid;
 new_to uuid;
 new_desc text;
 new_total bigint;
 new_owed bigint;
 new_date date;
 new_note text;
 new_ref text;
 fin_changed boolean;
 net_owed bigint;
 pending_settle bigint;
begin
 perform 1 from public.groups where id = g for update;
 select * into ae from public.abono_entries where id = p_id and group_id = g for update;
 if not found then raise exception 'Entry not in your group'; end if;
 if ae.deleted_at is not null then raise exception 'Entry deleted'; end if;

 if p_delete then
  if ae.status = 'pending' and not ae.was_confirmed then
   update public.abono_entries set deleted_at = now(), edited_at = now() where id = p_id;
  else
   if ae.delete_proposed_by is not null then raise exception 'Delete already proposed'; end if;
   update public.abono_entries set delete_proposed_by = auth.uid(), edited_at = now() where id = p_id;
  end if;
  return;
 end if;

 new_from := coalesce(p_from_member, ae.from_member);
 new_to := coalesce(p_to_member, ae.to_member);
 new_desc := coalesce(nullif(btrim(p_description), ''), ae.description);
 new_total := coalesce(p_total_amount_centavos, ae.total_amount_centavos);
 new_owed := coalesce(p_owed_amount_centavos, ae.owed_amount_centavos);
 new_date := coalesce(p_entry_date, ae.entry_date);
 new_note := coalesce(p_note, ae.note);
 new_ref := case when p_proof_ref is null then ae.proof_ref else private.clean_proof_ref(p_proof_ref) end;

 if new_from = new_to then raise exception 'From and to members must be distinct'; end if;
 if not exists(select 1 from public.memberships where group_id = g and user_id = new_from and status = 'active') or
    not exists(select 1 from public.memberships where group_id = g and user_id = new_to and status = 'active') then
  raise exception 'Both members must be active in group';
 end if;
 if auth.uid() not in (new_from, new_to) then raise exception 'Actor must be one of the members'; end if;
 if new_date > public.hulog_today() then raise exception 'Entry date cannot be in the future'; end if;
 if char_length(new_desc) > 80 then raise exception 'Description must be 1 to 80 characters'; end if;
 if char_length(new_note) > 140 then raise exception 'Note cannot exceed 140 characters'; end if;
 if new_total <= 0 then raise exception 'Total amount must be greater than 0'; end if;
 if new_owed < 0 or new_owed > new_total then
  raise exception 'Owed amount must be 0 or more and not exceed total amount';
 end if;
 if ae.kind = 'settlement' and new_owed = 0 then raise exception 'Settlement amount must be greater than 0'; end if;
 if new_ref is distinct from ae.proof_ref and (ae.created_by <> auth.uid() or ae.status <> 'pending') then
  raise exception 'Reference can only be changed by its creator while pending';
 end if;

 if ae.kind = 'settlement' and new_total <> new_owed then
  raise exception 'Settlement total amount must equal owed amount';
 end if;

 fin_changed := (
  new_from <> ae.from_member or
  new_to <> ae.to_member or
  new_desc <> ae.description or
  new_total <> ae.total_amount_centavos or
  new_owed <> ae.owed_amount_centavos
 );

 if ae.kind = 'settlement' and fin_changed then
  net_owed := private.abono_confirmed_net(g, new_from, new_to, p_id);
  pending_settle := coalesce((
   select sum(owed_amount_centavos) from public.abono_entries
   where group_id = g and from_member = new_from and to_member = new_to
     and kind = 'settlement' and status = 'pending' and deleted_at is null and id <> p_id
  ), 0);
  if new_owed + pending_settle > net_owed then
   raise exception 'Settlement exceeds owed balance';
  end if;
 end if;

 if not fin_changed then
  if new_note <> ae.note or new_date <> ae.entry_date or new_ref is distinct from ae.proof_ref then
   update public.abono_entries set note = new_note, entry_date = new_date, proof_ref = new_ref, edited_at = now() where id = p_id;
  end if;
  return;
 else
  update public.abono_entries set
   from_member = new_from,
   to_member = new_to,
   description = new_desc,
   total_amount_centavos = new_total,
   owed_amount_centavos = new_owed,
   entry_date = new_date,
   note = new_note,
   proof_ref = new_ref,
   status = 'pending',
   last_edited_by = auth.uid(),
   confirmed_by = null,
   confirmed_at = null,
   delete_proposed_by = null,
   edited_at = now()
  where id = p_id;
 end if;
end $$;

create or replace function public.edit_savings_contribution(
  p_id uuid,
  p_steps integer default null,
  p_amount_centavos bigint default null,
  p_delete boolean default false,
  p_note text default null
) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
 sc savings_contributions;
 v_goal savings_goals;
 curr_steps integer;
 curr_amt bigint;
 new_steps integer;
 new_amt bigint;
 fin_changed boolean := false;
begin
 select sc0.* into sc from public.savings_contributions sc0
 join public.savings_goals g0 on g0.id = sc0.goal_id
 where sc0.id = p_id and g0.group_id = private.require_group();
 if not found then raise exception 'Contribution not in your group'; end if;
 v_goal := private.lock_goal(sc.goal_id);
 select * into sc from public.savings_contributions where id = p_id for update;
 if sc.deleted_at is not null then raise exception 'Contribution deleted'; end if;
 if v_goal.withdrawn_at is not null then raise exception 'Goal already withdrawn'; end if;
 if v_goal.withdraw_proposed_by is not null then raise exception 'Withdrawal in progress'; end if;
 if p_note is not null and char_length(p_note) > 140 then raise exception 'Note cannot exceed 140 characters'; end if;

 if p_delete then
  if sc.status = 'pending' and not sc.was_confirmed then
   update public.savings_contributions set deleted_at = now(), edited_at = now() where id = p_id;
  else
   if sc.delete_proposed_by is not null then raise exception 'Delete already proposed'; end if;
   update public.savings_contributions set delete_proposed_by = auth.uid(), edited_at = now() where id = p_id;
  end if;
  return;
 end if;

 if v_goal.goal_mode = 'matched' then
  if p_steps is not null and p_steps <> sc.steps then
   if p_steps < 1 then raise exception 'Steps must be at least 1'; end if;
   curr_steps := coalesce((
    select sum(steps) from public.savings_contributions
    where goal_id = v_goal.id and member_id = sc.member_id and deleted_at is null and id <> p_id
   ), 0);
   if curr_steps + p_steps > v_goal.num_steps then raise exception 'Steps exceed goal cap'; end if;
   new_steps := p_steps;
   new_amt := (p_steps * v_goal.step_amount_centavos)::bigint;
   fin_changed := true;
  else
   new_steps := sc.steps;
   new_amt := sc.amount_centavos;
  end if;
 else -- flexible
  if p_amount_centavos is not null and p_amount_centavos <> sc.amount_centavos then
   if p_amount_centavos <= 0 then raise exception 'Amount must be greater than 0'; end if;
   curr_amt := coalesce((
    select sum(amount_centavos) from public.savings_contributions
    where goal_id = v_goal.id and deleted_at is null and id <> p_id
   ), 0);
   if curr_amt + p_amount_centavos > v_goal.target_amount_centavos then raise exception 'Contribution exceeds goal target'; end if;
   new_steps := null;
   new_amt := p_amount_centavos;
   fin_changed := true;
  else
   new_steps := null;
   new_amt := sc.amount_centavos;
  end if;
 end if;

 if not fin_changed then
  if p_note is not null and p_note <> sc.note then
   update public.savings_contributions set note = p_note, edited_at = now() where id = p_id;
  end if;
  return;
 else
  update public.savings_contributions set
   steps = new_steps,
   amount_centavos = new_amt,
   note = coalesce(p_note, sc.note),
   status = 'pending',
   last_edited_by = auth.uid(),
   confirmed_by = null,
   confirmed_at = null,
   delete_proposed_by = null,
   edited_at = now()
  where id = p_id;
 end if;
end $$;

-- 3. P1-2: Payments mutual confirmation of edits + two-step delete.
create or replace function public.confirm_payment(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare p payments; c cycles; begin
 select p0.* into p from payments p0 join cycles c0 on c0.id=p0.cycle_id where p0.id=p_id and c0.group_id=private.require_group();
 if not found then raise exception 'Payment not in your group'; end if;
 c:=private.lock_cycle(p.cycle_id);
 select * into p from payments where id=p_id for update;
 if coalesce(p.last_edited_by, p.member_id)=auth.uid() then raise exception 'Other member must confirm'; end if;
 if p.deleted_at is not null or p.status<>'pending' then raise exception 'Not a pending payment'; end if;
 if hulog_today()>c.end_date+1 and not p.was_confirmed then raise exception 'Confirmation window closed'; end if;
 update payments set status='confirmed',was_confirmed=true,confirmed_by=auth.uid(),confirmed_at=now(),delete_proposed_by=null where id=p_id;
end $$;

create or replace function public.edit_payment(
 p_id uuid,
 p_days integer,
 p_delete boolean,
 p_note text,
 p_proof_ref text
) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
 p payments;
 c cycles;
 new_ref text;
begin
 select p0.* into p from payments p0 join cycles c0 on c0.id = p0.cycle_id where p0.id = p_id and c0.group_id = private.require_group();
 if not found then raise exception 'Payment not in your group'; end if;
 c := private.lock_cycle(p.cycle_id);
 select * into p from payments where id = p_id for update;
 if p.deleted_at is not null then raise exception 'Payment deleted'; end if;
 if p_delete then
  if p.status = 'pending' and not p.was_confirmed then
   update payments set deleted_at = now(), edited_at = now() where id = p_id;
  else
   if p.delete_proposed_by is not null then raise exception 'Delete already proposed'; end if;
   update payments set delete_proposed_by = auth.uid(), edited_at = now() where id = p_id;
  end if;
  return;
 end if;
 if p_note is not null and char_length(p_note) > 140 then raise exception 'Note cannot exceed 140 characters'; end if;
 new_ref := case when p_proof_ref is null then p.proof_ref else private.clean_proof_ref(p_proof_ref) end;
 if new_ref is distinct from p.proof_ref and (p.created_by <> auth.uid() or p.status <> 'pending') then
  raise exception 'Reference can only be changed by its creator while pending';
 end if;

 if p_days is not null and p_days <> p.days then
  if p_days < 1 or coalesce((select sum(days) from payments where cycle_id = c.id and member_id = p.member_id and deleted_at is null and id <> p_id), 0) + p_days > c.num_days then
   raise exception 'Payment days exceed cap or are invalid';
  end if;
  update payments set
   days = p_days,
   amount_centavos = p_days * c.daily_amount_centavos,
   note = coalesce(p_note, p.note),
   proof_ref = new_ref,
   status = 'pending',
   last_edited_by = auth.uid(),
   confirmed_by = null,
   confirmed_at = null,
   delete_proposed_by = null,
   edited_at = now()
  where id = p_id;
  return;
 end if;

 if (p_note is not null and p_note <> p.note) or new_ref is distinct from p.proof_ref then
  update payments set note = coalesce(p_note, p.note), proof_ref = new_ref, edited_at = now() where id = p_id;
  return;
 end if;
end $$;

create or replace function public.respond_delete_payment(p_id uuid, p_action text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
 p payments;
 c cycles;
begin
 select p0.* into p from payments p0 join cycles c0 on c0.id = p0.cycle_id where p0.id = p_id and c0.group_id = private.require_group();
 if not found then raise exception 'Payment not in your group'; end if;
 c := private.lock_cycle(p.cycle_id);
 select * into p from payments where id = p_id for update;
 if p.deleted_at is not null then raise exception 'Payment already deleted'; end if;
 if p.delete_proposed_by is null then raise exception 'No delete proposal pending'; end if;

 if p_action = 'cancel' then
  if p.delete_proposed_by <> auth.uid() then raise exception 'Proposer only'; end if;
  update payments set delete_proposed_by = null, edited_at = now() where id = p_id;
 elsif p_action in ('confirm', 'accept') then
  if p.delete_proposed_by = auth.uid() then raise exception 'Other member must respond'; end if;
  update payments set deleted_at = now(), delete_proposed_by = null, edited_at = now() where id = p_id;
 elsif p_action = 'decline' then
  if p.delete_proposed_by = auth.uid() then raise exception 'Other member must respond'; end if;
  update payments set delete_proposed_by = null, edited_at = now() where id = p_id;
 else
  raise exception 'Invalid action';
 end if;
end $$;

-- 4. P1-3: Repayments mutual confirmation of edits + two-step delete.
create or replace function public.confirm_repayment(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare r repayments; c cycles; begin
 select r0.* into r from repayments r0 join cycles c0 on c0.id=r0.cycle_id where r0.id=p_id and c0.group_id=private.require_group();
 if not found then raise exception 'Repayment not in your group'; end if;
 c:=private.lock_cycle(r.cycle_id); select * into r from repayments where id=p_id for update;
 if r.last_edited_by is not null then
  if auth.uid() not in (r.creditor_id, r.debtor_id) then raise exception 'Party only'; end if;
  if r.last_edited_by = auth.uid() then raise exception 'Other member must confirm'; end if;
 else
  if r.creditor_id<>auth.uid() then raise exception 'Creditor only'; end if;
 end if;
 if r.deleted_at is not null or r.status<>'pending' then raise exception 'Not a pending repayment'; end if;
 update repayments set status='confirmed',was_confirmed=true,confirmed_at=now(),delete_proposed_by=null where id=p_id;
end $$;

create or replace function public.edit_repayment(
 p_id uuid,
 p_amount_centavos bigint default null,
 p_delete boolean default false
) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare r repayments; c cycles; remaining bigint; begin
 select r0.* into r from repayments r0 join cycles c0 on c0.id=r0.cycle_id where r0.id=p_id and c0.group_id=private.require_group();
 if not found then raise exception 'Repayment not in your group'; end if;
 c:=private.lock_cycle(r.cycle_id); select * into r from repayments where id=p_id for update;
 if r.deleted_at is not null then raise exception 'Repayment deleted'; end if;
 if p_delete then
  if r.status = 'pending' and not r.was_confirmed then
   update repayments set deleted_at=now(),edited_at=now() where id=p_id;
  else
   if r.delete_proposed_by is not null then raise exception 'Delete already proposed'; end if;
   update repayments set delete_proposed_by=auth.uid(),edited_at=now() where id=p_id;
  end if;
  return;
 end if;
 remaining:=c.num_days*c.daily_amount_centavos-coalesce((select sum(amount_centavos) from payments where cycle_id=c.id and member_id=r.debtor_id and status='confirmed' and deleted_at is null),0)-coalesce((select sum(amount_centavos) from repayments where cycle_id=c.id and debtor_id=r.debtor_id and deleted_at is null and id<>p_id),0);
 if p_amount_centavos is null or p_amount_centavos<=0 or p_amount_centavos>remaining then raise exception 'Repayment exceeds cap or is invalid'; end if;
 if p_amount_centavos=r.amount_centavos then return; end if;
 update repayments set amount_centavos=p_amount_centavos,status='pending',last_edited_by=auth.uid(),confirmed_at=null,delete_proposed_by=null,edited_at=now() where id=p_id;
end $$;

create or replace function public.respond_delete_repayment(p_id uuid, p_action text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
 r repayments;
 c cycles;
begin
 select r0.* into r from repayments r0 join cycles c0 on c0.id = r0.cycle_id where r0.id = p_id and c0.group_id = private.require_group();
 if not found then raise exception 'Repayment not in your group'; end if;
 c := private.lock_cycle(r.cycle_id);
 select * into r from repayments where id = p_id for update;
 if r.deleted_at is not null then raise exception 'Repayment already deleted'; end if;
 if r.delete_proposed_by is null then raise exception 'No delete proposal pending'; end if;

 if p_action = 'cancel' then
  if r.delete_proposed_by <> auth.uid() then raise exception 'Proposer only'; end if;
  update repayments set delete_proposed_by = null, edited_at = now() where id = p_id;
 elsif p_action in ('confirm', 'accept') then
  if r.delete_proposed_by = auth.uid() then raise exception 'Other member must respond'; end if;
  update repayments set deleted_at = now(), delete_proposed_by = null, edited_at = now() where id = p_id;
 elsif p_action = 'decline' then
  if r.delete_proposed_by = auth.uid() then raise exception 'Other member must respond'; end if;
  update repayments set delete_proposed_by = null, edited_at = now() where id = p_id;
 else
  raise exception 'Invalid action';
 end if;
end $$;

-- 5. Grants
revoke all on function
 public.edit_abono_entry(uuid, uuid, uuid, text, bigint, bigint, date, text, boolean, text),
 public.edit_savings_contribution(uuid, integer, bigint, boolean, text),
 public.confirm_payment(uuid),
 public.edit_payment(uuid, integer, boolean, text, text),
 public.respond_delete_payment(uuid, text),
 public.confirm_repayment(uuid),
 public.edit_repayment(uuid, bigint, boolean),
 public.respond_delete_repayment(uuid, text)
from public, anon;

grant execute on function
 public.edit_abono_entry(uuid, uuid, uuid, text, bigint, bigint, date, text, boolean, text),
 public.edit_savings_contribution(uuid, integer, bigint, boolean, text),
 public.confirm_payment(uuid),
 public.edit_payment(uuid, integer, boolean, text, text),
 public.respond_delete_payment(uuid, text),
 public.confirm_repayment(uuid),
 public.edit_repayment(uuid, bigint, boolean),
 public.respond_delete_repayment(uuid, text)
to authenticated;
