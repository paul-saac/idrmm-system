-- Intent: preserve immutable schedule-only baselines separately from Undo/Redo.
-- No resources, costs, actual logs, project targets or working schedules are changed.
begin;
create table public.schedule_baselines (
 id bigint generated always as identity primary key,
 project_id bigint not null references public.projects(id) on delete cascade,
 name text not null check (length(btrim(name)) between 1 and 100),
 reason text not null check (length(btrim(reason)) between 1 and 1000),
 created_by uuid references public.profiles(id) on delete set null,
 creator_name text not null,
 created_at timestamptz not null default now(),
 snapshot jsonb not null check (jsonb_typeof(snapshot)='object')
);
create index on public.schedule_baselines(project_id,created_at desc,id desc);
alter table public.schedule_baselines enable row level security;
-- Writes are only through the capture function; there is no update/delete grant.
revoke all on public.schedule_baselines from anon,authenticated;

create function public.list_schedule_baselines(p_project_id bigint)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if public.app_session_is_active() is not true or public.invitation_setup_complete() is not true
 or public.project_access_level(p_project_id) not in ('view','edit')
 or public.project_access_level(p_project_id) is null then
 raise exception 'You cannot view this project.' using errcode='42501';end if;
 return coalesce((select jsonb_agg(to_jsonb(b) order by b.created_at desc,b.id desc)
 from public.schedule_baselines b where b.project_id=p_project_id),'[]'::jsonb);
end $$;

create function public.save_schedule_baseline(p_project_id bigint,p_name text,p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_snapshot jsonb;v_baseline public.schedule_baselines;v_creator text;
begin
 if public.app_session_is_active() is not true or public.invitation_setup_complete() is not true
 or public.project_access_level(p_project_id) is distinct from 'edit' then
 raise exception 'You cannot save a baseline for this project.' using errcode='42501';end if;
 if public.system_backup_maintenance() then raise exception 'Saving is temporarily paused.' using errcode='55000';end if;
 if length(btrim(coalesce(p_name,''))) not between 1 and 100
 or length(btrim(coalesce(p_reason,''))) not between 1 and 1000 then
 raise exception 'Enter a baseline name and reason.' using errcode='22023';end if;
 -- One SQL statement captures the entire committed schedule under one MVCC snapshot.
 select jsonb_build_object('schemaVersion',1,'workingDays',p.working_days,'holidays',p.holidays,
 'rows',coalesce((select jsonb_agg(r.row order by r.phase_order,r.phase_id,r.child_order,r.row_id) from (
 select c.sort_order phase_order,c.id phase_id,0::bigint child_order,c.id row_id,
 jsonb_build_object('key','category:'||c.id,'parent',null,'name',c.category_name,
 'start',coalesce((select min(t.planned_start_date) from public.estimate_tasks t where t.category_id=c.id and t.project_id=p.id),c.planned_start_date),
 'end',coalesce((select max(t.planned_end_date) from public.estimate_tasks t where t.category_id=c.id and t.project_id=p.id),c.planned_end_date),
 'milestone',c.is_milestone) row
 from public.estimate_categories c where c.project_id=p.id
 union all
 select c.sort_order,c.id,coalesce(t.sort_order,t.id)+1,t.id,
 jsonb_build_object('key','task:'||t.id,'parent','category:'||c.id,'name',t.task_name,
 'start',t.planned_start_date,'end',t.planned_end_date,'milestone',t.is_milestone)
 from public.estimate_tasks t join public.estimate_categories c on c.id=t.category_id and c.project_id=t.project_id where t.project_id=p.id
 )r),'[]'::jsonb),
 'links',coalesce((select jsonb_agg(jsonb_build_object('from',d.predecessor_key,'to',d.successor_key) order by d.predecessor_key,d.successor_key)
 from public.estimate_dependencies d where d.project_id=p.id),'[]'::jsonb)) into v_snapshot
 from public.projects p where p.id=p_project_id;
 if v_snapshot is null or jsonb_array_length(v_snapshot->'rows')=0 then
 raise exception 'Add tasks before saving a baseline.' using errcode='22023';end if;
 select coalesce(nullif(btrim(concat_ws(' ',first_name,last_name)),''),'Project user') into v_creator
 from public.profiles where id=auth.uid();
 insert into public.schedule_baselines(project_id,name,reason,created_by,creator_name,snapshot)
 values(p_project_id,btrim(p_name),btrim(p_reason),auth.uid(),coalesce(v_creator,'Project user'),v_snapshot)
 returning * into v_baseline;
 return to_jsonb(v_baseline);
end $$;
revoke all on function public.list_schedule_baselines(bigint) from public,anon;
revoke all on function public.save_schedule_baseline(bigint,text,text) from public,anon;
grant execute on function public.list_schedule_baselines(bigint) to authenticated;
grant execute on function public.save_schedule_baseline(bigint,text,text) to authenticated;
notify pgrst,'reload schema';
commit;
