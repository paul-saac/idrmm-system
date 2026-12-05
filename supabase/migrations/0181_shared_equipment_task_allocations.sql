-- Intent: allow shared equipment allocations on the same dates across tasks and projects.
begin;
set local lock_timeout = '5s';

create or replace function public._equipment_allocation_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  asset_status text;
  own_start date;
  own_end date;
begin
  select status::text into asset_status from public.equipment where id = new.equipment_id for update;
  if tg_op = 'INSERT' and exists (select 1 from public.equipment_task_plans
    where project_id = new.project_id and item_key = new.item_key and equipment_id = new.equipment_id) then return new; end if;
  if tg_op = 'UPDATE' and (new.project_id, new.item_key, new.equipment_id) = (old.project_id, old.item_key, old.equipment_id) then
    return new;
  end if;
  if public._equipment_work_complete(new.project_id, new.item_key) then return new; end if;
  if asset_status in ('maintenance', 'retired') then
    raise exception 'Equipment under maintenance or retired cannot be allocated.' using errcode = '22023';
  end if;
  select start_date, end_date into own_start, own_end
    from public._equipment_work_dates where project_id = new.project_id and item_key = new.item_key;
  if own_start is null or own_end is null or own_end < own_start then
    raise exception 'Set valid task start and end dates before assigning equipment.' using errcode = '22023';
  end if;
  return new;
end $$;

-- Preserve the linked-schedule RPC contract for deployed clients.
create or replace function public.check_linked_schedule_equipment(p_project_id bigint, p_changes jsonb)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if public.app_session_is_active() is not true or public.invitation_setup_complete() is not true
    or public.project_access_level(p_project_id) is distinct from 'edit' then
    raise exception 'You do not have permission to edit this project.' using errcode = '42501';
  end if;
end $$;

notify pgrst, 'reload schema';
commit;
