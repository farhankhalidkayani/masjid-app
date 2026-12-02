-- Auth storage. Credentials live apart from `users` because `users` is readable by org-mates.
-- platform_app has NO grants on these tables: all access goes through the SECURITY DEFINER functions below,
-- which only packages/auth calls. RLS is still forced, with an explicit deny policy, as a second layer.

create table credentials (
  user_id uuid primary key references users (id) on delete cascade,
  password_hash text not null,
  email_verified_at timestamptz,
  password_changed_at timestamptz not null default now(),
  mfa_secret_sealed text,                 -- AES-GCM sealed TOTP secret
  mfa_enabled_at timestamptz,
  mfa_last_step bigint not null default 0 -- replay guard
);

create table sessions (
  id uuid primary key default uuid_v7(),
  user_id uuid not null references users (id) on delete cascade,
  token_hash bytea not null unique,       -- sha256 of the bearer token; the token itself is never stored
  mfa_verified boolean not null,
  user_agent text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);
create index sessions_user_idx on sessions (user_id);

create table recovery_codes (
  id uuid primary key default uuid_v7(),
  user_id uuid not null references users (id) on delete cascade,
  code_hash bytea not null unique,
  used_at timestamptz
);
create index recovery_codes_user_idx on recovery_codes (user_id);

create table auth_tokens (
  id uuid primary key default uuid_v7(),
  user_id uuid not null references users (id) on delete cascade,
  kind text not null check (kind in ('verify_email', 'reset_password')),
  token_hash bytea not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index auth_tokens_user_idx on auth_tokens (user_id);

create table auth_throttle (
  key text primary key,                   -- 'login:<email>' or 'mfa:<user_id>'
  failures int not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);

alter table credentials enable row level security;    alter table credentials force row level security;
alter table sessions enable row level security;       alter table sessions force row level security;
alter table recovery_codes enable row level security; alter table recovery_codes force row level security;
alter table auth_tokens enable row level security;    alter table auth_tokens force row level security;
alter table auth_throttle enable row level security;  alter table auth_throttle force row level security;
create policy deny_direct on credentials for all using (false);
create policy deny_direct on sessions for all using (false);
create policy deny_direct on recovery_codes for all using (false);
create policy deny_direct on auth_tokens for all using (false);
create policy deny_direct on auth_throttle for all using (false);

-- Functions ----------------------------------------------------------------

create function auth_signup(p_email text, p_hash text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  insert into users (email) values (p_email) on conflict (email) do nothing returning id into v;
  if v is null then return null; end if;  -- already registered; caller must not reveal this
  insert into credentials (user_id, password_hash) values (v, p_hash);
  return v;
end $$;

create function auth_get_credentials(p_email text)
returns table (uid uuid, pw_hash text, email_ok boolean, mfa_on boolean)
language sql stable security definer set search_path = public as $$
  select u.id, c.password_hash, c.email_verified_at is not null, c.mfa_enabled_at is not null
  from users u join credentials c on c.user_id = u.id where u.email = p_email
$$;

create function auth_get_credentials_by_user(p_user uuid)
returns table (uid uuid, pw_hash text, email_ok boolean, mfa_on boolean)
language sql stable security definer set search_path = public as $$
  select u.id, c.password_hash, c.email_verified_at is not null, c.mfa_enabled_at is not null
  from users u join credentials c on c.user_id = u.id where u.id = p_user
$$;

create function auth_user_email(p_user uuid) returns text
language sql stable security definer set search_path = public as $$ select email from users where id = p_user $$;

-- Throttle: p_max failures within p_lock_secs locks the key for p_lock_secs.
create function auth_throttle_check(p_key text) returns timestamptz
language sql stable security definer set search_path = public as $$
  select locked_until from auth_throttle where key = p_key and locked_until > now()
$$;

create function auth_throttle_fail(p_key text, p_max int, p_lock_secs int) returns void
language plpgsql security definer set search_path = public as $$
declare v auth_throttle%rowtype; n int;
begin
  select * into v from auth_throttle where key = p_key for update;
  if not found or v.updated_at < now() - make_interval(secs => p_lock_secs) then n := 1; else n := v.failures + 1; end if;
  insert into auth_throttle (key, failures, locked_until, updated_at)
  values (p_key, n, case when n >= p_max then now() + make_interval(secs => p_lock_secs) end, now())
  on conflict (key) do update set failures = excluded.failures, locked_until = excluded.locked_until, updated_at = excluded.updated_at;
end $$;

create function auth_throttle_reset(p_key text) returns void
language sql security definer set search_path = public as $$ delete from auth_throttle where key = p_key $$;

-- Sessions
create function auth_create_session(p_user uuid, p_hash bytea, p_mfa_ok boolean, p_ttl_secs int, p_ua text) returns uuid
language sql security definer set search_path = public as $$
  insert into sessions (user_id, token_hash, mfa_verified, user_agent, expires_at)
  values (p_user, p_hash, p_mfa_ok, left(p_ua, 300), now() + make_interval(secs => p_ttl_secs)) returning id
$$;

create function auth_session_lookup(p_hash bytea, p_idle_secs int)
returns table (sid uuid, uid uuid, mfa_ok boolean, mfa_on boolean, email_ok boolean)
language plpgsql security definer set search_path = public as $$
begin
  update sessions set last_seen_at = now()   -- at most once a minute
   where token_hash = p_hash and revoked_at is null and expires_at > now()
     and last_seen_at > now() - make_interval(secs => p_idle_secs) and last_seen_at < now() - interval '1 minute';
  return query
    select s.id, s.user_id, s.mfa_verified, c.mfa_enabled_at is not null, c.email_verified_at is not null
    from sessions s join credentials c on c.user_id = s.user_id
    where s.token_hash = p_hash and s.revoked_at is null and s.expires_at > now()
      and s.last_seen_at > now() - make_interval(secs => p_idle_secs);
end $$;

create function auth_revoke_session(p_hash bytea) returns void
language sql security definer set search_path = public as $$
  update sessions set revoked_at = now() where token_hash = p_hash and revoked_at is null
$$;

create function auth_revoke_all(p_user uuid, p_keep uuid default null) returns void
language sql security definer set search_path = public as $$
  update sessions set revoked_at = now() where user_id = p_user and revoked_at is null and (p_keep is null or id <> p_keep)
$$;

create function auth_session_mfa_ok(p_hash bytea) returns void
language sql security definer set search_path = public as $$
  update sessions set mfa_verified = true where token_hash = p_hash and revoked_at is null
$$;

-- One-time tokens (email verification, password reset). Issuing a new one voids older unused ones.
create function auth_issue_token(p_user uuid, p_kind text, p_hash bytea, p_ttl_secs int) returns void
language plpgsql security definer set search_path = public as $$
begin
  update auth_tokens set used_at = now() where user_id = p_user and kind = p_kind and used_at is null;
  insert into auth_tokens (user_id, kind, token_hash, expires_at) values (p_user, p_kind, p_hash, now() + make_interval(secs => p_ttl_secs));
end $$;

create function auth_consume_token(p_kind text, p_hash bytea) returns uuid
language sql security definer set search_path = public as $$
  update auth_tokens set used_at = now()
   where kind = p_kind and token_hash = p_hash and used_at is null and expires_at > now() returning user_id
$$;

create function auth_peek_token(p_kind text, p_hash bytea) returns uuid
language sql stable security definer set search_path = public as $$
  select user_id from auth_tokens where kind = p_kind and token_hash = p_hash and used_at is null and expires_at > now()
$$;

-- Passwords
create function auth_set_password(p_user uuid, p_hash text, p_keep uuid default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  update credentials set password_hash = p_hash, password_changed_at = now() where user_id = p_user;
  perform auth_revoke_all(p_user, p_keep);
end $$;

create function auth_rehash(p_user uuid, p_hash text) returns void
language sql security definer set search_path = public as $$ update credentials set password_hash = p_hash where user_id = p_user $$;

create function auth_mark_verified(p_user uuid) returns void
language sql security definer set search_path = public as $$
  update credentials set email_verified_at = coalesce(email_verified_at, now()) where user_id = p_user
$$;

-- MFA (TOTP)
create function auth_mfa_get(p_user uuid) returns table (sealed text, enabled boolean, last_step bigint)
language sql stable security definer set search_path = public as $$
  select mfa_secret_sealed, mfa_enabled_at is not null, mfa_last_step from credentials where user_id = p_user
$$;

create function auth_mfa_begin(p_user uuid, p_sealed text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update credentials set mfa_secret_sealed = p_sealed where user_id = p_user and mfa_enabled_at is null;
  return found;
end $$;

create function auth_mfa_enable(p_user uuid, p_step bigint, p_codes bytea[]) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update credentials set mfa_enabled_at = now(), mfa_last_step = p_step
   where user_id = p_user and mfa_enabled_at is null and mfa_secret_sealed is not null;
  if not found then return false; end if;
  delete from recovery_codes where user_id = p_user;
  insert into recovery_codes (user_id, code_hash) select p_user, unnest(p_codes);
  return true;
end $$;

create function auth_mfa_use_step(p_user uuid, p_step bigint) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update credentials set mfa_last_step = p_step where user_id = p_user and mfa_enabled_at is not null and mfa_last_step < p_step;
  return found;
end $$;

create function auth_use_recovery(p_user uuid, p_hash bytea) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update recovery_codes set used_at = now() where user_id = p_user and code_hash = p_hash and used_at is null;
  return found;
end $$;

create function auth_purge() returns void
language sql security definer set search_path = public as $$
  delete from sessions where expires_at < now() - interval '7 days' or revoked_at < now() - interval '7 days';
  delete from auth_tokens where expires_at < now() - interval '1 day';
  delete from auth_throttle where updated_at < now() - interval '1 day';
$$;

-- Only platform_app may call auth functions (EXECUTE defaults to PUBLIC).
do $$ declare f regprocedure; begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname like 'auth\_%' loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to platform_app', f);
  end loop;
end $$;
