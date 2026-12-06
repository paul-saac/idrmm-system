-- Intent: allow Administrators and Project Managers to restore a saved
-- schedule baseline slot (e.g. Baseline 0 after clearing Baseline 1) back to
-- the live project schedule atomically without losing saved baselines or
-- progress logs.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create or replace function public.restore_schedule_baseline(
  p_project_id bigint,
  p_slot integer,
  p_expected_id bigint
)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor uuid := auth.uid();
  v_baseline public.schedule_baselines%rowtype;
  v_row jsonb;
  v_link jsonb;
  v_kind text;
  v_id bigint;
  v_from_kind text;
  v_from_id bigint;
  v_to_kind text;
  v_to_id bigint;
  v_restored_count integer := 0;
begin
  if public.system_backup_maintenance() then
    raise exception 'Saving is temporarily paused.' using errcode = '55000';
  end if;
  if v_actor is null or public.project_workflow_role_allows_write('planning') is not true
    or public.project_access_level(p_project_id) is distinct from 'edit' then
    raise exception 'Only Administrators and Project Managers can restore a baseline to the live schedule.' using errcode = '42501';
  end if;
  if p_slot is null or p_slot not between 0 and 10 or p_expected_id is null or p_expected_id <= 0 then
    raise exception 'Choose a saved baseline to restore.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('idrmm-gantt-project:' || p_project_id::text, 0));

  select * into v_baseline
  from public.schedule_baselines
  where id = p_expected_id and project_id = p_project_id and slot = p_slot;

  if not found then
    raise exception 'This baseline slot changed. Reopen Set baseline and try again.' using errcode = '40001';
  end if;

  if v_baseline.snapshot is null or jsonb_typeof(v_baseline.snapshot->'rows') <> 'array' then
    raise exception 'This baseline does not contain any saved schedule rows.' using errcode = '22023';
  end if;

  -- Restore planned dates and milestone flags for matching categories & tasks.
  for v_row in select value from jsonb_array_elements(v_baseline.snapshot->'rows') loop
    v_kind := split_part(coalesce(v_row->>'key', ''), ':', 1);
    if split_part(coalesce(v_row->>'key', ''), ':', 2) ~ '^[0-9]+$' then
      v_id := split_part(v_row->>'key', ':', 2)::bigint;
    else
      v_id := null;
    end if;
    continue when v_id is null or v_id <= 0;

    if v_kind = 'category' then
      update public.estimate_categories
      set
        planned_start_date = nullif(v_row->>'start', '')::date,
        planned_end_date = nullif(v_row->>'end', '')::date,
        is_milestone = coalesce((v_row->>'milestone')::boolean, is_milestone)
      where id = v_id and project_id = p_project_id;
      if found then v_restored_count := v_restored_count + 1; end if;
    elsif v_kind = 'task' then
      update public.estimate_tasks
      set
        planned_start_date = nullif(v_row->>'start', '')::date,
        planned_end_date = nullif(v_row->>'end', '')::date,
        is_milestone = coalesce((v_row->>'milestone')::boolean, is_milestone)
      where id = v_id and project_id = p_project_id;
      if found then v_restored_count := v_restored_count + 1; end if;
    end if;
  end loop;

  -- Restore saved dependencies where both endpoints still exist in this project.
  if jsonb_typeof(v_baseline.snapshot->'links') = 'array' then
    delete from public.estimate_dependencies where project_id = p_project_id;
    for v_link in select value from jsonb_array_elements(v_baseline.snapshot->'links') loop
      v_from_kind := split_part(coalesce(v_link->>'from', ''), ':', 1);
      v_to_kind := split_part(coalesce(v_link->>'to', ''), ':', 1);
      if split_part(coalesce(v_link->>'from', ''), ':', 2) ~ '^[0-9]+$'
        and split_part(coalesce(v_link->>'to', ''), ':', 2) ~ '^[0-9]+$' then
        v_from_id := split_part(v_link->>'from', ':', 2)::bigint;
        v_to_id := split_part(v_link->>'to', ':', 2)::bigint;
      else
        continue;
      end if;

      if v_from_kind = 'category' and v_to_kind = 'category' and v_from_id <> v_to_id
        and exists (select 1 from public.estimate_categories where id = v_from_id and project_id = p_project_id)
        and exists (select 1 from public.estimate_categories where id = v_to_id and project_id = p_project_id) then
        insert into public.estimate_dependencies (project_id, predecessor_category_id, successor_category_id)
        values (p_project_id, v_from_id, v_to_id) on conflict do nothing;
      elsif v_from_kind = 'task' and v_to_kind = 'category'
        and exists (select 1 from public.estimate_tasks where id = v_from_id and project_id = p_project_id)
        and exists (select 1 from public.estimate_categories where id = v_to_id and project_id = p_project_id) then
        insert into public.estimate_dependencies (project_id, predecessor_task_id, successor_category_id)
        values (p_project_id, v_from_id, v_to_id) on conflict do nothing;
      elsif v_from_kind = 'category' and v_to_kind = 'task'
        and exists (select 1 from public.estimate_categories where id = v_from_id and project_id = p_project_id)
        and exists (select 1 from public.estimate_tasks where id = v_to_id and project_id = p_project_id) then
        insert into public.estimate_dependencies (project_id, predecessor_category_id, successor_task_id)
        values (p_project_id, v_from_id, v_to_id) on conflict do nothing;
      elsif v_from_kind = 'task' and v_to_kind = 'task' and v_from_id <> v_to_id
        and exists (select 1 from public.estimate_tasks where id = v_from_id and project_id = p_project_id)
        and exists (select 1 from public.estimate_tasks where id = v_to_id and project_id = p_project_id) then
        insert into public.estimate_dependencies (project_id, predecessor_task_id, successor_task_id)
        values (p_project_id, v_from_id, v_to_id) on conflict do nothing;
      end if;
    end loop;
  end if;

  return jsonb_build_object('restored', true, 'restored_count', v_restored_count);
end $$;
revoke all on function public.restore_schedule_baseline(bigint, integer, bigint) from public, anon;
grant execute on function public.restore_schedule_baseline(bigint, integer, bigint) to authenticated;

notify pgrst, 'reload schema';
commit;
