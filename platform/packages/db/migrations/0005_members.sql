-- Membership changes go through checked functions only. Before this, the RLS write policy let any admin rewrite any
-- membership directly, including demoting an owner or removing the last one.
drop policy memberships_write on memberships;
revoke insert, update, delete on memberships from platform_app;

create function set_member_role(p_org uuid, p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = public as $$
declare v_actor uuid := current_user_id(); v_role text := role_in_org(p_org); v_target text;
begin
  if v_actor is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_role not in ('owner', 'admin', 'finance', 'content', 'volunteer') then raise exception 'bad role' using errcode = '23514'; end if;
  select role into v_target from memberships where org_id = p_org and user_id = p_user;   -- direct membership only (region roles are inherited, not edited here)
  if v_target is null then raise exception 'no such member' using errcode = 'P0002'; end if;
  if (v_target = 'owner' or p_role = 'owner') and v_role <> 'owner' then raise exception 'only owners change owners' using errcode = '42501'; end if;
  if v_target = 'owner' and p_role <> 'owner'
     and (select count(*) from memberships where org_id = p_org and role = 'owner') <= 1 then
    raise exception 'an organisation needs at least one owner' using errcode = '55006';
  end if;
  update memberships set role = p_role where org_id = p_org and user_id = p_user;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data)
    values (p_org, v_actor, 'member.set_role', 'user', p_user, jsonb_build_object('from', v_target, 'to', p_role));
end $$;

create function remove_member(p_org uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_actor uuid := current_user_id(); v_role text := role_in_org(p_org); v_target text;
begin
  if v_actor is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'forbidden' using errcode = '42501'; end if;
  select role into v_target from memberships where org_id = p_org and user_id = p_user;
  if v_target is null then raise exception 'no such member' using errcode = 'P0002'; end if;
  if v_target = 'owner' and v_role <> 'owner' then raise exception 'only owners remove owners' using errcode = '42501'; end if;
  if v_target = 'owner' and (select count(*) from memberships where org_id = p_org and role = 'owner') <= 1 then
    raise exception 'an organisation needs at least one owner' using errcode = '55006';
  end if;
  delete from memberships where org_id = p_org and user_id = p_user;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data)
    values (p_org, v_actor, 'member.remove', 'user', p_user, jsonb_build_object('role', v_target));
end $$;

revoke all on function set_member_role(uuid, uuid, text), remove_member(uuid, uuid) from public;
grant execute on function set_member_role(uuid, uuid, text), remove_member(uuid, uuid) to platform_app;
