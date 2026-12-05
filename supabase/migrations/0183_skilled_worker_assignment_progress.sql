-- Intent: report skilled worker assignments using the same task progress and dates as equipment assignments.
begin;
set local lock_timeout = '5s';

create function public.skilled_worker_assignment_progress()
returns table (
  worker_id bigint, project_id bigint, item_key text, start_date date, end_date date,
  actual_start date, use_status text, can_view_project boolean
)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or public.app_session_is_active() is not true
    or public.invitation_setup_complete() is not true
    or coalesce(public.get_my_role()::text, '') not in ('admin','super_admin','project_manager','foreman') then
    raise exception 'Not authorized to view worker assignments.' using errcode = '42501';
  end if;

  return query
  with assignments as (
    select a.worker_id, t.project_id, 'task-' || t.id as item_key
    from public.task_worker_assignments a join public.estimate_tasks t on t.id = a.task_id
    union all
    select a.worker_id, c.project_id, 'category-' || c.id
    from public.category_worker_assignments a join public.estimate_categories c on c.id = a.category_id
  ), progress as (
    select distinct a.project_id, a.item_key, p.status = 'completed' or p.archived_at is not null as project_finished
    from assignments a join public.projects p on p.id = a.project_id
  )
  select a.worker_id, a.project_id, a.item_key, w.start_date, w.end_date,
    case when visibility.can_view then dates.actual_start end,
    case
      when p.project_finished or public._equipment_work_complete(a.project_id, a.item_key) then 'completed'
      when public._equipment_waiting_for_predecessor(a.project_id, a.item_key) then 'upcoming'
      when public._equipment_work_started(a.project_id, a.item_key) then 'ongoing'
      when w.end_date >= w.start_date and w.start_date > (now() at time zone 'Asia/Manila')::date then 'upcoming'
      else 'planned'
    end,
    visibility.can_view
  from assignments a
  join progress p on p.project_id = a.project_id and p.item_key = a.item_key
  join public.workers member on member.id = a.worker_id and member.category = 'skilled' and member.employment_type = 'employee'
  join public._equipment_work_dates w on w.project_id = a.project_id and w.item_key = a.item_key
  left join public._equipment_dated_work dates on dates.project_id = a.project_id and dates.item_key = a.item_key
  cross join lateral (select coalesce(public.project_access_level(a.project_id) in ('view','edit'), false) as can_view) visibility;
end $$;

revoke all on function public.skilled_worker_assignment_progress() from public, anon;
grant execute on function public.skilled_worker_assignment_progress() to authenticated;
notify pgrst, 'reload schema';
commit;
