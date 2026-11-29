-- Intent: let the assigned Project Manager and Administrators record purchases
-- and actual receipts. Reserve edits, deletions and manual stock records for
-- Administrators. Preserve existing records and the receipt-based stock ledger.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

do $$ begin
  if not pg_try_advisory_xact_lock(18244,7291) or public.system_backup_maintenance() then
    raise exception 'Finish backup or recovery before changing procurement permissions.';
  end if;
end $$;

create or replace function public.can_record_material_procurement(p_project_id bigint)
returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select coalesce(
    auth.uid() is not null and public.project_access_level(p_project_id) = 'edit'
    and (
      public.project_workflow_role_allows_write('purchases')
      or (public.project_workflow_role_allows_write('planning') and public.get_my_role() = 'project_manager'
        and exists (select 1 from public.projects p where p.id = p_project_id and p.project_manager_id = auth.uid()))
    ), false);
$$;
revoke all on function public.can_record_material_procurement(bigint) from public, anon;
grant execute on function public.can_record_material_procurement(bigint) to authenticated;

drop policy if exists "Workflow role insert" on public.material_purchases;
create policy "Workflow role insert" on public.material_purchases as restrictive for insert to authenticated
  with check (public.can_record_material_procurement(project_id));

-- The existing project_write_access trigger still checks project scope, including
-- Administrator writes and cascades. Direct UPDATE/DELETE RLS stays admin-only.
create or replace function public.enforce_material_procurement_write()
returns trigger language plpgsql security definer
set search_path = public, pg_temp as $$
declare attachment_prefix text;
begin
  if auth.uid() is null or public.project_workflow_role_allows_write('purchases') then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  if tg_op = 'INSERT' and public.can_record_material_procurement(new.project_id) and new.recorded_by = auth.uid() then
    attachment_prefix := new.project_id || '/' || auth.uid() || '/';
    if (coalesce(new.receipt_path, '') <> '' and not starts_with(new.receipt_path, attachment_prefix))
      or exists (select 1 from jsonb_array_elements(new.attachments) a where not starts_with(a->>'path', attachment_prefix)) then
      raise exception 'Attach files uploaded for this purchase.' using errcode = '42501';
    end if;
    return new;
  end if;

  -- The receipt RPC updates these two fields after appending the dated receipt.
  -- The delivery guard checks the quantity against the receipt history.
  if tg_op = 'UPDATE' and public.can_record_material_procurement(old.project_id)
    and (to_jsonb(new) - array['received_quantity','initial_received_date','amount'])
      = (to_jsonb(old) - array['received_quantity','initial_received_date','amount']) then
    return new;
  end if;
  raise exception 'Your role cannot make this material purchase change.' using errcode = '42501';
end $$;
revoke all on function public.enforce_material_procurement_write() from public, anon, authenticated;
create or replace trigger project_workflow_role_guard before insert or update or delete on public.material_purchases
  for each row execute function public.enforce_material_procurement_write();

-- Keep the installed delivery RPC's dates, concurrency and stock checks.
do $$
declare
  definition text;
  old_check text := 'auth.uid() is null or not public.project_workflow_role_allows_write(''purchases'') or public.project_access_level(p_project_id) is distinct from ''edit''';
  new_check text := 'not public.can_record_material_procurement(p_project_id)';
begin
  definition := pg_get_functiondef('public.record_material_delivery(bigint,bigint,numeric,date,numeric,uuid,date)'::regprocedure);
  if position(old_check in definition) > 0 then
    execute replace(definition, old_check, new_check);
  elsif position(new_check in definition) = 0 then
    raise exception 'Unrecognized receipt function. Migration cancelled.';
  end if;
end $$;

-- Project Managers can upload to their own folder and clean up unsaved uploads.
-- Existing attachment reads and Administrator permissions remain in place.
alter policy "Purchase recorder insert" on storage.objects with check (
  bucket_id <> 'purchase-receipts' or public.project_workflow_role_allows_write('purchases')
  or (split_part(name, '/', 2) = auth.uid()::text and public.can_record_material_procurement(
    case when split_part(name, '/', 1) ~ '^[1-9][0-9]{0,14}$' then split_part(name, '/', 1)::bigint end))
);
alter policy "Purchase recorder delete" on storage.objects using (
  bucket_id <> 'purchase-receipts' or public.project_workflow_role_allows_write('purchases')
  or (split_part(name, '/', 2) = auth.uid()::text and public.can_record_material_procurement(
    case when split_part(name, '/', 1) ~ '^[1-9][0-9]{0,14}$' then split_part(name, '/', 1)::bigint end)
    and not exists (select 1 from public.material_purchases p
      where p.project_id::text = split_part(storage.objects.name, '/', 1)
        and (p.receipt_path = storage.objects.name or p.attachments @> jsonb_build_array(jsonb_build_object('path', storage.objects.name)))))
);

drop policy if exists "Foremen can create project materials" on public.project_materials;
drop policy if exists "Foremen can update project materials" on public.project_materials;
drop policy if exists "Foremen can delete project materials" on public.project_materials;
alter policy "Admins can create project materials" on public.project_materials to authenticated
  with check (public.project_workflow_role_allows_write('purchases'));
alter policy "Admins can update project materials" on public.project_materials to authenticated
  using (public.project_workflow_role_allows_write('purchases')) with check (public.project_workflow_role_allows_write('purchases'));
alter policy "Admins can delete project materials" on public.project_materials to authenticated
  using (public.project_workflow_role_allows_write('purchases'));
create or replace trigger project_workflow_role_guard before insert or update or delete on public.project_materials
  for each row execute function public.enforce_project_workflow_role('purchases');

notify pgrst, 'reload schema';
commit;
