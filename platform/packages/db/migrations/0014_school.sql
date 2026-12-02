-- School platform, slice 1: students, guardians, classes, teachers, enrolment, daily attendance.
-- Children's data: owners and admins ("school staff") see everything; a teacher sees only the classes they are assigned to and the
-- students in them; nobody else sees any of it. Every write that crosses tables goes through a checked function.

-- ---- a new role: teacher -------------------------------------------------------------------------------------------------
alter table memberships drop constraint memberships_role_check;
alter table memberships add constraint memberships_role_check check (role in ('owner', 'admin', 'finance', 'content', 'volunteer', 'teacher'));
alter table org_invites drop constraint org_invites_role_check;
alter table org_invites add constraint org_invites_role_check check (role in ('owner', 'admin', 'finance', 'content', 'volunteer', 'teacher'));

create or replace function member_orgs() returns setof uuid language sql stable as $$
  select org_ids_for(array['owner','admin','finance','content','volunteer','teacher'])
$$;
create or replace function role_in_org(p_org uuid) returns text
language sql stable security definer set search_path = public as $$
  select m.role from memberships m
   where m.user_id = current_user_id()
     and (m.org_id = p_org or m.org_id = (select parent_org_id from organizations where id = p_org))
   order by array_position(array['owner', 'admin', 'finance', 'content', 'volunteer', 'teacher'], m.role) limit 1
$$;
create or replace function set_member_role(p_org uuid, p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = public as $$
declare v_actor uuid := current_user_id(); v_role text := role_in_org(p_org); v_target text;
begin
  if v_actor is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_role not in ('owner', 'admin', 'finance', 'content', 'volunteer', 'teacher') then raise exception 'bad role' using errcode = '23514'; end if;
  select role into v_target from memberships where org_id = p_org and user_id = p_user;
  if v_target is null then raise exception 'no such member' using errcode = 'P0002'; end if;
  if (v_target = 'owner' or p_role = 'owner') and v_role <> 'owner' then raise exception 'only owners change owners' using errcode = '42501'; end if;
  if v_target = 'owner' and p_role <> 'owner'
     and (select count(*) from memberships where org_id = p_org and role = 'owner') <= 1 then
    raise exception 'an organisation needs at least one owner' using errcode = '55006';
  end if;
  update memberships set role = p_role where org_id = p_org and user_id = p_user;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data)
    values (p_org, v_actor, 'member.set_role', 'user', p_user, jsonb_build_object('from', v_target, 'to', p_role));
end $$;

-- ---- tables --------------------------------------------------------------------------------------------------------------
alter table schools add unique (id, org_id);
create function school_staff() returns setof uuid language sql stable as $$ select org_ids_for(array['owner', 'admin']) $$;

create table students (
  id uuid primary key default uuid_v7(),
  org_id uuid not null references organizations (id) on delete cascade,
  school_id uuid not null,
  full_name text not null check (length(full_name) between 1 and 200),
  date_of_birth date,
  grade text check (length(grade) <= 50),
  status text not null default 'active' check (status in ('active', 'withdrawn')),
  created_by uuid references users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, org_id),
  foreign key (school_id, org_id) references schools (id, org_id)
);
create index students_org_idx on students (org_id, full_name);
create index students_school_idx on students (school_id);
create trigger touch before update on students for each row execute function touch_updated_at();

create table guardians (
  id uuid primary key default uuid_v7(),
  org_id uuid not null references organizations (id) on delete cascade,
  student_id uuid not null,
  full_name text not null check (length(full_name) between 1 and 200),
  relationship text check (length(relationship) <= 50),
  phone text check (length(phone) <= 40),
  email text check (email is null or (email = lower(email) and length(email) <= 254 and email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$')),
  is_primary boolean not null default false,
  created_at timestamptz not null default now(),
  foreign key (student_id, org_id) references students (id, org_id) on delete cascade
);
create index guardians_org_idx on guardians (org_id);
create index guardians_student_idx on guardians (student_id);

create table classes (
  id uuid primary key default uuid_v7(),
  org_id uuid not null references organizations (id) on delete cascade,
  school_id uuid not null,
  name text not null check (length(name) between 1 and 100),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, org_id),
  unique (school_id, name),
  foreign key (school_id, org_id) references schools (id, org_id)
);
create index classes_org_idx on classes (org_id);
create trigger touch before update on classes for each row execute function touch_updated_at();

create table class_teachers (
  class_id uuid not null,
  org_id uuid not null references organizations (id) on delete cascade,
  user_id uuid not null references users (id) on delete cascade,
  primary key (class_id, user_id),
  foreign key (class_id, org_id) references classes (id, org_id) on delete cascade
);
create index class_teachers_org_idx on class_teachers (org_id);
create index class_teachers_user_idx on class_teachers (user_id);

create table class_students (
  class_id uuid not null,
  student_id uuid not null,
  org_id uuid not null references organizations (id) on delete cascade,
  enrolled_on date not null default current_date,
  primary key (class_id, student_id),
  foreign key (class_id, org_id) references classes (id, org_id) on delete cascade,
  foreign key (student_id, org_id) references students (id, org_id) on delete cascade
);
create index class_students_org_idx on class_students (org_id);
create index class_students_student_idx on class_students (student_id);

create table attendance (
  id uuid primary key default uuid_v7(),
  org_id uuid not null references organizations (id) on delete cascade,
  class_id uuid not null,
  student_id uuid not null,
  on_date date not null,
  status text not null check (status in ('present', 'absent', 'late', 'excused')),
  note text check (length(note) <= 300),
  recorded_by uuid references users (id),
  recorded_at timestamptz not null default now(),
  unique (class_id, student_id, on_date),
  foreign key (class_id, org_id) references classes (id, org_id) on delete cascade,
  foreign key (student_id, org_id) references students (id, org_id) on delete cascade
);
create index attendance_org_idx on attendance (org_id, on_date);
create index attendance_student_idx on attendance (student_id, on_date);

-- Helpers are definers so policies can use them without recursing through each other's policies.
create function teaches_class(p_class uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from class_teachers where class_id = p_class and user_id = current_user_id())
$$;
create function teaches_student(p_student uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from class_students cs join class_teachers ct on ct.class_id = cs.class_id
                  where cs.student_id = p_student and ct.user_id = current_user_id())
$$;

alter table students enable row level security;       alter table students force row level security;
alter table guardians enable row level security;      alter table guardians force row level security;
alter table classes enable row level security;        alter table classes force row level security;
alter table class_teachers enable row level security; alter table class_teachers force row level security;
alter table class_students enable row level security; alter table class_students force row level security;
alter table attendance enable row level security;     alter table attendance force row level security;

create policy students_select on students for select using (org_id in (select school_staff()) or teaches_student(id));
create policy students_insert on students for insert with check (org_id in (select school_staff()));
create policy students_update on students for update using (org_id in (select school_staff())) with check (org_id in (select school_staff()));
create policy guardians_select on guardians for select using (org_id in (select school_staff()) or teaches_student(student_id));
create policy guardians_write on guardians for all using (org_id in (select school_staff())) with check (org_id in (select school_staff()));
create policy classes_select on classes for select using (org_id in (select school_staff()) or teaches_class(id));
create policy classes_insert on classes for insert with check (org_id in (select school_staff()));
create policy classes_update on classes for update using (org_id in (select school_staff())) with check (org_id in (select school_staff()));
create policy class_teachers_select on class_teachers for select using (org_id in (select school_staff()) or user_id = current_user_id());
create policy class_students_select on class_students for select using (org_id in (select school_staff()) or teaches_class(class_id));
create policy attendance_select on attendance for select using (org_id in (select school_staff()) or teaches_class(class_id));

revoke all on students, guardians, classes, class_teachers, class_students, attendance from platform_app;
grant select, insert, update on students, classes to platform_app;       -- children are withdrawn, never deleted
grant select, insert, update, delete on guardians to platform_app;
grant select on class_teachers, class_students, attendance to platform_app;   -- written only by the functions below
grant select, insert, update, delete on schools to platform_app;

-- ---- checked writes ------------------------------------------------------------------------------------------------------
create function assign_class_teacher(p_class uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_role text; v_actor uuid := current_user_id(); v_target text;
begin
  if v_actor is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select org_id into v_org from classes where id = p_class;
  if v_org is null then raise exception 'no such class' using errcode = 'P0002'; end if;
  v_role := role_in_org(v_org);
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'forbidden' using errcode = '42501'; end if;
  select role into v_target from memberships where org_id = v_org and user_id = p_user;
  if v_target is null or v_target not in ('teacher', 'admin', 'owner') then raise exception 'not a teacher of this organisation' using errcode = '23514'; end if;
  insert into class_teachers (class_id, org_id, user_id) values (p_class, v_org, p_user) on conflict do nothing;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data) values (v_org, v_actor, 'class.teacher_add', 'class', p_class, jsonb_build_object('user', p_user));
end $$;

create function remove_class_teacher(p_class uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_role text; v_actor uuid := current_user_id();
begin
  if v_actor is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select org_id into v_org from classes where id = p_class;
  if v_org is null then raise exception 'no such class' using errcode = 'P0002'; end if;
  v_role := role_in_org(v_org);
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'forbidden' using errcode = '42501'; end if;
  delete from class_teachers where class_id = p_class and user_id = p_user;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data) values (v_org, v_actor, 'class.teacher_remove', 'class', p_class, jsonb_build_object('user', p_user));
end $$;

create function enrol_student(p_class uuid, p_student uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_role text; v_actor uuid := current_user_id(); v_school uuid; v_sschool uuid; v_status text;
begin
  if v_actor is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select org_id, school_id into v_org, v_school from classes where id = p_class;
  if v_org is null then raise exception 'no such class' using errcode = 'P0002'; end if;
  v_role := role_in_org(v_org);
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'forbidden' using errcode = '42501'; end if;
  select school_id, status into v_sschool, v_status from students where id = p_student and org_id = v_org;
  if v_sschool is null then raise exception 'no such student' using errcode = 'P0002'; end if;
  if v_sschool <> v_school then raise exception 'student belongs to another school' using errcode = '23514'; end if;
  if v_status <> 'active' then raise exception 'student is withdrawn' using errcode = '55000'; end if;
  insert into class_students (class_id, student_id, org_id) values (p_class, p_student, v_org) on conflict do nothing;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data) values (v_org, v_actor, 'class.enrol', 'class', p_class, jsonb_build_object('student', p_student));
end $$;

create function unenrol_student(p_class uuid, p_student uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_role text; v_actor uuid := current_user_id();
begin
  if v_actor is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select org_id into v_org from classes where id = p_class;
  if v_org is null then raise exception 'no such class' using errcode = 'P0002'; end if;
  v_role := role_in_org(v_org);
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'forbidden' using errcode = '42501'; end if;
  delete from class_students where class_id = p_class and student_id = p_student;   -- past attendance stays
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data) values (v_org, v_actor, 'class.unenrol', 'class', p_class, jsonb_build_object('student', p_student));
end $$;

-- Records one class's attendance for one day (insert or correct). Staff: any day up to tomorrow (time zones). A teacher of the class:
-- the last 30 days up to tomorrow. All rows or none; every student must be enrolled in the class.
create function set_attendance(p_class uuid, p_date date, p_rows jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_role text; v_actor uuid := current_user_id(); r jsonb; n int := 0; v_status text; v_student uuid;
begin
  if v_actor is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select org_id into v_org from classes where id = p_class;
  if v_org is null then raise exception 'no such class' using errcode = 'P0002'; end if;
  v_role := role_in_org(v_org);
  -- a caller with no role at all has v_role = null: the null test must come first, or the whole condition is null and nothing is raised
  if v_role is null or not (v_role in ('owner', 'admin') or (v_role = 'teacher' and teaches_class(p_class))) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_date is null or p_date > current_date + 1 then raise exception 'date is in the future' using errcode = '23514'; end if;
  if v_role not in ('owner', 'admin') and p_date < current_date - 30 then raise exception 'too long ago for a teacher to change' using errcode = '42501'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 300 then raise exception 'bad rows' using errcode = '23514'; end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    v_status := r->>'status';
    if v_status is null or v_status not in ('present', 'absent', 'late', 'excused') then raise exception 'bad status' using errcode = '23514'; end if;
    begin v_student := (r->>'studentId')::uuid; exception when others then raise exception 'bad student' using errcode = '23514'; end;
    if not exists (select 1 from class_students where class_id = p_class and student_id = v_student) then raise exception 'student is not in this class' using errcode = '23503'; end if;
    insert into attendance (org_id, class_id, student_id, on_date, status, note, recorded_by)
      values (v_org, p_class, v_student, p_date, v_status, nullif(left(r->>'note', 300), ''), v_actor)
      on conflict (class_id, student_id, on_date) do update set status = excluded.status, note = excluded.note, recorded_by = excluded.recorded_by, recorded_at = now();
    n := n + 1;
  end loop;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data) values (v_org, v_actor, 'attendance.set', 'class', p_class, jsonb_build_object('date', p_date, 'rows', n));
  return n;
end $$;

revoke all on function school_staff(), teaches_class(uuid), teaches_student(uuid), assign_class_teacher(uuid, uuid), remove_class_teacher(uuid, uuid), enrol_student(uuid, uuid), unenrol_student(uuid, uuid), set_attendance(uuid, date, jsonb) from public;
grant execute on function school_staff(), teaches_class(uuid), teaches_student(uuid) to platform_app;   -- policies call these as the signed-in user
grant execute on function assign_class_teacher(uuid, uuid), remove_class_teacher(uuid, uuid), enrol_student(uuid, uuid), unenrol_student(uuid, uuid), set_attendance(uuid, date, jsonb) to platform_app;
