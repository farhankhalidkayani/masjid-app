-- Membership: categories, member records (with an approval workflow), and a manual payments ledger.
-- Personal data: only owner, admin and finance can read it. Status changes go through checked functions (column grants below).

create function membership_readers() returns setof uuid language sql stable as $$
  select org_ids_for(array['owner', 'admin', 'finance'])
$$;

create table membership_categories (
  id uuid primary key default uuid_v7(),
  org_id uuid not null references organizations (id) on delete cascade,
  name text not null check (length(name) between 1 and 100),
  kind text not null check (kind in ('individual', 'family', 'group')),
  fee_cents int not null default 0 check (fee_cents between 0 and 10000000),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  period text not null default 'year' check (period in ('year', 'month', 'once', 'none')),
  active boolean not null default true,
  created_by uuid references users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, name),
  unique (id, org_id)
);
create index membership_categories_org_idx on membership_categories (org_id);

create table member_records (
  id uuid primary key default uuid_v7(),
  org_id uuid not null references organizations (id) on delete cascade,
  category_id uuid not null,
  full_name text not null check (length(full_name) between 1 and 200),
  email text check (email is null or (email = lower(email) and length(email) <= 254 and email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$')),
  phone text check (length(phone) <= 40),
  household_size int not null default 1 check (household_size between 1 and 30),
  status text not null default 'pending' check (status in ('pending', 'active', 'expired', 'cancelled')),
  started_on date,
  renews_on date,
  notes text not null default '' check (length(notes) <= 1000),
  source text not null default 'admin' check (source in ('admin', 'online')),
  created_by uuid references users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, org_id),
  foreign key (category_id, org_id) references membership_categories (id, org_id)
);
create index member_records_org_idx on member_records (org_id, status);
create index member_records_email_idx on member_records (org_id, email);

create table member_payments (                  -- append-only: corrections are new (negative) rows
  id uuid primary key default uuid_v7(),
  org_id uuid not null references organizations (id) on delete cascade,
  member_id uuid not null,
  amount_cents int not null check (amount_cents <> 0 and abs(amount_cents) <= 100000000),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  paid_on date not null default current_date,
  method text not null check (method in ('cash', 'check', 'bank', 'other')),
  reference text check (length(reference) <= 100),
  created_by uuid references users (id),
  created_at timestamptz not null default now(),
  foreign key (member_id, org_id) references member_records (id, org_id) on delete cascade
);
create index member_payments_org_idx on member_payments (org_id);
create index member_payments_member_idx on member_payments (member_id, paid_on desc);

create trigger touch before update on membership_categories for each row execute function touch_updated_at();
create trigger touch before update on member_records for each row execute function touch_updated_at();

alter table membership_categories enable row level security; alter table membership_categories force row level security;
alter table member_records enable row level security;        alter table member_records force row level security;
alter table member_payments enable row level security;       alter table member_payments force row level security;

create policy cat_select on membership_categories for select using (org_id in (select membership_readers()));
create policy cat_write on membership_categories for all using (org_id in (select admin_orgs())) with check (org_id in (select admin_orgs()));
create policy mem_select on member_records for select using (org_id in (select membership_readers()));
create policy mem_update on member_records for update using (org_id in (select admin_orgs())) with check (org_id in (select admin_orgs()));
create policy mem_delete on member_records for delete using (org_id in (select admin_orgs()));
create policy pay_select on member_payments for select using (org_id in (select membership_readers()));
create policy pay_insert on member_payments for insert with check (org_id in (select membership_readers()) and created_by = current_user_id());

grant select, insert, update, delete on membership_categories to platform_app;
grant select, delete on member_records to platform_app;
grant update (category_id, full_name, email, phone, household_size, notes) on member_records to platform_app;   -- NOT status, renews_on, started_on
grant select, insert on member_payments to platform_app;                                                          -- no update/delete: a ledger

-- Checked lifecycle -----------------------------------------------------------------------------------------------

create function assert_membership_admin(p_org uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_role text := role_in_org(p_org);
begin
  if current_user_id() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'forbidden' using errcode = '42501'; end if;
end $$;

create function create_member(p_org uuid, p_category uuid, p_name text, p_email text, p_phone text, p_household int, p_notes text, p_renews_on date)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform assert_membership_admin(p_org);
  if not exists (select 1 from membership_categories where id = p_category and org_id = p_org and active) then raise exception 'no such category' using errcode = 'P0002'; end if;
  insert into member_records (org_id, category_id, full_name, email, phone, household_size, notes, status, started_on, renews_on, source, created_by)
  values (p_org, p_category, p_name, lower(nullif(p_email, '')), nullif(p_phone, ''), coalesce(p_household, 1), coalesce(p_notes, ''), 'active', current_date, p_renews_on, 'admin', current_user_id())
  returning id into v_id;
  insert into audit_log (org_id, actor_id, action, entity, entity_id) values (p_org, current_user_id(), 'member.create', 'member', v_id);
  return v_id;
end $$;

create function approve_member(p_org uuid, p_member uuid, p_renews_on date) returns void
language plpgsql security definer set search_path = public as $$
declare v_status text;
begin
  perform assert_membership_admin(p_org);
  select status into v_status from member_records where id = p_member and org_id = p_org for update;
  if v_status is null then raise exception 'no such member' using errcode = 'P0002'; end if;
  if v_status <> 'pending' then raise exception 'only pending applications can be approved' using errcode = '55000'; end if;
  update member_records set status = 'active', started_on = coalesce(started_on, current_date), renews_on = p_renews_on where id = p_member;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data) values (p_org, current_user_id(), 'member.approve', 'member', p_member, jsonb_build_object('renewsOn', p_renews_on));
end $$;

create function renew_member(p_org uuid, p_member uuid, p_renews_on date) returns void
language plpgsql security definer set search_path = public as $$
declare v_status text;
begin
  perform assert_membership_admin(p_org);
  select status into v_status from member_records where id = p_member and org_id = p_org for update;
  if v_status is null then raise exception 'no such member' using errcode = 'P0002'; end if;
  if v_status = 'pending' then raise exception 'approve the application first' using errcode = '55000'; end if;
  if p_renews_on is null or p_renews_on <= current_date then raise exception 'renewal date must be in the future' using errcode = '23514'; end if;
  update member_records set status = 'active', renews_on = p_renews_on where id = p_member;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data) values (p_org, current_user_id(), 'member.renew', 'member', p_member, jsonb_build_object('from', v_status, 'renewsOn', p_renews_on));
end $$;

create function cancel_member(p_org uuid, p_member uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_status text;
begin
  perform assert_membership_admin(p_org);
  select status into v_status from member_records where id = p_member and org_id = p_org for update;
  if v_status is null then raise exception 'no such member' using errcode = 'P0002'; end if;
  if v_status = 'cancelled' then raise exception 'already cancelled' using errcode = '55000'; end if;
  update member_records set status = 'cancelled' where id = p_member;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data) values (p_org, current_user_id(), 'member.cancel', 'member', p_member, jsonb_build_object('from', v_status));
end $$;

-- Public sign-up: no identity. Only active categories of the masjid's organisation; creates a PENDING application.
create function public_membership_categories(p_slug text)
returns table (id uuid, name text, kind text, fee_cents int, currency text, period text)
language sql stable security definer set search_path = public as $$
  select c.id, c.name, c.kind, c.fee_cents, c.currency, c.period
    from masjids m join membership_categories c on c.org_id = m.org_id
   where m.slug = p_slug and c.active order by c.name
$$;

create function public_membership_signup(p_slug text, p_category uuid, p_name text, p_email text, p_phone text, p_household int)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_id uuid; v_email text := lower(nullif(trim(p_email), ''));
begin
  select m.org_id into v_org from masjids m where m.slug = p_slug;
  if v_org is null or not exists (select 1 from membership_categories where id = p_category and org_id = v_org and active) then
    raise exception 'no such category' using errcode = 'P0002';
  end if;
  -- the same person applying twice is one application
  select id into v_id from member_records where org_id = v_org and category_id = p_category and status = 'pending' and email is not distinct from v_email and v_email is not null;
  if v_id is not null then return v_id; end if;
  insert into member_records (org_id, category_id, full_name, email, phone, household_size, status, source)
  values (v_org, p_category, trim(p_name), v_email, nullif(trim(p_phone), ''), coalesce(p_household, 1), 'pending', 'online') returning id into v_id;
  insert into audit_log (org_id, action, entity, entity_id) values (v_org, 'member.signup', 'member', v_id);
  return v_id;
end $$;

revoke all on function assert_membership_admin(uuid), create_member(uuid, uuid, text, text, text, int, text, date), approve_member(uuid, uuid, date), renew_member(uuid, uuid, date),
  cancel_member(uuid, uuid), public_membership_categories(text), public_membership_signup(text, uuid, text, text, text, int) from public;
grant execute on function create_member(uuid, uuid, text, text, text, int, text, date), approve_member(uuid, uuid, date), renew_member(uuid, uuid, date), cancel_member(uuid, uuid),
  public_membership_categories(text), public_membership_signup(text, uuid, text, text, text, int) to platform_app;
