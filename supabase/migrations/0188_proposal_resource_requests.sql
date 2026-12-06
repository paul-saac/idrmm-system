-- Intent: return proposed material and equipment requests stored inside
-- schedule_baseline_proposals.draft_snapshot->'resourceRequests' from
-- list_baseline_proposals so PM/Admin reviewers and Foremen see requested
-- resources alongside proposed schedule changes.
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

commit;
