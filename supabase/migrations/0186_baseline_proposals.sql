-- Intent: implement Strict Approval Mode for Foreman schedule revisions via
-- schedule_baseline_proposals (Draft -> Submit to Baseline 1..10 -> PM/Admin
-- Approve & Apply or Reject), while keeping live Gantt tables and Baseline 0
-- protected for Administrators and Project Managers.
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

-- 1. Restore strict planning role enforcement on live Gantt/schedule tables.
create or replace function public.project_workflow_role_allows_write(p_area text)
returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select coalesce(
    public.app_session_is_active() and public.invitation_setup_complete()
    and case p_area
      when 'purchases' then public.get_my_role() in ('admin', 'super_admin')
      when 'planning' then public.get_my_role() in ('admin', 'super_admin', 'project_manager')
      else false
    end, false);
$$;
revoke all on function public.project_workflow_role_allows_write(text) from public, anon;
grant execute on function public.project_workflow_role_allows_write(text) to authenticated;

do $$
declare v_table text; v_cmd text; v_check text := 'public.project_workflow_role_allows_write(''planning'')';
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
      v_table, 'planning'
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

drop trigger if exists project_gantt_cursor_role_guard on public.projects;
drop trigger if exists project_planning_fields_role_guard on public.projects;
create trigger project_planning_fields_role_guard
before update of start_date, target_end_date, working_days, holidays,
  allocated_budget, default_labor_cost_percent, gantt_undo_cursor_id
on public.projects for each row
execute function public.enforce_project_workflow_role('planning');

create or replace function public.save_work_item_workers(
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
revoke all on function public.save_work_item_workers(bigint, text, bigint, bigint[]) from public, anon;
grant execute on function public.save_work_item_workers(bigint, text, bigint, bigint[]) to authenticated;

-- 2. Restrict direct baseline saves/clears to Admin and Project Manager.
create or replace function public.save_schedule_baseline(p_project_id bigint, p_name text, p_reason text, p_slot integer, p_expected_id bigint)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_latest bigint; v_saved jsonb; v_result jsonb;
begin
  if public.project_workflow_role_allows_write('planning') is not true
    or public.project_access_level(p_project_id) is distinct from 'edit' then
    raise exception 'Only Administrators and Project Managers can save official baselines directly.' using errcode = '42501';
  end if;
  if p_slot is null or p_slot not between 0 and 10 then
    raise exception 'Choose Baseline 0 through Baseline 10.' using errcode = '22023';
  end if;
  if length(btrim(coalesce(p_reason, ''))) not between 1 and 1000 then
    raise exception 'Enter notes for this baseline.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('idrmm-baseline-slot:' || p_project_id || ':' || p_slot, 0));
  select id into v_latest from public.schedule_baselines where project_id = p_project_id and slot = p_slot;
  if v_latest is distinct from p_expected_id then
    raise exception 'This baseline slot changed. Reopen the Baseline menu and review its latest saved version.' using errcode = '40001';
  end if;
  v_saved := public.save_schedule_baseline(p_project_id, case when p_slot = 0 then 'Baseline' else 'Baseline ' || p_slot end, p_reason);
  delete from public.schedule_baselines where project_id = p_project_id and slot = p_slot;
  update public.schedule_baselines set slot = p_slot where id = (v_saved->>'id')::bigint returning to_jsonb(schedule_baselines.*) into v_result;
  return v_result;
end $$;
revoke all on function public.save_schedule_baseline(bigint, text, text, integer, bigint) from public, anon;
grant execute on function public.save_schedule_baseline(bigint, text, text, integer, bigint) to authenticated;

-- 3. Baseline proposals table & approval workflow RPCs.
create table if not exists public.schedule_baseline_proposals (
  id bigint generated always as identity primary key,
  project_id bigint not null references public.projects(id) on delete cascade,
  slot integer not null check (slot between 1 and 10),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  reason text not null check (length(btrim(reason)) between 1 and 1000),
  proposed_changes jsonb not null,
  proposed_by uuid references public.profiles(id) on delete set null,
  proposer_name text not null,
  proposed_at timestamptz not null default now(),
  reviewed_by uuid references public.profiles(id) on delete set null,
  reviewer_name text,
  review_notes text,
  reviewed_at timestamptz,
  baseline_id bigint references public.schedule_baselines(id) on delete set null
);

create index if not exists schedule_baseline_proposals_project_idx
  on public.schedule_baseline_proposals(project_id, id desc);

alter table public.schedule_baseline_proposals enable row level security;
revoke all on public.schedule_baseline_proposals from public, anon, authenticated;

drop trigger if exists a_system_backup_write_guard on public.schedule_baseline_proposals;
create trigger a_system_backup_write_guard
  before insert or update or delete on public.schedule_baseline_proposals
  for each row execute function public.system_backup_write_guard();

drop trigger if exists a_system_backup_truncate_guard on public.schedule_baseline_proposals;
create trigger a_system_backup_truncate_guard
  before truncate on public.schedule_baseline_proposals
  for each statement execute function public.system_backup_write_guard();

create or replace function public.list_baseline_proposals(p_project_id bigint)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if public.app_session_is_active() is not true or public.invitation_setup_complete() is not true
    or coalesce(public.project_access_level(p_project_id), 'none') not in ('view', 'edit') then
    raise exception 'You do not have permission to view this project.' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(to_jsonb(entry) order by entry.id desc)
    from (
      select id, project_id, slot, status, reason, proposed_changes, proposed_by,
        proposer_name, proposed_at, reviewed_by, reviewer_name, review_notes, reviewed_at, baseline_id
      from public.schedule_baseline_proposals
      where project_id = p_project_id
      order by id desc
      limit 50
    ) entry
  ), '[]'::jsonb);
end $$;
revoke all on function public.list_baseline_proposals(bigint) from public, anon;
grant execute on function public.list_baseline_proposals(bigint) to authenticated;

create or replace function public.submit_baseline_proposal(
  p_project_id bigint, p_slot integer, p_reason text, p_changes jsonb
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
    project_id, slot, status, reason, proposed_changes, proposed_by, proposer_name
  ) values (
    p_project_id, p_slot, 'pending', btrim(p_reason), p_changes, v_actor, coalesce(v_name, 'Team member')
  )
  returning to_jsonb(schedule_baseline_proposals.*) into v_inserted;

  return v_inserted;
end $$;
revoke all on function public.submit_baseline_proposal(bigint, integer, text, jsonb) from public, anon;
grant execute on function public.submit_baseline_proposal(bigint, integer, text, jsonb) to authenticated;

create or replace function public.review_baseline_proposal(
  p_project_id bigint, p_proposal_id bigint, p_decision text, p_review_notes text default null
)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor uuid := auth.uid();
  v_reviewer text;
  v_proposal public.schedule_baseline_proposals%rowtype;
  v_change record;
  v_existing_slot_id bigint;
  v_baseline jsonb := null;
  v_updated jsonb;
  v_notes text := nullif(btrim(coalesce(p_review_notes, '')), '');
  v_reason_with_audit text;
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

create or replace function public.cancel_baseline_proposal(p_project_id bigint, p_proposal_id bigint)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor uuid := auth.uid();
  v_updated jsonb;
begin
  if public.system_backup_maintenance() then
    raise exception 'Saving is temporarily paused.' using errcode = '55000';
  end if;
  if v_actor is null or public.app_session_is_active() is not true or public.invitation_setup_complete() is not true
    or public.project_access_level(p_project_id) is distinct from 'edit' then
    raise exception 'You do not have permission to cancel this proposal.' using errcode = '42501';
  end if;

  update public.schedule_baseline_proposals
  set status = 'cancelled', reviewed_at = now()
  where id = p_proposal_id and project_id = p_project_id
    and status = 'pending' and proposed_by = v_actor
  returning to_jsonb(schedule_baseline_proposals.*) into v_updated;

  if v_updated is null then
    raise exception 'Only your own pending proposal can be cancelled.' using errcode = '40001';
  end if;

  return v_updated;
end $$;
revoke all on function public.cancel_baseline_proposal(bigint, bigint) from public, anon;
grant execute on function public.cancel_baseline_proposal(bigint, bigint) to authenticated;

notify pgrst, 'reload schema';
commit;
