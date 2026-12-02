-- Announcements shown on signage and widgets. Editors: owner, admin, content (same as prayer times).
create table announcements (
  id uuid primary key default uuid_v7(),
  masjid_id uuid not null,
  org_id uuid not null,
  title text not null check (length(title) between 1 and 120),
  body text not null default '' check (length(body) <= 1000),
  priority text not null default 'normal' check (priority in ('normal', 'urgent')),
  starts_at timestamptz not null default now(),
  ends_at timestamptz,                                   -- null = until removed
  created_by uuid references users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (masjid_id, org_id) references masjids (id, org_id) on delete cascade,
  check (ends_at is null or ends_at > starts_at)
);
create index announcements_org_idx on announcements (org_id);
create index announcements_masjid_idx on announcements (masjid_id, starts_at desc);
create trigger touch before update on announcements for each row execute function touch_updated_at();

alter table announcements enable row level security; alter table announcements force row level security;
create policy announcements_select on announcements for select using (org_id in (select member_orgs()));
create policy announcements_write on announcements for all
  using (org_id in (select times_editor_orgs())) with check (org_id in (select times_editor_orgs()));
grant select, insert, update, delete on announcements to platform_app;

-- Public (signage/widget): only what is active right now, urgent first, newest first.
create function public_announcements(p_slug text)
returns table (id uuid, title text, body text, priority text, ends_at timestamptz)
language sql stable security definer set search_path = public as $$
  select a.id, a.title, a.body, a.priority, a.ends_at
    from announcements a join masjids m on m.id = a.masjid_id
   where m.slug = p_slug and a.starts_at <= now() and (a.ends_at is null or a.ends_at > now())
   order by (a.priority = 'urgent') desc, a.created_at desc
   limit 20
$$;
revoke all on function public_announcements(text) from public;
grant execute on function public_announcements(text) to platform_app;
