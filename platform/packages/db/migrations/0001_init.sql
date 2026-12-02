-- Tenancy model (ARCHITECTURE.md section 3): every tenant row carries org_id and is protected by RLS.
-- The app sets `app.user_id` per transaction (see src/index.ts withUser); policies read it.

do $$ begin
  if not exists (select from pg_roles where rolname = 'platform_app') then create role platform_app nologin; end if;
end $$;

-- UUID v7 (time-ordered), until Postgres 18's built-in uuidv7().
create function uuid_v7() returns uuid language sql volatile as $$
  select encode(set_bit(set_bit(
    overlay(uuid_send(gen_random_uuid()) placing substring(int8send((extract(epoch from clock_timestamp()) * 1000)::bigint) from 3) from 1 for 6),
    52, 1), 53, 1), 'hex')::uuid
$$;

create function touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

create function current_user_id() returns uuid language sql stable as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;

-- Tables ------------------------------------------------------------------

create table users (
  id uuid primary key default uuid_v7(),
  email text not null check (email = lower(email) and position('@' in email) > 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index users_email_key on users (email);

create table organizations (
  id uuid primary key default uuid_v7(),
  parent_org_id uuid references organizations (id),  -- regional/umbrella parent
  name text not null check (length(name) between 1 and 200),
  created_by uuid references users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index organizations_parent_idx on organizations (parent_org_id);

create table memberships (
  id uuid primary key default uuid_v7(),
  org_id uuid not null references organizations (id) on delete cascade,
  user_id uuid not null references users (id) on delete cascade,
  role text not null check (role in ('owner', 'admin', 'finance', 'content', 'volunteer')),
  created_by uuid references users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, user_id)
);
create index memberships_user_idx on memberships (user_id);

create table masjids (
  id uuid primary key default uuid_v7(),
  org_id uuid not null references organizations (id) on delete cascade,
  name text not null check (length(name) between 1 and 200),
  slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  time_zone text not null,  -- IANA
  calc_method text not null default 'NorthAmerica' check (calc_method in (
    'MuslimWorldLeague','Egyptian','Karachi','UmmAlQura','Dubai','MoonsightingCommittee',
    'NorthAmerica','Kuwait','Qatar','Singapore','Tehran','Turkey')),
  asr_method text not null default 'standard' check (asr_method in ('standard', 'hanafi')),
  created_by uuid references users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index masjids_slug_key on masjids (slug);
create index masjids_org_idx on masjids (org_id);

create table schools (
  id uuid primary key default uuid_v7(),
  org_id uuid not null references organizations (id) on delete cascade,
  name text not null check (length(name) between 1 and 200),
  created_by uuid references users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index schools_org_idx on schools (org_id);

create table audit_log (  -- append-only: no UPDATE/DELETE policy or grant
  id uuid primary key default uuid_v7(),
  org_id uuid not null references organizations (id) on delete cascade,
  actor_id uuid references users (id),
  action text not null,
  entity text not null,
  entity_id uuid,
  data jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index audit_log_org_idx on audit_log (org_id, created_at desc);

create trigger touch before update on users for each row execute function touch_updated_at();
create trigger touch before update on organizations for each row execute function touch_updated_at();
create trigger touch before update on memberships for each row execute function touch_updated_at();
create trigger touch before update on masjids for each row execute function touch_updated_at();
create trigger touch before update on schools for each row execute function touch_updated_at();

-- Access helpers. SECURITY DEFINER so they read memberships without recursing into its own policy.
-- A membership in a parent org also grants access to its direct children (regional portal).
-- ponytail: one level of parent/child; use a recursive CTE if deeper hierarchies appear.
create function org_ids_for(roles text[]) returns setof uuid
language sql stable security definer set search_path = public as $$
  select m.org_id from memberships m where m.user_id = current_user_id() and m.role = any (roles)
  union
  select o.id from organizations o join memberships m on m.org_id = o.parent_org_id
   where m.user_id = current_user_id() and m.role = any (roles)
$$;
create function member_orgs() returns setof uuid language sql stable as $$
  select org_ids_for(array['owner','admin','finance','content','volunteer'])
$$;
create function admin_orgs() returns setof uuid language sql stable as $$
  select org_ids_for(array['owner','admin'])
$$;

-- Creating an org must also make the caller its owner, which RLS alone cannot express.
create function create_organization(p_name text, p_parent uuid default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_user uuid := current_user_id(); v_org uuid;
begin
  if v_user is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if p_parent is not null and p_parent not in (select org_ids_for(array['owner','admin'])) then
    raise exception 'not allowed to create under this parent' using errcode = '42501';
  end if;
  insert into organizations (name, parent_org_id, created_by) values (p_name, p_parent, v_user) returning id into v_org;
  insert into memberships (org_id, user_id, role, created_by) values (v_org, v_user, 'owner', v_user);
  insert into audit_log (org_id, actor_id, action, entity, entity_id) values (v_org, v_user, 'create', 'organization', v_org);
  return v_org;
end $$;

-- Row-level security -------------------------------------------------------

alter table users enable row level security;         alter table users force row level security;
alter table organizations enable row level security; alter table organizations force row level security;
alter table memberships enable row level security;   alter table memberships force row level security;
alter table masjids enable row level security;       alter table masjids force row level security;
alter table schools enable row level security;       alter table schools force row level security;
alter table audit_log enable row level security;     alter table audit_log force row level security;

create policy users_select on users for select
  using (id = current_user_id() or id in (select user_id from memberships where org_id in (select member_orgs())));
create policy users_update on users for update using (id = current_user_id()) with check (id = current_user_id());
-- No insert policy: sign-up goes through the auth module's privileged path.

create policy org_select on organizations for select using (id in (select member_orgs()));
create policy org_update on organizations for update using (id in (select admin_orgs())) with check (id in (select admin_orgs()));
-- No insert/delete policy: create_organization() inserts; deletion is a deliberate admin operation.

create policy memberships_select on memberships for select using (org_id in (select member_orgs()));
create policy memberships_write on memberships for all using (org_id in (select admin_orgs())) with check (org_id in (select admin_orgs()));

-- ponytail: only owner/admin write masjids/schools; refine so `content` can edit prayer times.
create policy masjids_select on masjids for select using (org_id in (select member_orgs()));
create policy masjids_write on masjids for all using (org_id in (select admin_orgs())) with check (org_id in (select admin_orgs()));
create policy schools_select on schools for select using (org_id in (select member_orgs()));
create policy schools_write on schools for all using (org_id in (select admin_orgs())) with check (org_id in (select admin_orgs()));

create policy audit_select on audit_log for select using (org_id in (select admin_orgs()));
create policy audit_insert on audit_log for insert with check (org_id in (select member_orgs()) and actor_id = current_user_id());

-- Grants -------------------------------------------------------------------

revoke all on all tables in schema public from public;
grant usage on schema public to platform_app;
grant select, insert, update, delete on users, organizations, memberships, masjids, schools to platform_app;
grant select, insert on audit_log to platform_app;
grant execute on function create_organization(text, uuid), current_user_id(), uuid_v7() to platform_app;
