-- Intent: retain direct schedule edits separately from dependency-driven moves.
-- Audit writes commit with dates/history; baseline comparisons never restore data.
begin;
set local lock_timeout='5s';

create table public.schedule_edit_events (
 id bigint generated always as identity primary key,
 project_id bigint not null references public.projects(id) on delete cascade,
 actor_id uuid references public.profiles(id) on delete set null,
 actor_name text not null,
 action text not null check(action in ('reschedule','undo','redo')),
 direct_changes jsonb not null,
 affected_changes jsonb not null,
 created_at timestamptz not null default clock_timestamp()
);
create index schedule_edit_events_project_id_idx on public.schedule_edit_events(project_id,id);
alter table public.schedule_edit_events enable row level security;
revoke all on public.schedule_edit_events from public,anon,authenticated;
alter table public.schedule_baselines add column audit_cursor bigint;

-- Internal writer uses actual before/after rows, never request-provided names/dates.
create function public._record_schedule_edit(p_project_id bigint,p_before jsonb,p_after jsonb,p_direct jsonb,p_action text)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare v_direct jsonb;v_affected jsonb;v_actor text;
begin
 with before_nodes as materialized (select value from jsonb_array_elements(p_before->'rows')),
 after_nodes as materialized (select value from jsonb_array_elements(p_after->'rows')),
 before_bounds as (
  select value->>'parent' parent,min(value->>'start') start_date,max(value->>'end') end_date
  from before_nodes where value->>'parent' is not null group by value->>'parent'
 ), after_bounds as (
  select value->>'parent' parent,min(value->>'start') start_date,max(value->>'end') end_date
  from after_nodes where value->>'parent' is not null group by value->>'parent'
 ), before_rows as (
  select r.value || jsonb_build_object('start',coalesce(b.start_date,r.value->>'start'),
   'end',coalesce(b.end_date,r.value->>'end')) value
  from before_nodes r left join before_bounds b on b.parent=r.value->>'key'
 ), after_rows as (
  select r.value || jsonb_build_object('start',coalesce(b.start_date,r.value->>'start'),
   'end',coalesce(b.end_date,r.value->>'end')) value
  from after_nodes r left join after_bounds b on b.parent=r.value->>'key'
 ), rows as (
  select b.value old,a.value new from before_rows b
  join after_rows a on a.value->>'key'=b.value->>'key'
  where (a.value->'start',a.value->'end') is distinct from (b.value->'start',b.value->'end')
 ), changes as (
  select jsonb_build_object('key',new->>'key','name',new->>'name',
   'previousStart',old->'start','previousEnd',old->'end','start',new->'start','end',new->'end') value,
   p_direct ? (new->>'key') direct,
   exists(select 1 from after_bounds b where b.parent=new->>'key') summary
  from rows
 ) select coalesce(jsonb_agg(value) filter(where direct),'[]'),
   coalesce(jsonb_agg(value) filter(where not direct and not summary),'[]') into v_direct,v_affected from changes;
 if jsonb_array_length(v_direct)+jsonb_array_length(v_affected)=0 then return;end if;
 select coalesce(nullif(btrim(concat_ws(' ',first_name,last_name)),''),'Project user') into v_actor
 from public.profiles where id=auth.uid();
 insert into public.schedule_edit_events(project_id,actor_id,actor_name,action,direct_changes,affected_changes)
 values(p_project_id,auth.uid(),coalesce(v_actor,'Project user'),p_action,v_direct,v_affected);
end $$;
revoke all on function public._record_schedule_edit(bigint,jsonb,jsonb,jsonb,text) from public,anon,authenticated;

-- Retain the established atomic dates/equipment/history checks behind the new API.
revoke all on function public.apply_linked_schedule_changes(bigint,text,jsonb) from public,anon,authenticated;
create function public.apply_linked_schedule_changes(p_project_id bigint,p_version text,p_changes jsonb,p_direct_keys jsonb)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare v_before jsonb;v_after jsonb;
begin
 if public.app_session_is_active() is not true or public.invitation_setup_complete() is not true
 or public.project_access_level(p_project_id) is distinct from 'edit' then
 raise exception 'You do not have permission to edit this project.' using errcode='42501';end if;
 if p_direct_keys is null or jsonb_typeof(p_direct_keys)<>'array' or jsonb_array_length(p_direct_keys) not between 1 and 1000 then
 raise exception 'Select valid schedule rows.' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended('idrmm-gantt-project:'||p_project_id,0));
 v_before:=public.linked_schedule_context(p_project_id)->'context';
 if exists(select 1 from jsonb_array_elements_text(p_direct_keys) k where not exists(
   select 1 from jsonb_array_elements(v_before->'rows') r where r->>'key'=k)) then
 raise exception 'A selected schedule row is unavailable.' using errcode='22023';end if;
 perform public.apply_linked_schedule_changes(p_project_id,p_version,p_changes);
 v_after:=public.linked_schedule_context(p_project_id)->'context';
 perform public._record_schedule_edit(p_project_id,v_before,v_after,p_direct_keys,'reschedule');
end $$;
revoke all on function public.apply_linked_schedule_changes(bigint,text,jsonb,jsonb) from public,anon;
grant execute on function public.apply_linked_schedule_changes(bigint,text,jsonb,jsonb) to authenticated;

-- Undo/Redo remain visible as restoration actions, never mislabelled direct edits.
alter function public.gantt_history(bigint,text) rename to _gantt_history_before_schedule_audit;
revoke all on function public._gantt_history_before_schedule_audit(bigint,text) from public,anon,authenticated;
create function public.gantt_history(p_project_id bigint,p_action text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_before jsonb;v_after jsonb;v_result jsonb;
begin
 if public.app_session_is_active() is not true or public.invitation_setup_complete() is not true
 or public.project_access_level(p_project_id) is distinct from 'edit' then
 raise exception 'You do not have permission to edit this project.' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended('idrmm-gantt-project:'||p_project_id,0));
 if p_action in ('undo','redo') then v_before:=public.linked_schedule_context(p_project_id)->'context';end if;
 v_result:=public._gantt_history_before_schedule_audit(p_project_id,p_action);
 if p_action in ('undo','redo') then
 v_after:=public.linked_schedule_context(p_project_id)->'context';
 perform public._record_schedule_edit(p_project_id,v_before,v_after,'[]',p_action);end if;
 return v_result;
end $$;
revoke all on function public.gantt_history(bigint,text) from public,anon;
grant execute on function public.gantt_history(bigint,text) to authenticated;

-- Store a monotonic project audit boundary with each NEW baseline save.
-- Existing baselines retain NULL: their earlier edit causes cannot be reconstructed.
alter function public.save_schedule_baseline(bigint,text,text) rename to _save_baseline_before_schedule_audit;
revoke all on function public._save_baseline_before_schedule_audit(bigint,text,text) from public,anon,authenticated;
create function public.save_schedule_baseline(p_project_id bigint,p_name text,p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_saved jsonb;v_cursor bigint;
begin
 perform pg_advisory_xact_lock(hashtextextended('idrmm-gantt-project:'||p_project_id,0));
 v_saved:=public._save_baseline_before_schedule_audit(p_project_id,p_name,p_reason);
 select coalesce(max(id),0) into v_cursor from public.schedule_edit_events where project_id=p_project_id;
 update public.schedule_baselines set audit_cursor=v_cursor where id=(v_saved->>'id')::bigint
 returning to_jsonb(schedule_baselines.*) into v_saved;
 return v_saved;
end $$;
revoke all on function public.save_schedule_baseline(bigint,text,text) from public,anon,authenticated;

create function public.list_baseline_schedule_edits(p_project_id bigint,p_baseline_id bigint)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_baseline public.schedule_baselines;
begin
 if public.app_session_is_active() is not true or public.invitation_setup_complete() is not true
 or public.project_access_level(p_project_id) not in ('view','edit') or public.project_access_level(p_project_id) is null then
 raise exception 'You cannot view this project.' using errcode='42501';end if;
 select * into v_baseline from public.schedule_baselines where id=p_baseline_id and project_id=p_project_id;
 if not found then raise exception 'This baseline is unavailable. Reopen the Baseline menu.' using errcode='22023';end if;
 return jsonb_build_object('partial',v_baseline.audit_cursor is null,'events',coalesce((
 select jsonb_agg(to_jsonb(e) order by e.id desc) from public.schedule_edit_events e
 where e.project_id=p_project_id and
 case when v_baseline.audit_cursor is null then e.created_at>v_baseline.created_at else e.id>v_baseline.audit_cursor end),'[]'::jsonb));
end $$;
revoke all on function public.list_baseline_schedule_edits(bigint,bigint) from public,anon;
grant execute on function public.list_baseline_schedule_edits(bigint,bigint) to authenticated;
notify pgrst,'reload schema';
commit;
