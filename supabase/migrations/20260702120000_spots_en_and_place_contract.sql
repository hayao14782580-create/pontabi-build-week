-- rhyme-jp: ensure the spots columns the client reads/writes exist.
--
-- name_en / area_en: English name + neighborhood, written by the translate
--   backfill (gemini-translate). Referenced by the client (src/data/spots.ts)
--   but never defined in a migration — may have been added by hand in the
--   dashboard, so guard with IF NOT EXISTS.
--
-- google_maps_uri / user_rating_count / price_level / primary_type_display:
--   already introduced in 20260614060000, re-asserted here idempotently because
--   the client's insertSpot expansion depends on these exact column names.
--
-- All additive and idempotent — safe to run on any existing DB.

alter table public.spots
  add column if not exists name_en              text,   -- English/romaji display name
  add column if not exists area_en              text,   -- English neighborhood label
  add column if not exists google_maps_uri      text,   -- nav deep-link (product core)
  add column if not exists user_rating_count    integer,-- Places userRatingCount
  add column if not exists price_level          text,   -- PRICE_LEVEL_* enum string
  add column if not exists primary_type_display text;   -- localized primary type label
