-- Production RLS: ensure correct policies are in place.
-- On fresh DBs the init migrations already create these policies.
-- On older DBs this cleans up any leftover permissive prototype policies.

-- ═══════════════════════════════════════════════════════════════════════
-- spots table
-- ═══════════════════════════════════════════════════════════════════════

-- Drop legacy prototype policies (may exist on older DBs)
drop policy if exists "spots anon read"   on public.spots;
drop policy if exists "spots anon insert" on public.spots;
drop policy if exists "spots anon update" on public.spots;
drop policy if exists "spots anon delete" on public.spots;

-- Drop and recreate production policies (idempotent)
drop policy if exists "spots_select" on public.spots;
drop policy if exists "spots_insert" on public.spots;
drop policy if exists "spots_update" on public.spots;

create policy "spots_select"
  on public.spots for select
  using (true);

create policy "spots_insert"
  on public.spots for insert
  with check (auth.role() = 'authenticated');

create policy "spots_update"
  on public.spots for update
  using (auth.role() = 'authenticated')
  with check (auth.role() = 'authenticated');

-- ═══════════════════════════════════════════════════════════════════════
-- spot_saves table
-- ═══════════════════════════════════════════════════════════════════════

-- Drop legacy prototype policies
drop policy if exists "spot_saves anon read"   on public.spot_saves;
drop policy if exists "spot_saves anon insert" on public.spot_saves;
drop policy if exists "spot_saves anon update" on public.spot_saves;
drop policy if exists "spot_saves anon delete" on public.spot_saves;

-- Drop and recreate production policies (idempotent)
drop policy if exists "spot_saves_select" on public.spot_saves;
drop policy if exists "spot_saves_insert" on public.spot_saves;

create policy "spot_saves_select"
  on public.spot_saves for select
  using (user_id = auth.uid()::text);

create policy "spot_saves_insert"
  on public.spot_saves for insert
  with check (user_id = auth.uid()::text);

-- ═══════════════════════════════════════════════════════════════════════
-- spot-photos storage bucket
-- ═══════════════════════════════════════════════════════════════════════

-- Drop legacy prototype policies
drop policy if exists "spot-photos read"   on storage.objects;
drop policy if exists "spot-photos insert" on storage.objects;
drop policy if exists "spot-photos update" on storage.objects;

-- Drop and recreate production policies (idempotent)
drop policy if exists "spot-photos_select" on storage.objects;
drop policy if exists "spot-photos_insert" on storage.objects;
drop policy if exists "spot-photos_update" on storage.objects;

create policy "spot-photos_select"
  on storage.objects for select
  using (bucket_id = 'spot-photos');

create policy "spot-photos_insert"
  on storage.objects for insert
  with check (bucket_id = 'spot-photos' and auth.role() = 'authenticated');

create policy "spot-photos_update"
  on storage.objects for update
  using (bucket_id = 'spot-photos' and auth.role() = 'authenticated')
  with check (bucket_id = 'spot-photos' and auth.role() = 'authenticated');
