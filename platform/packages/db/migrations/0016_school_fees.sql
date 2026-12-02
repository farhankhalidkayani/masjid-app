-- School fees: charges billed to students, an append-only payments ledger, private pay links for guardians.
-- Owners and admins only (teachers never see money). All writes go through the checked functions below.
create table charges (
  id uuid primary key default uuid_v7(),
  org_id uuid not null references organizations (id) on delete cascade,
  student_id uuid not null,
  description text not null check (length(description) between 1 and 200),
  amount_cents int not null check (amount_cents between 1 and 100000000),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  due_on date not null,
  voided_at timestamptz,
  pay_token_hash text unique,
  created_by uuid references users (id),
  created_at timestamptz not null default now(),
  unique (id, org_id),
  foreign key (student_id, org_id) references students (id, org_id)
);
create index charges_org_idx on charges (org_id, due_on);
create index charges_student_idx on charges (student_id);

create table charge_payments (
  id uuid primary key default uuid_v7(),
  org_id uuid not null references organizations (id) on delete cascade,
  charge_id uuid not null,
  amount_cents int not null check (amount_cents <> 0 and abs(amount_cents) <= 100000000),   -- refunds are negative rows
  method text not null check (method in ('cash', 'check', 'bank', 'card', 'other')),
  paid_on date not null,
  receipt_no text not null,
  external_ref text check (length(external_ref) <= 200),
  note text check (length(note) <= 300),
  created_by uuid references users (id),
  created_at timestamptz not null default now(),
  unique (org_id, receipt_no),
  foreign key (charge_id, org_id) references charges (id, org_id)
);
create index charge_payments_org_idx on charge_payments (org_id, paid_on);
create index charge_payments_charge_idx on charge_payments (charge_id);
create unique index charge_payments_ref_key on charge_payments (org_id, external_ref) where external_ref is not null;

alter table charges enable row level security;         alter table charges force row level security;
alter table charge_payments enable row level security; alter table charge_payments force row level security;
create policy charges_select on charges for select using (org_id in (select school_staff()));
create policy charge_payments_select on charge_payments for select using (org_id in (select school_staff()));
revoke all on charges, charge_payments from platform_app;
grant select on charges, charge_payments to platform_app;

create function assert_fee_staff(p_org uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_role text := role_in_org(p_org);
begin
  if current_user_id() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'forbidden' using errcode = '42501'; end if;
end $$;

-- Bill several students at once (a class roster, or one student). Every student must be an active student of this organisation.
create function create_charges(p_org uuid, p_students uuid[], p_description text, p_amount int, p_currency text, p_due date) returns int
language plpgsql security definer set search_path = public as $$
declare n int; v_actor uuid := current_user_id();
begin
  perform assert_fee_staff(p_org);
  if p_students is null or cardinality(p_students) < 1 or cardinality(p_students) > 300 then raise exception 'between 1 and 300 students' using errcode = '23514'; end if;
  if (select count(*) from students where org_id = p_org and status = 'active' and id = any (p_students)) <> (select count(distinct x) from unnest(p_students) x) then
    raise exception 'unknown or withdrawn student' using errcode = '23503';
  end if;
  insert into charges (org_id, student_id, description, amount_cents, currency, due_on, created_by)
    select p_org, x, trim(p_description), p_amount, coalesce(nullif(upper(p_currency), ''), 'USD'), p_due, v_actor from (select distinct unnest(p_students) as x) s;
  get diagnostics n = row_count;
  insert into audit_log (org_id, actor_id, action, entity, data) values (p_org, v_actor, 'charge.create', 'charge', jsonb_build_object('students', n, 'cents', p_amount, 'description', left(p_description, 100)));
  return n;
end $$;

create function void_charge(p_charge uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_org uuid;
begin
  select org_id into v_org from charges where id = p_charge;
  if v_org is null then raise exception 'no such charge' using errcode = 'P0002'; end if;
  perform assert_fee_staff(v_org);
  perform 1 from charges where id = p_charge for update;
  if exists (select 1 from charge_payments where charge_id = p_charge) then raise exception 'a charge with payments cannot be voided' using errcode = '55000'; end if;
  update charges set voided_at = coalesce(voided_at, now()), pay_token_hash = null where id = p_charge;
  insert into audit_log (org_id, actor_id, action, entity, entity_id) values (v_org, current_user_id(), 'charge.void', 'charge', p_charge);
end $$;

-- Staff record a payment (or, negative, a refund) of a charge. Receipts are gap-free per organisation per year, shared with donations.
create function record_charge_payment(p_charge uuid, p_amount int, p_method text, p_date date, p_note text) returns text
language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_cents int; v_void timestamptz; v_paid int; v_year int := extract(year from p_date)::int; v_no int; v_receipt text; v_id uuid;
begin
  select org_id, amount_cents, voided_at into v_org, v_cents, v_void from charges where id = p_charge;
  if v_org is null then raise exception 'no such charge' using errcode = 'P0002'; end if;
  perform assert_fee_staff(v_org);
  perform 1 from charges where id = p_charge for update;      -- serialises balance checks
  if v_void is not null then raise exception 'charge is void' using errcode = '55000'; end if;
  if p_amount is null or p_amount = 0 then raise exception 'invalid amount' using errcode = '23514'; end if;
  select coalesce(sum(amount_cents), 0) into v_paid from charge_payments where charge_id = p_charge;
  if p_amount > 0 and p_amount > v_cents - v_paid then raise exception 'more than the balance' using errcode = '23514'; end if;
  if p_amount < 0 and -p_amount > v_paid then raise exception 'more than was paid' using errcode = '23514'; end if;
  insert into receipt_counters (org_id, year, last_no) values (v_org, v_year, 1)
    on conflict (org_id, year) do update set last_no = receipt_counters.last_no + 1 returning last_no into v_no;
  v_receipt := v_year || '-' || lpad(v_no::text, 6, '0');
  insert into charge_payments (org_id, charge_id, amount_cents, method, paid_on, receipt_no, note, created_by)
    values (v_org, p_charge, p_amount, p_method, p_date, v_receipt, nullif(left(trim(p_note), 300), ''), current_user_id()) returning id into v_id;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data) values (v_org, current_user_id(), 'charge.payment', 'charge', p_charge, jsonb_build_object('receipt', v_receipt, 'cents', p_amount));
  return v_receipt;
end $$;

-- Staff issue (or replace) the private pay link of a charge: only the hash of the token is stored.
create function issue_pay_token(p_charge uuid, p_hash text) returns void
language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_void timestamptz;
begin
  select org_id, voided_at into v_org, v_void from charges where id = p_charge;
  if v_org is null then raise exception 'no such charge' using errcode = 'P0002'; end if;
  perform assert_fee_staff(v_org);
  if v_void is not null then raise exception 'charge is void' using errcode = '55000'; end if;
  update charges set pay_token_hash = p_hash where id = p_charge;
end $$;

-- The public pay page: found only by the secret token; shows only what a guardian needs to pay.
create function public_charge(p_hash text)
returns table (charge_id uuid, school_name text, student_name text, description text, amount_cents int, currency text, due_on date, balance_cents int)
language sql stable security definer set search_path = public as $$
  select c.id, sc.name, s.full_name, c.description, c.amount_cents, c.currency, c.due_on,
         c.amount_cents - coalesce((select sum(p.amount_cents) from charge_payments p where p.charge_id = c.id), 0)::int
    from charges c join students s on s.id = c.student_id join schools sc on sc.id = s.school_id
   where c.pay_token_hash = p_hash and c.voided_at is null
$$;

-- Webhook recording (no signed-in user; authenticity is the processor's signature). Idempotent per processor reference.
create function record_online_charge_payment(p_charge uuid, p_amount int, p_ref text) returns text
language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_year int := extract(year from current_date)::int; v_no int; v_receipt text;
begin
  if p_amount is null or p_amount <= 0 or p_amount > 100000000 then raise exception 'invalid amount' using errcode = '23514'; end if;
  if p_ref is null or p_ref = '' then raise exception 'reference required' using errcode = '23514'; end if;
  select org_id into v_org from charges where id = p_charge;   -- a void or fully paid charge still records money that really arrived
  if v_org is null then raise exception 'no such charge' using errcode = 'P0002'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_org::text || p_ref, 0));
  select receipt_no into v_receipt from charge_payments where org_id = v_org and external_ref = p_ref;
  if found then return v_receipt; end if;
  insert into receipt_counters (org_id, year, last_no) values (v_org, v_year, 1)
    on conflict (org_id, year) do update set last_no = receipt_counters.last_no + 1 returning last_no into v_no;
  v_receipt := v_year || '-' || lpad(v_no::text, 6, '0');
  insert into charge_payments (org_id, charge_id, amount_cents, method, paid_on, receipt_no, external_ref, note)
    values (v_org, p_charge, p_amount, 'card', current_date, v_receipt, p_ref, 'Online payment');
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data) values (v_org, null, 'charge.online_payment', 'charge', p_charge, jsonb_build_object('receipt', v_receipt, 'ref', p_ref));
  return v_receipt;
end $$;

-- A refund notice carries the processor charge's running total; only the unrecorded part becomes a negative row.
create function record_online_charge_refund(p_charge uuid, p_stripe_charge text, p_total int) returns int
language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_year int := extract(year from current_date)::int; v_no int; v_receipt text; v_done int; v_delta int;
begin
  if p_total is null or p_total <= 0 or p_stripe_charge is null or p_stripe_charge = '' then raise exception 'invalid refund' using errcode = '23514'; end if;
  select org_id into v_org from charges where id = p_charge;
  if v_org is null then raise exception 'no such charge' using errcode = 'P0002'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_org::text || 'refund:' || p_stripe_charge, 0));
  select coalesce(-sum(amount_cents), 0) into v_done from charge_payments where org_id = v_org and starts_with(external_ref, 'refund:' || p_stripe_charge || ':');
  v_delta := p_total - v_done;
  if v_delta <= 0 then return 0; end if;
  insert into receipt_counters (org_id, year, last_no) values (v_org, v_year, 1)
    on conflict (org_id, year) do update set last_no = receipt_counters.last_no + 1 returning last_no into v_no;
  v_receipt := v_year || '-' || lpad(v_no::text, 6, '0');
  insert into charge_payments (org_id, charge_id, amount_cents, method, paid_on, receipt_no, external_ref, note)
    values (v_org, p_charge, -v_delta, 'card', current_date, v_receipt, 'refund:' || p_stripe_charge || ':' || p_total, 'Online refund');
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data) values (v_org, null, 'charge.online_refund', 'charge', p_charge, jsonb_build_object('receipt', v_receipt, 'cents', v_delta));
  return v_delta;
end $$;

revoke all on function assert_fee_staff(uuid), create_charges(uuid, uuid[], text, int, text, date), void_charge(uuid), record_charge_payment(uuid, int, text, date, text), issue_pay_token(uuid, text),
  public_charge(text), record_online_charge_payment(uuid, int, text), record_online_charge_refund(uuid, text, int) from public;
grant execute on function create_charges(uuid, uuid[], text, int, text, date), void_charge(uuid), record_charge_payment(uuid, int, text, date, text), issue_pay_token(uuid, text),
  public_charge(text), record_online_charge_payment(uuid, int, text), record_online_charge_refund(uuid, text, int) to platform_app;
