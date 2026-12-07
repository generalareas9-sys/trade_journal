
-- Authenticated device subscriptions and server-side push delivery attempts.
-- All reads and writes go through Edge Functions using service_role.
-- push_subscriptions is expected to pre-exist; this migration preserves it and
-- only adds the optional label used by the notification center.

alter table public.push_subscriptions
  add column if not exists device_label text;

update public.push_subscriptions
set device_label = 'Browser device'
where device_label is null;

alter table public.push_subscriptions
  alter column device_label set default 'Browser device',
  alter column device_label set not null;

alter table public.push_subscriptions enable row level security;
revoke all on table public.push_subscriptions from public, anon, authenticated;
grant select, insert, update, delete on table public.push_subscriptions to service_role;

create table if not exists public.push_notification_deliveries (
  id uuid primary key default gen_random_uuid(),
  announcement_id uuid not null references public.announcements (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  endpoint_hash text not null,
  status text not null default 'pending',
  attempted_at timestamptz not null default now(),
  last_attempt_at timestamptz,
  attempt_count integer not null default 1,
  retryable boolean not null default true,
  completed_at timestamptz,
  http_status integer,
  error_code text,
  constraint push_notification_deliveries_endpoint_hash_check
    check (endpoint_hash ~ '^[0-9a-f]{64}$'),
  constraint push_notification_deliveries_status_check
    check (status in ('pending', 'sent', 'failed', 'expired')),
  constraint push_notification_deliveries_http_status_check
    check (http_status is null or http_status between 100 and 599),
  constraint push_notification_deliveries_error_code_check
    check (error_code is null or char_length(error_code) <= 64),
  constraint push_notification_deliveries_announcement_endpoint_key
    unique (announcement_id, endpoint_hash)
);

alter table public.push_notification_deliveries
  add column if not exists last_attempt_at timestamptz,
  add column if not exists attempt_count integer,
  add column if not exists retryable boolean;

update public.push_notification_deliveries
set
  attempt_count = coalesce(attempt_count, 1),
  retryable = coalesce(retryable, status = 'failed');

alter table public.push_notification_deliveries
  alter column attempt_count set default 1,
  alter column attempt_count set not null,
  alter column retryable set default true,
  alter column retryable set not null;

do $$
begin
  if not exists (
    select 1
    from pg_catalog.pg_constraint
    where conname = 'push_notification_deliveries_attempt_count_check'
      and conrelid = 'public.push_notification_deliveries'::regclass
  ) then
    alter table public.push_notification_deliveries
      add constraint push_notification_deliveries_attempt_count_check
      check (attempt_count >= 1);
  end if;
end;
$$;

create index if not exists push_notification_deliveries_announcement_status_idx
  on public.push_notification_deliveries (announcement_id, status);

alter table public.push_notification_deliveries enable row level security;
revoke all on table public.push_notification_deliveries from public, anon, authenticated;
grant select, insert, update, delete on table public.push_notification_deliveries to service_role;

create or replace function public.claim_push_notification_delivery(
  p_announcement_id uuid,
  p_user_id uuid,
  p_endpoint_hash text,
  p_stale_before timestamptz default (pg_catalog.now() - interval '10 minutes')
)
returns table(delivery_id uuid, claimed boolean, delivery_status text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_delivery_id uuid;
  v_status text;
begin
  if p_endpoint_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid endpoint hash.';
  end if;

  insert into public.push_notification_deliveries (
    announcement_id,
    user_id,
    endpoint_hash,
    status,
    attempted_at,
    last_attempt_at,
    attempt_count,
    retryable
  )
  values (
    p_announcement_id,
    p_user_id,
    p_endpoint_hash,
    'pending',
    pg_catalog.now(),
    pg_catalog.now(),
    1,
    true
  )
  on conflict (announcement_id, endpoint_hash)
  do update
  set
    status = case
      when push_notification_deliveries.status = 'pending' then 'failed'
      else 'pending'
    end,
    attempted_at = pg_catalog.now(),
    last_attempt_at = pg_catalog.now(),
    completed_at = case
      when push_notification_deliveries.status = 'pending' then pg_catalog.now()
      else null
    end,
    http_status = null,
    error_code = case
      when push_notification_deliveries.status = 'pending' then 'StalePendingOutcome'
      else null
    end,
    attempt_count = push_notification_deliveries.attempt_count + 1,
    retryable = case
      when push_notification_deliveries.status = 'pending' then false
      else true
    end
  where (
    push_notification_deliveries.status = 'failed'
    and push_notification_deliveries.retryable
  )
  or (
    push_notification_deliveries.status = 'pending'
    and push_notification_deliveries.attempted_at < p_stale_before
  )
  returning id, status
  into v_delivery_id, v_status;

  if v_delivery_id is not null then
    return query select v_delivery_id, v_status = 'pending', v_status;
    return;
  end if;

  select delivery.id, delivery.status
  into v_delivery_id, v_status
  from public.push_notification_deliveries as delivery
  where delivery.announcement_id = p_announcement_id
    and delivery.endpoint_hash = p_endpoint_hash
  for update;

  if v_delivery_id is null then
    return;
  end if;

  return query select v_delivery_id, false, v_status;
end;
$$;

revoke all on function public.claim_push_notification_delivery(uuid, uuid, text, timestamptz)
  from public, anon, authenticated;

grant execute on function public.claim_push_notification_delivery(uuid, uuid, text, timestamptz)
  to service_role;
