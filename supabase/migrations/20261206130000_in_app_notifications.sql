-- TradeJournal in-app announcements and per-user read state.
-- Admin writes are performed by the admin-notifications Edge Function using service_role.

create table if not exists public.announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  message text not null,
  category text not null,
  destination_path text,
  audience text not null default 'all',
  target_plan text,
  status text not null default 'draft',
  scheduled_at timestamptz not null default now(),
  published_at timestamptz,
  expires_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint announcements_title_length_check
    check (char_length(btrim(title)) between 1 and 140),
  constraint announcements_message_length_check
    check (char_length(btrim(message)) between 1 and 5000),
  constraint announcements_category_check
    check (category in ('Product Update', 'New Feature', 'Maintenance', 'Important', 'Security')),
  constraint announcements_destination_path_check
    check (
      destination_path is null
      or (
        left(destination_path, 1) = '/'
        and left(destination_path, 2) <> '//'
        and position(pg_catalog.chr(92) in destination_path) = 0
      )
    ),
  constraint announcements_audience_check
    check (audience in ('all', 'active_subscribers', 'plan')),
  constraint announcements_target_plan_check
    check (
      (audience = 'plan' and target_plan is not null and target_plan in ('essential', 'pro', 'ultra'))
      or (audience <> 'plan' and target_plan is null)
    ),
  constraint announcements_status_check
    check (status in ('draft', 'published', 'archived')),
  constraint announcements_expiration_check
    check (expires_at is null or expires_at > scheduled_at)
);

create index if not exists announcements_published_schedule_idx
  on public.announcements (status, scheduled_at desc)
  where status = 'published';

create index if not exists announcements_expiration_idx
  on public.announcements (expires_at)
  where expires_at is not null;

create table if not exists public.announcement_reads (
  user_id uuid not null references auth.users (id) on delete cascade,
  announcement_id uuid not null references public.announcements (id) on delete cascade,
  read_at timestamptz not null,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (announcement_id, user_id),
  constraint announcement_reads_archive_requires_read_check
    check (archived_at is null or read_at is not null)
);

create index if not exists announcement_reads_user_archived_idx
  on public.announcement_reads (user_id, archived_at, read_at desc);

alter table public.announcements enable row level security;
alter table public.announcement_reads enable row level security;

revoke all on table public.announcements from public, anon, authenticated;
grant select (
  id, title, message, category, destination_path, audience, target_plan,
  status, scheduled_at, published_at, expires_at, created_at, updated_at
) on public.announcements to authenticated;

revoke all on table public.announcement_reads from public, anon, authenticated;
grant select on public.announcement_reads to authenticated;
grant insert (user_id, announcement_id, read_at, archived_at)
  on public.announcement_reads to authenticated;
grant update (user_id, announcement_id, read_at, archived_at)
  on public.announcement_reads to authenticated;

drop policy if exists announcements_select_active_for_user on public.announcements;
create policy announcements_select_active_for_user
  on public.announcements
  for select
  to authenticated
  using (
    status = 'published'
    and scheduled_at <= pg_catalog.now()
    and (expires_at is null or expires_at > pg_catalog.now())
    and (
      audience = 'all'
      or (
        audience = 'active_subscribers'
        and exists (
          select 1
          from public.subscriptions as subscription
          where subscription.user_id = (select auth.uid())
            and subscription.status = 'active'
            and subscription.current_period_end > pg_catalog.now()
        )
      )
      or (
        audience = 'plan'
        and exists (
          select 1
          from public.subscriptions as subscription
          where subscription.user_id = (select auth.uid())
            and subscription.status = 'active'
            and subscription.current_period_end > pg_catalog.now()
            and subscription.plan = announcements.target_plan
        )
      )
    )
  );

drop policy if exists announcement_reads_select_own on public.announcement_reads;
create policy announcement_reads_select_own
  on public.announcement_reads
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists announcement_reads_insert_own on public.announcement_reads;
create policy announcement_reads_insert_own
  on public.announcement_reads
  for insert
  to authenticated
  with check (
    (select auth.uid()) = user_id
    and read_at is not null
    and exists (
      select 1
      from public.announcements as announcement
      where announcement.id = announcement_id
    )
  );

drop policy if exists announcement_reads_update_own on public.announcement_reads;
create policy announcement_reads_update_own
  on public.announcement_reads
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1
      from public.announcements as announcement
      where announcement.id = announcement_id
    )
  );

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_publication where pubname = 'supabase_realtime'
  ) then
    raise exception 'The supabase_realtime publication is missing.';
  end if;

  if not exists (
    select 1 from pg_catalog.pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'announcements'
  ) then
    alter publication supabase_realtime add table public.announcements;
  end if;

  if not exists (
    select 1 from pg_catalog.pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'announcement_reads'
  ) then
    alter publication supabase_realtime add table public.announcement_reads;
  end if;
end;
$$;
