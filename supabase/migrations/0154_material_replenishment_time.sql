-- Intent: capture expected supplier replenishment working days on purchase records.
-- Existing purchases remain unconfigured; no quantities, costs or usage are changed.
begin;
set local lock_timeout = '5s';
alter table public.material_purchases add column replenishment_days integer
  check (replenishment_days between 1 and 365);
comment on column public.material_purchases.replenishment_days is
  'Expected future replenishment lead time in project working days. Latest recorded setting per project material and unit is reused.';
commit;
