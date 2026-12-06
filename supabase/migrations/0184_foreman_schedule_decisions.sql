-- Intent: record site decisions and apply authorized Foreman schedule adjustments atomically.
begin;
set local lock_timeout = '5s';

create function public._linked_schedule_snapshot(p_project_id bigint)
returns jsonb language plpgsql volatile security definer set search_path=public,pg_temp as $$
declare v_context jsonb;
begin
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

revoke all on function public._linked_schedule_snapshot(bigint) from public, anon, authenticated;

create or replace function public.linked_schedule_context(p_project_id bigint)
returns jsonb language plpgsql volatile security definer set search_path=public,pg_temp as $$
begin
  if public.app_session_is_active() is not true or public.invitation_setup_complete() is not true
    or public.project_access_level(p_project_id) is distinct from 'edit' then
    raise exception 'You do not have permission to edit this project.' using errcode='42501';
  end if;
  return public._linked_schedule_snapshot(p_project_id);
end $$;

create table public.foreman_schedule_decisions (
  id bigint generated always as identity primary key,
  project_id bigint not null references public.projects(id) on delete cascade,
  actor_id uuid references public.profiles(id) on delete set null,
  actor_name text not null,
  task_name text not null,
  reason text not null check (length(btrim(reason)) between 1 and 1000),
  changes jsonb not null,
  recorded_at timestamptz not null default now()
);
create index foreman_schedule_decisions_project_history
  on public.foreman_schedule_decisions(project_id, id desc);
alter table public.foreman_schedule_decisions enable row level security;
revoke all on public.foreman_schedule_decisions from public, anon, authenticated;
create trigger a_system_backup_write_guard before insert or update or delete
  on public.foreman_schedule_decisions for each row execute function public.system_backup_write_guard();
create trigger a_system_backup_truncate_guard before truncate
  on public.foreman_schedule_decisions for each statement execute function public.system_backup_write_guard();

create function public.list_foreman_schedule_decisions(p_project_id bigint, p_before_id bigint default null)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  if public.app_session_is_active() is not true or public.invitation_setup_complete() is not true
    or coalesce(public.project_access_level(p_project_id),'none') not in ('view','edit') then
    raise exception 'You do not have permission to view this project.' using errcode='42501';
  end if;
  return coalesce((select jsonb_agg(to_jsonb(entry) order by entry.id desc)
    from (
      select id, actor_name, task_name, reason, changes, recorded_at
      from public.foreman_schedule_decisions
      where project_id=p_project_id and (p_before_id is null or id<p_before_id)
      order by id desc limit 25
    ) entry), '[]'::jsonb);
end $$;

-- The server verifies the session and project edit access and computes the
-- dependency cascade. This function accepts calls only from the server role.
create function public.record_foreman_schedule_decision(
  p_project_id bigint, p_actor uuid, p_kind text, p_item_id bigint,
  p_reason text, p_version text, p_changes jsonb
)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_snapshot jsonb;
  v_selected jsonb;
  v_row jsonb;
  v_change record;
  v_actor_name text;
  v_audit jsonb := '[]'::jsonb;
begin
  if public.system_backup_maintenance() then
    raise exception 'Saving is temporarily paused.' using errcode='55000';
  end if;
  if p_reason is null or length(btrim(p_reason)) not between 1 and 1000
    or p_kind is null or p_kind not in ('task','category') or p_item_id is null or p_item_id<=0
    or p_changes is null or jsonb_typeof(p_changes)<>'array' or jsonb_array_length(p_changes)>10000 then
    raise exception 'Enter a reason and select valid schedule dates.' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('idrmm-gantt-project:'||p_project_id::text,0));
  select concat_ws(' ',nullif(btrim(a.first_name),''),nullif(btrim(a.last_name),''))
    into v_actor_name from public.projects p join public.profiles a on a.id=p.foreman_id
    where p.id=p_project_id and p.archived_at is null and a.id=p_actor
      and a.role='foreman' and a.status='active' and not a.invitation_pending
    for share of p,a;
  if not found or public._project_access_level(p_project_id,p_actor) is distinct from 'edit' then
    raise exception 'Only the assigned Foreman can record a site decision.' using errcode='42501';
  end if;
  perform 1 from public.estimate_categories where project_id=p_project_id order by id for update;
  perform 1 from public.estimate_tasks where project_id=p_project_id order by id for update;
  v_snapshot:=public._linked_schedule_snapshot(p_project_id);
  if p_version is distinct from (v_snapshot->>'version') then
    raise exception 'The schedule changed. Refresh the project and retry.' using errcode='40001';
  end if;
  select value into v_selected from jsonb_array_elements(v_snapshot->'context'->'rows')
    where value->>'key'=p_kind||':'||p_item_id;
  if v_selected is null or (v_selected->>'milestone')::boolean or exists(
    select 1 from jsonb_array_elements(v_snapshot->'context'->'rows')
    where value->>'parent'=p_kind||':'||p_item_id
  ) then raise exception 'Select a task without subtasks.' using errcode='22023'; end if;
  if jsonb_array_length(p_changes)>0 and not exists(
    select 1 from jsonb_to_recordset(p_changes) x(kind text,id bigint)
    where x.kind=p_kind and x.id=p_item_id
  ) then raise exception 'The selected task has no date change.' using errcode='22023'; end if;

  for v_change in select * from jsonb_to_recordset(p_changes)
    as x(kind text,id bigint,start date,"end" date,"previousStart" date,"previousEnd" date)
  loop
    select value into v_row from jsonb_array_elements(v_snapshot->'context'->'rows')
      where value->>'key'=v_change.kind||':'||v_change.id;
    if v_row is null or (v_row->>'completed')::boolean or v_change.start is null or v_change."end" is null
      or v_change.start<date '1980-01-01' or v_change."end">date '2100-12-31' or v_change.start>v_change."end"
      or ((v_row->>'milestone')::boolean and v_change.start<>v_change."end")
      or exists(select 1 from jsonb_array_elements(v_snapshot->'context'->'rows')
        where value->>'parent'=v_change.kind||':'||v_change.id)
    then raise exception 'Only valid dates on unfinished activities can be adjusted.' using errcode='22023'; end if;
    if v_change.kind='task' then
      update public.estimate_tasks set planned_start_date=v_change.start,planned_end_date=v_change."end"
        where id=v_change.id and project_id=p_project_id
          and planned_start_date is not distinct from v_change."previousStart"
          and planned_end_date is not distinct from v_change."previousEnd";
    else
      update public.estimate_categories set planned_start_date=v_change.start,planned_end_date=v_change."end"
        where id=v_change.id and project_id=p_project_id
          and planned_start_date is not distinct from v_change."previousStart"
          and planned_end_date is not distinct from v_change."previousEnd";
    end if;
    if not found then raise exception 'A task changed. Refresh the project and retry.' using errcode='40001'; end if;
    v_audit:=v_audit||jsonb_build_array(jsonb_build_object(
      'taskName',v_row->>'name','start',v_change.start,'end',v_change."end",
      'previousStart',v_change."previousStart",'previousEnd',v_change."previousEnd",
      'automatic',v_change.kind<>p_kind or v_change.id<>p_item_id
    ));
  end loop;

  insert into public.foreman_schedule_decisions(project_id,actor_id,actor_name,task_name,reason,changes)
    values(p_project_id,p_actor,coalesce(nullif(v_actor_name,''),'Foreman'),v_selected->>'name',btrim(p_reason),v_audit);
end $$;

revoke all on function public.list_foreman_schedule_decisions(bigint,bigint) from public,anon,authenticated;
grant execute on function public.list_foreman_schedule_decisions(bigint,bigint) to authenticated;
revoke all on function public.record_foreman_schedule_decision(bigint,uuid,text,bigint,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.record_foreman_schedule_decision(bigint,uuid,text,bigint,text,text,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
