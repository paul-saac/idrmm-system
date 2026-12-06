-- Intent: enable live cross-user Supabase Realtime updates across project
-- schedule tables (tasks, categories, dependencies, baselines, worker
-- assignments), Today's Progress Logs (progress_override_logs), and
-- Material/Equipment requests & task assignments. Sets REPLICA IDENTITY FULL
-- on project_id-filtered tables so DELETE events (e.g., deleting a task or
-- clearing a baseline) also match project_id=eq.<id> filters immediately.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

alter table public.estimate_categories replica identity full;
alter table public.estimate_tasks replica identity full;
alter table public.estimate_dependencies replica identity full;
alter table public.schedule_baselines replica identity full;
alter table public.progress_override_logs replica identity full;
alter table public.material_requests replica identity full;
alter table public.equipment_requests replica identity full;
alter table public.equipment_task_assignments replica identity full;
alter table public.equipment_task_plans replica identity full;

do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'estimate_categories',
    'estimate_tasks',
    'estimate_dependencies',
    'schedule_baselines',
    'progress_override_logs',
    'material_requests',
    'equipment_requests',
    'equipment_task_assignments',
    'equipment_task_plans',
    'task_worker_assignments',
    'category_worker_assignments'
  ] loop
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = v_table
    ) then
      execute format('alter publication supabase_realtime add table public.%I', v_table);
    end if;
  end loop;
end $$;

commit;
