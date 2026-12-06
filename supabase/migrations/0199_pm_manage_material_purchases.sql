-- Intent: allow the assigned Project Manager (in addition to Administrators) to
-- edit and delete material purchase records on their assigned project while
-- preserving all stock-limit, delivery-history, and attachment safety guards.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

drop policy if exists "Workflow role update" on public.material_purchases;
create policy "Workflow role update" on public.material_purchases as restrictive for update to authenticated
  using (public.can_record_material_procurement(project_id))
  with check (public.can_record_material_procurement(project_id));

drop policy if exists "Workflow role delete" on public.material_purchases;
create policy "Workflow role delete" on public.material_purchases as restrictive for delete to authenticated
  using (public.can_record_material_procurement(project_id));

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

  if tg_op = 'UPDATE' and public.can_record_material_procurement(old.project_id)
    and new.project_id = old.project_id then
    return new;
  end if;

  if tg_op = 'DELETE' and public.can_record_material_procurement(old.project_id) then
    return old;
  end if;

  raise exception 'Your role cannot make this material purchase change.' using errcode = '42501';
end $$;
revoke all on function public.enforce_material_procurement_write() from public, anon, authenticated;

commit;
