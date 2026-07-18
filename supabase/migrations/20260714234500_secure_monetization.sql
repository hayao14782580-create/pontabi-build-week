-- Server-authoritative subscription and rewarded-ad state.
-- Clients may still pass p_plan for backwards compatibility, but quota checks
-- derive the real plan from RevenueCat-synced server state.

create table if not exists public.subscription_entitlements (
  user_id uuid primary key references auth.users(id) on delete cascade,
  plan text not null default 'free' check (plan in ('free', 'premium', 'premium_plus')),
  expires_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.subscription_entitlements enable row level security;
drop policy if exists "read own subscription entitlement" on public.subscription_entitlements;
create policy "read own subscription entitlement"
  on public.subscription_entitlements for select
  using (auth.uid() = user_id);
revoke insert, update, delete on public.subscription_entitlements from anon, authenticated;
grant select on public.subscription_entitlements to authenticated;

create table if not exists public.rewarded_ad_nonces (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  placement text not null check (placement in ('import', 'trip')),
  status text not null default 'pending' check (status in ('pending', 'granted', 'expired')),
  transaction_id text unique,
  created_at timestamptz not null default now(),
  granted_at timestamptz
);

alter table public.rewarded_ad_nonces enable row level security;
drop policy if exists "read own rewarded nonce" on public.rewarded_ad_nonces;
create policy "read own rewarded nonce"
  on public.rewarded_ad_nonces for select
  using (auth.uid() = user_id);
revoke insert, update, delete on public.rewarded_ad_nonces from anon, authenticated;
grant select on public.rewarded_ad_nonces to authenticated;

create or replace function public.current_subscription_plan(p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when se.plan in ('premium', 'premium_plus')
      and (se.expires_at is null or se.expires_at > now()) then se.plan
    else 'free'
  end
  from (select 1) seed
  left join public.subscription_entitlements se on se.user_id = p_user_id;
$$;

revoke execute on function public.current_subscription_plan(uuid) from public, anon, authenticated;
grant execute on function public.current_subscription_plan(uuid) to service_role;

create or replace function public.create_rewarded_ad_nonce(p_placement text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_nonce uuid;
begin
  if v_uid is null then raise exception 'not authenticated'; end if;
  if p_placement not in ('import', 'trip') then raise exception 'invalid placement'; end if;
  if public.current_subscription_plan(v_uid) <> 'free' then
    raise exception 'rewarded ads are only available on Free';
  end if;

  update public.rewarded_ad_nonces
  set status = 'expired'
  where user_id = v_uid and status = 'pending' and created_at < now() - interval '15 minutes';

  insert into public.rewarded_ad_nonces (user_id, placement)
  values (v_uid, p_placement)
  returning id into v_nonce;
  return v_nonce;
end;
$$;

revoke execute on function public.create_rewarded_ad_nonce(text) from public, anon;
grant execute on function public.create_rewarded_ad_nonce(text) to authenticated;

-- Called only by the signature-verifying AdMob SSV Edge Function.
create or replace function public.grant_verified_ad_reward(
  p_nonce uuid,
  p_user_id uuid,
  p_placement text,
  p_transaction_id text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_period date := date_trunc('month', now())::date;
  v_claimed integer;
begin
  if p_placement not in ('import', 'trip') then return false; end if;
  if public.current_subscription_plan(p_user_id) <> 'free' then return false; end if;

  update public.rewarded_ad_nonces n
  set status = 'granted', transaction_id = p_transaction_id, granted_at = now()
  where n.id = p_nonce
    and n.user_id = p_user_id
    and n.placement = p_placement
    and n.status = 'pending'
    and n.created_at >= now() - interval '15 minutes';
  get diagnostics v_claimed = row_count;
  if v_claimed <> 1 then return false; end if;

  if p_placement = 'import' then
    insert into public.usage_counters (user_id, period, rewarded_imports)
    values (p_user_id, v_period, 3)
    on conflict (user_id, period) do update
      set rewarded_imports = least(43, public.usage_counters.rewarded_imports + 3),
          updated_at = now();
  else
    insert into public.usage_counters (user_id, period, rewarded_trips)
    values (p_user_id, v_period, 1)
    on conflict (user_id, period) do update
      set rewarded_trips = least(3, public.usage_counters.rewarded_trips + 1),
          updated_at = now();
  end if;
  return true;
exception
  when unique_violation then return false;
end;
$$;

revoke execute on function public.grant_verified_ad_reward(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.grant_verified_ad_reward(uuid, uuid, text, text) to service_role;

-- Legacy direct-grant endpoints must not be callable by app clients.
revoke execute on function public.grant_rewarded_imports(integer) from public, anon, authenticated;
revoke execute on function public.grant_rewarded_trips(integer) from public, anon, authenticated;

create or replace function public.activate_premium_allowance()
returns table (
  imports integer,
  trips integer,
  rewarded_imports integer,
  rewarded_trips integer,
  premium_start_imports integer,
  premium_start_trips integer,
  period date
)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
  v_period date := date_trunc('month', now())::date;
begin
  if v_uid is null then raise exception 'not authenticated'; end if;
  if public.current_subscription_plan(v_uid) <> 'premium' then
    raise exception 'active Premium entitlement required';
  end if;

  insert into public.usage_counters (
    user_id, period, premium_start_imports, premium_start_trips
  ) values (
    v_uid, v_period, 0, 0
  )
  on conflict (user_id, period) do update
    set premium_start_imports = coalesce(
          public.usage_counters.premium_start_imports,
          public.usage_counters.imports
        ),
        premium_start_trips = coalesce(
          public.usage_counters.premium_start_trips,
          public.usage_counters.trips
        ),
        updated_at = now();

  return query
    select uc.imports, uc.trips, uc.rewarded_imports, uc.rewarded_trips,
           uc.premium_start_imports, uc.premium_start_trips, uc.period
    from public.usage_counters uc
    where uc.user_id = v_uid and uc.period = v_period;
end;
$$;

create or replace function public.increment_usage(p_kind text, p_plan text)
returns table (allowed boolean, imports integer, trips integer, period date)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
  v_period date := date_trunc('month', now())::date;
  v_plan text;
  v_limit integer;
  v_count integer;
  v_rewarded integer := 0;
  v_premium_start integer := 0;
begin
  if v_uid is null then raise exception 'not authenticated'; end if;
  if p_kind not in ('import', 'trip') then raise exception 'invalid kind: %', p_kind; end if;

  -- p_plan is intentionally ignored. RevenueCat-synced state is authoritative.
  v_plan := public.current_subscription_plan(v_uid);

  insert into public.usage_counters (user_id, period)
  values (v_uid, v_period)
  on conflict (user_id, period) do nothing;

  if v_plan = 'premium' then
    update public.usage_counters uc
    set premium_start_imports = coalesce(uc.premium_start_imports, uc.imports),
        premium_start_trips = coalesce(uc.premium_start_trips, uc.trips),
        updated_at = now()
    where uc.user_id = v_uid and uc.period = v_period;
  end if;

  select
    case when p_kind = 'import' then uc.imports else uc.trips end,
    case when p_kind = 'import' then uc.rewarded_imports else uc.rewarded_trips end,
    case when p_kind = 'import' then uc.premium_start_imports else uc.premium_start_trips end
  into v_count, v_rewarded, v_premium_start
  from public.usage_counters uc
  where uc.user_id = v_uid and uc.period = v_period
  for update;

  v_limit := public.quota_limit(v_plan, p_kind);
  if v_plan = 'premium' then
    v_limit := v_limit + coalesce(v_premium_start, 0);
  elsif v_plan = 'free' then
    v_limit := v_limit + v_rewarded;
  end if;

  if v_limit is not null and v_count >= v_limit then
    return query select false, uc.imports, uc.trips, uc.period
      from public.usage_counters uc
      where uc.user_id = v_uid and uc.period = v_period;
    return;
  end if;

  if p_kind = 'import' then
    update public.usage_counters uc set imports = uc.imports + 1, updated_at = now()
      where uc.user_id = v_uid and uc.period = v_period;
  else
    update public.usage_counters uc set trips = uc.trips + 1, updated_at = now()
      where uc.user_id = v_uid and uc.period = v_period;
  end if;

  return query select true, uc.imports, uc.trips, uc.period
    from public.usage_counters uc
    where uc.user_id = v_uid and uc.period = v_period;
end;
$$;

revoke execute on function public.activate_premium_allowance() from public, anon;
revoke execute on function public.increment_usage(text, text) from public, anon;
grant execute on function public.activate_premium_allowance() to authenticated;
grant execute on function public.increment_usage(text, text) to authenticated;

