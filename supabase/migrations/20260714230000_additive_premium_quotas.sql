-- Make paid allowances additive and explicit:
-- Premium = full Free allowance + paid allowance.
-- Imports: 50 Free + 100 Premium = 150 total per month.
-- Trips:    5 Free +  15 Premium =  20 total per month.

create or replace function public.quota_limit(p_plan text, p_kind text)
returns integer
language sql
immutable
as $$
  select case
    when p_plan = 'premium_plus' then null
    when p_plan = 'premium' then
      case p_kind when 'import' then 150 when 'trip' then 20 end
    else
      case p_kind when 'import' then 7 when 'trip' then 2 end
  end;
$$;
