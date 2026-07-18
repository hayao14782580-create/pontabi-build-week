-- Premium grants a fixed ad-free allowance from the user's first Premium
-- activation in the calendar month. Previously consumed Free usage is kept:
-- e.g. 5 Free trips + 15 Premium trips = 20 total for that month.

alter table public.usage_counters
  add column if not exists premium_start_imports integer
    check (premium_start_imports is null or premium_start_imports >= 0),
  add column if not exists premium_start_trips integer
    check (premium_start_trips is null or premium_start_trips >= 0);

create or replace function public.quota_limit(p_plan text, p_kind text)
returns integer
language sql
immutable
as $$
  select case
    when p_plan = 'premium_plus' then null
    when p_plan = 'premium' then
      case p_kind when 'import' then 100 when 'trip' then 15 end
    else
      case p_kind when 'import' then 7 when 'trip' then 2 end
  end;
$$;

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
  v_limit integer;
  v_count integer;
  v_rewarded integer := 0;
  v_premium_start integer := 0;
begin
  if v_uid is null then raise exception 'not authenticated'; end if;
  if p_kind not in ('import', 'trip') then raise exception 'invalid kind: %', p_kind; end if;

  insert into public.usage_counters (user_id, period)
  values (v_uid, v_period)
  on conflict (user_id, period) do nothing;

  if p_plan = 'premium' then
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

  v_limit := public.quota_limit(p_plan, p_kind);
  if p_plan = 'premium' then
    v_limit := v_limit + coalesce(v_premium_start, 0);
  elsif coalesce(p_plan, 'free') = 'free' then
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

drop function if exists public.get_usage();
create function public.get_usage()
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
declare
  v_uid uuid := auth.uid();
  v_period date := date_trunc('month', now())::date;
begin
  if v_uid is null then raise exception 'not authenticated'; end if;

  return query
    select coalesce(uc.imports, 0), coalesce(uc.trips, 0),
           coalesce(uc.rewarded_imports, 0), coalesce(uc.rewarded_trips, 0),
           uc.premium_start_imports, uc.premium_start_trips, v_period
    from (select 1) seed
    left join public.usage_counters uc
      on uc.user_id = v_uid and uc.period = v_period;
end;
$$;

revoke execute on function public.activate_premium_allowance() from public;
revoke execute on function public.increment_usage(text, text) from public;
revoke execute on function public.get_usage() from public;
grant execute on function public.activate_premium_allowance() to authenticated;
grant execute on function public.increment_usage(text, text) to authenticated;
grant execute on function public.get_usage() to authenticated;
