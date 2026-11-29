-- Intent: store multiple attachment metadata entries atomically with each material purchase.
-- Existing receipt_url/receipt_path values remain compatible and are not rewritten.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

alter table public.material_purchases
  add column if not exists attachments jsonb not null default '[]'::jsonb;

create or replace function public.material_purchase_attachments_valid(files jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare file jsonb;
begin
  if files is null or jsonb_typeof(files) <> 'array' then return false; end if;
  if jsonb_array_length(files) > 10 then return false; end if;
  for file in select value from jsonb_array_elements(files) loop
    if jsonb_typeof(file) <> 'object'
      or jsonb_typeof(file->'name') is distinct from 'string'
      or length(file->>'name') not between 1 and 255
      or jsonb_typeof(file->'url') is distinct from 'string'
      or file->>'url' !~ '^https://'
      or jsonb_typeof(file->'path') is distinct from 'string'
      or length(file->>'path') not between 1 and 500
      or jsonb_typeof(file->'type') is distinct from 'string'
      or file->>'type' not in ('image/jpeg','image/png','image/webp','application/pdf')
      or jsonb_typeof(file->'size') is distinct from 'number'
    then return false; end if;
    if (file->>'size')::numeric <= 0 or (file->>'size')::numeric > 10485760
      or (file->>'size')::numeric <> trunc((file->>'size')::numeric)
    then return false; end if;
  end loop;
  return true;
end;
$$;

do $$ begin
  if not exists (select 1 from pg_constraint where conrelid='public.material_purchases'::regclass and conname='material_purchase_attachments_valid_check') then
    alter table public.material_purchases add constraint material_purchase_attachments_valid_check
      check (public.material_purchase_attachments_valid(attachments));
  end if;
end $$;

commit;
