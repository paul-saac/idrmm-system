-- Intent: derive equipment assignment dates and availability from saved task work and dependencies.
begin;
set local lock_timeout = '5s';

create view public._equipment_dated_work as
  with task_dates as (
    select t.project_id, t.id, t.category_id, min(e.entry_date) as actual_start, max(e.entry_date) as last_work
    from public.estimate_tasks t join public.task_progress_entries e on e.task_id = t.id
    where e.quantity_completed > 0 or coalesce(e.labor_cost, 0) + coalesce(e.material_cost, 0)
      + coalesce(e.equipment_cost, 0) + coalesce(e.other_cost, 0) > 0
      or exists (select 1 from public.task_progress_material_entries m where m.progress_entry_id = e.id and m.quantity_used > 0)
    group by t.project_id, t.id, t.category_id
  )
  select project_id, 'task-' || id as item_key, actual_start, last_work from task_dates
  union all
  select project_id, 'category-' || category_id, min(actual_start), max(last_work) from task_dates group by project_id, category_id
  union all
  select c.project_id, 'category-' || c.id, min(e.entry_date), max(e.entry_date)
    from public.estimate_categories c join public.category_progress_entries e on e.category_id = c.id
    where not exists (select 1 from public.estimate_tasks t where t.category_id = c.id and t.project_id = c.project_id)
      and (e.quantity_completed > 0 or coalesce(e.labor_cost, 0) + coalesce(e.material_cost, 0)
        + coalesce(e.equipment_cost, 0) + coalesce(e.other_cost, 0) > 0
        or exists (select 1 from public.category_progress_material_entries m where m.progress_entry_id = e.id and m.quantity_used > 0))
    group by c.project_id, c.id;

create function public._equipment_waiting_for_predecessor(p_project bigint, p_item_key text)
returns boolean language sql stable set search_path = public, pg_temp as $$
  with recursive predecessors(task_id, category_id) as (
    select d.predecessor_task_id, d.predecessor_category_id
    from public.estimate_dependencies d where d.project_id = p_project
      and (d.successor_key = replace(p_item_key, '-', ':') or d.successor_category_id = (
        select t.category_id from public.estimate_tasks t where t.project_id = p_project and 'task-' || t.id = p_item_key))
    union
    select d.predecessor_task_id, d.predecessor_category_id
    from predecessors prior
    left join public.estimate_tasks t on t.id = prior.task_id and t.project_id = p_project
    left join public.estimate_categories c on c.id = prior.category_id and c.project_id = p_project
    join public.estimate_dependencies d on d.project_id = p_project
      and (d.successor_task_id = prior.task_id or d.successor_category_id = prior.category_id)
    where coalesce(t.is_milestone, c.is_milestone, false)
  )
  select exists (
    select 1 from predecessors prior
    left join public.estimate_tasks t on t.id = prior.task_id and t.project_id = p_project
    left join public.estimate_categories c on c.id = prior.category_id and c.project_id = p_project
    where case when coalesce(t.is_milestone, c.is_milestone, false) then
      coalesce(t.planned_end_date, c.planned_end_date) is null
      or coalesce(t.planned_end_date, c.planned_end_date) > (now() at time zone 'Asia/Manila')::date
    else not coalesce(public._equipment_work_complete(p_project,
      coalesce('task-' || prior.task_id, 'category-' || prior.category_id)), false) end
  );
$$;

create view public._equipment_assignment_progress as
  select p.id as project_id, ep.item_key, ep.equipment_id, p.project_name, w.name, w.start_date, w.end_date,
    case when progress.started or progress.completed then dates.actual_start end as actual_start,
    case when progress.completed then dates.last_work end as actual_finish,
    case when progress.completed then 'completed'
         when public._equipment_waiting_for_predecessor(p.id, ep.item_key) then 'upcoming'
         when progress.started then 'ongoing'
         when w.end_date >= w.start_date and w.start_date > (now() at time zone 'Asia/Manila')::date then 'upcoming'
         else 'planned' end as use_status
  from public.equipment_task_plans ep
  join public.projects p on p.id = ep.project_id and p.archived_at is null
  join public._equipment_work_dates w on w.project_id = ep.project_id and w.item_key = ep.item_key
  left join public._equipment_dated_work dates on dates.project_id = ep.project_id and dates.item_key = ep.item_key
  cross join lateral (select public._equipment_work_complete(p.id, ep.item_key) as completed,
    public._equipment_work_started(p.id, ep.item_key) as started) progress;

-- Planned dates still reserve the equipment before work begins. While work is
-- ongoing, cover any early start and any overrun through the current work day.
create or replace view public._equipment_booking_ranges as
  select a.project_id, a.item_key, a.equipment_id, a.project_name, a.name,
    case when a.use_status = 'ongoing' then least(a.start_date, a.actual_start) else a.start_date end as start_date,
    a.end_date as planned_end,
    case when a.use_status = 'ongoing' then greatest(a.end_date, (now() at time zone 'Asia/Manila')::date) else a.end_date end as end_date,
    ep.reserved_through, ep.overrun_cleared
  from public._equipment_assignment_progress a join public.equipment_task_plans ep
    on ep.project_id = a.project_id and ep.item_key = a.item_key and ep.equipment_id = a.equipment_id;

create or replace function public._equipment_allocation_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare own_start date; own_end date; other record; asset_name text; visible boolean;
begin
  select name into asset_name from public.equipment where id = new.equipment_id for update;
  if tg_op = 'INSERT' and exists (select 1 from public.equipment_task_plans
    where project_id = new.project_id and item_key = new.item_key and equipment_id = new.equipment_id) then return new; end if;
  if tg_op = 'UPDATE' and (new.project_id, new.item_key, new.equipment_id) = (old.project_id, old.item_key, old.equipment_id) then return new; end if;
  if public._equipment_work_complete(new.project_id, new.item_key) then return new; end if;
  if exists (select 1 from public.equipment where id = new.equipment_id and status in ('maintenance','retired')) then
    raise exception 'Equipment under maintenance or retired cannot be allocated.' using errcode = '22023'; end if;
  select start_date, end_date into own_start, own_end
    from public._equipment_work_dates where project_id = new.project_id and item_key = new.item_key;
  if own_start is null or own_end is null or own_end < own_start then
    raise exception 'Set valid task start and end dates before assigning equipment.' using errcode = '22023'; end if;
  if public._equipment_work_started(new.project_id, new.item_key)
    and not public._equipment_waiting_for_predecessor(new.project_id, new.item_key) then
    own_end := greatest(own_end, (now() at time zone 'Asia/Manila')::date);
    own_start := least(own_start, (select actual_start from public._equipment_dated_work
      where project_id = new.project_id and item_key = new.item_key));
  end if;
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

create or replace function public.equipment_catalog_assignment_summary()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or public.app_session_is_active() is not true or public.invitation_setup_complete() is not true
    or coalesce(public.get_my_role()::text, '') not in ('admin','super_admin','project_manager','foreman') then
    raise exception 'Not authorized to view equipment assignments.' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
    'equipmentId', a.equipment_id, 'projectId', a.project_id, 'projectName', a.project_name,
    'itemKey', a.item_key, 'taskName', a.name, 'kind', 'planned', 'startDate', a.start_date, 'endDate', a.end_date,
    'canViewProject', viewer.can_view, 'useStatus', a.use_status,
    'actualStartDate', case when viewer.can_view then a.actual_start end,
    'actualFinishDate', case when viewer.can_view then a.actual_finish end
  ) order by a.equipment_id, a.project_id, a.item_key)
  from public._equipment_assignment_progress a join public.equipment e on e.id = a.equipment_id
    and e.status not in ('maintenance','retired')
  cross join lateral (select coalesce(public.project_access_level(a.project_id) in ('view','edit'), false) as can_view) viewer
  ), '[]'::jsonb);
end $$;

revoke all on public._equipment_dated_work, public._equipment_assignment_progress from public, anon, authenticated;
revoke all on function public._equipment_waiting_for_predecessor(bigint,text), public.confirm_equipment_booking(bigint,text,bigint,date) from public, anon, authenticated;

-- The previous picker checked for a manual confirmation before saving. Keep its
-- read call compatible during deployment; the allocation guard checks dates.
create or replace function public.equipment_booking_warnings(p_project_id bigint, p_item_key text, p_equipment_ids bigint[])
returns table (equipment text, task text, project text)
language sql stable set search_path = public, pg_temp as $$
  select null::text, null::text, null::text where false;
$$;

notify pgrst, 'reload schema';
commit;
