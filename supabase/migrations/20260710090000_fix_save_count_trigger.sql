-- Fix: spot_saves inserts have failed with "permission denied for table spots"
-- since 20260704180000 tightened the spots UPDATE grant to
-- (name_en, area_en, photo_path). The bump_save_count trigger runs with the
-- INVOKER's privileges, so its `update public.spots set save_count = ...`
-- was rejected — which aborted every spot_saves INSERT (recordSave) and left
-- the community sources feed empty.
--
-- Make the trigger function SECURITY DEFINER so it updates save_count with
-- the owner's privileges; clients still cannot touch save_count directly.

create or replace function public.bump_save_count() returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if (tg_op = 'INSERT') then
    update public.spots set save_count = save_count + 1 where place_id = new.place_id;
  elsif (tg_op = 'DELETE') then
    update public.spots set save_count = greatest(save_count - 1, 0) where place_id = old.place_id;
  end if;
  return null;
end;
$$;
