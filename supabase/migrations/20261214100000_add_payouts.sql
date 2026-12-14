-- Additive payouts table for recording withdrawals, passed challenges, and milestones.
-- Safe to re-run; does not drop, truncate, or alter existing tables or data.

create table if not exists public.payouts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  payout_date date not null default current_date,
  amount numeric(14, 2) not null check (amount > 0),
  currency text not null default 'USD' check (char_length(btrim(currency)) between 1 and 16),
  type text not null default 'Payout withdrawn' check (
    type in ('Payout withdrawn', 'Challenge passed', 'Milestone / achievement', 'Other')
  ),
  period_label text not null default '' check (char_length(period_label) <= 120),
  account_id uuid references public.accounts (id) on delete set null,
  firm text not null default '' check (char_length(firm) <= 120),
  status text not null default 'Received' check (status in ('Requested', 'Received')),
  description text not null default '' check (char_length(description) <= 2000),
  tags text[] not null default '{}'::text[],
  screenshots jsonb not null default '[]'::jsonb check (
    jsonb_typeof(screenshots) = 'array' and jsonb_array_length(screenshots) <= 5
  ),
  extra jsonb not null default '{}'::jsonb check (jsonb_typeof(extra) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists payouts_user_id_payout_date_idx
  on public.payouts (user_id, payout_date desc);

create index if not exists payouts_user_id_account_id_idx
  on public.payouts (user_id, account_id)
  where account_id is not null;

create or replace function public.set_payouts_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists set_payouts_updated_at_trigger on public.payouts;
create trigger set_payouts_updated_at_trigger
  before update on public.payouts
  for each row
  execute function public.set_payouts_updated_at();

alter table public.payouts enable row level security;

revoke all on table public.payouts from anon;
grant select, insert, update, delete on table public.payouts to authenticated;

drop policy if exists "payouts_select_own" on public.payouts;
create policy "payouts_select_own" on public.payouts
  for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "payouts_insert_own" on public.payouts;
create policy "payouts_insert_own" on public.payouts
  for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "payouts_update_own" on public.payouts;
create policy "payouts_update_own" on public.payouts
  for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "payouts_delete_own" on public.payouts;
create policy "payouts_delete_own" on public.payouts
  for delete to authenticated
  using (auth.uid() = user_id);
