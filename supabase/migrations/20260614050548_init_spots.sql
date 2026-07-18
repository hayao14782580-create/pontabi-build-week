-- rhyme-jp: saved spots cache + best-photo storage.

create table if not exists public.spots (
  place_id      text primary key,
  name          text,
  address       text,
  lat           double precision,
  lng           double precision,
  phone         text,
  opening_hours jsonb,          -- weekday description strings from Places
  photo_path    text,           -- storage path in spot-photos bucket (best photo)
  created_at    timestamptz not null default now()
);

alter table public.spots enable row level security;

-- Public read (spots are not private data); authenticated-only write.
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

-- Public bucket for the single best photo per spot.
insert into storage.buckets (id, name, public)
values ('spot-photos', 'spot-photos', true)
on conflict (id) do nothing;

-- Public read (photos are CDN-served); authenticated-only write.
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
