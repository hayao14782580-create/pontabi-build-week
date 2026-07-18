-- rhyme-jp prototype: per-save event log on top of the spots master.
-- spots = one row per place_id (master). spot_saves = one row per save action,
-- so we can count how many people saved a place and build the save -> trip -> AI
-- funnel later.

-- Denormalized count for fast display ("X people saved this").
alter table public.spots
  add column if not exists save_count integer not null default 0;

create table if not exists public.spot_saves (
  id            bigint generated always as identity primary key,
  place_id      text not null references public.spots(place_id) on delete cascade,
  user_id       text not null,            -- anonymous device id (no auth yet)
  source        text,                     -- instagram/tiktok/search/notes/screenshots/link
  user_save_seq integer,                  -- this device's running save count (1st, 2nd, ...)
  created_at    timestamptz not null default now(),
  unique (place_id, user_id)              -- one person counts once per place
);

create index if not exists spot_saves_place_idx on public.spot_saves (place_id);
create index if not exists spot_saves_user_idx  on public.spot_saves (user_id);

-- Keep spots.save_count in sync with spot_saves rows.
create or replace function public.bump_save_count() returns trigger
language plpgsql as $$
begin
  if (tg_op = 'INSERT') then
    update public.spots set save_count = save_count + 1 where place_id = new.place_id;
  elsif (tg_op = 'DELETE') then
    update public.spots set save_count = greatest(save_count - 1, 0) where place_id = old.place_id;
  end if;
  return null;
end;
$$;

drop trigger if exists spot_saves_count on public.spot_saves;
create trigger spot_saves_count
  after insert or delete on public.spot_saves
  for each row execute function public.bump_save_count();

alter table public.spot_saves enable row level security;

-- Users can only read their own saves.
create policy "spot_saves_select"
  on public.spot_saves for select
  using (user_id = auth.uid()::text);

-- Users can only insert saves attributed to themselves.
create policy "spot_saves_insert"
  on public.spot_saves for insert
  with check (user_id = auth.uid()::text);

-- No update/delete by users — save events are immutable logs.
