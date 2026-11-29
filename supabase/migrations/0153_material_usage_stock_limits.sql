-- Intent: material usage must be backed by recorded project receipts. Serialize
-- stock changes, validate final transactions, and save online daily logs atomically.
-- Existing records are not deleted, renamed, or rewritten; receipt files stay optional.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

create function public._assert_material_stock(p_project bigint,p_name text,p_unit text)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare received numeric; used numeric; short_date date;
begin
 if p_project is null or not exists(select 1 from public.projects where id=p_project) then return;end if;
 perform pg_advisory_xact_lock(hashtextextended('material-stock:'||p_project,0));
 select coalesce(sum(received_quantity),0) into received from public.material_purchases
 where project_id=p_project and lower(btrim(material_name))=lower(btrim(p_name)) and lower(btrim(coalesce(unit,'')))=lower(btrim(coalesce(p_unit,'')));
 select coalesce(sum(q),0) into used from (
  select m.quantity_used q from public.task_progress_material_entries m join public.task_progress_entries e on e.id=m.progress_entry_id join public.estimate_tasks t on t.id=e.task_id
  where t.project_id=p_project and lower(btrim(m.material_name))=lower(btrim(p_name)) and lower(btrim(coalesce(m.unit,'')))=lower(btrim(coalesce(p_unit,'')))
  union all
  select m.quantity_used from public.category_progress_material_entries m join public.category_progress_entries e on e.id=m.progress_entry_id join public.estimate_categories c on c.id=e.category_id
  where c.project_id=p_project and lower(btrim(m.material_name))=lower(btrim(p_name)) and lower(btrim(coalesce(m.unit,'')))=lower(btrim(coalesce(p_unit,'')))
 ) u;
 if used>received then
  raise exception '%: recorded usage (%) exceeds received stock (%). Reduce usage or record the missing receipt.',p_name,used,received using errcode='22023';
 end if;
 -- The existing receipt ledger supplies purchase_date; never invent a separate
 -- arrival date. Same-date receipts are available before that day's usage.
 select d into short_date from (
  select d,sum(sum(delta)) over(order by d) balance from (
   select purchase_date d,received_quantity delta from public.material_purchases
   where project_id=p_project and lower(btrim(material_name))=lower(btrim(p_name)) and lower(btrim(coalesce(unit,'')))=lower(btrim(coalesce(p_unit,'')))
   union all
   select e.entry_date,-m.quantity_used from public.task_progress_material_entries m join public.task_progress_entries e on e.id=m.progress_entry_id join public.estimate_tasks t on t.id=e.task_id
   where t.project_id=p_project and lower(btrim(m.material_name))=lower(btrim(p_name)) and lower(btrim(coalesce(m.unit,'')))=lower(btrim(coalesce(p_unit,'')))
   union all
   select e.entry_date,-m.quantity_used from public.category_progress_material_entries m join public.category_progress_entries e on e.id=m.progress_entry_id join public.estimate_categories c on c.id=e.category_id
   where c.project_id=p_project and lower(btrim(m.material_name))=lower(btrim(p_name)) and lower(btrim(coalesce(m.unit,'')))=lower(btrim(coalesce(p_unit,'')))
  ) movements group by d
 ) balances where balance<0 order by d limit 1;
 if short_date is not null then raise exception '%: insufficient recorded stock on %. Check the receipt date and usage history.',p_name,short_date using errcode='22023';end if;
end$$;

create function public._material_stock_write_lock()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare r jsonb; p bigint; parent bigint;
begin
 for r in select to_jsonb(new) where tg_op<>'DELETE' union all select to_jsonb(old) where tg_op<>'INSERT' loop
  if tg_table_name='material_purchases' then p:=(r->>'project_id')::bigint;
  elsif tg_table_name like 'task_progress%' then
   if tg_table_name='task_progress_entries' then parent:=(r->>'task_id')::bigint;
   else select task_id into parent from public.task_progress_entries where id=(r->>'progress_entry_id')::bigint;end if;
   select project_id into p from public.estimate_tasks where id=parent;
  else
   if tg_table_name='category_progress_entries' then parent:=(r->>'category_id')::bigint;
   else select category_id into parent from public.category_progress_entries where id=(r->>'progress_entry_id')::bigint;end if;
   select project_id into p from public.estimate_categories where id=parent;
  end if;
  if p is not null then perform pg_advisory_xact_lock(hashtextextended('material-stock:'||p,0));end if;
  if tg_table_name like '%material_entries' and tg_op<>'DELETE' then
   if (r->>'quantity_used')::numeric<0 or (r->>'quantity_used')::numeric<>round((r->>'quantity_used')::numeric,3) then
    raise exception 'Material quantities must be nonnegative with up to 3 decimal places.' using errcode='22023';end if;
  end if;
 end loop;
 if tg_op='DELETE' then return old;else return new;end if;
end$$;

create function public._check_material_stock_write()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare r jsonb; p bigint; m record;
begin
 for r in select to_jsonb(new) where tg_op<>'DELETE' union all select to_jsonb(old) where tg_op<>'INSERT' loop
  if tg_table_name='material_purchases' then
   perform public._assert_material_stock((r->>'project_id')::bigint,r->>'material_name',r->>'unit');
  elsif tg_table_name like '%material_entries' then
   if tg_table_name='task_progress_material_entries' then
    select t.project_id into p from public.task_progress_entries e join public.estimate_tasks t on t.id=e.task_id where e.id=(r->>'progress_entry_id')::bigint;
   else
    select c.project_id into p from public.category_progress_entries e join public.estimate_categories c on c.id=e.category_id where e.id=(r->>'progress_entry_id')::bigint;
   end if;
   perform public._assert_material_stock(p,r->>'material_name',r->>'unit');
  else
   if tg_table_name='task_progress_entries' then select project_id into p from public.estimate_tasks where id=(r->>'task_id')::bigint;
   else select project_id into p from public.estimate_categories where id=(r->>'category_id')::bigint;end if;
   for m in select material_name,unit from public.task_progress_material_entries where tg_table_name='task_progress_entries' and progress_entry_id=(r->>'id')::bigint
    union select material_name,unit from public.category_progress_material_entries where tg_table_name='category_progress_entries' and progress_entry_id=(r->>'id')::bigint loop
    perform public._assert_material_stock(p,m.material_name,m.unit);
   end loop;
  end if;
 end loop;
 return null;
end$$;

do $$declare tab text;begin
 foreach tab in array array['material_purchases','task_progress_material_entries','category_progress_material_entries','task_progress_entries','category_progress_entries'] loop
  execute format('create trigger material_stock_write_lock before insert or update or delete on public.%I for each row execute function public._material_stock_write_lock()',tab);
  execute format('create constraint trigger material_stock_limit after insert or update or delete on public.%I deferrable initially deferred for each row execute function public._check_material_stock_write()',tab);
 end loop;
end$$;

create function public.save_current_progress_log(p_project_id bigint,p_kind text,p_item_id bigint,p_input jsonb)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare work_date date:=(now() at time zone 'Asia/Manila')::date; prefix text; entry_id bigint; log_id bigint; seed_id bigint; v_name text; item jsonb; result jsonb;
begin
 if auth.uid() is null or not public.app_session_is_active() or not public.invitation_setup_complete()
  or coalesce(public.get_my_role()::text,'') not in ('admin','super_admin','project_manager','foreman')
  or public.project_access_level(p_project_id) is distinct from 'edit' then raise exception 'Project edit permission is required.' using errcode='42501';end if;
 if public.system_backup_maintenance() then raise exception 'Saving is temporarily paused.' using errcode='55000';end if;
 if p_kind is null or p_kind not in ('task','category') or p_item_id is null or p_item_id<=0 then raise exception 'Choose a valid work item.' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended('material-stock:'||p_project_id,0));
 prefix:=p_kind||'_progress_';
 execute format('select to_jsonb(t) from public.%I t where id=$1 and project_id=$2 for update',case when p_kind='task' then 'estimate_tasks' else 'estimate_categories' end) into item using p_item_id,p_project_id;
 if item is null or coalesce((item->>'is_milestone')::boolean,false) or (p_kind='category' and exists(select 1 from public.estimate_tasks where category_id=p_item_id)) then raise exception 'This work item is unavailable for daily logging.' using errcode='22023';end if;
 execute format('select id from public.%I where %I=$1 and entry_date=$2 for update',prefix||'entries',p_kind||'_id') into entry_id using p_item_id,work_date;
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
 if seed_id is not null then delete from public.progress_override_logs where id=seed_id;end if;
 return result;
end$$;

revoke all on function public._assert_material_stock(bigint,text,text),public._material_stock_write_lock(),public._check_material_stock_write() from public,anon,authenticated;
revoke all on function public.save_current_progress_log(bigint,text,bigint,jsonb) from public,anon;
grant execute on function public.save_current_progress_log(bigint,text,bigint,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
