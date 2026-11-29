-- Intent: store an optional confirmed site pin alongside the existing project address.
-- Existing project data, access policies, schedules and assignments are unchanged.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '20s';

ALTER TABLE public.projects
  ADD COLUMN IF NOT EXISTS location_latitude double precision,
  ADD COLUMN IF NOT EXISTS location_longitude double precision;

ALTER TABLE public.projects ADD CONSTRAINT projects_location_coordinates_check CHECK (
  (location_latitude IS NULL AND location_longitude IS NULL)
  OR (location_latitude IS NOT NULL AND location_longitude IS NOT NULL
    AND location_latitude BETWEEN -90 AND 90
    AND location_longitude BETWEEN -180 AND 180)
);

COMMENT ON COLUMN public.projects.location_latitude IS 'User-confirmed construction site latitude; optional and independent of the written address.';
COMMENT ON COLUMN public.projects.location_longitude IS 'User-confirmed construction site longitude; optional and independent of the written address.';
COMMIT;
