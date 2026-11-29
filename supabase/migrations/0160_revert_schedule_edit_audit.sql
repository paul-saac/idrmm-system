-- Intent: revert only 0159 manual-versus-automatic schedule auditing.
-- Preserve task schedules, actual logs, saved baselines and numbered slot replacement.
begin;
set local lock_timeout='5s';

drop function public.list_baseline_schedule_edits(bigint,bigint);
drop function public.apply_linked_schedule_changes(bigint,text,jsonb,jsonb);
revoke all on function public.apply_linked_schedule_changes(bigint,text,jsonb) from public,anon;
grant execute on function public.apply_linked_schedule_changes(bigint,text,jsonb) to authenticated;

drop function public.gantt_history(bigint,text);
alter function public._gantt_history_before_schedule_audit(bigint,text) rename to gantt_history;
revoke all on function public.gantt_history(bigint,text) from public,anon;
grant execute on function public.gantt_history(bigint,text) to authenticated;

drop function public.save_schedule_baseline(bigint,text,text);
alter function public._save_baseline_before_schedule_audit(bigint,text,text) rename to save_schedule_baseline;
revoke all on function public.save_schedule_baseline(bigint,text,text) from public,anon,authenticated;

drop function public._record_schedule_edit(bigint,jsonb,jsonb,jsonb,text);
alter table public.schedule_baselines drop column audit_cursor;
drop table public.schedule_edit_events;

notify pgrst,'reload schema';
commit;
