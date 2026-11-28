begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions, pg_temp;
select no_plan();

create or replace function public.hulog_today() returns date language sql stable set search_path = public, pg_temp
as $$ select current_setting('hulog.test_date')::date $$;
select set_config('hulog.test_date','2026-11-01',true);

insert into auth.users(id,email,raw_user_meta_data) values
 ('00000000-0000-0000-0000-000000000001','a@hulog.test','{"full_name":"A"}'),
 ('00000000-0000-0000-0000-000000000002','b@hulog.test','{"full_name":"B"}');

create temporary table fixture(key text primary key,val text);
grant all on fixture to authenticated;
create function pg_temp.actor(n integer) returns void language sql as $$ select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-'||lpad(n::text,12,'0'),true)::text; $$;
create function pg_temp.id(k text) returns uuid language sql as $$ select val::uuid from fixture where key=k $$;
create function pg_temp.token(k text) returns text language sql as $$ select val from fixture where key=k $$;

set local role authenticated;
select pg_temp.actor(1);
insert into fixture values('group',create_group('A + B','MariBank')::text);
insert into fixture values('invite',create_invite());
select pg_temp.actor(2);
select claim_invite(pg_temp.token('invite'));
select pg_temp.actor(1);
select review_member('00000000-0000-0000-0000-000000000002',true);

-- Setup cycle and closed cycle for payments + repayments
insert into fixture values('c1',propose_cycle(10000,5,'2026-11-01','00000000-0000-0000-0000-000000000001')::text);
select pg_temp.actor(2);
select respond_cycle(pg_temp.id('c1'),'accept');

-- P1-2: Payment mutual confirm of edit & two-step delete
select pg_temp.actor(1);
insert into fixture values('p_pend',record_payment(pg_temp.id('c1'),1)::text);
insert into fixture values('p_conf',record_payment(pg_temp.id('c1'),2)::text);
select pg_temp.actor(2);
select confirm_payment(pg_temp.id('p_conf'));

-- Receiver (B) edits confirmed payment -> B cannot confirm own edit; A must confirm
select edit_payment(pg_temp.id('p_conf'),3);
select is((select status from payments where id=pg_temp.id('p_conf')),'pending','Edited payment resets to pending');
select is((select last_edited_by from payments where id=pg_temp.id('p_conf')),'00000000-0000-0000-0000-000000000002'::uuid,'Payment tracks last_edited_by');
select throws_ok($$select confirm_payment(pg_temp.id('p_conf'))$$,'P0001','Other member must confirm','Receiver cannot self-confirm own edit on payment');
select pg_temp.actor(1);
select lives_ok($$select confirm_payment(pg_temp.id('p_conf'))$$,'Payer can confirm receiver edit on payment');

-- Never-confirmed pending payment deletes immediately
select lives_ok($$select edit_payment(pg_temp.id('p_pend'),null,true)$$,'Never-confirmed pending payment deletes immediately');
select ok((select deleted_at is not null from payments where id=pg_temp.id('p_pend')),'Never-confirmed pending payment has deleted_at set');

-- Confirmed payment (even after edit back to pending) requires two-step delete
select pg_temp.actor(2);
select edit_payment(pg_temp.id('p_conf'),1);
select is((select status from payments where id=pg_temp.id('p_conf')),'pending','Edited payment is pending');
select ok((select was_confirmed from payments where id=pg_temp.id('p_conf')),'Edited payment keeps was_confirmed');
select edit_payment(pg_temp.id('p_conf'),null,true);
select ok((select deleted_at is null from payments where id=pg_temp.id('p_conf')),'Was-confirmed payment does not immediate-delete after edit');
select is((select delete_proposed_by from payments where id=pg_temp.id('p_conf')),'00000000-0000-0000-0000-000000000002'::uuid,'Delete proposed on payment');
select throws_ok($$select respond_delete_payment(pg_temp.id('p_conf'),'accept')$$,'P0001','Other member must respond','Proposer cannot accept own payment delete');
select pg_temp.actor(1);
select respond_delete_payment(pg_temp.id('p_conf'),'decline');
select is((select delete_proposed_by from payments where id=pg_temp.id('p_conf')),null,'Declining clears payment delete_proposed_by');
select confirm_payment(pg_temp.id('p_conf'));

-- Two-step delete accept on confirmed payment
select pg_temp.actor(2);
select edit_payment(pg_temp.id('p_conf'),null,true);
select pg_temp.actor(1);
select respond_delete_payment(pg_temp.id('p_conf'),'accept');
select ok((select deleted_at is not null from payments where id=pg_temp.id('p_conf')),'Partner accepting payment delete sets deleted_at');

-- Close c1 to test P1-3 (repayments)
select set_config('hulog.test_date','2026-11-10',true);
select pg_temp.actor(2);
insert into fixture values('r_pend',record_repayment(pg_temp.id('c1'),'00000000-0000-0000-0000-000000000002',10000)::text);
insert into fixture values('r_conf',record_repayment(pg_temp.id('c1'),'00000000-0000-0000-0000-000000000002',20000)::text);
select pg_temp.actor(1);
select confirm_repayment(pg_temp.id('r_conf'));

-- Creditor (A) edits confirmed repayment -> A cannot self-confirm; debtor (B) must confirm
select edit_repayment(pg_temp.id('r_conf'),100);
select is((select last_edited_by from repayments where id=pg_temp.id('r_conf')),'00000000-0000-0000-0000-000000000001'::uuid,'Repayment tracks last_edited_by');
select throws_ok($$select confirm_repayment(pg_temp.id('r_conf'))$$,'P0001','Other member must confirm','Creditor cannot self-confirm own edit on repayment');
select pg_temp.actor(2);
select lives_ok($$select confirm_repayment(pg_temp.id('r_conf'))$$,'Debtor can confirm creditor edit on repayment');

-- Never-confirmed pending repayment deletes immediately
select edit_repayment(pg_temp.id('r_pend'),null,true);
select ok((select deleted_at is not null from repayments where id=pg_temp.id('r_pend')),'Never-confirmed pending repayment deletes immediately');

-- Confirmed repayment (even after edit back to pending) requires two-step delete
select pg_temp.actor(1);
select edit_repayment(pg_temp.id('r_conf'),500);
select edit_repayment(pg_temp.id('r_conf'),null,true);
select ok((select deleted_at is null from repayments where id=pg_temp.id('r_conf')),'Was-confirmed repayment does not immediate-delete after edit');
select is((select delete_proposed_by from repayments where id=pg_temp.id('r_conf')),'00000000-0000-0000-0000-000000000001'::uuid,'Delete proposed on repayment');
select throws_ok($$select respond_delete_repayment(pg_temp.id('r_conf'),'accept')$$,'P0001','Other member must respond','Proposer cannot accept own repayment delete');
select pg_temp.actor(2);
select respond_delete_repayment(pg_temp.id('r_conf'),'accept');
select ok((select deleted_at is not null from repayments where id=pg_temp.id('r_conf')),'Partner accepting repayment delete sets deleted_at');

-- P1-1: Abono & Ipon edit-then-delete bypass closed
select pg_temp.actor(1);
insert into fixture values('ab1',record_abono_entry('expense','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002','Lunch',20000,10000,'2026-11-10','')::text);
select pg_temp.actor(2);
select confirm_abono_entry(pg_temp.id('ab1'));
select edit_abono_entry(pg_temp.id('ab1'),null,null,null,30000,15000,null,null,false);
select edit_abono_entry(pg_temp.id('ab1'),null,null,null,null,null,null,null,true);
select ok((select deleted_at is null from abono_entries where id=pg_temp.id('ab1')),'Was-confirmed abono entry does not immediate-delete after edit');
select is((select delete_proposed_by from abono_entries where id=pg_temp.id('ab1')),'00000000-0000-0000-0000-000000000002'::uuid,'Abono delete proposed after edit');
select pg_temp.actor(1);
select respond_delete_abono_entry(pg_temp.id('ab1'),'accept');
select ok((select deleted_at is not null from abono_entries where id=pg_temp.id('ab1')),'Partner accepting abono delete sets deleted_at');

insert into fixture values('w1',create_wallet('Cash')::text);
insert into fixture values('g1',propose_savings_goal('Trip','flexible',pg_temp.id('w1'),'2026-11-10',null,null,null,100000,'2026-12-10')::text);
select pg_temp.actor(2);
select respond_savings_goal(pg_temp.id('g1'),'accept');
select pg_temp.actor(1);
insert into fixture values('sc1',record_savings_contribution(pg_temp.id('g1'),null,10000)::text);
select pg_temp.actor(2);
select confirm_savings_contribution(pg_temp.id('sc1'));
select edit_savings_contribution(pg_temp.id('sc1'),null,20000,false);
select edit_savings_contribution(pg_temp.id('sc1'),null,null,true);
select ok((select deleted_at is null from savings_contributions where id=pg_temp.id('sc1')),'Was-confirmed ipon contribution does not immediate-delete after edit');
select is((select delete_proposed_by from savings_contributions where id=pg_temp.id('sc1')),'00000000-0000-0000-0000-000000000002'::uuid,'Ipon delete proposed after edit');
select pg_temp.actor(1);
select respond_delete_savings_contribution(pg_temp.id('sc1'),'accept');
select ok((select deleted_at is not null from savings_contributions where id=pg_temp.id('sc1')),'Partner accepting ipon delete sets deleted_at');

select * from finish();
rollback;
