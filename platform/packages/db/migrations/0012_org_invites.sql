-- Email invitations to join an organisation. The token is emailed once; only its SHA-256 is stored.
-- Writes go through the functions below (same permission rules as add_member_by_email); staff may read the pending list.
create table org_invites (
  id uuid primary key default uuid_v7(),
  org_id uuid not null references organizations (id) on delete cascade,
  email text not null check (email = lower(email) and position('@' in email) > 1),
  role text not null check (role in ('owner', 'admin', 'finance', 'content', 'volunteer')),
  token_hash text not null unique,
  invited_by uuid not null references users (id),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  created_at timestamptz not null default now()
);
create index org_invites_org_idx on org_invites (org_id);
-- One open invitation per address per organisation; inviting again replaces it.
create unique index org_invites_open_key on org_invites (org_id, email) where accepted_at is null;

alter table org_invites enable row level security; alter table org_invites force row level security;
create policy org_invites_select on org_invites for select using (org_id in (select admin_orgs()));
revoke all on org_invites from platform_app;
grant select on org_invites to platform_app;

create function create_org_invite(p_org uuid, p_email text, p_role text, p_token_hash text, p_ttl_secs int) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_actor uuid := current_user_id(); v_role text := role_in_org(p_org); v_id uuid;
begin
  if v_actor is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_role = 'owner' and v_role <> 'owner' then raise exception 'only owners grant owner' using errcode = '42501'; end if;
  if (select count(*) from org_invites where org_id = p_org and accepted_at is null) >= 50 then
    raise exception 'too many open invitations' using errcode = '54000';
  end if;
  delete from org_invites where org_id = p_org and email = lower(p_email) and accepted_at is null;
  insert into org_invites (org_id, email, role, token_hash, invited_by, expires_at)
    values (p_org, lower(p_email), p_role, p_token_hash, v_actor, now() + make_interval(secs => p_ttl_secs)) returning id into v_id;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data)
    values (p_org, v_actor, 'invite.create', 'invite', v_id, jsonb_build_object('role', p_role));
  return v_id;
end $$;

create function revoke_org_invite(p_org uuid, p_invite uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_actor uuid := current_user_id(); v_role text := role_in_org(p_org); v_inv text;
begin
  if v_actor is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'forbidden' using errcode = '42501'; end if;
  select role into v_inv from org_invites where id = p_invite and org_id = p_org and accepted_at is null;
  if v_inv is null then raise exception 'no such invitation' using errcode = 'P0002'; end if;
  if v_inv = 'owner' and v_role <> 'owner' then raise exception 'only owners revoke owner invitations' using errcode = '42501'; end if;
  delete from org_invites where id = p_invite;
  insert into audit_log (org_id, actor_id, action, entity, entity_id) values (p_org, v_actor, 'invite.revoke', 'invite', p_invite);
end $$;

-- The signed-in user redeems a token. Every failure is the same answer, so a token cannot be probed.
-- The account's (verified) email must be the invited address. An existing member keeps their current role.
create function accept_org_invite(p_token_hash text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_user uuid := current_user_id(); v_inv org_invites%rowtype; v_m uuid;
begin
  if v_user is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select i.* into v_inv from org_invites i
    join users u on u.email = i.email and u.id = v_user
    join credentials c on c.user_id = u.id and c.email_verified_at is not null
   where i.token_hash = p_token_hash and i.accepted_at is null and i.expires_at > now() for update of i;
  if v_inv.id is null then raise exception 'invalid invitation' using errcode = 'P0002'; end if;
  insert into memberships (org_id, user_id, role, created_by) values (v_inv.org_id, v_user, v_inv.role, v_inv.invited_by)
    on conflict (org_id, user_id) do nothing returning id into v_m;
  update org_invites set accepted_at = now() where id = v_inv.id;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data)
    values (v_inv.org_id, v_user, 'invite.accept', 'invite', v_inv.id, jsonb_build_object('role', v_inv.role, 'joined', v_m is not null));
  return v_inv.org_id;
end $$;

revoke all on function create_org_invite(uuid, text, text, text, int), revoke_org_invite(uuid, uuid), accept_org_invite(text) from public;
grant execute on function create_org_invite(uuid, text, text, text, int), revoke_org_invite(uuid, uuid), accept_org_invite(text) to platform_app;
