-- Intent: separate ordered purchases from dated site receipts. Preserve existing
-- received balances, enforce stock chronology, and audit partial deliveries.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';
do $$ begin
 if not pg_try_advisory_xact_lock(18244,7291) or public.system_backup_maintenance() then
  raise exception 'Finish backup or recovery before installing delivery tracking.';
 end if;
end $$;

alter table public.material_purchases add column if not exists expected_delivery_date date;
alter table public.material_purchases add column if not exists initial_received_date date;
create table if not exists public.material_purchase_receipts (
 id bigint generated always as identity primary key,
 purchase_id bigint not null references public.material_purchases(id) on delete cascade,
 request_id uuid not null unique default gen_random_uuid(),
 quantity numeric not null check(quantity>0 and quantity<=1000000000 and quantity=round(quantity,3)),
 received_date date not null,
 received_by uuid references public.profiles(id) on delete set null,
 received_by_name text not null,
 created_at timestamptz not null default now()
);
create index if not exists material_purchase_receipts_purchase on public.material_purchase_receipts(purchase_id,received_date);

-- Old purchases already counted these quantities as received. Retain that meaning
-- and their original dates; never invent pending deliveries or extra stock.
insert into public.material_purchase_receipts(purchase_id,quantity,received_date,received_by,received_by_name,created_at)
 select p.id,p.received_quantity,p.purchase_date,p.recorded_by,
 coalesce(nullif(btrim(concat_ws(' ',u.first_name,u.last_name)),''),u.email,'Administrator'),p.created_at
 from public.material_purchases p left join public.profiles u on u.id=p.recorded_by
 where p.received_quantity>0 and not exists(select 1 from public.material_purchase_receipts r where r.purchase_id=p.id);
update public.material_purchases p set initial_received_date=p.purchase_date
 where initial_received_date is null and received_quantity>0;

alter table public.material_purchase_receipts enable row level security;
revoke all on public.material_purchase_receipts from anon,authenticated;
grant select on public.material_purchase_receipts to authenticated;
drop policy if exists "Project members read delivery history" on public.material_purchase_receipts;
create policy "Project members read delivery history" on public.material_purchase_receipts for select to authenticated
 using(public.app_session_is_active() and public.invitation_setup_complete()
  and exists(select 1 from public.material_purchases p where p.id=purchase_id));

create or replace function public.material_purchase_delivery_guard()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare total numeric; today date:=(now() at time zone 'Asia/Manila')::date;
begin
 if tg_op='UPDATE' then
  select coalesce(sum(quantity),0) into total from public.material_purchase_receipts where purchase_id=new.id;
  if new.received_quantity<>total then raise exception 'Record a delivery to change the received quantity.' using errcode='22023';end if;
  if exists(select 1 from public.material_purchase_receipts where purchase_id=new.id and received_date<new.purchase_date) then
   raise exception 'Purchase date cannot be after an existing delivery.' using errcode='22023';
  end if;
 else
  if new.purchase_date>today then raise exception 'Purchase date cannot be in the future.' using errcode='22023';end if;
  -- The deployed form predating this migration records fully received purchases.
  if new.received_quantity=new.quantity and new.initial_received_date is null then new.initial_received_date:=new.purchase_date;end if;
  if new.received_quantity>0 and (new.initial_received_date is null or new.initial_received_date<new.purchase_date or new.initial_received_date>today) then
   raise exception 'Enter a received date between the purchase date and today.' using errcode='22023';end if;
  if new.received_quantity<new.quantity and new.expected_delivery_date is null then
   raise exception 'Enter the expected delivery date for materials not fully received.' using errcode='22023';end if;
 end if;
 if new.expected_delivery_date<new.purchase_date then raise exception 'Expected delivery cannot be before purchase.' using errcode='22023';end if;
 return new;
end $$;
drop trigger if exists material_purchase_delivery_guard on public.material_purchases;
create trigger material_purchase_delivery_guard before insert or update on public.material_purchases
 for each row execute function public.material_purchase_delivery_guard();

create or replace function public.material_purchase_initial_receipt()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare name text;
begin
 if new.received_quantity>0 then
  select coalesce(nullif(btrim(concat_ws(' ',first_name,last_name)),''),email,'Administrator') into name from public.profiles where id=new.recorded_by;
  insert into public.material_purchase_receipts(purchase_id,quantity,received_date,received_by,received_by_name)
   values(new.id,new.received_quantity,new.initial_received_date,new.recorded_by,coalesce(name,'Administrator'));
 end if;
 return new;
end $$;
drop trigger if exists material_purchase_initial_receipt on public.material_purchases;
create trigger material_purchase_initial_receipt after insert on public.material_purchases
 for each row execute function public.material_purchase_initial_receipt();

drop trigger if exists a_system_backup_write_guard on public.material_purchase_receipts;
create trigger a_system_backup_write_guard before insert or update or delete on public.material_purchase_receipts
 for each row execute function public.system_backup_write_guard();
drop trigger if exists a_system_backup_truncate_guard on public.material_purchase_receipts;
create trigger a_system_backup_truncate_guard before truncate on public.material_purchase_receipts
 for each statement execute function public.system_backup_write_guard();

-- Reuse all existing quantity/usage validation; only replace its receipt-date source.
do $$ declare definition text; old_source text; new_source text; begin
 definition:=replace(pg_get_functiondef('public._assert_material_stock(bigint,text,text)'::regprocedure),chr(13),'');
 old_source:=$source$select purchase_date d,received_quantity delta from public.material_purchases
   where project_id=p_project and lower(btrim(material_name))=lower(btrim(p_name)) and lower(btrim(coalesce(unit,'')))=lower(btrim(coalesce(p_unit,'')))$source$;
 new_source:=$source$select r.received_date d,r.quantity delta from public.material_purchase_receipts r join public.material_purchases p on p.id=r.purchase_id
   where p.project_id=p_project and lower(btrim(p.material_name))=lower(btrim(p_name)) and lower(btrim(coalesce(p.unit,'')))=lower(btrim(coalesce(p_unit,'')))$source$;
 if position(old_source in definition)>0 then execute replace(definition,old_source,new_source);
 elsif position(new_source in definition)=0 then raise exception 'Unrecognized stock chronology function. Delivery migration cancelled.';end if;
end $$;

create or replace function public.record_material_delivery(p_project_id bigint,p_purchase_id bigint,p_quantity numeric,p_received_date date,p_previous numeric,p_request_id uuid,p_expected_date date default null)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare purchase public.material_purchases; existing public.material_purchase_receipts; actor_name text; result jsonb;
begin
 if auth.uid() is null or not public.project_workflow_role_allows_write('purchases') or public.project_access_level(p_project_id) is distinct from 'edit' then
  raise exception 'You do not have permission to record this delivery.' using errcode='42501';end if;
 if not pg_try_advisory_xact_lock_shared(18244,7291) or public.system_backup_maintenance() then raise exception 'Saving is paused during backup or recovery.' using errcode='55000';end if;
 perform pg_advisory_xact_lock(hashtextextended('material-stock:'||p_project_id,0));
 select * into purchase from public.material_purchases where id=p_purchase_id and project_id=p_project_id for update;
 if not found then raise exception 'Purchase record not found.' using errcode='22023';end if;
 if p_request_id is null then raise exception 'A delivery request identifier is required.' using errcode='22023';end if;
 select * into existing from public.material_purchase_receipts where request_id=p_request_id;
 if found then
  if existing.purchase_id<>p_purchase_id or existing.quantity<>p_quantity or existing.received_date<>p_received_date then
   raise exception 'This delivery request was already used. Refresh and retry.' using errcode='22023';end if;
 else
  if p_quantity is null or p_quantity::text in ('NaN','Infinity','-Infinity') or p_quantity<=0 or p_quantity>1000000000 or p_quantity<>round(p_quantity,3) then
   raise exception 'Enter a positive received quantity with up to 3 decimal places.' using errcode='22023';end if;
  if p_received_date is null or p_received_date<purchase.purchase_date or p_received_date>(now() at time zone 'Asia/Manila')::date then
   raise exception 'Enter a received date between the purchase date and today.' using errcode='22023';end if;
  if p_previous is null or purchase.received_quantity<>p_previous then raise exception 'This purchase has changed. Refresh its delivery details and retry.' using errcode='40001';end if;
  if purchase.received_quantity+p_quantity>purchase.quantity then raise exception 'Only % % remain undelivered for this purchase.',purchase.quantity-purchase.received_quantity,purchase.unit using errcode='22023';end if;
  if p_expected_date<purchase.purchase_date then raise exception 'Expected delivery cannot be before purchase.' using errcode='22023';end if;
  if purchase.received_quantity+p_quantity<purchase.quantity and coalesce(p_expected_date,purchase.expected_delivery_date) is null then
   raise exception 'Enter the expected date for the remaining delivery.' using errcode='22023';end if;
  select coalesce(nullif(btrim(concat_ws(' ',first_name,last_name)),''),email,'Administrator') into actor_name from public.profiles where id=auth.uid();
  insert into public.material_purchase_receipts(purchase_id,request_id,quantity,received_date,received_by,received_by_name)
   values(p_purchase_id,p_request_id,p_quantity,p_received_date,auth.uid(),coalesce(actor_name,'Administrator'));
  update public.material_purchases set received_quantity=received_quantity+p_quantity,
   initial_received_date=coalesce(initial_received_date,p_received_date),
   expected_delivery_date=coalesce(p_expected_date,expected_delivery_date) where id=p_purchase_id;
 end if;
 select to_jsonb(p)||jsonb_build_object('deliveries',coalesce((select jsonb_agg(to_jsonb(r) order by r.received_date,r.id) from public.material_purchase_receipts r where r.purchase_id=p.id),'[]'::jsonb))
  into result from public.material_purchases p where p.id=p_purchase_id;
 return result;
end $$;
revoke all on function public.material_purchase_delivery_guard(),public.material_purchase_initial_receipt() from public,anon,authenticated;
revoke all on function public.record_material_delivery(bigint,bigint,numeric,date,numeric,uuid,date) from public,anon;
grant execute on function public.record_material_delivery(bigint,bigint,numeric,date,numeric,uuid,date) to authenticated;
notify pgrst,'reload schema';
commit;
