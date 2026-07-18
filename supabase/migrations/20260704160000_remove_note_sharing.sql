-- Revert note sharing: user memos are private (local-only) and must never be
-- exposed. Removes the spot_notes view, the note column, and the update policy
-- that existed solely for note syncing. spot_sources (source videos) stays.

drop view if exists public.spot_notes;

drop policy if exists "spot_saves_update" on public.spot_saves;

alter table public.spot_saves drop column if exists note;
