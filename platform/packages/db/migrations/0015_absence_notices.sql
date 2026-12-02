-- Emailing guardians when a child is marked absent. Opt-in per school. Each absence is emailed at most once ("claimed" before sending,
-- released again if sending fails), and only for today and yesterday, so correcting an old day never mails parents.
alter table schools add column notify_absent boolean not null default false;
alter table schools add column notify_lang text not null default 'en' check (notify_lang in ('en', 'ar', 'ur'));
alter table attendance add column notified_at timestamptz;

-- Same caller rule as set_attendance: staff, or a teacher of the class. Returns what to send; rows with no guardian email are left unclaimed.
create function claim_absence_notices(p_class uuid, p_date date, p_limit int)
returns table (attendance_id uuid, student_name text, class_name text, school_name text, lang text, emails text[])
language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_role text;
begin
  if current_user_id() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select org_id into v_org from classes where id = p_class;
  if v_org is null then raise exception 'no such class' using errcode = 'P0002'; end if;
  v_role := role_in_org(v_org);
  if v_role is null or not (v_role in ('owner', 'admin') or (v_role = 'teacher' and teaches_class(p_class))) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_date is null or p_date < current_date - 1 or p_date > current_date + 1 then return; end if;
  return query
  with due as (
    select a.id as aid, s.full_name as sname, k.name as kname, sc.name as scname, sc.notify_lang as lang,
           array(select distinct g.email from guardians g where g.student_id = a.student_id and g.email is not null order by 1) as emails
      from attendance a join students s on s.id = a.student_id join classes k on k.id = a.class_id join schools sc on sc.id = k.school_id
     where a.class_id = p_class and a.on_date = p_date and a.status = 'absent' and a.notified_at is null and sc.notify_absent
     order by a.id limit greatest(1, least(coalesce(p_limit, 100), 200)) for update of a skip locked
  ), claimed as (
    update attendance a set notified_at = now() from due where a.id = due.aid and a.notified_at is null and cardinality(due.emails) > 0 returning a.id as cid
  )
  select due.aid, due.sname, due.kname, due.scname, due.lang, due.emails from due join claimed on claimed.cid = due.aid;
end $$;

-- A send failed: make the absence eligible again (the next save retries).
create function release_absence_notices(p_ids uuid[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  if current_user_id() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  update attendance a set notified_at = null
   where a.id = any (p_ids) and a.notified_at is not null
     and (role_in_org(a.org_id) in ('owner', 'admin') or (role_in_org(a.org_id) = 'teacher' and teaches_class(a.class_id)));
end $$;

revoke all on function claim_absence_notices(uuid, date, int), release_absence_notices(uuid[]) from public;
grant execute on function claim_absence_notices(uuid, date, int), release_absence_notices(uuid[]) to platform_app;
