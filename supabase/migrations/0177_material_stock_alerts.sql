-- Intent: deliver low-stock and out-of-stock alerts on committed stock changes.
begin;
set local lock_timeout = '5s';

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in
 ('progress_override','material_request','equipment_request','sheet_submitted','safety_incident',
  'incident_closed','material_out_of_stock','material_low_stock','baseline_saved'));

alter table public.material_stock_notification_state
  add column low_stock boolean not null default false;

-- Match plannedStockDemand and getMaterialLowStockThreshold. Only leaf work
-- contributes, and each task contributes its own demand within the window.
create function public.material_notification_threshold(
  p_project_id bigint, p_name text, p_unit text, p_lead integer, p_today date,
  p_working_days integer[], p_holidays date[]
) returns numeric language sql stable set search_path = public, pg_temp as $$
  with work_days as (
    select p_today + offset_day as day
    from generate_series(0, 3659) as days(offset_day)
    where extract(isodow from p_today + offset_day)::int = any(p_working_days)
      and not ((p_today + offset_day) = any(p_holidays))
    order by offset_day
    limit p_lead
  ), items as (
    select 'task-'||t.id as item_key, t.planned_start_date as starts, t.planned_end_date as ends,
      sum(m.planned_quantity) as quantity, bool_and(m.planned_quantity>0) as valid
    from public.estimate_tasks t
    join public.estimate_task_material_assignments m on m.task_id=t.id
    where t.project_id=p_project_id and not coalesce(t.is_milestone,false)
      and lower(btrim(m.material_name))=p_name and lower(btrim(coalesce(m.unit,'')))=p_unit
    group by t.id, t.planned_start_date, t.planned_end_date
    union all
    select 'category-'||c.id, c.planned_start_date, c.planned_end_date,
      sum(m.planned_quantity), bool_and(m.planned_quantity>0)
    from public.estimate_categories c
    join public.estimate_category_material_assignments m on m.category_id=c.id
    where c.project_id=p_project_id and not coalesce(c.is_milestone,false)
      and not exists(select 1 from public.estimate_tasks t where t.category_id=c.id)
      and lower(btrim(m.material_name))=p_name and lower(btrim(coalesce(m.unit,'')))=p_unit
    group by c.id, c.planned_start_date, c.planned_end_date
  ), demand as (
    select valid, quantity,
      (select count(*) from generate_series(0, ends-starts) d(offset_day)
       where extract(isodow from starts+offset_day)::int=any(p_working_days)
         and not ((starts+offset_day)=any(p_holidays))) as duration,
      case when ends < p_today then p_lead
           else (select count(*) from work_days where day between starts and ends) end as days_needed
    from items
    where not public._equipment_work_complete(p_project_id,item_key)
  ), total as (
    select round(sum(quantity/nullif(duration,0)*days_needed) filter(where duration>0),9) as quantity
    from demand
    having bool_and(valid and duration>0)
  )
  select case
    when (select count(*) from work_days)<>p_lead then null
    when regexp_replace(p_unit,'[.]+$','') in
      ('pc','pcs','piece','pieces','no','nos','number','numbers','ea','each','set','sets','lot','lots',
       'bag','bags','box','boxes','roll','rolls','sheet','sheets','length','lengths','pair','pairs',
       'unit','units','pack','packs','bundle','bundles')
    then ceil(quantity)
    else ceil(quantity*1000)/1000
  end from total;
$$;
revoke all on function public.material_notification_threshold(bigint,text,text,integer,date,integer[],date[]) from public,anon,authenticated;

create or replace function public.check_project_stock_notifications(p_project_id bigint)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_row record;
  v_project public.projects%rowtype;
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_previous_exhausted boolean;
  v_previous_low boolean;
  v_balance numeric;
  v_threshold numeric;
  v_low boolean;
  v_kind text;
  v_exhausted boolean;
  v_actor uuid := auth.uid();
  v_actor_name text;
begin
  select * into v_project from public.projects where id=p_project_id and archived_at is null;
  if not found then return; end if;
  -- Serialize concurrent stock changes, then evaluate this project's final
  -- transaction state only once, even when many item triggers were queued.
  perform pg_advisory_xact_lock(hashtextextended('material-stock:'||p_project_id,0));
  if current_setting('idrmm.stock_checked_'||p_project_id,true)=txid_current()::text then return; end if;
  perform set_config('idrmm.stock_checked_'||p_project_id,txid_current()::text,true);
  select trim(concat_ws(' ',first_name,last_name)) into v_actor_name from public.profiles where id=v_actor;
  for v_row in
    with movements as (
      select lower(btrim(material_name)) name,lower(btrim(coalesce(unit,''))) unit,
        received_quantity received,0::numeric used
      from public.material_purchases where project_id=p_project_id
      union all
      select lower(trim(m.material_name)),lower(btrim(coalesce(m.unit,''))),0,m.quantity_used
      from public.task_progress_material_entries m
      join public.task_progress_entries e on e.id=m.progress_entry_id
      join public.estimate_tasks t on t.id=e.task_id where t.project_id=p_project_id
      union all
      select lower(trim(m.material_name)),lower(btrim(coalesce(m.unit,''))),0,m.quantity_used
      from public.category_progress_material_entries m
      join public.category_progress_entries e on e.id=m.progress_entry_id
      join public.estimate_categories c on c.id=e.category_id where c.project_id=p_project_id
      union all
      select material_name,unit,0,0 from public.material_stock_notification_state where project_id=p_project_id
    )
    select name,unit,sum(received) received,sum(used) used from movements
    where name<>'' group by name,unit
  loop
    select replenishment_days into v_threshold
    from public.material_purchases
    where project_id=p_project_id and lower(btrim(material_name))=v_row.name
      and lower(btrim(coalesce(unit,'')))=v_row.unit
    order by id desc limit 1;
    v_balance := round(v_row.received-v_row.used,3);
    if v_balance>0 and v_threshold is not null then
      v_threshold := public.material_notification_threshold(
        p_project_id,v_row.name,v_row.unit,v_threshold::int,v_today,
        coalesce(v_project.working_days::integer[],array[1,2,3,4,5,6]),coalesce(v_project.holidays,array[]::date[]));
    else
      v_threshold := null;
    end if;
    v_low := v_balance>0 and coalesce(v_balance<=v_threshold,false);
    -- Same three-decimal balance as the stock table; negative is also exhausted.
    v_exhausted := (v_row.received>0 or v_row.used>0) and v_balance<=0;
    select exhausted,low_stock into v_previous_exhausted,v_previous_low from public.material_stock_notification_state
      where project_id=p_project_id and material_name=v_row.name and unit=v_row.unit;
    insert into public.material_stock_notification_state(project_id,material_name,unit,exhausted,low_stock)
      values(p_project_id,v_row.name,v_row.unit,v_exhausted,v_low)
      on conflict(project_id,material_name,unit) do update set exhausted=excluded.exhausted,low_stock=excluded.low_stock;
    v_kind := case
      when v_exhausted and not coalesce(v_previous_exhausted,false) then 'material_out_of_stock'
      when v_low and not coalesce(v_previous_low,false) and not coalesce(v_previous_exhausted,false) then 'material_low_stock'
    end;
    if v_kind is not null then
      insert into public.notifications(recipient_id,actor_id,actor_name,kind,project_id,project_name,item_kind,item_id,item_name,entry_date)
      select p.id,v_actor,v_actor_name,v_kind,project.id,project.project_name,
        'material_stock',project.id,v_row.name||case when v_row.unit<>'' then ' ('||v_row.unit||')' else '' end,
        (now() at time zone 'Asia/Manila')::date
      from public.profiles p cross join public.projects project
      where project.id=p_project_id and project.archived_at is null
        and p.status='active' and not p.invitation_pending
        and (p.role in ('admin','super_admin') or p.id=project.project_manager_id or p.id=project.foreman_id);
    end if;
  end loop;
end;
$$;

notify pgrst,'reload schema';
commit;
