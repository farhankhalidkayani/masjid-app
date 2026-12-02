-- Parent portal: a guardian (a person with an account, who is NOT a member of the school's organisation) sees their own children's
-- attendance, grades and fees. Access exists only through an explicit link: staff invite a guardian's email address; the guardian
-- accepts while signed in with a verified account on that same address. Parents have no policy on any school table: they read only
-- through the functions below, which check the link on every call.
create table portal_invites (
  id uuid primary key default uuid_v7(),
  org_id uuid not null references organizations (id) on delete cascade,
  guardian_id uuid not null references guardians (id) on delete cascade,
  email text not null check (email = lower(email)),
  token_hash text not null unique,
  invited_by uuid not null references users (id),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  created_at timestamptz not null default now()
);
create index portal_invites_org_idx on portal_invites (org_id);
create unique index portal_invites_open_key on portal_invites (guardian_id) where accepted_at is null;   -- one open invitation per guardian

create table portal_links (
  id uuid primary key default uuid_v7(),
  org_id uuid not null references organizations (id) on delete cascade,
  guardian_id uuid not null references guardians (id) on delete cascade,
  user_id uuid not null references users (id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (guardian_id, user_id)
);
create index portal_links_org_idx on portal_links (org_id);
create index portal_links_user_idx on portal_links (user_id);

alter table portal_invites enable row level security; alter table portal_invites force row level security;
alter table portal_links enable row level security;   alter table portal_links force row level security;
create policy portal_invites_select on portal_invites for select using (org_id in (select school_staff()));
create policy portal_links_select on portal_links for select using (org_id in (select school_staff()));
revoke all on portal_invites, portal_links from platform_app;
grant select on portal_invites, portal_links to platform_app;

-- Staff: invite a guardian (who must have an email address). Replaces an open invitation. Returns what the email needs.
create function create_portal_invite(p_guardian uuid, p_hash text, p_ttl_secs int)
returns table (email text, student_name text, school_name text)
language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_email text; v_student uuid; v_sname text; v_school text;
begin
  select g.org_id, g.email, g.student_id into v_org, v_email, v_student from guardians g where g.id = p_guardian;
  if v_org is null then raise exception 'no such guardian' using errcode = 'P0002'; end if;
  perform assert_school_staff(v_org);
  if v_email is null then raise exception 'the guardian has no email address' using errcode = '23514'; end if;
  select s.full_name, sc.name into v_sname, v_school from students s join schools sc on sc.id = s.school_id where s.id = v_student;
  delete from portal_invites where guardian_id = p_guardian and accepted_at is null;
  insert into portal_invites (org_id, guardian_id, email, token_hash, invited_by, expires_at) values (v_org, p_guardian, v_email, p_hash, current_user_id(), now() + make_interval(secs => p_ttl_secs));
  insert into audit_log (org_id, actor_id, action, entity, entity_id) values (v_org, current_user_id(), 'portal.invite', 'guardian', p_guardian);
  return query select v_email, v_sname, v_school;
end $$;

-- Staff: take a guardian's portal access away (links and any open invitation).
create function revoke_portal_access(p_guardian uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_org uuid;
begin
  select org_id into v_org from guardians where id = p_guardian;
  if v_org is null then raise exception 'no such guardian' using errcode = 'P0002'; end if;
  perform assert_school_staff(v_org);
  delete from portal_links where guardian_id = p_guardian;
  delete from portal_invites where guardian_id = p_guardian and accepted_at is null;
  insert into audit_log (org_id, actor_id, action, entity, entity_id) values (v_org, current_user_id(), 'portal.revoke', 'guardian', p_guardian);
end $$;

-- The signed-in parent redeems an invitation. Their account's VERIFIED email must be the invited one. Every failure is the same answer.
-- All guardian records with that email in the same organisation are linked (siblings), so one acceptance covers every child.
create function accept_portal_invite(p_hash text) returns int
language plpgsql security definer set search_path = public as $$
declare v_user uuid := current_user_id(); v_inv portal_invites%rowtype; n int;
begin
  if v_user is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select i.* into v_inv from portal_invites i
    join users u on u.email = i.email and u.id = v_user
    join credentials c on c.user_id = u.id and c.email_verified_at is not null
   where i.token_hash = p_hash and i.accepted_at is null and i.expires_at > now() for update of i;
  if v_inv.id is null then raise exception 'invalid invitation' using errcode = 'P0002'; end if;
  insert into portal_links (org_id, guardian_id, user_id) select g.org_id, g.id, v_user from guardians g where g.org_id = v_inv.org_id and g.email = v_inv.email on conflict do nothing;
  get diagnostics n = row_count;
  update portal_invites set accepted_at = now() where id = v_inv.id;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data) values (v_inv.org_id, v_user, 'portal.accept', 'guardian', v_inv.guardian_id, jsonb_build_object('linked', n));
  return n;
end $$;

-- ---- what a linked parent may read ---------------------------------------------------------------------------------------------------
create function portal_children() returns table (student_id uuid, full_name text, grade text, status text, school_name text, classes text[])
language sql stable security definer set search_path = public as $$
  select s.id, s.full_name, s.grade, s.status, sc.name,
         array(select k.name from class_students cs join classes k on k.id = cs.class_id where cs.student_id = s.id order by k.name)
    from students s join schools sc on sc.id = s.school_id
   where current_user_id() is not null and s.id in (select g.student_id from portal_links pl join guardians g on g.id = pl.guardian_id where pl.user_id = current_user_id())
   order by s.full_name
$$;

create function portal_has_child(p_student uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select current_user_id() is not null and exists (select 1 from portal_links pl join guardians g on g.id = pl.guardian_id where pl.user_id = current_user_id() and g.student_id = p_student)
$$;

-- One child's recent attendance, grades and fees. The caller must be linked to the child; nothing about other students is included.
create function portal_overview(p_student uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not portal_has_child(p_student) then raise exception 'not found' using errcode = 'P0002'; end if;
  return jsonb_build_object(
    'attendance', coalesce((select jsonb_agg(x order by x->>'date' desc) from (
        select jsonb_build_object('date', a.on_date, 'status', a.status, 'class', k.name, 'note', a.note) as x
          from attendance a join classes k on k.id = a.class_id where a.student_id = p_student and a.on_date >= current_date - 90 order by a.on_date desc limit 100) t), '[]'::jsonb),
    'grades', coalesce((select jsonb_agg(x order by x->>'heldOn' desc) from (
        select jsonb_build_object('title', s.title, 'class', k.name, 'heldOn', s.held_on, 'score', g.score, 'max', s.max_points) as x
          from grades g join assessments s on s.id = g.assessment_id join classes k on k.id = s.class_id where g.student_id = p_student and g.score is not null order by s.held_on desc limit 100) t), '[]'::jsonb),
    'fees', coalesce((select jsonb_agg(x order by x->>'dueOn') from (
        select jsonb_build_object('id', c.id, 'description', c.description, 'amountCents', c.amount_cents, 'currency', c.currency, 'dueOn', c.due_on,
               'paidCents', coalesce((select sum(p.amount_cents) from charge_payments p where p.charge_id = c.id), 0)::int,
               'status', case when c.voided_at is not null then 'void' when coalesce((select sum(p.amount_cents) from charge_payments p where p.charge_id = c.id), 0) >= c.amount_cents then 'paid' when c.due_on < current_date then 'overdue' else 'open' end) as x
          from charges c where c.student_id = p_student and c.voided_at is null order by c.due_on limit 100) t), '[]'::jsonb));
end $$;

-- For paying from the portal: the open balance of a charge that belongs to one of the caller's children (else no row).
create function portal_charge(p_charge uuid)
returns table (charge_id uuid, student_name text, description text, balance_cents int, currency text)
language sql stable security definer set search_path = public as $$
  select c.id, s.full_name, c.description,
         c.amount_cents - coalesce((select sum(p.amount_cents) from charge_payments p where p.charge_id = c.id), 0)::int, c.currency
    from charges c join students s on s.id = c.student_id
   where c.id = p_charge and c.voided_at is null and portal_has_child(c.student_id)
$$;

revoke all on function create_portal_invite(uuid, text, int), revoke_portal_access(uuid), accept_portal_invite(text), portal_children(), portal_has_child(uuid), portal_overview(uuid), portal_charge(uuid) from public;
grant execute on function create_portal_invite(uuid, text, int), revoke_portal_access(uuid), accept_portal_invite(text), portal_children(), portal_overview(uuid), portal_charge(uuid) to platform_app;
