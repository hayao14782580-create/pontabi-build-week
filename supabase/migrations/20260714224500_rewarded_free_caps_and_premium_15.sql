-- Final launch quotas:
-- Free: 7 imports / 2 trips; rewarded ads can extend these to 50 / 5.
-- Premium: 100 imports / 15 trips, ad-free.
-- Premium+: unlimited imports and trips, ad-free.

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

create or replace function public.grant_rewarded_imports(p_amount integer)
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
  values (v_uid, v_period, least(p_amount, 43))
  on conflict (user_id, period) do update
    set rewarded_imports = least(43, public.usage_counters.rewarded_imports + excluded.rewarded_imports),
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
  values (v_uid, v_period, least(p_amount, 3))
  on conflict (user_id, period) do update
    set rewarded_trips = least(3, public.usage_counters.rewarded_trips + excluded.rewarded_trips),
        updated_at = now();

  return query
    select uc.imports, uc.trips, uc.rewarded_imports, uc.rewarded_trips, uc.period
    from public.usage_counters uc
    where uc.user_id = v_uid and uc.period = v_period;
end;
$$;

revoke execute on function public.grant_rewarded_imports(integer) from public;
revoke execute on function public.grant_rewarded_trips(integer) from public;
grant execute on function public.grant_rewarded_imports(integer) to authenticated;
grant execute on function public.grant_rewarded_trips(integer) to authenticated;
