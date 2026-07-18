-- Tighten spots writes. The original spots_update policy let ANY authenticated
-- user (anonymous sessions included) update EVERY column of EVERY spot —
-- names, coordinates, addresses could be tampered with globally.
--
-- Clients legitimately update only: name_en / area_en (translation backfill)
-- and photo_path (photo upload). Use column-level grants to allow exactly
-- those; the row-level policy stays (authenticated may update any row, but
-- only the whitelisted columns).

revoke update on table public.spots from anon;
revoke update on table public.spots from authenticated;

grant update (name_en, area_en, photo_path) on public.spots to authenticated;
