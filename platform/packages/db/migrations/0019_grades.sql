-- Grades: assessments (a quiz, a test, homework) per class and one score per student. Staff see and grade everything; a teacher grades and
-- sees only the classes they are assigned to. Writes go through checked functions.
create table assessments (
  id uuid primary key default uuid_v7(),
  org_id uuid not null references organizations (id) on delete cascade,
  class_id uuid not null,
  title text not null check (length(title) between 1 and 100),
  max_points numeric(7, 2) not null check (max_points > 0 and max_points <= 10000),
  held_on date not null,
  created_by uuid references users (id),
  created_at timestamptz not null default now(),
  unique (id, org_id),
  foreign key (class_id, org_id) references classes (id, org_id) on delete cascade
);
create index assessments_org_idx on assessments (org_id, held_on desc);
create index assessments_class_idx on assessments (class_id);

create table grades (
  assessment_id uuid not null,
  student_id uuid not null,
  org_id uuid not null references organizations (id) on delete cascade,
  class_id uuid not null,
  score numeric(7, 2) check (score is null or score >= 0),    -- null = not graded yet (or absent)
  note text check (length(note) <= 200),
  graded_by uuid references users (id),
  graded_at timestamptz not null default now(),
  primary key (assessment_id, student_id),
  foreign key (assessment_id, org_id) references assessments (id, org_id) on delete cascade,
  foreign key (student_id, org_id) references students (id, org_id) on delete cascade
);
create index grades_org_idx on grades (org_id);
create index grades_student_idx on grades (student_id);

alter table assessments enable row level security; alter table assessments force row level security;
alter table grades enable row level security;      alter table grades force row level security;
create policy assessments_select on assessments for select using (org_id in (select school_staff()) or teaches_class(class_id));
create policy grades_select on grades for select using (org_id in (select school_staff()) or teaches_class(class_id));
revoke all on assessments, grades from platform_app;
grant select on assessments, grades to platform_app;

-- The caller rule shared by the writes below: staff, or a teacher of the class. A caller with no role has a null role: test that first.
create function assert_class_grader(p_class uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_role text;
begin
  if current_user_id() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select org_id into v_org from classes where id = p_class;
  if v_org is null then raise exception 'no such class' using errcode = 'P0002'; end if;
  v_role := role_in_org(v_org);
  if v_role is null or not (v_role in ('owner', 'admin') or (v_role = 'teacher' and teaches_class(p_class))) then raise exception 'forbidden' using errcode = '42501'; end if;
  return v_org;
end $$;

create function create_assessment(p_class uuid, p_title text, p_max numeric, p_date date) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_org uuid := assert_class_grader(p_class); v_id uuid;
begin
  insert into assessments (org_id, class_id, title, max_points, held_on, created_by) values (v_org, p_class, trim(p_title), p_max, p_date, current_user_id()) returning id into v_id;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data) values (v_org, current_user_id(), 'assessment.create', 'assessment', v_id, jsonb_build_object('class', p_class, 'max', p_max));
  return v_id;
end $$;

-- Saves scores for one assessment (insert or correct), all rows or none. A null score clears it. Every student must be enrolled in the class.
create function set_grades(p_assessment uuid, p_rows jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare v_class uuid; v_max numeric; v_org uuid; r jsonb; n int := 0; v_student uuid; v_score numeric;
begin
  select class_id, max_points into v_class, v_max from assessments where id = p_assessment;
  if v_class is null then raise exception 'no such assessment' using errcode = 'P0002'; end if;
  v_org := assert_class_grader(v_class);
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 300 then raise exception 'bad rows' using errcode = '23514'; end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    begin v_student := (r->>'studentId')::uuid; exception when others then raise exception 'bad student' using errcode = '23514'; end;
    if jsonb_typeof(r->'score') not in ('number', 'null') and r ? 'score' then raise exception 'bad score' using errcode = '23514'; end if;
    v_score := nullif(r->>'score', '')::numeric;
    if v_score is not null and (v_score < 0 or v_score > v_max) then raise exception 'score outside 0 to the maximum' using errcode = '23514'; end if;
    if not exists (select 1 from class_students where class_id = v_class and student_id = v_student) then raise exception 'student is not in this class' using errcode = '23503'; end if;
    insert into grades (assessment_id, student_id, org_id, class_id, score, note, graded_by)
      values (p_assessment, v_student, v_org, v_class, round(v_score, 2), nullif(left(r->>'note', 200), ''), current_user_id())
      on conflict (assessment_id, student_id) do update set score = excluded.score, note = excluded.note, graded_by = excluded.graded_by, graded_at = now();
    n := n + 1;
  end loop;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data) values (v_org, current_user_id(), 'grades.set', 'assessment', p_assessment, jsonb_build_object('rows', n));
  return n;
end $$;

create function delete_assessment(p_assessment uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_class uuid; v_org uuid;
begin
  select class_id into v_class from assessments where id = p_assessment;
  if v_class is null then raise exception 'no such assessment' using errcode = 'P0002'; end if;
  v_org := assert_class_grader(v_class);
  delete from assessments where id = p_assessment;
  insert into audit_log (org_id, actor_id, action, entity, entity_id) values (v_org, current_user_id(), 'assessment.delete', 'assessment', p_assessment);
end $$;

revoke all on function assert_class_grader(uuid), create_assessment(uuid, text, numeric, date), set_grades(uuid, jsonb), delete_assessment(uuid) from public;
grant execute on function create_assessment(uuid, text, numeric, date), set_grades(uuid, jsonb), delete_assessment(uuid) to platform_app;
