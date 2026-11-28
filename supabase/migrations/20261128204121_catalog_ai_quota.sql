begin;

create table stage_operations.catalog_ai_usage (
  account_id uuid primary key,
  window_start timestamptz not null,
  requests integer not null check(requests > 0)
);
alter table stage_operations.catalog_ai_usage enable row level security;
revoke all on table stage_operations.catalog_ai_usage from public,anon,authenticated;

create function public.stage_consume_catalog_ai_slot()
returns boolean language plpgsql security definer set search_path=''
as $$
declare
  actor uuid := auth.uid();
  hour_start timestamptz := date_trunc('hour',now());
  acquired integer;
begin
  if actor is null or not coalesce(public.has_permission('assets.view'),false) then
    raise insufficient_privilege;
  end if;
  insert into stage_operations.catalog_ai_usage(account_id,window_start,requests)
    values(actor,hour_start,1)
  on conflict(account_id) do update
    set window_start=excluded.window_start,
        requests=case when catalog_ai_usage.window_start < excluded.window_start then 1
          else catalog_ai_usage.requests+1 end
    where catalog_ai_usage.window_start < excluded.window_start or catalog_ai_usage.requests<10
  returning requests into acquired;
  return acquired is not null;
end;
$$;
revoke execute on function public.stage_consume_catalog_ai_slot() from public,anon,authenticated;
grant execute on function public.stage_consume_catalog_ai_slot() to authenticated;

commit;
