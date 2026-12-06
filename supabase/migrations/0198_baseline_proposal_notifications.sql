-- Intent: notify Project Managers and Admins when a Foreman submits or
-- resubmits a baseline proposal, and notify the Foreman when their proposal is
-- approved or rejected. Notifications commit atomically with the proposal write
-- and deliver live via the existing notifications Realtime channel.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'progress_override',
  'material_request',
  'equipment_request',
  'sheet_submitted',
  'safety_incident',
  'incident_closed',
  'material_out_of_stock',
  'material_low_stock',
  'baseline_saved',
  'baseline_proposal_submitted',
  'baseline_proposal_approved',
  'baseline_proposal_rejected'
));

alter table public.notifications drop constraint if exists notifications_item_kind_check;
alter table public.notifications add constraint notifications_item_kind_check check (item_kind in (
  'task',
  'category',
  'material_request',
  'equipment_request',
  'sheet',
  'incident',
  'material_stock',
  'baseline',
  'baseline_proposal'
));

create or replace function public.notify_baseline_proposal() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_label text := 'Baseline ' || new.slot;
begin
  -- Submitted or resubmitted pending proposal -> notify Admins & Project Manager.
  if (tg_op = 'INSERT' and new.status = 'pending')
    or (tg_op = 'UPDATE' and new.status = 'pending' and (old.status <> 'pending' or new.proposed_at is distinct from old.proposed_at)) then
    insert into public.notifications (
      recipient_id, actor_id, actor_name, kind, project_id, project_name,
      item_kind, item_id, item_name, entry_date
    )
    select
      p.id,
      new.proposed_by,
      new.proposer_name,
      'baseline_proposal_submitted',
      new.project_id,
      project.project_name,
      'baseline_proposal',
      new.id,
      v_label,
      (coalesce(new.proposed_at, now()) at time zone 'Asia/Manila')::date
    from public.profiles p
    cross join public.projects project
    where project.id = new.project_id
      and p.status = 'active'
      and not p.invitation_pending
      and p.id is distinct from new.proposed_by
      and (
        p.role in ('admin', 'super_admin')
        or p.id = project.project_manager_id
      );
    return new;
  end if;

  -- Approved or rejected proposal -> notify the Foreman / proposer.
  if tg_op = 'UPDATE' and old.status = 'pending' and new.status in ('approved', 'rejected') then
    insert into public.notifications (
      recipient_id, actor_id, actor_name, kind, project_id, project_name,
      item_kind, item_id, item_name, entry_date
    )
    select
      p.id,
      new.reviewed_by,
      coalesce(new.reviewer_name, 'Project Manager'),
      case when new.status = 'approved' then 'baseline_proposal_approved' else 'baseline_proposal_rejected' end,
      new.project_id,
      project.project_name,
      'baseline_proposal',
      new.id,
      v_label,
      (coalesce(new.reviewed_at, now()) at time zone 'Asia/Manila')::date
    from public.profiles p
    cross join public.projects project
    where project.id = new.project_id
      and p.status = 'active'
      and not p.invitation_pending
      and p.id is distinct from new.reviewed_by
      and (
        p.id = new.proposed_by
        or p.id = project.foreman_id
      );
    return new;
  end if;

  return new;
end $$;
revoke all on function public.notify_baseline_proposal() from public, anon, authenticated;

drop trigger if exists baseline_proposal_notification on public.schedule_baseline_proposals;
create trigger baseline_proposal_notification
  after insert or update on public.schedule_baseline_proposals
  for each row execute function public.notify_baseline_proposal();

notify pgrst, 'reload schema';
commit;
