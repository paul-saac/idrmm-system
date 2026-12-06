-- Intent: support Foreman editing of pending baseline proposals (with an
-- append-only edit_history audit trail) and revising rejected proposals into
-- new linked proposals (revised_from_proposal_id).
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

alter table public.schedule_baseline_proposals
  add column if not exists edited_at timestamptz,
  add column if not exists edit_count integer not null default 0,
  add column if not exists edit_history jsonb not null default '[]'::jsonb,
  add column if not exists revised_from_proposal_id bigint references public.schedule_baseline_proposals(id) on delete set null;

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
      select id, project_id, slot, status, reason, proposed_changes,
        draft_snapshot,
        coalesce(draft_snapshot->'resourceRequests', '[]'::jsonb) as resource_requests,
        coalesce(draft_snapshot->'workerChanges', '[]'::jsonb) as worker_changes,
        proposed_by, proposer_name, proposed_at,
        edited_at, edit_count, edit_history, revised_from_proposal_id,
        reviewed_by, reviewer_name, review_notes, reviewed_at, baseline_id
      from public.schedule_baseline_proposals
      where project_id = p_project_id
      order by id desc
      limit 50
    ) entry
  ), '[]'::jsonb);
end $$;
revoke all on function public.list_baseline_proposals(bigint) from public, anon;
grant execute on function public.list_baseline_proposals(bigint) to authenticated;

drop function if exists public.submit_baseline_proposal(bigint, integer, text, jsonb, jsonb);

create or replace function public.submit_baseline_proposal(
  p_project_id bigint,
  p_slot integer,
  p_reason text,
  p_changes jsonb,
  p_draft_snapshot jsonb default null,
  p_revised_from_proposal_id bigint default null
)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor uuid := auth.uid();
  v_name text;
  v_inserted jsonb;
  v_change_count integer := 0;
  v_resource_count integer := 0;
  v_worker_count integer := 0;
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
  if p_changes is null or jsonb_typeof(p_changes) <> 'array' then
    raise exception 'Proposed schedule changes must be an array.' using errcode = '22023';
  end if;
  v_change_count := jsonb_array_length(p_changes);
  if p_draft_snapshot is not null and jsonb_typeof(p_draft_snapshot->'resourceRequests') = 'array' then
    v_resource_count := jsonb_array_length(p_draft_snapshot->'resourceRequests');
  end if;
  if p_draft_snapshot is not null and jsonb_typeof(p_draft_snapshot->'workerChanges') = 'array' then
    v_worker_count := jsonb_array_length(p_draft_snapshot->'workerChanges');
  end if;
  if (v_change_count + v_resource_count + v_worker_count) not between 1 and 10000 then
    raise exception 'Make at least one change before submitting a proposal.' using errcode = '22023';
  end if;
  if p_revised_from_proposal_id is not null and not exists (
    select 1 from public.schedule_baseline_proposals
    where id = p_revised_from_proposal_id and project_id = p_project_id
  ) then
    raise exception 'Original proposal not found for this project.' using errcode = '22023';
  end if;

  select coalesce(nullif(btrim(concat_ws(' ', first_name, last_name)), ''), email, 'Team member')
    into v_name from public.profiles where id = v_actor;

  insert into public.schedule_baseline_proposals (
    project_id, slot, status, reason, proposed_changes, draft_snapshot,
    proposed_by, proposer_name, revised_from_proposal_id
  ) values (
    p_project_id, p_slot, 'pending', btrim(p_reason), p_changes, p_draft_snapshot,
    v_actor, coalesce(v_name, 'Team member'), p_revised_from_proposal_id
  )
  returning to_jsonb(schedule_baseline_proposals.*) into v_inserted;

  return v_inserted;
end $$;
revoke all on function public.submit_baseline_proposal(bigint, integer, text, jsonb, jsonb, bigint) from public, anon;
grant execute on function public.submit_baseline_proposal(bigint, integer, text, jsonb, jsonb, bigint) to authenticated;

create or replace function public.update_baseline_proposal(
  p_project_id bigint,
  p_proposal_id bigint,
  p_slot integer,
  p_reason text,
  p_changes jsonb,
  p_draft_snapshot jsonb default null
)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor uuid := auth.uid();
  v_name text;
  v_existing public.schedule_baseline_proposals%rowtype;
  v_updated jsonb;
  v_change_count integer := 0;
  v_resource_count integer := 0;
  v_worker_count integer := 0;
  v_prev_resource_count integer := 0;
  v_prev_worker_count integer := 0;
  v_audit_entry jsonb;
begin
  if public.system_backup_maintenance() then
    raise exception 'Saving is temporarily paused.' using errcode = '55000';
  end if;
  if v_actor is null or public.app_session_is_active() is not true or public.invitation_setup_complete() is not true
    or public.project_access_level(p_project_id) is distinct from 'edit' then
    raise exception 'You do not have permission to edit this proposal.' using errcode = '42501';
  end if;
  if p_slot is null or p_slot not between 1 and 10 then
    raise exception 'Proposed baselines must target Baseline 1 through Baseline 10.' using errcode = '22023';
  end if;
  if p_reason is null or length(btrim(p_reason)) not between 1 and 1000 then
    raise exception 'Enter a reason for this baseline proposal.' using errcode = '22023';
  end if;
  if p_changes is null or jsonb_typeof(p_changes) <> 'array' then
    raise exception 'Proposed schedule changes must be an array.' using errcode = '22023';
  end if;
  v_change_count := jsonb_array_length(p_changes);
  if p_draft_snapshot is not null and jsonb_typeof(p_draft_snapshot->'resourceRequests') = 'array' then
    v_resource_count := jsonb_array_length(p_draft_snapshot->'resourceRequests');
  end if;
  if p_draft_snapshot is not null and jsonb_typeof(p_draft_snapshot->'workerChanges') = 'array' then
    v_worker_count := jsonb_array_length(p_draft_snapshot->'workerChanges');
  end if;
  if (v_change_count + v_resource_count + v_worker_count) not between 1 and 10000 then
    raise exception 'Make at least one change before saving this proposal.' using errcode = '22023';
  end if;

  select * into v_existing
  from public.schedule_baseline_proposals
  where id = p_proposal_id and project_id = p_project_id
  for update;

  if not found then
    raise exception 'Baseline proposal not found.' using errcode = '22023';
  end if;
  if v_existing.status <> 'pending' then
    raise exception 'Only pending proposals can be edited. Use Revise on rejected proposals.' using errcode = '40001';
  end if;
  if v_existing.proposed_by is distinct from v_actor then
    raise exception 'Only the proposer can edit this pending proposal.' using errcode = '42501';
  end if;

  select coalesce(nullif(btrim(concat_ws(' ', first_name, last_name)), ''), email, 'Team member')
    into v_name from public.profiles where id = v_actor;

  if v_existing.draft_snapshot is not null and jsonb_typeof(v_existing.draft_snapshot->'resourceRequests') = 'array' then
    v_prev_resource_count := jsonb_array_length(v_existing.draft_snapshot->'resourceRequests');
  end if;
  if v_existing.draft_snapshot is not null and jsonb_typeof(v_existing.draft_snapshot->'workerChanges') = 'array' then
    v_prev_worker_count := jsonb_array_length(v_existing.draft_snapshot->'workerChanges');
  end if;

  v_audit_entry := jsonb_build_object(
    'edited_at', now(),
    'edited_by', v_actor,
    'editor_name', coalesce(v_name, 'Team member'),
    'previous_slot', v_existing.slot,
    'new_slot', p_slot,
    'previous_reason', v_existing.reason,
    'new_reason', btrim(p_reason),
    'previous_schedule_changes', jsonb_array_length(v_existing.proposed_changes),
    'new_schedule_changes', v_change_count,
    'previous_worker_changes', v_prev_worker_count,
    'new_worker_changes', v_worker_count,
    'previous_resource_requests', v_prev_resource_count,
    'new_resource_requests', v_resource_count
  );

  update public.schedule_baseline_proposals
  set
    slot = p_slot,
    reason = btrim(p_reason),
    proposed_changes = p_changes,
    draft_snapshot = p_draft_snapshot,
    edited_at = now(),
    edit_count = coalesce(v_existing.edit_count, 0) + 1,
    edit_history = coalesce(v_existing.edit_history, '[]'::jsonb) || jsonb_build_array(v_audit_entry)
  where id = v_existing.id
  returning to_jsonb(schedule_baseline_proposals.*) into v_updated;

  return v_updated;
end $$;
revoke all on function public.update_baseline_proposal(bigint, bigint, integer, text, jsonb, jsonb) from public, anon;
grant execute on function public.update_baseline_proposal(bigint, bigint, integer, text, jsonb, jsonb) to authenticated;

commit;
