-- Idempotency for payment-provider webhooks: a delivery is processed once even if the provider retries or sends it twice.
create table webhook_events (
  provider text not null check (length(provider) between 1 and 40),
  event_id text not null check (length(event_id) between 1 and 200),
  received_at timestamptz not null default now(),
  primary key (provider, event_id)
);
alter table webhook_events enable row level security; alter table webhook_events force row level security;
create policy deny_direct on webhook_events for all using (false);

-- true the first time this (provider, event) is seen; false for every repeat.
create function webhook_claim(p_provider text, p_event text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  insert into webhook_events (provider, event_id) values (p_provider, p_event) on conflict do nothing;
  return found;
end $$;

-- Lets a failed delivery be retried: release the claim when processing threw.
create function webhook_release(p_provider text, p_event text) returns void
language sql security definer set search_path = public as $$
  delete from webhook_events where provider = p_provider and event_id = p_event
$$;
create function webhook_purge() returns void
language sql security definer set search_path = public as $$ delete from webhook_events where received_at < now() - interval '90 days' $$;

revoke all on function webhook_claim(text, text), webhook_release(text, text), webhook_purge() from public;
grant execute on function webhook_claim(text, text), webhook_release(text, text), webhook_purge() to platform_app;
