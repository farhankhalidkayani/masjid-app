-- Reminders for overdue fees. A school opts in; a scheduled job (or staff, by button) claims the overdue charges that have not been
-- reminded in the last 7 days. Claiming is atomic (parallel runs and parallel instances never remind twice) and issues a fresh pay link
-- in the same step: only its hash is stored, the plain token goes back to the caller once, for the email.
alter table schools add column remind_overdue boolean not null default false;
alter table charges add column reminded_at timestamptz;

-- p_org null = the scheduled job (no signed-in user allowed); p_org set = staff of that organisation ("send reminders now": ignores the school's opt-in).
create function claim_fee_reminders(p_org uuid, p_limit int)
returns table (charge_id uuid, token text, student_name text, school_name text, lang text, description text, balance_cents int, currency text, due_on date, emails text[])
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
begin
  if p_org is null then
    if current_user_id() is not null then raise exception 'the scheduled job runs without a user' using errcode = '42501'; end if;
  else
    perform assert_fee_staff(p_org);
  end if;
  return query
  with due as (
    select c.id as cid, c.org_id as oid, s.full_name as sname, sc.name as scname, sc.notify_lang as lang, c.description as descr, c.currency as cur, c.due_on as due,
           c.amount_cents - coalesce((select sum(p.amount_cents) from charge_payments p where p.charge_id = c.id), 0)::int as bal,
           array(select distinct g.email from guardians g where g.student_id = s.id and g.email is not null order by 1) as emails
      from charges c join students s on s.id = c.student_id join schools sc on sc.id = s.school_id
     where c.voided_at is null and s.status = 'active' and c.due_on < current_date
       and (c.reminded_at is null or c.reminded_at < now() - interval '7 days')
       and (p_org is null or c.org_id = p_org) and (p_org is not null or sc.remind_overdue)
     order by c.due_on, c.id limit greatest(1, least(coalesce(p_limit, 100), 200)) for update of c skip locked
  ), todo as (
    select cid, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '') as tok from due where bal > 0 and cardinality(emails) > 0
  ), claimed as (
    update charges c set reminded_at = now(), pay_token_hash = encode(sha256(convert_to(todo.tok, 'utf8')), 'hex')
      from todo where c.id = todo.cid and (c.reminded_at is null or c.reminded_at < now() - interval '7 days') returning c.id as cid2, c.org_id as oid2, todo.tok as tok
  ), logged as (
    insert into audit_log (org_id, actor_id, action, entity, entity_id) select oid2, current_user_id(), 'charge.reminder', 'charge', cid2 from claimed returning 1
  )
  select due.cid, claimed.tok, due.sname, due.scname, due.lang, due.descr, due.bal, due.cur, due.due, due.emails from due join claimed on claimed.cid2 = due.cid;
end $$;

-- A send failed: make the charge eligible again (the next run retries it).
create function release_fee_reminders(p_ids uuid[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  update charges c set reminded_at = null
   where c.id = any (p_ids) and c.reminded_at is not null
     and (current_user_id() is null or role_in_org(c.org_id) in ('owner', 'admin'));
end $$;

revoke all on function claim_fee_reminders(uuid, int), release_fee_reminders(uuid[]) from public;
grant execute on function claim_fee_reminders(uuid, int), release_fee_reminders(uuid[]) to platform_app;
