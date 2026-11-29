-- Intent: allow authorized project editors to clear exactly one saved baseline slot.
-- Current tasks, actual logs, resources, other slots and Undo/Redo are unchanged.
begin;
set local lock_timeout='5s';
create function public.clear_schedule_baseline(p_project_id bigint,p_slot integer,p_expected_id bigint)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare v_latest bigint;
begin
 if public.app_session_is_active() is not true or public.invitation_setup_complete() is not true
 or public.project_access_level(p_project_id) is distinct from 'edit' then
 raise exception 'You cannot clear a baseline for this project.' using errcode='42501';end if;
 if public.system_backup_maintenance() then raise exception 'Saving is temporarily paused.' using errcode='55000';end if;
 if p_slot is null or p_slot not between 0 and 10 or p_expected_id is null or p_expected_id<=0 then
 raise exception 'Choose a saved baseline to clear.' using errcode='22023';end if;
 -- Serialize with slot saves so stale confirmations cannot erase a newer save.
 perform pg_advisory_xact_lock(hashtextextended('idrmm-baseline-slot:'||p_project_id||':'||p_slot,0));
 select id into v_latest from public.schedule_baselines where project_id=p_project_id and slot=p_slot;
 if v_latest is null or v_latest is distinct from p_expected_id then
 raise exception 'This baseline slot changed. Reopen the Baseline menu and review its latest saved version.' using errcode='40001';end if;
 delete from public.schedule_baselines where project_id=p_project_id and slot=p_slot and id=p_expected_id;
 -- Existing deletion trigger removes notifications pointing to this baseline.
end $$;
revoke all on function public.clear_schedule_baseline(bigint,integer,bigint) from public,anon;
grant execute on function public.clear_schedule_baseline(bigint,integer,bigint) to authenticated;
notify pgrst,'reload schema';
commit;
