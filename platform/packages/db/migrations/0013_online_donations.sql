-- Online gifts (payment processor webhooks). No signed-in user exists here: authenticity is the webhook signature, checked by
-- the API before these run. Both functions are idempotent and keep receipt numbers gap-free.
alter table donations add column external_ref text check (length(external_ref) <= 200);
create unique index donations_external_ref_key on donations (org_id, external_ref) where external_ref is not null;

-- One gift per processor reference (the checkout id): a second delivery returns the same receipt.
create function record_online_donation(p_campaign uuid, p_amount int, p_currency text, p_name text, p_email text, p_ref text)
returns text language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_fund text; v_year int := extract(year from current_date)::int; v_no int; v_id uuid; v_receipt text; v_email text := lower(nullif(trim(p_email), ''));
begin
  if p_amount is null or p_amount <= 0 or p_amount > 1000000000 then raise exception 'invalid amount' using errcode = '23514'; end if;
  if p_ref is null or p_ref = '' then raise exception 'reference required' using errcode = '23514'; end if;
  select org_id, fund into v_org, v_fund from campaigns where id = p_campaign;   -- inactive campaigns still receive money already paid
  if not found then raise exception 'no such campaign' using errcode = 'P0002'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_org::text || p_ref, 0));
  select receipt_no into v_receipt from donations where org_id = v_org and external_ref = p_ref;
  if found then return v_receipt; end if;
  insert into receipt_counters (org_id, year, last_no) values (v_org, v_year, 1)
    on conflict (org_id, year) do update set last_no = receipt_counters.last_no + 1 returning last_no into v_no;
  v_receipt := v_year || '-' || lpad(v_no::text, 6, '0');
  -- a malformed email or an over-long name from the processor must never make a paid gift fail to record
  if v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' or length(v_email) > 254 then v_email := null; end if;
  insert into donations (org_id, campaign_id, fund, amount_cents, currency, donated_on, method, donor_name, donor_email, receipt_no, external_ref, note)
    values (v_org, p_campaign, v_fund, p_amount, coalesce(nullif(upper(p_currency), ''), 'USD'), current_date, 'card', left(nullif(trim(p_name), ''), 200), v_email, v_receipt, p_ref, 'Online gift')
    returning id into v_id;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data)
    values (v_org, null, 'donation.online', 'donation', v_id, jsonb_build_object('receipt', v_receipt, 'ref', p_ref));
  return v_receipt;
end $$;

-- A refund notice carries the charge's cumulative refunded total; only the part not yet recorded becomes a (negative) row.
create function record_online_refund(p_campaign uuid, p_charge text, p_total int, p_currency text)
returns int language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_fund text; v_year int := extract(year from current_date)::int; v_no int; v_id uuid; v_receipt text; v_done int; v_delta int;
begin
  if p_total is null or p_total <= 0 or p_charge is null or p_charge = '' then raise exception 'invalid refund' using errcode = '23514'; end if;
  select org_id, fund into v_org, v_fund from campaigns where id = p_campaign;
  if not found then raise exception 'no such campaign' using errcode = 'P0002'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_org::text || 'refund:' || p_charge, 0));
  select coalesce(-sum(amount_cents), 0) into v_done from donations where org_id = v_org and starts_with(external_ref, 'refund:' || p_charge || ':');
  v_delta := p_total - v_done;
  if v_delta <= 0 then return 0; end if;
  insert into receipt_counters (org_id, year, last_no) values (v_org, v_year, 1)
    on conflict (org_id, year) do update set last_no = receipt_counters.last_no + 1 returning last_no into v_no;
  v_receipt := v_year || '-' || lpad(v_no::text, 6, '0');
  insert into donations (org_id, campaign_id, fund, amount_cents, currency, donated_on, method, receipt_no, external_ref, note)
    values (v_org, p_campaign, v_fund, -v_delta, coalesce(nullif(upper(p_currency), ''), 'USD'), current_date, 'card', v_receipt, 'refund:' || p_charge || ':' || p_total, 'Online refund')
    returning id into v_id;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data)
    values (v_org, null, 'donation.online_refund', 'donation', v_id, jsonb_build_object('receipt', v_receipt, 'charge', p_charge, 'cents', v_delta));
  return v_delta;
end $$;

revoke all on function record_online_donation(uuid, int, text, text, text, text), record_online_refund(uuid, text, int, text) from public;
grant execute on function record_online_donation(uuid, int, text, text, text, text), record_online_refund(uuid, text, int, text) to platform_app;
