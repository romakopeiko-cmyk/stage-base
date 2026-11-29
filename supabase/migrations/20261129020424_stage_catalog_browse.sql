begin;

create table stage_operations.catalog_favorites (
  profile_id uuid not null references public.profiles(id),
  item_key text not null check (length(item_key) <= 38),
  created_at timestamptz not null default now(),
  primary key (profile_id,item_key)
);
alter table stage_operations.catalog_favorites enable row level security;
revoke all on stage_operations.catalog_favorites from public,anon,authenticated;

create function stage_operations.catalog_favorite_visible(p_item text)
returns boolean language plpgsql stable security invoker set search_path=''
as $$
begin
  if p_item ~ '^a:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
    return exists(select 1 from public.assets a where a.id=substring(p_item,3)::uuid and not a.is_archived
      and stage_operations.reservation_asset_visible(a.show_id,a.warehouse_id,a.is_marketing_asset));
  elsif p_item ~ '^i:[1-9][0-9]{0,17}$' then
    return public.has_permission('assets.view') and exists(
      select 1 from stage_operations.import_items i where i.id=substring(p_item,3)::bigint and i.asset_id is null
        and stage_operations.catalog_import_current(i.id) is not null
        and not exists(select 1 from public.assets a where lower(btrim(a.inventory_number))=i.inventory_key));
  end if;
  return false;
end;
$$;

create function stage_operations.catalog_favorite_keys()
returns text[] language sql stable security definer set search_path=''
as $$
  select coalesce(array_agg(f.item_key order by f.item_key),'{}')
  from stage_operations.catalog_favorites f
  where f.profile_id=(select auth.uid()) and public.has_permission('assets.view')
    and stage_operations.catalog_favorite_visible(f.item_key)
$$;

create function stage_operations.set_catalog_favorite(p_item text,p_favorite boolean)
returns void language plpgsql security definer set search_path=''
as $$
declare actor uuid:=auth.uid();
begin
  if actor is null or not coalesce(public.has_permission('assets.view'),false) or p_favorite is null
    or p_item is null or length(p_item)>38 then raise insufficient_privilege; end if;
  if not p_favorite then
    delete from stage_operations.catalog_favorites where profile_id=actor and item_key=p_item;
    return;
  end if;
  if not stage_operations.catalog_favorite_visible(p_item) then raise insufficient_privilege; end if;
  insert into stage_operations.catalog_favorites(profile_id,item_key) values(actor,p_item) on conflict do nothing;
end;
$$;

-- Availability is a current, non-reserving snapshot. Return only stock aggregates
-- for visible records, without exposing bookings, responsible staff or projects.
create function stage_operations.catalog_stock_now(p_assets uuid[])
returns table(asset_id uuid,state text,free_quantity numeric,visible_physical_show_id uuid)
language plpgsql stable security definer set search_path=''
as $$
begin
  if auth.uid() is null or not coalesce(public.has_permission('assets.view'),false) then raise insufficient_privilege; end if;
  if coalesce(cardinality(p_assets),0)>250 then raise invalid_parameter_value; end if;
  return query
  with visible as materialized (
    select a.id,a.condition,a.quantity,a.location_type,a.physical_show_id,
      coalesce(w.is_active,false) as active_warehouse
    from public.assets a left join public.warehouses w on w.id=a.warehouse_id
    where a.id=any(p_assets) and not a.is_archived
      and stage_operations.reservation_asset_visible(a.show_id,a.warehouse_id,a.is_marketing_asset)
  ), balances as (
    select a.*,
      greatest(0::numeric,a.quantity-coalesce(approval.reserved,0)-coalesce(custody.issued,0)) as free
    from visible a
    left join lateral (
      select sum(ri.quantity) reserved from public.reservation_items ri
      join public.reservations r on r.id=ri.reservation_id
      where ri.asset_id=a.id and r.status='approved' and r.start_date<=now() and r.end_date>now()
    ) approval on true
    left join lateral (
      select sum(c.outstanding) issued from stage_operations.stock_custody c
      where c.asset_id=a.id and c.outstanding>0
    ) custody on true
  )
  select a.id,case when a.condition='unverified' then 'unverified'
    when a.condition not in ('excellent','good','fair') or a.location_type<>'warehouse' or not a.active_warehouse then 'unavailable'
    when a.free<=0 then 'unavailable' when a.free<a.quantity then 'limited' else 'available' end,
    case when a.condition in ('excellent','good','fair') and a.location_type='warehouse' and a.active_warehouse
      then a.free else 0::numeric end,
    case when a.location_type='project' and a.physical_show_id is not null
      and public.has_permission('shows.view') and public.has_show_access(a.physical_show_id)
      then a.physical_show_id end
  from balances a;
end;
$$;

create function public.stage_catalog_favorites()
returns text[] language sql stable security invoker set search_path=''
as $$ select stage_operations.catalog_favorite_keys() $$;
create function public.stage_set_catalog_favorite(p_item text,p_favorite boolean)
returns void language sql security invoker set search_path=''
as $$ select stage_operations.set_catalog_favorite(p_item,p_favorite) $$;
create function public.stage_catalog_stock_now(p_assets uuid[])
returns table(asset_id uuid,state text,free_quantity numeric,visible_physical_show_id uuid)
language sql stable security invoker set search_path=''
as $$ select * from stage_operations.catalog_stock_now(p_assets) $$;

revoke execute on function stage_operations.catalog_favorite_visible(text),
  stage_operations.catalog_favorite_keys(),stage_operations.set_catalog_favorite(text,boolean),stage_operations.catalog_stock_now(uuid[]),
  public.stage_catalog_favorites(),public.stage_set_catalog_favorite(text,boolean),public.stage_catalog_stock_now(uuid[])
  from public,anon,authenticated;
grant execute on function stage_operations.catalog_favorite_keys(),stage_operations.set_catalog_favorite(text,boolean),stage_operations.catalog_stock_now(uuid[]),
  public.stage_catalog_favorites(),public.stage_set_catalog_favorite(text,boolean),public.stage_catalog_stock_now(uuid[]) to authenticated;

revoke select(physical_show_id) on public.assets from public,anon,authenticated;

commit;
