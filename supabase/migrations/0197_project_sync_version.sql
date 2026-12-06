-- Intent: provide a fast, security-definer project_sync_version(p_project_id)
-- RPC returning a compact digest of schedule, progress log, baseline, proposal,
-- worker/equipment assignment, and requisition state so connected clients can
-- reliably stay live across users without reloading the page.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create or replace function public.project_sync_version(p_project_id bigint)
returns text language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_cats text;
  v_tasks text;
  v_deps text;
  v_baselines text;
  v_proposals text;
  v_logs text;
  v_reqs text;
  v_workers text;
  v_equip text;
begin
  if public.app_session_is_active() is not true or public.invitation_setup_complete() is not true
    or coalesce(public.project_access_level(p_project_id), 'none') not in ('view', 'edit') then
    raise exception 'You do not have permission to view this project.' using errcode = '42501';
  end if;

  select coalesce(md5(string_agg(
    concat_ws('|', id, category_name, planned_start_date, planned_end_date, priority, is_milestone, weather_sensitive, sort_order),
    ';' order by id
  )), '0') into v_cats
  from public.estimate_categories
  where project_id = p_project_id;

  select coalesce(md5(string_agg(
    concat_ws('|', id, category_id, task_name, planned_start_date, planned_end_date, priority, is_milestone, weather_sensitive, sort_order),
    ';' order by id
  )), '0') into v_tasks
  from public.estimate_tasks
  where project_id = p_project_id;

  select coalesce(md5(string_agg(
    concat_ws('|', id, predecessor_category_id, predecessor_task_id, successor_category_id, successor_task_id),
    ';' order by id
  )), '0') into v_deps
  from public.estimate_dependencies
  where project_id = p_project_id;

  select coalesce(md5(string_agg(
    concat_ws('|', id, slot, created_at),
    ';' order by id
  )), '0') into v_baselines
  from public.schedule_baselines
  where project_id = p_project_id;

  select coalesce(md5(string_agg(
    concat_ws('|', id, slot, status, proposed_at, edited_at, edit_count, reviewed_at, baseline_id),
    ';' order by id
  )), '0') into v_proposals
  from public.schedule_baseline_proposals
  where project_id = p_project_id;

  select concat_ws('|', count(*), coalesce(max(id), 0), coalesce(max(created_at)::text, '0'))
    into v_logs
  from public.progress_override_logs
  where project_id = p_project_id;

  select concat_ws('/',
    (select concat_ws('|', count(*), coalesce(max(updated_at)::text, '0'), coalesce(string_agg(status, ',' order by id), ''))
       from public.material_requests where project_id = p_project_id),
    (select concat_ws('|', count(*), coalesce(max(updated_at)::text, '0'), coalesce(string_agg(status, ',' order by id), ''))
       from public.equipment_requests where project_id = p_project_id)
  ) into v_reqs;

  select concat_ws('/',
    (select concat_ws('|', count(*), coalesce(sum(twa.worker_id), 0))
       from public.task_worker_assignments twa
       join public.estimate_tasks et on et.id = twa.task_id
       where et.project_id = p_project_id),
    (select concat_ws('|', count(*), coalesce(sum(cwa.worker_id), 0))
       from public.category_worker_assignments cwa
       join public.estimate_categories ec on ec.id = cwa.category_id
       where ec.project_id = p_project_id)
  ) into v_workers;

  select concat_ws('/',
    (select concat_ws('|', count(*), coalesce(max(id), 0))
       from public.equipment_task_assignments where project_id = p_project_id),
    (select concat_ws('|', count(*), coalesce(max(id), 0))
       from public.equipment_task_plans where project_id = p_project_id)
  ) into v_equip;

  return md5(concat_ws('#', v_cats, v_tasks, v_deps, v_baselines, v_proposals, v_logs, v_reqs, v_workers, v_equip));
end $$;
revoke all on function public.project_sync_version(bigint) from public, anon;
grant execute on function public.project_sync_version(bigint) to authenticated;

notify pgrst, 'reload schema';
commit;
