-- Admin-set adhan/iqamah times (the masjid's source of truth), role lookup, member management, public widget read.
-- ponytail: one fixed time per prayer; seasonal/date-ranged schedules and Jumu'ah slots come later.

alter table masjids add constraint masjids_id_org_key unique (id, org_id);

create table masjid_times (
  masjid_id uuid not null,
  org_id uuid not null,
  prayer text not null check (prayer in ('fajr', 'sunrise', 'dhuhr', 'asr', 'maghrib', 'isha')),
  adhan_time text check (adhan_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),   -- masjid-local HH:mm
  iqamah_time text check (iqamah_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  created_by uuid references users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (masjid_id, prayer),
  foreign key (masjid_id, org_id) references masjids (id, org_id) on delete cascade,  -- org_id cannot disagree with the masjid
  check (prayer <> 'sunrise' or iqamah_time is null)
);
create index masjid_times_org_idx on masjid_times (org_id);
create trigger touch before update on masjid_times for each row execute function touch_updated_at();

create function times_editor_orgs() returns setof uuid language sql stable as $$
  select org_ids_for(array['owner', 'admin', 'content'])
$$;

alter table masjid_times enable row level security; alter table masjid_times force row level security;
create policy times_select on masjid_times for select using (org_id in (select member_orgs()));
create policy times_write on masjid_times for all
  using (org_id in (select times_editor_orgs())) with check (org_id in (select times_editor_orgs()));
grant select, insert, update, delete on masjid_times to platform_app;

-- Caller's effective role in an org (direct, or inherited from its parent region); best role wins.
create function role_in_org(p_org uuid) returns text
language sql stable security definer set search_path = public as $$
  select m.role from memberships m
   where m.user_id = current_user_id()
     and (m.org_id = p_org or m.org_id = (select parent_org_id from organizations where id = p_org))
   order by array_position(array['owner', 'admin', 'finance', 'content', 'volunteer'], m.role) limit 1
$$;

-- Add an existing user to an org. Admins can grant any role except owner; only owners grant owner.
-- ponytail: existing users only (reveals email existence to org admins); email invitations come later.
create function add_member_by_email(p_org uuid, p_email text, p_role text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_actor uuid := current_user_id(); v_role text := role_in_org(p_org); v_user uuid; v_id uuid;
begin
  if v_actor is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_role = 'owner' and v_role <> 'owner' then raise exception 'only owners grant owner' using errcode = '42501'; end if;
  select id into v_user from users where email = lower(p_email);
  if v_user is null then raise exception 'no such user' using errcode = 'P0002'; end if;
  insert into memberships (org_id, user_id, role, created_by) values (p_org, v_user, p_role, v_actor)
    on conflict (org_id, user_id) do update set role = excluded.role returning id into v_id;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data)
    values (p_org, v_actor, 'member.set_role', 'membership', v_id, jsonb_build_object('role', p_role));
  return v_id;
end $$;

-- Public, unauthenticated read for widgets: only what a prayer-times widget needs, looked up by slug.
create function public_masjid(p_slug text)
returns table (id uuid, name text, latitude double precision, longitude double precision,
               time_zone text, calc_method text, asr_method text, times jsonb)
language sql stable security definer set search_path = public as $$
  select m.id, m.name, m.latitude, m.longitude, m.time_zone, m.calc_method, m.asr_method,
         coalesce((select jsonb_agg(jsonb_build_object('prayer', t.prayer, 'adhan', t.adhan_time, 'iqamah', t.iqamah_time))
                     from masjid_times t where t.masjid_id = m.id), '[]'::jsonb)
    from masjids m where m.slug = p_slug
$$;

revoke all on function role_in_org(uuid), add_member_by_email(uuid, text, text), public_masjid(text) from public;
grant execute on function role_in_org(uuid), add_member_by_email(uuid, text, text), public_masjid(text) to platform_app;
