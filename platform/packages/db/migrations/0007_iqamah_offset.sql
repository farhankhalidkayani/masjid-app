-- Iqamah can be a rule: "N minutes after the adhan" (e.g. Maghrib +5). It follows the adhan as the calculated time moves through the year.
alter table masjid_times add column iqamah_offset int check (iqamah_offset between 0 and 180);
alter table masjid_times add constraint masjid_times_one_iqamah check (iqamah_time is null or iqamah_offset is null);
alter table masjid_times add constraint masjid_times_no_sunrise_offset check (prayer <> 'sunrise' or iqamah_offset is null);

-- public_masjid also returns the offset (same public, read-only shape otherwise).
drop function public_masjid(text);
create function public_masjid(p_slug text)
returns table (id uuid, name text, latitude double precision, longitude double precision,
               time_zone text, calc_method text, asr_method text, times jsonb, jumuah jsonb)
language sql stable security definer set search_path = public as $$
  select m.id, m.name, m.latitude, m.longitude, m.time_zone, m.calc_method, m.asr_method,
         coalesce((select jsonb_agg(jsonb_build_object('prayer', t.prayer, 'adhan', t.adhan_time, 'iqamah', t.iqamah_time, 'iqamahAfter', t.iqamah_offset))
                     from masjid_times t where t.masjid_id = m.id), '[]'::jsonb),
         coalesce((select jsonb_agg(jsonb_build_object('khutbah', j.khutbah_time, 'iqamah', j.iqamah_time, 'khateeb', j.khateeb, 'language', j.language) order by j.khutbah_time)
                     from jumuah_slots j where j.masjid_id = m.id), '[]'::jsonb)
    from masjids m where m.slug = p_slug
$$;
revoke all on function public_masjid(text) from public;
grant execute on function public_masjid(text) to platform_app;
