-- Donations: campaigns and an append-only ledger of gifts recorded by staff (no payment processor yet).
-- Gifts are inserted only through record_donation(), which assigns a sequential, gap-free receipt number per org per year.

create function donation_staff() returns setof uuid language sql stable as $$ select org_ids_for(array['owner', 'admin', 'finance']) $$;

create table campaigns (
  id uuid primary key default uuid_v7(),
  org_id uuid not null references organizations (id) on delete cascade,
  name text not null check (length(name) between 1 and 100),
  goal_cents int check (goal_cents is null or goal_cents between 1 and 1000000000),
  fund text not null default 'general' check (fund in ('general', 'zakat', 'sadaqah', 'ramadan', 'construction', 'emergency', 'other')),
  starts_on date,
  ends_on date,
  active boolean not null default true,
  created_by uuid references users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, name),
  unique (id, org_id),
  check (starts_on is null or ends_on is null or ends_on >= starts_on)
);
create index campaigns_org_idx on campaigns (org_id);

create table receipt_counters (org_id uuid not null references organizations (id) on delete cascade, year int not null, last_no int not null default 0, primary key (org_id, year));

create table donations (
  id uuid primary key default uuid_v7(),
  org_id uuid not null references organizations (id) on delete cascade,
  campaign_id uuid,
  fund text not null check (fund in ('general', 'zakat', 'sadaqah', 'ramadan', 'construction', 'emergency', 'other')),
  amount_cents int not null check (amount_cents <> 0 and abs(amount_cents) <= 1000000000),    -- refunds are negative rows
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  donated_on date not null,
  method text not null check (method in ('cash', 'check', 'bank', 'card', 'other')),
  donor_name text check (length(donor_name) <= 200),
  donor_email text check (donor_email is null or (donor_email = lower(donor_email) and length(donor_email) <= 254 and donor_email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$')),
  anonymous boolean not null default false,
  note text check (length(note) <= 500),
  receipt_no text not null,
  created_by uuid references users (id),
  created_at timestamptz not null default now(),
  unique (org_id, receipt_no),
  foreign key (campaign_id, org_id) references campaigns (id, org_id)
);
create index donations_org_idx on donations (org_id, donated_on desc);
create index donations_campaign_idx on donations (campaign_id);
create index donations_email_idx on donations (org_id, donor_email);

create trigger touch before update on campaigns for each row execute function touch_updated_at();

alter table campaigns enable row level security;        alter table campaigns force row level security;
alter table receipt_counters enable row level security; alter table receipt_counters force row level security;
alter table donations enable row level security;        alter table donations force row level security;
create policy camp_select on campaigns for select using (org_id in (select donation_staff()));
create policy camp_write on campaigns for all using (org_id in (select admin_orgs())) with check (org_id in (select admin_orgs()));
create policy deny_direct on receipt_counters for all using (false);
create policy don_select on donations for select using (org_id in (select donation_staff()));

grant select, insert, update, delete on campaigns to platform_app;
grant select on donations to platform_app;       -- no insert/update/delete: the ledger is written only by record_donation()

create function record_donation(p_org uuid, p_campaign uuid, p_fund text, p_amount int, p_currency text, p_date date, p_method text, p_name text, p_email text, p_anonymous boolean, p_note text)
returns table (id uuid, receipt_no text)
language plpgsql security definer set search_path = public as $$
declare v_role text := role_in_org(p_org); v_fund text := p_fund; v_year int := extract(year from p_date)::int; v_no int; v_id uuid; v_receipt text;
begin
  if current_user_id() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if v_role is null or v_role not in ('owner', 'admin', 'finance') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_campaign is not null then
    select c.fund into v_fund from campaigns c where c.id = p_campaign and c.org_id = p_org;
    if not found then raise exception 'no such campaign' using errcode = 'P0002'; end if;
    v_fund := coalesce(p_fund, v_fund);
  end if;
  v_fund := coalesce(v_fund, 'general');
  insert into receipt_counters (org_id, year, last_no) values (p_org, v_year, 1)
    on conflict (org_id, year) do update set last_no = receipt_counters.last_no + 1 returning last_no into v_no;
  v_receipt := v_year || '-' || lpad(v_no::text, 6, '0');
  insert into donations (org_id, campaign_id, fund, amount_cents, currency, donated_on, method, donor_name, donor_email, anonymous, note, receipt_no, created_by)
  values (p_org, p_campaign, v_fund, p_amount, coalesce(p_currency, 'USD'), p_date, p_method, nullif(trim(p_name), ''), lower(nullif(trim(p_email), '')), coalesce(p_anonymous, false), nullif(p_note, ''), v_receipt, current_user_id())
  returning donations.id into v_id;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data) values (p_org, current_user_id(), 'donation.record', 'donation', v_id, jsonb_build_object('receipt', v_receipt, 'amountCents', p_amount));
  return query select v_id, v_receipt;
end $$;

-- Public progress for a masjid's active campaigns: totals only, never donor information.
create function public_campaigns(p_slug text)
returns table (id uuid, name text, goal_cents int, raised_cents bigint, ends_on date)
language sql stable security definer set search_path = public as $$
  select c.id, c.name, c.goal_cents, coalesce((select sum(d.amount_cents) from donations d where d.campaign_id = c.id), 0)::bigint, c.ends_on
    from masjids m join campaigns c on c.org_id = m.org_id
   where m.slug = p_slug and c.active and (c.ends_on is null or c.ends_on >= current_date) and (c.starts_on is null or c.starts_on <= current_date)
   order by c.name
$$;

revoke all on function donation_staff(), record_donation(uuid, uuid, text, int, text, date, text, text, text, boolean, text), public_campaigns(text) from public;
grant execute on function donation_staff() to platform_app;   -- RLS policies call it as the signed-in user
grant execute on function record_donation(uuid, uuid, text, int, text, date, text, text, text, boolean, text), public_campaigns(text) to platform_app;
