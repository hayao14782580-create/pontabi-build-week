-- Cloud backup/restore of user state (saved list, lists, trips, notes, bookmarks).
-- One JSONB row per user, upserted on every client-side change (debounced).
-- After reinstall + sign-in the client pulls this row to restore state.

create table if not exists public.user_state (
  user_id    text        primary key,
  payload    jsonb       not null,
  updated_at timestamptz not null default now()
);

alter table public.user_state enable row level security;

create policy "user_state_select"
  on public.user_state for select
  using (user_id = auth.uid()::text);

create policy "user_state_insert"
  on public.user_state for insert
  with check (user_id = auth.uid()::text);

create policy "user_state_update"
  on public.user_state for update
  using (user_id = auth.uid()::text)
  with check (user_id = auth.uid()::text);
