-- Intent: actual site receipts may predate purchase/invoice recording. Keep
-- future-date, permission, quantity, concurrency and stock-chronology checks.
-- Preserve all purchase and receipt rows, actors and recorded timestamps.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';
do $$ begin
 if not pg_try_advisory_xact_lock(18244,7291) or public.system_backup_maintenance() then
  raise exception 'Finish backup or recovery before updating receipt dates.';
 end if;
end $$;

create or replace function public.material_purchase_delivery_guard()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare total numeric; today date:=(now() at time zone 'Asia/Manila')::date;
begin
 if tg_op='UPDATE' then
  select coalesce(sum(quantity),0) into total from public.material_purchase_receipts where purchase_id=new.id;
  if new.received_quantity<>total then raise exception 'Record a delivery to change the received quantity.' using errcode='22023';end if;
 else
  if new.purchase_date>today then raise exception 'Purchase date cannot be in the future.' using errcode='22023';end if;
  if new.received_quantity=new.quantity and new.initial_received_date is null then new.initial_received_date:=new.purchase_date;end if;
  if new.received_quantity>0 and (new.initial_received_date is null or new.initial_received_date>today) then
   raise exception 'Enter the actual received date, no later than today.' using errcode='22023';end if;
 end if;
 return new;
end $$;

-- Patch only the actual-date lower bound and error wording in the installed RPC.
-- Refuse unexpected definitions rather than replacing unrelated live changes.
do $$ declare definition text; old_part text; new_part text; begin
 definition:=replace(pg_get_functiondef('public.record_material_delivery(bigint,bigint,numeric,date,numeric,uuid,date)'::regprocedure),chr(13),'');
 old_part:=$part$p_received_date is null or p_received_date<purchase.purchase_date or p_received_date>(now() at time zone 'Asia/Manila')::date$part$;
 new_part:=$part$p_received_date is null or p_received_date>(now() at time zone 'Asia/Manila')::date$part$;
 if position(old_part in definition)>0 then definition:=replace(definition,old_part,new_part);
 elsif position(new_part in definition)=0 then raise exception 'Unrecognized receipt function. Migration cancelled.';end if;
 definition:=replace(definition,'Enter a received date between the purchase date and today.','Enter the actual received date, no later than today.');
 definition:=replace(definition,'Only % % remain undelivered for this purchase.','Only % % still awaiting receipt for this purchase.');
 execute definition;
end $$;
notify pgrst,'reload schema';
commit;
