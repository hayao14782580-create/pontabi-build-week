-- One-off data cleanup: remove the mis-saved "Rakuten Crimson House" spot.
-- It was created by the old broken Instagram import path (garbage query →
-- unrelated top result) before the 2026-07-04 fix. No legitimate saves exist.
--
-- Note: the orphaned photo object (spot-photos/ChIJo74rCHSKGGARzZV-yLiX-wU.jpg)
-- cannot be deleted via SQL (storage tables are API-managed); it is harmless
-- and can be removed from the dashboard if desired.

delete from public.spot_saves
where place_id = 'ChIJo74rCHSKGGARzZV-yLiX-wU';

delete from public.spots
where place_id = 'ChIJo74rCHSKGGARzZV-yLiX-wU';
