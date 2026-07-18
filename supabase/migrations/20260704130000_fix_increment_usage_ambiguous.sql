-- Fix attempt 1: fully-qualify table columns in the UPDATE statements of
-- increment_usage(). This resolved the UPDATE-site ambiguity but not the
-- INSERT ... ON CONFLICT (user_id, period) site — see 20260704140000 for the
-- complete fix via #variable_conflict use_column. Kept for history parity with
-- databases that already applied it.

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

  insert into public.usage_counters (user_id, period)
  values (v_uid, v_period)
  on conflict (user_id, period) do nothing;

  select case when p_kind = 'import' then uc.imports else uc.trips end
    into v_count
  from public.usage_counters uc
  where uc.user_id = v_uid and uc.period = v_period
  for update;

  v_limit := public.quota_limit(p_plan, p_kind);

  if v_limit is not null and v_count >= v_limit then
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

revoke execute on function public.increment_usage(text, text) from public;
grant execute on function public.increment_usage(text, text) to authenticated;
