-- Intent: save each task's worker selections atomically so a failed save keeps the prior assignments.
begin;
set local lock_timeout = '5s';

create function public.save_work_item_workers(
  p_project_id bigint, p_kind text, p_item_id bigint, p_worker_ids bigint[]
)
returns void language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_worker_ids bigint[];
begin
  if public.project_workflow_role_allows_write('planning') is not true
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

revoke all on function public.save_work_item_workers(bigint,text,bigint,bigint[]) from public, anon;
grant execute on function public.save_work_item_workers(bigint,text,bigint,bigint[]) to authenticated;
notify pgrst, 'reload schema';
commit;
