-- Add source_title and note columns to spot_saves, plus public views
-- for community notes and sources (no user_id exposure).

-- New columns
alter table public.spot_saves
  add column if not exists source_title text;

alter table public.spot_saves
  add column if not exists note text;

-- Allow users to update their own saves (for setting notes after the fact).
-- The original migration explicitly omitted update; we add it now.
drop policy if exists "spot_saves_update" on public.spot_saves;
create policy "spot_saves_update"
  on public.spot_saves for update
  using  (user_id = auth.uid()::text)
  with check (user_id = auth.uid()::text);

-- Public view: sources for a place (no user_id).
create or replace view public.spot_sources as
  select place_id, source, source_url, source_title, created_at
  from public.spot_saves
  where source_url is not null;

-- Public view: community notes for a place (no user_id).
create or replace view public.spot_notes as
  select place_id, note, created_at
  from public.spot_saves
  where note is not null and length(trim(note)) > 0;

-- Grant read access on both views to anon and authenticated roles.
grant select on public.spot_sources to anon, authenticated;
grant select on public.spot_notes   to anon, authenticated;
