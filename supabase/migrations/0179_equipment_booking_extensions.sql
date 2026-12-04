-- Intent: warn about overdue equipment use and reserve explicitly confirmed extensions.
begin;
set local lock_timeout = '5s';

alter table public.equipment_task_plans
  add column reserved_through date,
  add column overrun_cleared boolean not null default false;

create view public._equipment_work_dates as
  select project_id, 'task-' || id as item_key, task_name as name,
    planned_start_date as start_date, planned_end_date as end_date
  from public.estimate_tasks
  union all
  select c.project_id, 'category-' || c.id, c.category_name,
    case when count(t.id) > 0 then min(t.planned_start_date) else c.planned_start_date end,
    case when count(t.id) > 0 then max(t.planned_end_date) else c.planned_end_date end
  from public.estimate_categories c
  left join public.estimate_tasks t on t.project_id = c.project_id and t.category_id = c.id
  group by c.project_id, c.id, c.category_name, c.planned_start_date, c.planned_end_date;

create view public._equipment_booking_ranges as
  select ep.project_id, ep.item_key, ep.equipment_id, p.project_name, w.name, w.start_date,
    w.end_date as planned_end, greatest(w.end_date, ep.reserved_through) as end_date,
    ep.reserved_through, ep.overrun_cleared
  from public.equipment_task_plans ep
  join public.projects p on p.id = ep.project_id and p.archived_at is null
  join public._equipment_work_dates w using (project_id, item_key);

revoke all on public._equipment_work_dates, public._equipment_booking_ranges from public, anon, authenticated;

create or replace function public._equipment_allocation_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare own_start date; own_end date; other record; asset_name text; visible boolean;
begin
  select name into asset_name from public.equipment where id = new.equipment_id for update;
  if tg_op = 'INSERT' and exists (select 1 from public.equipment_task_plans
    where project_id = new.project_id and item_key = new.item_key and equipment_id = new.equipment_id) then return new; end if;
  if tg_op = 'UPDATE' and (new.project_id, new.item_key, new.equipment_id) = (old.project_id, old.item_key, old.equipment_id)
    and (new.reserved_through is null or new.reserved_through <= old.reserved_through) then return new; end if;
  if public._equipment_work_complete(new.project_id, new.item_key) then return new; end if;
  if exists (select 1 from public.equipment where id = new.equipment_id and status in ('maintenance','retired')) then
    raise exception 'Equipment under maintenance or retired cannot be allocated.' using errcode = '22023'; end if;
  select start_date, greatest(end_date, new.reserved_through) into own_start, own_end
    from public._equipment_work_dates where project_id = new.project_id and item_key = new.item_key;
  if own_start is null or own_end is null or own_end < own_start then
    raise exception 'Set valid task start and end dates before assigning equipment.' using errcode = '22023'; end if;
  select b.* into other from public._equipment_booking_ranges b
    where b.equipment_id = new.equipment_id and (b.project_id, b.item_key) <> (new.project_id, new.item_key)
      and not public._equipment_work_complete(b.project_id, b.item_key)
      and (b.start_date is null or b.end_date is null or (b.start_date <= own_end and b.end_date >= own_start))
    order by b.project_id, b.item_key limit 1;
  if found then
    visible := coalesce(public.project_access_level(other.project_id) in ('view','edit'), false);
    raise exception '% is already assigned to overlapping unfinished work.', asset_name using errcode = 'P0001',
      detail = jsonb_build_object('equipmentConflict', true, 'equipment', asset_name,
        'projectName', case when visible then other.project_name end,
        'task', case when visible then other.name else 'A task in another project' end,
        'startDate', case when visible then other.start_date end,
        'endDate', case when visible then other.end_date end)::text;
  end if;
  return new;
end $$;

create or replace function public.check_linked_schedule_equipment(p_project_id bigint, p_changes jsonb)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare asset_id bigint;
begin
  if public.app_session_is_active() is not true or public.invitation_setup_complete() is not true
    or public.project_access_level(p_project_id) is distinct from 'edit' then
    raise exception 'You do not have permission to edit this project.' using errcode = '42501'; end if;
  for asset_id in select distinct ep.equipment_id from public.equipment_task_plans ep
    where ep.project_id = p_project_id and exists (
      select 1 from jsonb_to_recordset(p_changes) x(kind text, id bigint)
      where ep.item_key = x.kind || '-' || x.id or (x.kind = 'task' and ep.item_key = 'category-' || (
        select t.category_id from public.estimate_tasks t where t.id = x.id and t.project_id = p_project_id)))
    order by ep.equipment_id
  loop
    perform id from public.equipment where id = asset_id for update;
    if exists (
      select 1 from public._equipment_booking_ranges a join public._equipment_booking_ranges b
        on a.equipment_id = b.equipment_id and (a.project_id, a.item_key) <> (b.project_id, b.item_key)
      where a.project_id = p_project_id and a.equipment_id = asset_id
        and not public._equipment_work_complete(a.project_id, a.item_key)
        and not public._equipment_work_complete(b.project_id, b.item_key)
        and (a.start_date is null or a.end_date is null or b.start_date is null or b.end_date is null
          or (a.start_date <= b.end_date and a.end_date >= b.start_date))
    ) then
      raise exception '% has an overlapping equipment assignment. Adjust the schedule or its equipment allocation.',
        (select name from public.equipment where id = asset_id) using errcode = '22023';
    end if;
  end loop;
end $$;
revoke all on function public.check_linked_schedule_equipment(bigint,jsonb) from public, anon;
grant execute on function public.check_linked_schedule_equipment(bigint,jsonb) to authenticated;

create function public.confirm_equipment_booking(p_project_id bigint, p_item_key text, p_equipment_id bigint, p_through date)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare booking record; today date := (now() at time zone 'Asia/Manila')::date;
begin
  if auth.uid() is null or public.app_session_is_active() is not true or public.invitation_setup_complete() is not true
    or coalesce(public.get_my_role()::text, '') not in ('admin','super_admin','project_manager')
    or public.project_access_level(p_project_id) is distinct from 'edit' then
    raise exception 'You do not have permission to manage this booking.' using errcode = '42501'; end if;
  if public.system_backup_maintenance() then raise exception 'Saving is temporarily paused.' using errcode = '55000'; end if;
  perform id from public.projects where id = p_project_id for update;
  perform id from public.equipment where id = p_equipment_id for update;
  select * into booking from public._equipment_booking_ranges
    where project_id = p_project_id and item_key = p_item_key and equipment_id = p_equipment_id;
  if not found or public._equipment_work_complete(p_project_id, p_item_key)
    or not coalesce(public._equipment_work_started(p_project_id, p_item_key), false) then
    raise exception 'Only an ongoing equipment booking can be updated.' using errcode = '22023'; end if;
  if p_through is not null and (not isfinite(p_through) or booking.planned_end is null
    or p_through <= booking.planned_end or p_through < today) then
    raise exception 'Choose a date after the planned end and on or after today.' using errcode = '22023'; end if;
  update public.equipment_task_plans set reserved_through = p_through, overrun_cleared = p_through is null
    where project_id = p_project_id and item_key = p_item_key and equipment_id = p_equipment_id;
end $$;

create function public.equipment_booking_warnings(p_project_id bigint, p_item_key text, p_equipment_ids bigint[])
returns table (equipment text, task text, project text)
language sql stable security definer set search_path = public, pg_temp as $$
  select distinct asset.name,
    case when public.project_access_level(b.project_id) in ('view','edit') then b.name else 'Ongoing work on another project' end,
    case when public.project_access_level(b.project_id) in ('view','edit') then b.project_name end
  from public._equipment_work_dates own
  join public._equipment_booking_ranges b on (b.project_id, b.item_key) <> (own.project_id, own.item_key)
  join public.equipment asset on asset.id = b.equipment_id and asset.status in ('available','assigned')
  where own.project_id = p_project_id and own.item_key = p_item_key
    and auth.uid() is not null and public.app_session_is_active() and public.invitation_setup_complete()
    and public.project_access_level(p_project_id) = 'edit'
    and b.equipment_id = any(p_equipment_ids) and not b.overrun_cleared
    and b.start_date is not null and b.end_date < (now() at time zone 'Asia/Manila')::date
    and own.end_date >= (now() at time zone 'Asia/Manila')::date
    and not public._equipment_work_complete(own.project_id, own.item_key)
    and public._equipment_work_started(b.project_id, b.item_key)
    and not public._equipment_work_complete(b.project_id, b.item_key)
  order by 1, 2, 3;
$$;

revoke all on function public.confirm_equipment_booking(bigint,text,bigint,date), public.equipment_booking_warnings(bigint,text,bigint[]) from public, anon;
grant execute on function public.confirm_equipment_booking(bigint,text,bigint,date), public.equipment_booking_warnings(bigint,text,bigint[]) to authenticated;
notify pgrst, 'reload schema';
commit;
