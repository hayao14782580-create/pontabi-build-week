-- Enrich spots cache with the rest of the Places fields we now save at fetch time.
-- Prototype: all nullable, populated by the one-shot re-fetch script.

alter table public.spots
  add column if not exists primary_type         text,   -- e.g. "cafe"
  add column if not exists primary_type_display text,   -- localized label e.g. "コーヒーショップ・喫茶店"
  add column if not exists types                jsonb,  -- full Places types[] for pin/concept resolution
  add column if not exists rating               double precision,
  add column if not exists user_rating_count    integer,
  add column if not exists area                 text,   -- neighborhood (sublocality) for card label
  add column if not exists website              text,   -- websiteURI
  add column if not exists google_maps_uri      text,   -- nav deep-link (product core)
  add column if not exists business_status      text,   -- OPERATIONAL / CLOSED_* (closed-spot rejection)
  add column if not exists editorial_summary    text,   -- short Google blurb
  add column if not exists price_level          text;   -- PRICE_LEVEL_* enum string
