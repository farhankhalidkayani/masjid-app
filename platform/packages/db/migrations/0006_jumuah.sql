-- Jumu'ah (Friday) khutbah slots: several per masjid, each with its own iqamah, khateeb and language.
create table jumuah_slots (
  id uuid primary key default uuid_v7(),
  masjid_id uuid not null,
  org_id uuid not null,
  khutbah_time text not null check (khutbah_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  iqamah_time text check (iqamah_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  khateeb text check (length(khateeb) <= 100),
  language text check (length(language) <= 30),
  created_by uuid references users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (masjid_id, org_id) references masjids (id, org_id) on delete cascade,
  unique (masjid_id, khutbah_time),
  check (iqamah_time is null or iqamah_time > khutbah_time)   -- zero-padded HH:mm sorts as text
);
create index jumuah_slots_org_idx on jumuah_slots (org_id);
create index jumuah_slots_masjid_idx on jumuah_slots (masjid_id, khutbah_time);
create trigger touch before update on jumuah_slots for each row execute function touch_updated_at();

create function limit_jumuah_slots() returns trigger language plpgsql as $$
begin
  if (select count(*) from jumuah_slots where masjid_id = new.masjid_id) >= 5 then
    raise exception 'at most 5 Jumuah slots per masjid' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger limit_slots before insert on jumuah_slots for each row execute function limit_jumuah_slots();

alter table jumuah_slots enable row level security; alter table jumuah_slots force row level security;
create policy jumuah_select on jumuah_slots for select using (org_id in (select member_orgs()));
create policy jumuah_write on jumuah_slots for all
  using (org_id in (select times_editor_orgs())) with check (org_id in (select times_editor_orgs()));
grant select, insert, update, delete on jumuah_slots to platform_app;

-- public_masjid gains the Jumu'ah slots (same public, read-only shape as before plus `jumuah`).
drop function public_masjid(text);
create function public_masjid(p_slug text)
returns table (id uuid, name text, latitude double precision, longitude double precision,
               time_zone text, calc_method text, asr_method text, times jsonb, jumuah jsonb)
language sql stable security definer set search_path = public as $$
  select m.id, m.name, m.latitude, m.longitude, m.time_zone, m.calc_method, m.asr_method,
         coalesce((select jsonb_agg(jsonb_build_object('prayer', t.prayer, 'adhan', t.adhan_time, 'iqamah', t.iqamah_time))
                     from masjid_times t where t.masjid_id = m.id), '[]'::jsonb),
         coalesce((select jsonb_agg(jsonb_build_object('khutbah', j.khutbah_time, 'iqamah', j.iqamah_time, 'khateeb', j.khateeb, 'language', j.language) order by j.khutbah_time)
                     from jumuah_slots j where j.masjid_id = m.id), '[]'::jsonb)
    from masjids m where m.slug = p_slug
$$;
revoke all on function public_masjid(text) from public;
grant execute on function public_masjid(text) to platform_app;
