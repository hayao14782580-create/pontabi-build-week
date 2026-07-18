-- Source reports: users can flag UGC source cards on spot detail.
-- Reported sources are hidden locally (client-side) and reviewed by ops.

create table if not exists public.source_reports (
  id          uuid        primary key default gen_random_uuid(),
  place_id    text        not null,
  source_url  text        not null,
  reporter_id text        not null,
  created_at  timestamptz not null default now()
);

alter table public.source_reports enable row level security;

-- Authenticated users may insert reports for themselves only.
drop policy if exists "source_reports_insert" on public.source_reports;
create policy "source_reports_insert"
  on public.source_reports for insert
  with check (reporter_id = auth.uid()::text);

-- No select/update/delete for clients — admin only.

grant insert on public.source_reports to authenticated;
