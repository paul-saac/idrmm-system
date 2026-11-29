-- Intent: allow late daily logs with an explicit work date and reason while
-- retaining real submission timestamps, one daily entry per work item, existing
-- edit accountability, quantity/hour limits, and transactional stock chronology.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

alter table public.progress_override_logs add column late_entry_reason text not null default ''
 check(length(late_entry_reason)<=500);

-- Preserve the original explanation in every subsequent correction snapshot.
create function public.snapshot_late_entry_reason() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if coalesce(new.late_entry_reason,'')='' then
  select coalesce(late_entry_reason,'') into new.late_entry_reason from public.progress_override_logs
   where project_id=new.project_id and entry_date=new.entry_date and action='saved'
    and task_id is not distinct from new.task_id and category_id is not distinct from new.category_id
   order by created_at desc,id desc limit 1;
  new.late_entry_reason:=coalesce(new.late_entry_reason,'');
 end if;
 return new;
end$$;
revoke all on function public.snapshot_late_entry_reason() from public,anon,authenticated;
create trigger snapshot_late_entry_reason before insert on public.progress_override_logs
 for each row execute function public.snapshot_late_entry_reason();

create or replace function public.save_current_progress_log(p_project_id bigint,p_kind text,p_item_id bigint,p_input jsonb)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare today date:=(now() at time zone 'Asia/Manila')::date; work_date date; late_reason text:=btrim(coalesce(p_input->>'lateEntryReason','')); prefix text; entry_id bigint; log_id bigint; seed_id bigint; v_name text; item jsonb; result jsonb;
begin
 if auth.uid() is null or not public.app_session_is_active() or not public.invitation_setup_complete()
  or coalesce(public.get_my_role()::text,'') not in ('admin','super_admin','project_manager','foreman')
  or public.project_access_level(p_project_id) is distinct from 'edit' then raise exception 'Project edit permission is required.' using errcode='42501';end if;
 if public.system_backup_maintenance() then raise exception 'Saving is temporarily paused.' using errcode='55000';end if;
 if p_kind is null or p_kind not in ('task','category') or p_item_id is null or p_item_id<=0 then raise exception 'Choose a valid work item.' using errcode='22023';end if;
 if jsonb_typeof(p_input) is distinct from 'object' then raise exception 'Invalid log details.' using errcode='22023';end if;
 if p_input ? 'workDate' then
  if jsonb_typeof(p_input->'workDate') is distinct from 'string' or (p_input->>'workDate') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
   raise exception 'Choose a valid work date.' using errcode='22023';end if;
  work_date:=(p_input->>'workDate')::date;
 else work_date:=today;end if;
 if work_date is null or work_date < date '1980-01-01' or work_date>today then raise exception 'Choose a valid work date, no later than today.' using errcode='22023';end if;
 if length(late_reason)>500 or (work_date<today and late_reason='') then raise exception 'Enter a reason for recording this work late (up to 500 characters).' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended('material-stock:'||p_project_id,0));
 prefix:=p_kind||'_progress_';
 execute format('select to_jsonb(t) from public.%I t where id=$1 and project_id=$2 for update',case when p_kind='task' then 'estimate_tasks' else 'estimate_categories' end) into item using p_item_id,p_project_id;
 if item is null or coalesce((item->>'is_milestone')::boolean,false) or (p_kind='category' and exists(select 1 from public.estimate_tasks where category_id=p_item_id)) then raise exception 'This work item is unavailable for daily logging.' using errcode='22023';end if;
 execute format('select id from public.%I where %I=$1 and entry_date=$2 for update',prefix||'entries',p_kind||'_id') into entry_id using p_item_id,work_date;
 if entry_id is not null and work_date<today then raise exception 'A log already exists for this work date. Open its latest version to edit it.' using errcode='40001';end if;
 if entry_id is null then
  execute format('insert into public.%I(%I,entry_date,quantity_completed,labor_cost,material_cost,equipment_cost,other_cost,recorded_by) values($1,$2,0,0,0,0,0,$3) returning id',prefix||'entries',p_kind||'_id') into entry_id using p_item_id,work_date,auth.uid();
 end if;
 select id into log_id from public.progress_override_logs where project_id=p_project_id and entry_date=work_date
  and ((p_kind='task' and task_id=p_item_id) or (p_kind='category' and category_id=p_item_id)) order by created_at desc,id desc limit 1;
 if log_id is null or exists(select 1 from public.progress_override_logs where id=log_id and action<>'saved') then
  select nullif(btrim(concat_ws(' ',first_name,last_name)),'') into v_name from public.profiles where id=auth.uid();
  execute format('insert into public.progress_override_logs(project_id,%I,entry_date,action,quantity_completed,labor_cost,material_cost,equipment_cost,other_cost,saved_by,saved_by_name) select $1,$2,$3,''saved'',quantity_completed,labor_cost,material_cost,equipment_cost,other_cost,$4,$5 from public.%I where id=$6 returning id',p_kind||'_id',prefix||'entries') into seed_id using p_project_id,p_item_id,work_date,auth.uid(),v_name,entry_id;
  log_id:=seed_id;
 end if;
 -- Today's save records its actual author; historical corrections keep their original author.
 execute format('update public.%I set recorded_by=$1 where id=$2',prefix||'entries') using auth.uid(),entry_id;
 result:=public.edit_progress_log_with_evidence_result(p_project_id,p_kind,p_item_id,log_id,p_input);
 if work_date<today then update public.progress_override_logs set late_entry_reason=late_reason where id=(result->>'id')::bigint;end if;
 if seed_id is not null then delete from public.progress_override_logs where id=seed_id;end if;
 return result;
end$$;

revoke all on function public.save_current_progress_log(bigint,text,bigint,jsonb) from public,anon;
grant execute on function public.save_current_progress_log(bigint,text,bigint,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
