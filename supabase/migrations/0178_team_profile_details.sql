-- Intent: store optional Team contact emails and show project access in read-only management profiles.

begin;

alter table public.workers add column if not exists contact_email text;

create or replace function public.team_profile_project_access(p_profile_id uuid)
returns table (id bigint, name text, location text, level text)
language sql stable security definer set search_path = public, pg_temp as $$
  select p.id, p.project_name, p.location, target_access.level
  from public.projects p
  cross join lateral (select public._project_access_level(p.id, p_profile_id) as level) target_access
  where exists (
    select 1 from public.profiles target
    where target.id = p_profile_id and target.role in ('foreman', 'project_manager')
      and target.status = 'active' and not target.invitation_pending
  )
    and public.project_access_level(p.id) in ('view', 'edit')
    and target_access.level in ('view', 'edit')
  order by p.project_name, p.id;
$$;

revoke all on function public.team_profile_project_access(uuid) from public, anon;
grant execute on function public.team_profile_project_access(uuid) to authenticated;

commit;
