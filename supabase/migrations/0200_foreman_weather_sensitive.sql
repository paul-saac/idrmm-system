-- Intent: allow authorized project members (including assigned Foremen with
-- project edit access) to toggle the weather_sensitive planning flag on tasks
-- and categories directly, without relaxing schedule, milestone, or cost guards.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create or replace function public.set_schedule_weather_sensitive(
  p_project_id bigint,
  p_kind text,
  p_row_id bigint,
  p_weather_sensitive boolean
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.app_session_is_active() then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;

  if public.project_access_level(p_project_id) is distinct from 'edit'
     or public.get_my_role() not in ('super_admin', 'admin', 'project_manager', 'foreman') then
    raise exception 'You do not have permission to update weather sensitivity for this project.' using errcode = '42501';
  end if;

  if p_kind = 'task' then
    update public.estimate_tasks
    set weather_sensitive = coalesce(p_weather_sensitive, false) and not coalesce(is_milestone, false)
    where id = p_row_id and project_id = p_project_id;
    if not found then
      raise exception 'Task not found.' using errcode = 'P0002';
    end if;
  elsif p_kind = 'category' then
    update public.estimate_categories
    set weather_sensitive = coalesce(p_weather_sensitive, false) and not coalesce(is_milestone, false)
    where id = p_row_id and project_id = p_project_id;
    if not found then
      raise exception 'Category not found.' using errcode = 'P0002';
    end if;
  else
    raise exception 'Invalid schedule row kind.' using errcode = '22023';
  end if;
end;
$$;

revoke all on function public.set_schedule_weather_sensitive(bigint, text, bigint, boolean) from public, anon;
grant execute on function public.set_schedule_weather_sensitive(bigint, text, bigint, boolean) to authenticated;

commit;
