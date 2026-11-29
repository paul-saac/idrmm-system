-- Intent: persist advisory weather-sensitive flags for work tasks, excluding milestones.
-- Preserve project permissions, dates, costs and actual logs; include flags in Gantt Undo/Redo.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';
do $$ begin
  if not pg_try_advisory_xact_lock_shared(18244,7291) or public.system_backup_maintenance() then
    raise exception 'Weather task setup cancelled: backup or recovery is running.';
  end if;
end $$;

alter table public.estimate_categories add column if not exists weather_sensitive boolean not null default false;
alter table public.estimate_tasks add column if not exists weather_sensitive boolean not null default false;
comment on column public.estimate_categories.weather_sensitive is 'Advisory weather-sensitive work classification. Does not change schedules or risk automatically.';
comment on column public.estimate_tasks.weather_sensitive is 'Advisory weather-sensitive work classification. Does not change schedules or risk automatically.';

create or replace function public.normalize_task_weather_sensitivity()
returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  new.weather_sensitive:=coalesce(new.weather_sensitive,false) and not coalesce(new.is_milestone,false);
  return new;
end $$;
drop trigger if exists normalize_weather_sensitivity on public.estimate_categories;
drop trigger if exists normalize_weather_sensitivity on public.estimate_tasks;
create trigger normalize_weather_sensitivity before insert or update of weather_sensitive,is_milestone on public.estimate_categories
  for each row execute function public.normalize_task_weather_sensitivity();
create trigger normalize_weather_sensitivity before insert or update of weather_sensitive,is_milestone on public.estimate_tasks
  for each row execute function public.normalize_task_weather_sensitivity();

-- The existing RPC performs authorization, project locks, conflict/cycle checks and
-- dependency saving. The extra metadata update shares that transaction and its RLS.
create or replace function public.save_estimate_task_details(
  p_project_id bigint,p_source_kind text,p_source_id bigint,p_predecessors text[],p_successors text[],
  p_previous_predecessors text[] default null,p_previous_successors text[] default null,
  p_milestone boolean default null,p_name text default null,p_weather_sensitive boolean default null
) returns void language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  perform public.save_estimate_dependencies(p_project_id,p_source_kind,p_source_id,p_predecessors,p_successors,
    p_previous_predecessors,p_previous_successors,p_milestone,p_name);
  if p_weather_sensitive is not null then
    if p_source_kind='task' then
      update public.estimate_tasks set weather_sensitive=p_weather_sensitive where id=p_source_id and project_id=p_project_id;
    else
      update public.estimate_categories set weather_sensitive=p_weather_sensitive where id=p_source_id and project_id=p_project_id;
    end if;
    if not found then raise exception 'This task is unavailable or cannot be edited.' using errcode='42501';end if;
  end if;
end $$;
revoke all on function public.save_estimate_task_details(bigint,text,bigint,text[],text[],text[],text[],boolean,text,boolean) from public,anon;
grant execute on function public.save_estimate_task_details(bigint,text,bigint,text[],text[],text[],text[],boolean,text,boolean) to authenticated;
revoke all on function public.normalize_task_weather_sensitivity() from public,anon;

-- Existing history restores whole row types. Add false to older snapshots so
-- comparison and restoration work with the new NOT NULL column, without touching logs.
update public.gantt_snapshots s set snapshot=jsonb_set(jsonb_set(s.snapshot,'{categories}',
  coalesce((select jsonb_agg(row || jsonb_build_object('weather_sensitive',coalesce((row->>'weather_sensitive')::boolean,false)) order by ord)
    from jsonb_array_elements(s.snapshot->'categories') with ordinality a(row,ord)),'[]'::jsonb)),
  '{tasks}',coalesce((select jsonb_agg(row || jsonb_build_object('weather_sensitive',coalesce((row->>'weather_sensitive')::boolean,false)) order by ord)
    from jsonb_array_elements(s.snapshot->'tasks') with ordinality a(row,ord)),'[]'::jsonb))
where exists(select 1 from jsonb_array_elements(coalesce(s.snapshot->'categories','[]'::jsonb)) a(row) where not row ? 'weather_sensitive')
   or exists(select 1 from jsonb_array_elements(coalesce(s.snapshot->'tasks','[]'::jsonb)) a(row) where not row ? 'weather_sensitive');

-- Retain this property when dragging a standalone task into/out of a group.
do $$ declare original text;updated text;signature text;prefix text;begin
  for signature,prefix in select * from (values
    ('public.nest_estimate_row(bigint,text,bigint,bigint,bigint)','c'),
    ('public.outdent_estimate_row(bigint,bigint,bigint,boolean)','t')) a(signature,prefix)
  loop
    select pg_get_functiondef(signature::regprocedure) into original;
    if position('priority,is_milestone,weather_sensitive,' in original)>0 then continue;end if;
    updated:=replace(original,'priority,is_milestone,','priority,is_milestone,weather_sensitive,');
    updated:=replace(updated,prefix||'.priority,'||prefix||'.is_milestone,',prefix||'.priority,'||prefix||'.is_milestone,'||prefix||'.weather_sensitive,');
    if updated=original or position(prefix||'.weather_sensitive,' in updated)=0 then
      raise exception 'Weather setup stopped: unexpected nesting function definition.';
    end if;
    execute updated;
  end loop;
end $$;
notify pgrst,'reload schema';
commit;
