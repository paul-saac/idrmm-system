-- Intent: apply a dependency cascade from one consistent schedule/calendar read,
-- reject concurrent changes, and checkpoint the entire edit in the same transaction.
-- Actual progress, logs, project targets and dependency links are never rewritten.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create or replace function public.linked_schedule_context(p_project_id bigint)
returns jsonb language plpgsql volatile security definer set search_path=public,pg_temp as $$
declare v_context jsonb;
begin
 if public.app_session_is_active() is not true or public.invitation_setup_complete() is not true
   or public.project_access_level(p_project_id) is distinct from 'edit' then
   raise exception 'You do not have permission to edit this project.' using errcode='42501';
 end if;
 select jsonb_build_object(
  'workingDays',to_jsonb(p.working_days),'holidays',to_jsonb(coalesce(p.holidays,'{}'::date[])),
  'rows',coalesce((select jsonb_agg(r.row order by r.key) from (
    select 'category:'||c.id key,jsonb_build_object('key','category:'||c.id,'parent',null,'name',c.category_name,
      'start',c.planned_start_date,'end',c.planned_end_date,'milestone',c.is_milestone,
      'completed',public._equipment_work_complete(p_project_id,'category-'||c.id)) row
    from public.estimate_categories c where c.project_id=p_project_id
    union all
    select 'task:'||t.id,jsonb_build_object('key','task:'||t.id,'parent','category:'||t.category_id,'name',t.task_name,
      'start',t.planned_start_date,'end',t.planned_end_date,'milestone',t.is_milestone,
      'completed',public._equipment_work_complete(p_project_id,'task-'||t.id))
    from public.estimate_tasks t where t.project_id=p_project_id
  )r),'[]'::jsonb),
  'links',coalesce((select jsonb_agg(jsonb_build_object('from',d.predecessor_key,'to',d.successor_key)
    order by d.predecessor_key,d.successor_key) from public.estimate_dependencies d where d.project_id=p_project_id),'[]'::jsonb)
 ) into v_context from public.projects p where p.id=p_project_id;
 if v_context is null then raise exception 'Project is unavailable.' using errcode='42501';end if;
 return jsonb_build_object('context',v_context,'version',md5(v_context::text));
end $$;

-- Allocation guards normally skip unchanged plan rows; date edits therefore
-- need a dedicated final-state check, including summary allocations.
create or replace function public.check_linked_schedule_equipment(p_project_id bigint,p_changes jsonb)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare v_asset bigint;v_conflict record;
begin
 if public.app_session_is_active() is not true or public.invitation_setup_complete() is not true
   or public.project_access_level(p_project_id) is distinct from 'edit' then
   raise exception 'You do not have permission to edit this project.' using errcode='42501';end if;
 for v_asset in select distinct ep.equipment_id from public.equipment_task_plans ep
   where ep.project_id=p_project_id and exists (
    select 1 from jsonb_to_recordset(p_changes) x(kind text,id bigint)
    where ep.item_key=x.kind||'-'||x.id or (x.kind='task' and ep.item_key='category-'||(
      select t.category_id from public.estimate_tasks t where t.id=x.id and t.project_id=p_project_id)))
   order by ep.equipment_id
 loop
   perform 1 from public.equipment where id=v_asset for update;
   with ranges as (
     select ep.project_id,ep.item_key,ep.equipment_id,t.planned_start_date start_date,t.planned_end_date end_date
     from public.equipment_task_plans ep join public.estimate_tasks t on t.project_id=ep.project_id and ep.item_key='task-'||t.id
     union all
     select ep.project_id,ep.item_key,ep.equipment_id,
       case when count(t.id)>0 then min(t.planned_start_date) else c.planned_start_date end,
       case when count(t.id)>0 then max(t.planned_end_date) else c.planned_end_date end
     from public.equipment_task_plans ep join public.estimate_categories c on c.project_id=ep.project_id and ep.item_key='category-'||c.id
     left join public.estimate_tasks t on t.project_id=c.project_id and t.category_id=c.id
     group by ep.project_id,ep.item_key,ep.equipment_id,c.planned_start_date,c.planned_end_date
   ) select a.item_key into v_conflict from ranges a join ranges b on a.equipment_id=b.equipment_id
     and (a.project_id,a.item_key)<>(b.project_id,b.item_key)
     join public.projects p on p.id=b.project_id and p.archived_at is null
     where a.project_id=p_project_id and a.equipment_id=v_asset
     and not public._equipment_work_complete(a.project_id,a.item_key)
     and not public._equipment_work_complete(b.project_id,b.item_key)
     and (a.start_date is null or a.end_date is null or b.start_date is null or b.end_date is null
       or (a.start_date<=b.end_date and a.end_date>=b.start_date)) limit 1;
   if found then
     raise exception '% has an overlapping equipment assignment. Adjust the schedule or its equipment allocation.',
       (select name from public.equipment where id=v_asset) using errcode='22023';
   end if;
 end loop;
end $$;

create or replace function public.apply_linked_schedule_changes(p_project_id bigint,p_version text,p_changes jsonb)
returns void language plpgsql security invoker set search_path=public,pg_temp as $$
declare v_changes jsonb;v_batch jsonb;
begin
 if public.app_session_is_active() is not true or public.invitation_setup_complete() is not true
   or public.project_access_level(p_project_id) is distinct from 'edit' then
   raise exception 'You do not have permission to edit this project.' using errcode='42501';end if;
 if public.system_backup_maintenance() then raise exception 'Saving is temporarily paused.' using errcode='55000';end if;
 if p_changes is null or jsonb_typeof(p_changes)<>'array' or jsonb_array_length(p_changes)>10000 then
   raise exception 'Select valid schedule rows.' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended('idrmm-gantt-project:'||p_project_id::text,0));
 perform 1 from public.estimate_categories where project_id=p_project_id order by id for update;
 perform 1 from public.estimate_tasks where project_id=p_project_id order by id for update;
 -- A calendar edit or another user's dependency/date/progress change requires a
 -- fresh calculation, not a partially applied cascade from a stale read.
 if p_version is distinct from (public.linked_schedule_context(p_project_id)->>'version') then
   raise exception 'The linked schedule changed. Refresh the project and retry.' using errcode='40001';end if;
 if jsonb_array_length(p_changes)=0 then return;end if;
 -- Preserve the pre-edit state even when this is the first schedule operation.
 perform public.gantt_history(p_project_id,'checkpoint');
 -- The existing RPC checks row ownership, expected dates and milestone dates.
 -- Batch only to retain its input bound; all batches share this transaction.
 v_changes:=p_changes;
 for v_batch in select coalesce(jsonb_agg(value order by ordinality),'[]'::jsonb)
   from jsonb_array_elements(v_changes) with ordinality group by (ordinality-1)/1000 order by (ordinality-1)/1000
 loop
   perform public.move_selected_schedules(p_project_id,v_batch);
 end loop;
 perform public.check_linked_schedule_equipment(p_project_id,p_changes);
 perform public.gantt_history(p_project_id,'checkpoint');
end $$;
revoke all on function public.linked_schedule_context(bigint),public.apply_linked_schedule_changes(bigint,text,jsonb),public.check_linked_schedule_equipment(bigint,jsonb) from public,anon;
grant execute on function public.check_linked_schedule_equipment(bigint,jsonb) to authenticated;
grant execute on function public.linked_schedule_context(bigint),public.apply_linked_schedule_changes(bigint,text,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
