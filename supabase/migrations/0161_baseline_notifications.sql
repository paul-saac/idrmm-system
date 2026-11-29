-- Intent: notify active project stakeholders when a numbered baseline is saved.
-- Notifications commit with the save; replaced slots cannot leave stale links.
begin;
set local lock_timeout='5s';
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check(kind in
 ('progress_override','material_request','equipment_request','sheet_submitted','safety_incident','incident_closed','material_out_of_stock','baseline_saved'));
alter table public.notifications drop constraint notifications_item_kind_check;
alter table public.notifications add constraint notifications_item_kind_check check(item_kind in
 ('task','category','material_request','equipment_request','sheet','incident','material_stock','baseline'));

create function public.notify_schedule_baseline() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if tg_op='DELETE' then
  delete from public.notifications where kind='baseline_saved' and project_id=old.project_id and item_id=old.id;
  return old;
 end if;
 -- Capture inserts before the slot is assigned; notify only after it is finalized.
 if new.slot is null or old.slot is not null then return new; end if;
 insert into public.notifications(recipient_id,actor_id,actor_name,kind,project_id,project_name,item_kind,item_id,item_name,entry_date)
 select p.id,new.created_by,new.creator_name,'baseline_saved',new.project_id,project.project_name,
  'baseline',new.id,new.name,(new.created_at at time zone 'Asia/Manila')::date
 from public.profiles p cross join public.projects project
 where project.id=new.project_id and p.status='active' and not p.invitation_pending
  and p.id is distinct from new.created_by
  and (p.role in ('admin','super_admin') or p.id=project.project_manager_id or p.id=project.foreman_id
   or exists(select 1 from public.project_account_access a where a.project_id=new.project_id and a.profile_id=p.id));
 return new;
end $$;
revoke all on function public.notify_schedule_baseline() from public,anon,authenticated;
create trigger baseline_saved_notification after update of slot on public.schedule_baselines
 for each row execute function public.notify_schedule_baseline();
create trigger baseline_deleted_notification after delete on public.schedule_baselines
 for each row execute function public.notify_schedule_baseline();
notify pgrst,'reload schema';
commit;
