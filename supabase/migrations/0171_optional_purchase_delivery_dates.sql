-- Intent: remove expected-delivery-date requirements. Awaiting/partial purchases
-- need no promised date; actual received dates still govern usable site stock.
-- Preserve existing receipts and legacy expected-date values for compatibility.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';
do $$ begin
 if not pg_try_advisory_xact_lock(18244,7291) or public.system_backup_maintenance() then
  raise exception 'Finish backup or recovery before updating delivery tracking.';
 end if;
end $$;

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
  if new.received_quantity=new.quantity and new.initial_received_date is null then new.initial_received_date:=new.purchase_date;end if;
  if new.received_quantity>0 and (new.initial_received_date is null or new.initial_received_date<new.purchase_date or new.initial_received_date>today) then
   raise exception 'Enter a received date between the purchase date and today.' using errcode='22023';end if;
 end if;
 return new;
end $$;

-- Retain the old optional RPC argument so already deployed clients remain
-- compatible. It is no longer validated, required, or written by this RPC.
do $$ declare definition text; fragment text; fragments text[]; begin
 definition:=replace(pg_get_functiondef('public.record_material_delivery(bigint,bigint,numeric,date,numeric,uuid,date)'::regprocedure),chr(13),'');
 fragments:=array[
 $part$  if p_expected_date<purchase.purchase_date then raise exception 'Expected delivery cannot be before purchase.' using errcode='22023';end if;$part$,
 $part$  if purchase.received_quantity+p_quantity<purchase.quantity and coalesce(p_expected_date,purchase.expected_delivery_date) is null then
   raise exception 'Enter the expected date for the remaining delivery.' using errcode='22023';end if;$part$,
 $part$,
   expected_delivery_date=coalesce(p_expected_date,expected_delivery_date)$part$
 ];
 if position(fragments[1] in definition)>0 then
  foreach fragment in array fragments loop
   if position(fragment in definition)=0 then raise exception 'Unrecognized delivery function. Migration cancelled.';end if;
   definition:=replace(definition,fragment,'');
  end loop;
  execute definition;
 elsif position('p_expected_date<purchase.purchase_date' in definition)>0
  or position('coalesce(p_expected_date,purchase.expected_delivery_date)' in definition)>0
  or position('expected_delivery_date=coalesce(p_expected_date' in definition)>0 then
  raise exception 'Unrecognized delivery function. Migration cancelled.';
 end if;
end $$;
comment on column public.material_purchases.expected_delivery_date is 'Legacy optional expected date. New purchase and receipt forms use replenishment time and actual receipt dates instead.';
notify pgrst,'reload schema';
commit;
