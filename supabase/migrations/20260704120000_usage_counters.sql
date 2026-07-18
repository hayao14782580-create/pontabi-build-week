-- Server-authoritative monthly usage quota.
--
-- Replaces the old AsyncStorage-only counter (src/lib/usage.ts) that could be
-- reset for free by clock manipulation or reinstalling the app. Counts now live
-- in the DB, keyed by auth.uid() and by a server-time month, and can only be
-- mutated through the SECURITY DEFINER function increment_usage(). Clients may
-- read their own row but cannot write it, so the free tier cannot be reset by
-- tampering with the device.

-- ═══════════════════════════════════════════════════════════════════════
-- Table
-- ═══════════════════════════════════════════════════════════════════════

create table if not exists public.usage_counters (
  user_id    uuid        not null,
  period     date        not null,            -- first day of the month (server time)
  imports    integer     not null default 0,
  trips      integer     not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, period)
);

alter table public.usage_counters enable row level security;

-- Users may READ only their own counters. There is intentionally no
-- insert/update/delete policy: every write goes through increment_usage()
-- (SECURITY DEFINER, which bypasses RLS), so a client can never fabricate or
-- lower its own counts to bypass the quota.
drop policy if exists "usage_counters_select" on public.usage_counters;
create policy "usage_counters_select"
  on public.usage_counters for select
  using (user_id = auth.uid());

-- RLS still requires a base grant for the select policy to apply.
grant select on public.usage_counters to authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- Plan limits (must stay in sync with PLANS in src/config.ts)
--   free         imports 7   trips 2
--   premium      imports 100 trips 20
--   premium_plus unlimited   unlimited
-- Returns NULL for "unlimited". Any unknown plan is treated as free (safe).
-- ═══════════════════════════════════════════════════════════════════════

create or replace function public.quota_limit(p_plan text, p_kind text)
returns integer
language sql
immutable
as $$
  select case
    when p_plan = 'premium_plus' then null
    when p_plan = 'premium' then
      case p_kind when 'import' then 100 when 'trip' then 20 end
    else -- free / unknown
      case p_kind when 'import' then 7 when 'trip' then 2 end
  end;
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- increment_usage(kind, plan): atomic check-and-increment.
--   • period is derived from now() on the server (device clock is ignored)
--   • locks the counter row so concurrent calls cannot both pass the check
--   • when already at/over the plan limit, does NOT increment and returns
--     allowed = false with the current counts
--   • returns the resulting counts so the client cache stays in sync
-- ═══════════════════════════════════════════════════════════════════════

create or replace function public.increment_usage(p_kind text, p_plan text)
returns table (allowed boolean, imports integer, trips integer, period date)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid    uuid    := auth.uid();
  v_period date    := date_trunc('month', now())::date;
  v_limit  integer;
  v_count  integer;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;
  if p_kind not in ('import', 'trip') then
    raise exception 'invalid kind: %', p_kind;
  end if;

  -- Ensure a row exists for the current period (new month -> fresh 0/0 row).
  insert into public.usage_counters (user_id, period)
  values (v_uid, v_period)
  on conflict (user_id, period) do nothing;

  -- Lock the row for an atomic check-and-increment.
  select case when p_kind = 'import' then uc.imports else uc.trips end
    into v_count
  from public.usage_counters uc
  where uc.user_id = v_uid and uc.period = v_period
  for update;

  v_limit := public.quota_limit(p_plan, p_kind);

  if v_limit is not null and v_count >= v_limit then
    -- Over the limit: return current counts without incrementing.
    return query
      select false, uc.imports, uc.trips, uc.period
      from public.usage_counters uc
      where uc.user_id = v_uid and uc.period = v_period;
    return;
  end if;

  if p_kind = 'import' then
    update public.usage_counters
      set imports = public.usage_counters.imports + 1, updated_at = now()
      where public.usage_counters.user_id = v_uid
        and public.usage_counters.period = v_period;
  else
    update public.usage_counters
      set trips = public.usage_counters.trips + 1, updated_at = now()
      where public.usage_counters.user_id = v_uid
        and public.usage_counters.period = v_period;
  end if;

  return query
    select true, uc.imports, uc.trips, uc.period
    from public.usage_counters uc
    where uc.user_id = v_uid and uc.period = v_period;
end;
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- get_usage(): current-period counts, computed with server time.
-- Always returns exactly one row (0/0 when no counter row exists yet).
-- ═══════════════════════════════════════════════════════════════════════

create or replace function public.get_usage()
returns table (imports integer, trips integer, period date)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid    uuid    := auth.uid();
  v_period date    := date_trunc('month', now())::date;
  v_imports integer;
  v_trips   integer;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;

  select uc.imports, uc.trips
    into v_imports, v_trips
  from public.usage_counters uc
  where uc.user_id = v_uid and uc.period = v_period;

  imports := coalesce(v_imports, 0);
  trips   := coalesce(v_trips, 0);
  period  := v_period;
  return next;
end;
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- Grants: only authenticated (incl. anonymous) sessions may call the RPCs.
-- ═══════════════════════════════════════════════════════════════════════

revoke execute on function public.increment_usage(text, text) from public;
revoke execute on function public.get_usage()                 from public;
revoke execute on function public.quota_limit(text, text)     from public;

grant execute on function public.increment_usage(text, text) to authenticated;
grant execute on function public.get_usage()                 to authenticated;
