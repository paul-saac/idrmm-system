-- Intent: extend schedule_baseline_proposals so Foreman Draft Mode proposals
-- can include added/deleted tasks & phases, date shifts, dependency edits,
-- priority/milestone/weather edits, 6-dot row reordering, and worker assignments,
-- all applied atomically when the Project Manager or Admin approves.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

alter table public.schedule_baseline_proposals
  add column if not exists draft_snapshot jsonb;

create or replace function public.submit_baseline_proposal(
  p_project_id bigint,
  p_slot integer,
  p_reason text,
  p_changes jsonb,
  p_draft_snapshot jsonb default null
)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor uuid := auth.uid();
  v_name text;
  v_inserted jsonb;
begin
  if public.system_backup_maintenance() then
    raise exception 'Saving is temporarily paused.' using errcode = '55000';
  end if;
  if v_actor is null or public.app_session_is_active() is not true or public.invitation_setup_complete() is not true
    or public.project_access_level(p_project_id) is distinct from 'edit' then
    raise exception 'You do not have permission to propose a baseline for this project.' using errcode = '42501';
  end if;
  if p_slot is null or p_slot not between 1 and 10 then
    raise exception 'Proposed baselines must target Baseline 1 through Baseline 10.' using errcode = '22023';
  end if;
  if p_reason is null or length(btrim(p_reason)) not between 1 and 1000 then
    raise exception 'Enter a reason for this baseline proposal.' using errcode = '22023';
  end if;
  if p_changes is null or jsonb_typeof(p_changes) <> 'array' or jsonb_array_length(p_changes) not between 1 and 10000 then
    raise exception 'Make at least one schedule change before submitting a proposal.' using errcode = '22023';
  end if;

  select coalesce(nullif(btrim(concat_ws(' ', first_name, last_name)), ''), email, 'Team member')
    into v_name from public.profiles where id = v_actor;

  insert into public.schedule_baseline_proposals (
    project_id, slot, status, reason, proposed_changes, draft_snapshot, proposed_by, proposer_name
  ) values (
    p_project_id, p_slot, 'pending', btrim(p_reason), p_changes, p_draft_snapshot, v_actor, coalesce(v_name, 'Team member')
  )
  returning to_jsonb(schedule_baseline_proposals.*) into v_inserted;

  return v_inserted;
end $$;
revoke all on function public.submit_baseline_proposal(bigint, integer, text, jsonb, jsonb) from public, anon;
grant execute on function public.submit_baseline_proposal(bigint, integer, text, jsonb, jsonb) to authenticated;

create or replace function public.review_baseline_proposal(
  p_project_id bigint, p_proposal_id bigint, p_decision text, p_review_notes text default null
)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor uuid := auth.uid();
  v_reviewer text;
  v_proposal public.schedule_baseline_proposals%rowtype;
  v_change record;
  v_cat jsonb;
  v_task jsonb;
  v_dep jsonb;
  v_cat_id bigint;
  v_task_id bigint;
  v_real_cat_id bigint;
  v_real_task_id bigint;
  v_pred_kind text;
  v_pred_id bigint;
  v_cat_map jsonb := '{}'::jsonb;
  v_task_map jsonb := '{}'::jsonb;
  v_keep_cat_ids bigint[] := '{}';
  v_keep_task_ids bigint[] := '{}';
  v_worker_ids bigint[];
  v_existing_slot_id bigint;
  v_baseline jsonb := null;
  v_updated jsonb;
  v_notes text := nullif(btrim(coalesce(p_review_notes, '')), '');
  v_reason_with_audit text;
  v_cat_idx integer := 0;
  v_task_idx integer := 0;
begin
  if public.system_backup_maintenance() then
    raise exception 'Saving is temporarily paused.' using errcode = '55000';
  end if;
  if v_actor is null or public.project_workflow_role_allows_write('planning') is not true
    or public.project_access_level(p_project_id) is distinct from 'edit' then
    raise exception 'Only Administrators and Project Managers can review baseline proposals.' using errcode = '42501';
  end if;
  if p_decision not in ('approved', 'rejected') then
    raise exception 'Choose Approve or Reject.' using errcode = '22023';
  end if;
  if v_notes is not null and length(v_notes) > 1000 then
    raise exception 'Review notes must be 1,000 characters or shorter.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('idrmm-gantt-project:' || p_project_id::text, 0));

  select * into v_proposal
  from public.schedule_baseline_proposals
  where id = p_proposal_id and project_id = p_project_id
  for update;

  if not found then
    raise exception 'Baseline proposal not found.' using errcode = '22023';
  end if;
  if v_proposal.status <> 'pending' then
    raise exception 'This baseline proposal has already been %.', v_proposal.status using errcode = '40001';
  end if;

  select coalesce(nullif(btrim(concat_ws(' ', first_name, last_name)), ''), email, 'Reviewer')
    into v_reviewer from public.profiles where id = v_actor;

  if p_decision = 'approved' then
    if v_proposal.draft_snapshot is not null and jsonb_typeof(v_proposal.draft_snapshot->'categories') = 'array' then
      -- Collect existing positive IDs to keep.
      for v_cat in select value from jsonb_array_elements(v_proposal.draft_snapshot->'categories') loop
        v_cat_id := (v_cat->>'id')::bigint;
        if v_cat_id > 0 then v_keep_cat_ids := array_append(v_keep_cat_ids, v_cat_id); end if;
        if jsonb_typeof(v_cat->'tasks') = 'array' then
          for v_task in select value from jsonb_array_elements(v_cat->'tasks') loop
            v_task_id := (v_task->>'id')::bigint;
            if v_task_id > 0 then v_keep_task_ids := array_append(v_keep_task_ids, v_task_id); end if;
          end loop;
        end if;
      end loop;

      -- Clear dependencies first so deleted/moved rows never fail cycle/FK triggers mid-update.
      delete from public.estimate_dependencies where project_id = p_project_id;

      -- Delete removed tasks and categories.
      delete from public.estimate_tasks
      where project_id = p_project_id and not (id = any(v_keep_task_ids));
      delete from public.estimate_categories
      where project_id = p_project_id and not (id = any(v_keep_cat_ids));

      -- Upsert categories and tasks in draft order.
      v_cat_idx := 0;
      for v_cat in select value from jsonb_array_elements(v_proposal.draft_snapshot->'categories') loop
        v_cat_idx := v_cat_idx + 1;
        v_cat_id := (v_cat->>'id')::bigint;
        if v_cat_id > 0 then
          update public.estimate_categories
          set
            category_name = coalesce(nullif(btrim(v_cat->>'name'), ''), category_name),
            planned_start_date = nullif(v_cat->>'start', '')::date,
            planned_end_date = nullif(v_cat->>'end', '')::date,
            priority = case when (v_cat->>'priority') in ('low', 'medium', 'high') then v_cat->>'priority' else priority end,
            is_milestone = coalesce((v_cat->>'isMilestone')::boolean, false),
            weather_sensitive = coalesce((v_cat->>'weatherSensitive')::boolean, false),
            sort_order = v_cat_idx
          where id = v_cat_id and project_id = p_project_id;
          v_real_cat_id := v_cat_id;
        else
          insert into public.estimate_categories (
            project_id, category_name, planned_start_date, planned_end_date,
            priority, is_milestone, weather_sensitive, sort_order
          ) values (
            p_project_id,
            coalesce(nullif(btrim(v_cat->>'name'), ''), 'New Task'),
            nullif(v_cat->>'start', '')::date,
            nullif(v_cat->>'end', '')::date,
            case when (v_cat->>'priority') in ('low', 'medium', 'high') then v_cat->>'priority' else 'medium' end,
            coalesce((v_cat->>'isMilestone')::boolean, false),
            coalesce((v_cat->>'weatherSensitive')::boolean, false),
            v_cat_idx
          ) returning id into v_real_cat_id;
          v_cat_map := jsonb_set(v_cat_map, array[v_cat_id::text], to_jsonb(v_real_cat_id));
        end if;

        -- Sync category worker assignments.
        if jsonb_typeof(v_cat->'workerIds') = 'array' then
          select coalesce(array_agg(distinct w_id), '{}') into v_worker_ids
          from (
            select (val::text)::bigint as w_id
            from jsonb_array_elements(v_cat->'workerIds') as val
          ) selected
          where selected.w_id > 0
            and exists (select 1 from public.workers w where w.id = selected.w_id)
            and not exists (
              select 1 from public.workers w join public.projects p on p.id = p_project_id
              where w.id = selected.w_id and w.profile_id in (p.project_manager_id, p.foreman_id)
            );
          delete from public.category_worker_assignments
          where category_id = v_real_cat_id and not (worker_id = any(v_worker_ids));
          insert into public.category_worker_assignments (category_id, worker_id)
          select v_real_cat_id, w_id from unnest(v_worker_ids) as w_id
          on conflict do nothing;
        end if;

        -- Upsert tasks inside this category.
        v_task_idx := 0;
        if jsonb_typeof(v_cat->'tasks') = 'array' then
          for v_task in select value from jsonb_array_elements(v_cat->'tasks') loop
            v_task_idx := v_task_idx + 1;
            v_task_id := (v_task->>'id')::bigint;
            if v_task_id > 0 then
              update public.estimate_tasks
              set
                category_id = v_real_cat_id,
                task_name = coalesce(nullif(btrim(v_task->>'name'), ''), task_name),
                planned_start_date = nullif(v_task->>'start', '')::date,
                planned_end_date = nullif(v_task->>'end', '')::date,
                priority = case when (v_task->>'priority') in ('low', 'medium', 'high') then v_task->>'priority' else priority end,
                is_milestone = coalesce((v_task->>'isMilestone')::boolean, false),
                weather_sensitive = coalesce((v_task->>'weatherSensitive')::boolean, false),
                sort_order = v_task_idx
              where id = v_task_id and project_id = p_project_id;
              v_real_task_id := v_task_id;
            else
              insert into public.estimate_tasks (
                project_id, category_id, task_name, planned_start_date, planned_end_date,
                priority, is_milestone, weather_sensitive, sort_order
              ) values (
                p_project_id,
                v_real_cat_id,
                coalesce(nullif(btrim(v_task->>'name'), ''), 'New Task'),
                nullif(v_task->>'start', '')::date,
                nullif(v_task->>'end', '')::date,
                case when (v_task->>'priority') in ('low', 'medium', 'high') then v_task->>'priority' else 'medium' end,
                coalesce((v_task->>'isMilestone')::boolean, false),
                coalesce((v_task->>'weatherSensitive')::boolean, false),
                v_task_idx
              ) returning id into v_real_task_id;
              v_task_map := jsonb_set(v_task_map, array[v_task_id::text], to_jsonb(v_real_task_id));
            end if;

            -- Sync task worker assignments.
            if jsonb_typeof(v_task->'workerIds') = 'array' then
              select coalesce(array_agg(distinct w_id), '{}') into v_worker_ids
              from (
                select (val::text)::bigint as w_id
                from jsonb_array_elements(v_task->'workerIds') as val
              ) selected
              where selected.w_id > 0
                and exists (select 1 from public.workers w where w.id = selected.w_id)
                and not exists (
                  select 1 from public.workers w join public.projects p on p.id = p_project_id
                  where w.id = selected.w_id and w.profile_id in (p.project_manager_id, p.foreman_id)
                );
              delete from public.task_worker_assignments
              where task_id = v_real_task_id and not (worker_id = any(v_worker_ids));
              insert into public.task_worker_assignments (task_id, worker_id)
              select v_real_task_id, w_id from unnest(v_worker_ids) as w_id
              on conflict do nothing;
            end if;
          end loop;
        end if;
      end loop;

      -- Re-insert resolved dependencies.
      for v_cat in select value from jsonb_array_elements(v_proposal.draft_snapshot->'categories') loop
        v_cat_id := (v_cat->>'id')::bigint;
        v_real_cat_id := case when v_cat_id > 0 then v_cat_id else (v_cat_map->>v_cat_id::text)::bigint end;
        if v_real_cat_id is not null and jsonb_typeof(v_cat->'predecessors') = 'array' then
          for v_dep in select value from jsonb_array_elements(v_cat->'predecessors') loop
            v_pred_kind := v_dep->>'kind';
            v_pred_id := (v_dep->>'id')::bigint;
            if v_pred_kind = 'category' then
              v_pred_id := case when v_pred_id > 0 then v_pred_id else (v_cat_map->>v_pred_id::text)::bigint end;
              if v_pred_id is not null and v_pred_id <> v_real_cat_id
                and exists (select 1 from public.estimate_categories where id = v_pred_id and project_id = p_project_id) then
                insert into public.estimate_dependencies (project_id, predecessor_category_id, successor_category_id)
                values (p_project_id, v_pred_id, v_real_cat_id) on conflict do nothing;
              end if;
            elsif v_pred_kind = 'task' then
              v_pred_id := case when v_pred_id > 0 then v_pred_id else (v_task_map->>v_pred_id::text)::bigint end;
              if v_pred_id is not null
                and exists (select 1 from public.estimate_tasks where id = v_pred_id and project_id = p_project_id) then
                insert into public.estimate_dependencies (project_id, predecessor_task_id, successor_category_id)
                values (p_project_id, v_pred_id, v_real_cat_id) on conflict do nothing;
              end if;
            end if;
          end loop;
        end if;

        if jsonb_typeof(v_cat->'tasks') = 'array' then
          for v_task in select value from jsonb_array_elements(v_cat->'tasks') loop
            v_task_id := (v_task->>'id')::bigint;
            v_real_task_id := case when v_task_id > 0 then v_task_id else (v_task_map->>v_task_id::text)::bigint end;
            if v_real_task_id is not null and jsonb_typeof(v_task->'predecessors') = 'array' then
              for v_dep in select value from jsonb_array_elements(v_task->'predecessors') loop
                v_pred_kind := v_dep->>'kind';
                v_pred_id := (v_dep->>'id')::bigint;
                if v_pred_kind = 'category' then
                  v_pred_id := case when v_pred_id > 0 then v_pred_id else (v_cat_map->>v_pred_id::text)::bigint end;
                  if v_pred_id is not null
                    and exists (select 1 from public.estimate_categories where id = v_pred_id and project_id = p_project_id) then
                    insert into public.estimate_dependencies (project_id, predecessor_category_id, successor_task_id)
                    values (p_project_id, v_pred_id, v_real_task_id) on conflict do nothing;
                  end if;
                elsif v_pred_kind = 'task' then
                  v_pred_id := case when v_pred_id > 0 then v_pred_id else (v_task_map->>v_pred_id::text)::bigint end;
                  if v_pred_id is not null and v_pred_id <> v_real_task_id
                    and exists (select 1 from public.estimate_tasks where id = v_pred_id and project_id = p_project_id) then
                    insert into public.estimate_dependencies (project_id, predecessor_task_id, successor_task_id)
                    values (p_project_id, v_pred_id, v_real_task_id) on conflict do nothing;
                  end if;
                end if;
              end loop;
            end if;
          end loop;
        end if;
      end loop;
    else
      -- Fallback for date-only proposals.
      for v_change in
        select
          value->>'kind' as kind,
          (value->>'id')::bigint as item_id,
          (value->>'start')::date as next_start,
          (value->>'end')::date as next_end
        from jsonb_array_elements(v_proposal.proposed_changes)
      loop
        if v_change.kind not in ('task', 'category') or v_change.item_id is null or v_change.item_id <= 0
          or v_change.next_start is null or v_change.next_end is null or v_change.next_end < v_change.next_start then
          raise exception 'Proposal contains invalid schedule dates.' using errcode = '22023';
        end if;
        if v_change.kind = 'task' then
          update public.estimate_tasks
          set planned_start_date = v_change.next_start, planned_end_date = v_change.next_end
          where id = v_change.item_id and project_id = p_project_id;
        else
          update public.estimate_categories
          set planned_start_date = v_change.next_start, planned_end_date = v_change.next_end
          where id = v_change.item_id and project_id = p_project_id;
        end if;
      end loop;
    end if;

    select id into v_existing_slot_id
    from public.schedule_baselines
    where project_id = p_project_id and slot = v_proposal.slot;

    v_reason_with_audit := left(
      v_proposal.reason || ' — Proposed by ' || v_proposal.proposer_name || ', approved by ' || coalesce(v_reviewer, 'Reviewer'),
      1000
    );

    v_baseline := public.save_schedule_baseline(
      p_project_id,
      'Baseline ' || v_proposal.slot,
      v_reason_with_audit,
      v_proposal.slot,
      v_existing_slot_id
    );
  end if;

  update public.schedule_baseline_proposals
  set
    status = p_decision,
    reviewed_by = v_actor,
    reviewer_name = coalesce(v_reviewer, 'Reviewer'),
    review_notes = v_notes,
    reviewed_at = now(),
    baseline_id = case when v_baseline is not null then (v_baseline->>'id')::bigint else null end
  where id = p_proposal_id and project_id = p_project_id
  returning to_jsonb(schedule_baseline_proposals.*) into v_updated;

  return jsonb_build_object('proposal', v_updated, 'baseline', v_baseline);
end $$;
revoke all on function public.review_baseline_proposal(bigint, bigint, text, text) from public, anon;
grant execute on function public.review_baseline_proposal(bigint, bigint, text, text) to authenticated;

notify pgrst, 'reload schema';
commit;
