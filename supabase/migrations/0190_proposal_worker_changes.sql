-- Intent: return proposed assigned-worker changes from list_baseline_proposals
-- and allow worker-only Foreman Draft Mode proposals to be submitted without
-- requiring a schedule date change.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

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
        coalesce(draft_snapshot->'resourceRequests', '[]'::jsonb) as resource_requests,
        coalesce(draft_snapshot->'workerChanges', '[]'::jsonb) as worker_changes,
        proposed_by, proposer_name, proposed_at, reviewed_by, reviewer_name,
        review_notes, reviewed_at, baseline_id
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

commit;
