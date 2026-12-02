-- Admissions: a school publishes an application page; guardians apply without an account; staff work the applications through
-- new -> contacted -> accepted -> enrolled. Enrolling creates the student, the guardian and the class place in one checked step.
alter table schools add column slug text check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) between 3 and 60);
create unique index schools_slug_key on schools (slug) where slug is not null;
alter table schools add column accepting_applications boolean not null default false;
alter table schools add constraint schools_accepting_needs_slug check (not accepting_applications or slug is not null);

create table applications (
  id uuid primary key default uuid_v7(),
  org_id uuid not null references organizations (id) on delete cascade,
  school_id uuid not null,
  child_name text not null check (length(child_name) between 1 and 200),
  date_of_birth date,
  grade text check (length(grade) <= 50),
  guardian_name text not null check (length(guardian_name) between 1 and 200),
  guardian_email text not null check (guardian_email = lower(guardian_email) and length(guardian_email) <= 254 and guardian_email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'),
  guardian_phone text check (length(guardian_phone) <= 40),
  notes text check (length(notes) <= 1000),
  status text not null default 'new' check (status in ('new', 'contacted', 'accepted', 'rejected', 'enrolled')),
  student_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (school_id, org_id) references schools (id, org_id),
  foreign key (student_id, org_id) references students (id, org_id)
);
create index applications_org_idx on applications (org_id, status, created_at desc);
create index applications_school_idx on applications (school_id);
create trigger touch before update on applications for each row execute function touch_updated_at();
alter table applications enable row level security; alter table applications force row level security;
create policy applications_select on applications for select using (org_id in (select school_staff()));
revoke all on applications from platform_app;
grant select on applications to platform_app;

create function assert_school_staff(p_org uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_role text := role_in_org(p_org);
begin
  if current_user_id() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'forbidden' using errcode = '42501'; end if;
end $$;

-- Public: is this school taking applications? (by its public address name)
create function public_admissions(p_slug text) returns table (school_name text, lang text)
language sql stable security definer set search_path = public as $$
  select s.name, s.notify_lang from schools s where s.slug = p_slug and s.accepting_applications
$$;

-- Public: submit an application. The same child and guardian email applying again while the first is still open is the same application.
create function submit_application(p_slug text, p_child text, p_dob date, p_grade text, p_gname text, p_gemail text, p_gphone text, p_notes text)
returns table (application_id uuid, created boolean, school_name text, lang text)
language plpgsql security definer set search_path = public as $$
declare v_school uuid; v_org uuid; v_sname text; v_lang text; v_id uuid; v_email text := lower(trim(p_gemail));
begin
  select s.id, s.org_id, s.name, s.notify_lang into v_school, v_org, v_sname, v_lang from schools s where s.slug = p_slug and s.accepting_applications;
  if v_school is null then raise exception 'not taking applications' using errcode = 'P0002'; end if;
  select a.id into v_id from applications a
   where a.school_id = v_school and a.status in ('new', 'contacted') and lower(a.child_name) = lower(trim(p_child)) and a.guardian_email = v_email;
  if v_id is not null then return query select v_id, false, v_sname, v_lang; return; end if;
  insert into applications (org_id, school_id, child_name, date_of_birth, grade, guardian_name, guardian_email, guardian_phone, notes)
    values (v_org, v_school, trim(p_child), p_dob, nullif(trim(p_grade), ''), trim(p_gname), v_email, nullif(trim(p_gphone), ''), nullif(trim(p_notes), '')) returning id into v_id;
  insert into audit_log (org_id, action, entity, entity_id) values (v_org, 'application.submit', 'application', v_id);
  return query select v_id, true, v_sname, v_lang;
end $$;

-- Staff move an application along. An enrolled application is final.
create function set_application_status(p_app uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_cur text;
begin
  select org_id, status into v_org, v_cur from applications where id = p_app;
  if v_org is null then raise exception 'no such application' using errcode = 'P0002'; end if;
  perform assert_school_staff(v_org);
  if p_status not in ('new', 'contacted', 'accepted', 'rejected') then raise exception 'bad status' using errcode = '23514'; end if;
  perform 1 from applications where id = p_app for update;
  select status into v_cur from applications where id = p_app;
  if v_cur = 'enrolled' then raise exception 'already enrolled' using errcode = '55000'; end if;
  update applications set status = p_status where id = p_app;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data) values (v_org, current_user_id(), 'application.status', 'application', p_app, jsonb_build_object('from', v_cur, 'to', p_status));
end $$;

-- Enrol an accepted application: creates the student (and the guardian as primary contact) and optionally a class place. Idempotent.
create function enroll_application(p_app uuid, p_class uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare a applications%rowtype; v_student uuid; v_class_school uuid;
begin
  select * into a from applications where id = p_app;
  if a.id is null then raise exception 'no such application' using errcode = 'P0002'; end if;
  perform assert_school_staff(a.org_id);
  select * into a from applications where id = p_app for update;
  if a.status = 'enrolled' then return a.student_id; end if;
  if a.status <> 'accepted' then raise exception 'only an accepted application can be enrolled' using errcode = '55000'; end if;
  if p_class is not null then
    select school_id into v_class_school from classes where id = p_class and org_id = a.org_id;
    if v_class_school is null or v_class_school <> a.school_id then raise exception 'class is not in this school' using errcode = '23514'; end if;
  end if;
  insert into students (org_id, school_id, full_name, date_of_birth, grade, created_by) values (a.org_id, a.school_id, a.child_name, a.date_of_birth, a.grade, current_user_id()) returning id into v_student;
  insert into guardians (org_id, student_id, full_name, phone, email, is_primary) values (a.org_id, v_student, a.guardian_name, a.guardian_phone, a.guardian_email, true);
  if p_class is not null then insert into class_students (class_id, student_id, org_id) values (p_class, v_student, a.org_id); end if;
  update applications set status = 'enrolled', student_id = v_student where id = p_app;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data) values (a.org_id, current_user_id(), 'application.enroll', 'application', p_app, jsonb_build_object('student', v_student));
  return v_student;
end $$;

revoke all on function assert_school_staff(uuid), public_admissions(text), submit_application(text, text, date, text, text, text, text, text), set_application_status(uuid, text), enroll_application(uuid, uuid) from public;
grant execute on function public_admissions(text), submit_application(text, text, date, text, text, text, text, text), set_application_status(uuid, text), enroll_application(uuid, uuid) to platform_app;
