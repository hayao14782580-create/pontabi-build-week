-- Complete fix for "column reference period is ambiguous" in increment_usage().
--
-- The RETURNS TABLE output columns (imports/trips/period) are in scope for the
-- whole function body and shadow the same-named table columns. Qualifying the
-- UPDATE sites (20260704130000) was not enough because the
-- INSERT ... ON CONFLICT (user_id, period) inference clause also references the
-- bare column `period`, which cannot be table-qualified there.
--
-- `#variable_conflict use_column` makes every ambiguous bare identifier resolve
-- to the table column (never the OUT parameter), which is what we want at every
-- such site here. The declared v_* locals never collide, so this is safe.

create or replace function public.increment_usage(p_kind text, p_plan text)
returns table (allowed boolean, imports integer, trips integer, period date)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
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
    update public.usage_counters uc
      set imports = uc.imports + 1, updated_at = now()
      where uc.user_id = v_uid and uc.period = v_period;
  else
    update public.usage_counters uc
      set trips = uc.trips + 1, updated_at = now()
      where uc.user_id = v_uid and uc.period = v_period;
  end if;

  return query
    select true, uc.imports, uc.trips, uc.period
    from public.usage_counters uc
    where uc.user_id = v_uid and uc.period = v_period;
end;
$$;

revoke execute on function public.increment_usage(text, text) from public;
grant execute on function public.increment_usage(text, text) to authenticated;
