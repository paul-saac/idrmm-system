-- Intent: keep one saved snapshot per numbered baseline slot, replacing earlier saves.
-- Unnumbered legacy baselines and all actual progress/resource records are unchanged.
begin;

delete from public.schedule_baselines older
using public.schedule_baselines newer
where older.project_id=newer.project_id and older.slot=newer.slot
and older.slot is not null and older.id<newer.id;
create unique index schedule_baselines_project_slot_unique
on public.schedule_baselines(project_id,slot) where slot is not null;

create or replace function public.save_schedule_baseline(p_project_id bigint,p_name text,p_reason text,p_slot integer,p_expected_id bigint)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_latest bigint;v_saved jsonb;v_result jsonb;
begin
 if public.app_session_is_active() is not true or public.invitation_setup_complete() is not true
 or public.project_access_level(p_project_id) is distinct from 'edit' then
 raise exception 'You cannot save a baseline for this project.' using errcode='42501';end if;
 if p_slot is null or p_slot not between 0 and 10 then
 raise exception 'Choose Baseline or Baseline 1 through Baseline 10.' using errcode='22023';end if;
 if length(btrim(coalesce(p_reason,''))) not between 1 and 1000 then
 raise exception 'Enter notes for this baseline.' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended('idrmm-baseline-slot:'||p_project_id||':'||p_slot,0));
 select id into v_latest from public.schedule_baselines where project_id=p_project_id and slot=p_slot;
 if v_latest is distinct from p_expected_id then
 raise exception 'This baseline slot changed. Reopen the Baseline menu and review its latest saved version.' using errcode='40001';end if;
 -- Capture first: failed validation leaves the previous slot untouched.
 v_saved:=public.save_schedule_baseline(p_project_id,case when p_slot=0 then 'Baseline' else 'Baseline '||p_slot end,p_reason);
 delete from public.schedule_baselines where project_id=p_project_id and slot=p_slot;
 update public.schedule_baselines set slot=p_slot where id=(v_saved->>'id')::bigint returning to_jsonb(schedule_baselines.*) into v_result;
 return v_result;
end $$;
revoke all on function public.save_schedule_baseline(bigint,text,text,integer,bigint) from public,anon;
grant execute on function public.save_schedule_baseline(bigint,text,text,integer,bigint) to authenticated;
notify pgrst,'reload schema';
commit;
