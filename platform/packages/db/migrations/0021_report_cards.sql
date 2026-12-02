-- Report cards. Staff define a reporting period for a school (e.g. "Term 1", with dates). Teachers write a comment per student per class.
-- Publishing freezes a snapshot per student (attendance counts and scored grades inside the period, averages, comments): later corrections
-- to grades never rewrite a card that parents have already seen. Parents read published cards through the portal functions only.
create table report_periods (
  id uuid primary key default uuid_v7(),
  org_id uuid not null references organizations (id) on delete cascade,
  school_id uuid not null,
  name text not null check (length(name) between 1 and 100),
  starts_on date not null,
  ends_on date not null,
  published_at timestamptz,
  created_by uuid references users (id),
  created_at timestamptz not null default now(),
  check (ends_on >= starts_on),
  unique (id, org_id),
  unique (school_id, name),
  foreign key (school_id, org_id) references schools (id, org_id)
);
create index report_periods_org_idx on report_periods (org_id);

create table report_comments (
  period_id uuid not null,
  class_id uuid not null,
  student_id uuid not null,
  org_id uuid not null references organizations (id) on delete cascade,
  comment text not null check (length(comment) between 1 and 1000),
  written_by uuid references users (id),
  written_at timestamptz not null default now(),
  primary key (period_id, class_id, student_id),
  foreign key (period_id, org_id) references report_periods (id, org_id) on delete cascade,
  foreign key (class_id, org_id) references classes (id, org_id) on delete cascade,
  foreign key (student_id, org_id) references students (id, org_id) on delete cascade
);
create index report_comments_org_idx on report_comments (org_id);

create table report_cards (
  period_id uuid not null,
  student_id uuid not null,
  org_id uuid not null references organizations (id) on delete cascade,
  snapshot jsonb not null,
  published_at timestamptz not null default now(),
  primary key (period_id, student_id),
  foreign key (period_id, org_id) references report_periods (id, org_id) on delete cascade,
  foreign key (student_id, org_id) references students (id, org_id) on delete cascade
);
create index report_cards_org_idx on report_cards (org_id);
create index report_cards_student_idx on report_cards (student_id);

create function teaches_in_org(p_org uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from class_teachers where org_id = p_org and user_id = current_user_id())
$$;

alter table report_periods enable row level security;  alter table report_periods force row level security;
alter table report_comments enable row level security; alter table report_comments force row level security;
alter table report_cards enable row level security;    alter table report_cards force row level security;
create policy report_periods_select on report_periods for select using (org_id in (select school_staff()) or teaches_in_org(org_id));
create policy report_comments_select on report_comments for select using (org_id in (select school_staff()) or teaches_class(class_id));
create policy report_cards_select on report_cards for select using (org_id in (select school_staff()));
revoke all on report_periods, report_comments, report_cards from platform_app;
grant select on report_periods, report_comments, report_cards to platform_app;

create function create_report_period(p_school uuid, p_name text, p_start date, p_end date) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_id uuid;
begin
  select org_id into v_org from schools where id = p_school;
  if v_org is null then raise exception 'no such school' using errcode = 'P0002'; end if;
  perform assert_school_staff(v_org);
  insert into report_periods (org_id, school_id, name, starts_on, ends_on, created_by) values (v_org, p_school, trim(p_name), p_start, p_end, current_user_id()) returning id into v_id;
  insert into audit_log (org_id, actor_id, action, entity, entity_id) values (v_org, current_user_id(), 'report.period_create', 'report_period', v_id);
  return v_id;
end $$;

-- A teacher of the class (or staff) writes, replaces or (empty text) clears a comment, while the period is not yet published.
create function set_report_comment(p_period uuid, p_class uuid, p_student uuid, p_comment text) returns void
language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_school uuid; v_pub timestamptz; v_cschool uuid; v_text text := nullif(trim(coalesce(p_comment, '')), '');
begin
  select org_id, school_id, published_at into v_org, v_school, v_pub from report_periods where id = p_period;
  if v_org is null then raise exception 'no such period' using errcode = 'P0002'; end if;
  perform assert_class_grader(p_class);
  select school_id into v_cschool from classes where id = p_class and org_id = v_org;
  if v_cschool is null or v_cschool <> v_school then raise exception 'class is not in this school' using errcode = '23514'; end if;
  if v_pub is not null then raise exception 'the period is published' using errcode = '55000'; end if;
  if not exists (select 1 from class_students where class_id = p_class and student_id = p_student) then raise exception 'student is not in this class' using errcode = '23503'; end if;
  if v_text is null then delete from report_comments where period_id = p_period and class_id = p_class and student_id = p_student; return; end if;
  insert into report_comments (period_id, class_id, student_id, org_id, comment, written_by) values (p_period, p_class, p_student, v_org, left(v_text, 1000), current_user_id())
    on conflict (period_id, class_id, student_id) do update set comment = excluded.comment, written_by = excluded.written_by, written_at = now();
end $$;

-- Publish: one frozen snapshot per active student enrolled in a class of the school. Once only; serialised on the period row.
create function publish_report_period(p_period uuid) returns int
language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_pub timestamptz; n int;
begin
  select org_id into v_org from report_periods where id = p_period;
  if v_org is null then raise exception 'no such period' using errcode = 'P0002'; end if;
  perform assert_school_staff(v_org);
  select published_at into v_pub from report_periods where id = p_period for update;
  if v_pub is not null then raise exception 'already published' using errcode = '55000'; end if;
  insert into report_cards (period_id, student_id, org_id, snapshot)
  select p.id, s.id, p.org_id, jsonb_build_object(
    'student', jsonb_build_object('name', s.full_name, 'grade', s.grade),
    'school', sc.name,
    'period', jsonb_build_object('name', p.name, 'startsOn', p.starts_on, 'endsOn', p.ends_on),
    'classes', coalesce((select jsonb_agg(c.cls order by c.cls->>'name') from (
        select jsonb_build_object(
          'name', k.name,
          'attendance', (select jsonb_build_object('present', count(*) filter (where a.status = 'present'), 'late', count(*) filter (where a.status = 'late'),
                                                   'absent', count(*) filter (where a.status = 'absent'), 'excused', count(*) filter (where a.status = 'excused'))
                           from attendance a where a.class_id = k.id and a.student_id = s.id and a.on_date between p.starts_on and p.ends_on),
          'grades', coalesce((select jsonb_agg(jsonb_build_object('title', x.title, 'heldOn', x.held_on, 'score', g.score, 'max', x.max_points) order by x.held_on, x.title)
                                from grades g join assessments x on x.id = g.assessment_id
                               where g.class_id = k.id and g.student_id = s.id and g.score is not null and x.held_on between p.starts_on and p.ends_on), '[]'::jsonb),
          'averagePercent', (select round(sum(g.score) * 100 / sum(x.max_points), 1) from grades g join assessments x on x.id = g.assessment_id
                              where g.class_id = k.id and g.student_id = s.id and g.score is not null and x.held_on between p.starts_on and p.ends_on),
          'comment', (select rc.comment from report_comments rc where rc.period_id = p.id and rc.class_id = k.id and rc.student_id = s.id)
        ) as cls
          from class_students cs join classes k on k.id = cs.class_id where cs.student_id = s.id and k.school_id = p.school_id) c), '[]'::jsonb))
  from report_periods p join schools sc on sc.id = p.school_id
  join students s on s.org_id = p.org_id and s.school_id = p.school_id and s.status = 'active'
 where p.id = p_period and exists (select 1 from class_students cs join classes k on k.id = cs.class_id where cs.student_id = s.id and k.school_id = p.school_id);
  get diagnostics n = row_count;
  update report_periods set published_at = now() where id = p_period;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data) values (v_org, current_user_id(), 'report.publish', 'report_period', p_period, jsonb_build_object('cards', n));
  return n;
end $$;

-- A linked parent reads the published cards of their child (the frozen snapshots only).
create function portal_report_cards(p_student uuid) returns table (period_name text, published_at timestamptz, snapshot jsonb)
language plpgsql stable security definer set search_path = public as $$
begin
  if not portal_has_child(p_student) then raise exception 'not found' using errcode = 'P0002'; end if;
  return query select p.name, rc.published_at, rc.snapshot from report_cards rc join report_periods p on p.id = rc.period_id where rc.student_id = p_student order by p.ends_on desc, p.name;
end $$;

revoke all on function teaches_in_org(uuid), create_report_period(uuid, text, date, date), set_report_comment(uuid, uuid, uuid, text), publish_report_period(uuid), portal_report_cards(uuid) from public;
grant execute on function teaches_in_org(uuid), create_report_period(uuid, text, date, date), set_report_comment(uuid, uuid, uuid, text), publish_report_period(uuid), portal_report_cards(uuid) to platform_app;
