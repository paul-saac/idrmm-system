-- Intent: allow the assigned Foreman to edit Gantt schedule items, dependencies,
-- row ordering, undo/redo checkpoints, and task worker/equipment assignments
-- while keeping project budget/calendar settings, Cost Estimate BOQ writes, and
-- material purchases restricted to Administrators and Project Managers.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

do $$
begin
  if not pg_try_advisory_xact_lock(18244, 7291) then
    raise exception 'A backup operation is active. Retry after it finishes.';
  end if;
  if exists(select 1 from public.system_backup_state where maintenance or recovery_required) then
    raise exception 'Backup maintenance or recovery must finish before changing permissions.';
  end if;
end $$;

create or replace function public.project_workflow_role_allows_write(p_area text)
returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select coalesce(
    public.app_session_is_active() and public.invitation_setup_complete()
    and case p_area
      when 'purchases' then public.get_my_role() in ('admin', 'super_admin')
      when 'planning' then public.get_my_role() in ('admin', 'super_admin', 'project_manager')
      when 'gantt' then public.get_my_role() in ('admin', 'super_admin', 'project_manager', 'foreman')
      else false
    end, false);
$$;
revoke all on function public.project_workflow_role_allows_write(text) from public, anon;
grant execute on function public.project_workflow_role_allows_write(text) to authenticated;

-- Update Gantt-managed tables so the assigned Foreman can edit tasks, schedules,
-- dependencies, row order, undo/redo snapshots, and task resource assignments.
-- Existing project_access_level(project_id) = 'edit' checks still restrict
-- Foremen strictly to their own active assigned projects.
do $$
declare v_table text; v_cmd text; v_check text := 'public.project_workflow_role_allows_write(''gantt'')';
begin
  foreach v_table in array array[
    'estimate_categories',
    'estimate_tasks',
    'estimate_category_material_assignments',
    'estimate_task_material_assignments',
    'estimate_task_other_costs',
    'estimate_dependencies',
    'gantt_snapshots',
    'task_worker_assignments',
    'category_worker_assignments',
    'equipment_task_plans'
  ] loop
    execute format(
      'create or replace trigger project_workflow_role_guard before insert or update or delete on public.%I for each row execute function public.enforce_project_workflow_role(%L)',
      v_table, 'gantt'
    );
    foreach v_cmd in array array['insert', 'update', 'delete'] loop
      execute format('drop policy if exists %I on public.%I', 'Workflow role ' || v_cmd, v_table);
      execute format(
        'create policy %I on public.%I as restrictive for %s to authenticated %s',
        'Workflow role ' || v_cmd, v_table, v_cmd,
        case v_cmd
          when 'insert' then 'with check (' || v_check || ')'
          when 'update' then 'using (' || v_check || ') with check (' || v_check || ')'
          else 'using (' || v_check || ')'
        end
      );
    end loop;
  end loop;
end $$;

-- Keep project-level baseline fields restricted to Admin/PM while allowing the
-- assigned Foreman's Gantt edits to advance the undo/redo history cursor.
drop trigger if exists project_planning_fields_role_guard on public.projects;
create trigger project_planning_fields_role_guard
before update of start_date, target_end_date, working_days, holidays,
  allocated_budget, default_labor_cost_percent
on public.projects for each row
execute function public.enforce_project_workflow_role('planning');

drop trigger if exists project_gantt_cursor_role_guard on public.projects;
create trigger project_gantt_cursor_role_guard
before update of gantt_undo_cursor_id
on public.projects for each row
execute function public.enforce_project_workflow_role('gantt');

create or replace function public.save_work_item_workers(
  p_project_id bigint, p_kind text, p_item_id bigint, p_worker_ids bigint[]
)
returns void language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_worker_ids bigint[];
begin
  if public.project_workflow_role_allows_write('gantt') is not true
    or public.project_access_level(p_project_id) is distinct from 'edit' then
    raise exception 'You are not authorized to manage task assignments.' using errcode = '42501';
  end if;

  select coalesce(array_agg(distinct selected.worker_id), '{}') into v_worker_ids
  from unnest(p_worker_ids) as selected(worker_id)
  where not exists (
    select 1 from public.workers w join public.projects p on p.id = p_project_id
    where w.id = selected.worker_id and w.profile_id in (p.project_manager_id, p.foreman_id)
  );

  if p_kind = 'task' then
    perform 1 from public.estimate_tasks where id = p_item_id and project_id = p_project_id for update;
    if not found then raise exception 'Task not found in this project.' using errcode = '22023'; end if;
    delete from public.task_worker_assignments where task_id = p_item_id and not (worker_id = any(v_worker_ids));
    insert into public.task_worker_assignments (task_id, worker_id)
    select p_item_id, worker_id from unnest(v_worker_ids) as selected(worker_id)
    on conflict do nothing;
  elsif p_kind = 'category' then
    perform 1 from public.estimate_categories where id = p_item_id and project_id = p_project_id for update;
    if not found then raise exception 'Phase not found in this project.' using errcode = '22023'; end if;
    delete from public.category_worker_assignments where category_id = p_item_id and not (worker_id = any(v_worker_ids));
    insert into public.category_worker_assignments (category_id, worker_id)
    select p_item_id, worker_id from unnest(v_worker_ids) as selected(worker_id)
    on conflict do nothing;
  else
    raise exception 'Select a valid task or phase.' using errcode = '22023';
  end if;
end $$;

revoke all on function public.save_work_item_workers(bigint, text, bigint, bigint[]) from public, anon;
grant execute on function public.save_work_item_workers(bigint, text, bigint, bigint[]) to authenticated;
notify pgrst, 'reload schema';
commit;
