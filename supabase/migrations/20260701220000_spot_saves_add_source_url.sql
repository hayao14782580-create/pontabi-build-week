-- Add source_url column to spot_saves to store the original TikTok/Instagram/link URL.
alter table public.spot_saves
  add column if not exists source_url text;
