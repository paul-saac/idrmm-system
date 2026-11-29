-- Intent: identify the selected Philippine city for informational weather.
-- Existing written addresses and coordinates are preserved; no city is guessed.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '20s';
ALTER TABLE public.projects ADD COLUMN IF NOT EXISTS location_city_id bigint;
ALTER TABLE public.projects ADD CONSTRAINT projects_location_city_id_check
  CHECK (location_city_id IS NULL OR location_city_id > 0);
COMMENT ON COLUMN public.projects.location_city_id IS 'GeoNames city/municipality ID selected from the bundled Philippine location list, for area-level weather.';
COMMENT ON COLUMN public.projects.location_latitude IS 'Optional representative latitude of the selected weather location; not proof of the exact site address.';
COMMENT ON COLUMN public.projects.location_longitude IS 'Optional representative longitude of the selected weather location; not proof of the exact site address.';
COMMIT;
