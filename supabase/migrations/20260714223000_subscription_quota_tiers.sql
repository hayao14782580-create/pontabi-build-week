-- Launch plan quotas:
-- Free: 7 imports / 2 trips plus rewarded allowances.
-- Premium: 100 imports / 10 trips, ad-free.
-- Premium+: unlimited imports and trips, ad-free.

create or replace function public.quota_limit(p_plan text, p_kind text)
returns integer
language sql
immutable
as $$
  select case
    when p_plan = 'premium_plus' then null
    when p_plan = 'premium' then
      case p_kind when 'import' then 100 when 'trip' then 10 end
    else
      case p_kind when 'import' then 7 when 'trip' then 2 end
  end;
$$;
