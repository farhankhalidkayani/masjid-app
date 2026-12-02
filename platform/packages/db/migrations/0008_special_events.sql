-- Special prayers on given dates: Eid prayers, Taraweeh through Ramadan, Tahajjud/Qiyam, anything else.
create table special_events (
  id uuid primary key default uuid_v7(),
  masjid_id uuid not null,
  org_id uuid not null,
  kind text not null check (kind in ('eid_fitr', 'eid_adha', 'taraweeh', 'tahajjud', 'other')),
  title text not null check (length(title) between 1 and 100),
  starts_on date not null,
  ends_on date not null,                                   -- inclusive; equal to starts_on for a single day
  event_time text not null check (event_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),   -- masjid-local HH:mm
  note text check (length(note) <= 200),
  created_by uuid references users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (masjid_id, org_id) references masjids (id, org_id) on delete cascade,
  check (ends_on >= starts_on and ends_on - starts_on <= 45)   -- a month of Ramadan plus slack, not "forever"
);
create index special_events_org_idx on special_events (org_id);
create index special_events_masjid_idx on special_events (masjid_id, ends_on);
create trigger touch before update on special_events for each row execute function touch_updated_at();

create function limit_special_events() returns trigger language plpgsql as $$
begin
  if (select count(*) from special_events where masjid_id = new.masjid_id) >= 30 then
    raise exception 'at most 30 special events per masjid' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger limit_events before insert on special_events for each row execute function limit_special_events();

alter table special_events enable row level security; alter table special_events force row level security;
create policy special_select on special_events for select using (org_id in (select member_orgs()));
create policy special_write on special_events for all
  using (org_id in (select times_editor_orgs())) with check (org_id in (select times_editor_orgs()));
grant select, insert, update, delete on special_events to platform_app;

-- public_masjid also returns recent and upcoming special events (a day of slack so no time zone can lose one).
drop function public_masjid(text);
create function public_masjid(p_slug text)
returns table (id uuid, name text, latitude double precision, longitude double precision,
               time_zone text, calc_method text, asr_method text, times jsonb, jumuah jsonb, special jsonb)
language sql stable security definer set search_path = public as $$
  select m.id, m.name, m.latitude, m.longitude, m.time_zone, m.calc_method, m.asr_method,
         coalesce((select jsonb_agg(jsonb_build_object('prayer', t.prayer, 'adhan', t.adhan_time, 'iqamah', t.iqamah_time, 'iqamahAfter', t.iqamah_offset))
                     from masjid_times t where t.masjid_id = m.id), '[]'::jsonb),
         coalesce((select jsonb_agg(jsonb_build_object('khutbah', j.khutbah_time, 'iqamah', j.iqamah_time, 'khateeb', j.khateeb, 'language', j.language) order by j.khutbah_time)
                     from jumuah_slots j where j.masjid_id = m.id), '[]'::jsonb),
         coalesce((select jsonb_agg(jsonb_build_object('kind', e.kind, 'title', e.title, 'startsOn', to_char(e.starts_on, 'YYYY-MM-DD'), 'endsOn', to_char(e.ends_on, 'YYYY-MM-DD'), 'time', e.event_time, 'note', e.note) order by e.starts_on, e.event_time)
                     from special_events e where e.masjid_id = m.id and e.ends_on >= current_date - 1), '[]'::jsonb)
    from masjids m where m.slug = p_slug
$$;
revoke all on function public_masjid(text) from public;
grant execute on function public_masjid(text) to platform_app;
