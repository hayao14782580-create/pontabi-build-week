-- Free users receive one trip creation each month and can earn one more per
-- completed rewarded video. Premium tiers have unlimited imports and trips.

alter table public.usage_counters
  add column if not exists rewarded_trips integer not null default 0
  check (rewarded_trips >= 0);

create or replace function public.quota_limit(p_plan text, p_kind text)
returns integer
language sql
immutable
as $$
  select case
    when p_plan in ('premium', 'premium_plus') then null
    else case p_kind when 'import' then 7 when 'trip' then 1 end
  end;
$$;

drop function if exists public.grant_rewarded_imports(integer);
create function public.grant_rewarded_imports(p_amount integer)
returns table (
  imports integer,
  trips integer,
  rewarded_imports integer,
  rewarded_trips integer,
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
  if p_amount < 1 or p_amount > 30 then raise exception 'invalid reward amount'; end if;

  insert into public.usage_counters (user_id, period, rewarded_imports)
  values (v_uid, v_period, p_amount)
  on conflict (user_id, period) do update
    set rewarded_imports = public.usage_counters.rewarded_imports + excluded.rewarded_imports,
        updated_at = now();

  return query
    select uc.imports, uc.trips, uc.rewarded_imports, uc.rewarded_trips, uc.period
    from public.usage_counters uc
    where uc.user_id = v_uid and uc.period = v_period;
end;
$$;

create or replace function public.grant_rewarded_trips(p_amount integer)
returns table (
  imports integer,
  trips integer,
  rewarded_imports integer,
  rewarded_trips integer,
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
  if p_amount < 1 or p_amount > 10 then raise exception 'invalid reward amount'; end if;

  insert into public.usage_counters (user_id, period, rewarded_trips)
  values (v_uid, v_period, p_amount)
  on conflict (user_id, period) do update
    set rewarded_trips = public.usage_counters.rewarded_trips + excluded.rewarded_trips,
        updated_at = now();

  return query
    select uc.imports, uc.trips, uc.rewarded_imports, uc.rewarded_trips, uc.period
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
begin
  if v_uid is null then raise exception 'not authenticated'; end if;
  if p_kind not in ('import', 'trip') then raise exception 'invalid kind: %', p_kind; end if;

  insert into public.usage_counters (user_id, period)
  values (v_uid, v_period)
  on conflict (user_id, period) do nothing;

  select
    case when p_kind = 'import' then uc.imports else uc.trips end,
    case when p_kind = 'import' then uc.rewarded_imports else uc.rewarded_trips end
  into v_count, v_rewarded
  from public.usage_counters uc
  where uc.user_id = v_uid and uc.period = v_period
  for update;

  v_limit := public.quota_limit(p_plan, p_kind);
  if coalesce(p_plan, 'free') not in ('premium', 'premium_plus') then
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
           coalesce(uc.rewarded_imports, 0), coalesce(uc.rewarded_trips, 0), v_period
    from (select 1) seed
    left join public.usage_counters uc
      on uc.user_id = v_uid and uc.period = v_period;
end;
$$;

revoke execute on function public.grant_rewarded_imports(integer) from public;
revoke execute on function public.grant_rewarded_trips(integer) from public;
revoke execute on function public.increment_usage(text, text) from public;
revoke execute on function public.get_usage() from public;
grant execute on function public.grant_rewarded_imports(integer) to authenticated;
grant execute on function public.grant_rewarded_trips(integer) to authenticated;
grant execute on function public.increment_usage(text, text) to authenticated;
grant execute on function public.get_usage() to authenticated;
