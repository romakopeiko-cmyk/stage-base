begin;

create function stage_operations.import_scope(p_payload jsonb)
returns table(show_id uuid,warehouse_id uuid) language sql stable security invoker set search_path='' as $$
  select s.id,w.id
  from (select case when count(*)=1 then (array_agg(id))[1] end id from public.shows
    where lower(btrim(name))=lower(btrim(p_payload->>'show_hint'))) s
  cross join (select case when count(*)=1 then (array_agg(id))[1] end id from public.warehouses
    where is_active and lower(btrim(name))=lower(btrim(p_payload->>'warehouse_hint'))) w
$$;
revoke execute on function stage_operations.import_scope(jsonb) from public,anon,authenticated;

create function public.stage_import_catalog_page(p_after bigint default 0)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if not public.has_permission('assets.view') then raise insufficient_privilege; end if;
  return coalesce((
    select jsonb_agg(to_jsonb(result) order by result.import_id)
    from (
      select i.id import_id,i.inventory_number,i.payload->>'name' name,
        i.payload->>'description' description,i.payload->>'comment' notes,
        i.payload->>'quantity' quantity,i.payload->>'unit' unit,i.payload->>'tracking_type' tracking_type,
        i.payload->>'show_hint' show_hint,i.payload->>'warehouse_hint' warehouse_hint,
        i.payload->>'category' category_hint,sc.show_id,sc.warehouse_id,c.id category_id
      from stage_operations.import_items i
      cross join lateral stage_operations.import_scope(i.payload) sc
      left join lateral (
        select (array_agg(id))[1] id from public.categories
        where is_active and lower(btrim(name))=lower(btrim(i.payload->>'category')) having count(*)=1
      ) c on true
      where i.asset_id is null and i.id>greatest(coalesce(p_after,0),0)
        and public.has_show_access(sc.show_id) and public.has_warehouse_access(sc.warehouse_id)
        and not exists(select 1 from public.assets a where lower(btrim(a.inventory_number))=i.inventory_key)
      order by i.id limit 250
    ) result
  ),'[]'::jsonb);
end;
$$;
revoke execute on function public.stage_import_catalog_page(bigint) from public,anon,authenticated;
grant execute on function public.stage_import_catalog_page(bigint) to authenticated;

create function stage_operations.resolve_catalog_import(
  item_id bigint,target_warehouse uuid,target_type text,target_quantity numeric,target_unit text,target_show uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  candidate stage_operations.import_items%rowtype;
  created_asset uuid;
  matched_category uuid;
begin
  if not public.has_permission('assets.create') or not public.has_permission('assets.view')
      or not public.has_warehouse_access(target_warehouse) or not public.has_show_access(target_show) then
    raise exception 'Недостатньо прав' using errcode = '42501';
  end if;
  if target_quantity is null or target_quantity::text in ('NaN','Infinity','-Infinity')
      or target_quantity <= 0 or target_type is null
      or target_type not in ('individual','set','consumable')
      or (target_type <> 'consumable' and target_quantity <> 1)
      or nullif(btrim(target_unit), '') is null
      or not exists (select 1 from public.warehouses where id = target_warehouse and is_active) then
    raise exception 'Підтвердьте склад, тип, кількість та одиницю';
  end if;

  select * into candidate from stage_operations.import_items where id = item_id for update;
  if not found then
    raise exception 'Позицію не знайдено';
  end if;
  if not exists(select 1 from stage_operations.import_scope(candidate.payload) scope
    where public.has_show_access(scope.show_id) and public.has_warehouse_access(scope.warehouse_id)) then
    raise insufficient_privilege;
  end if;
  if candidate.asset_id is not null then
    if not exists(select 1 from public.assets a where a.id=candidate.asset_id and not a.is_archived
      and public.has_show_access(a.show_id) and public.has_warehouse_access(a.warehouse_id)
      and (not a.is_marketing_asset or public.has_permission('assets.marketing'))) then raise insufficient_privilege; end if;
    return candidate.asset_id;
  end if;

  -- Serialize the final normalized-number check with other catalog writes.
  lock table public.assets in share row exclusive mode;
  if exists (select 1 from public.assets where lower(btrim(inventory_number)) = candidate.inventory_key) then
    raise exception 'Цей інвентарний номер уже в каталозі';
  end if;

  select (array_agg(id))[1] into matched_category from public.categories
    where is_active and lower(name) = lower(candidate.payload->>'category')
    having count(*) = 1;

  insert into public.assets(inventory_number, name, description, notes, category_id,
    warehouse_id, show_id, tracking_type, quantity, unit, condition, location_type, created_by)
  values (candidate.inventory_number, candidate.payload->>'name',
    candidate.payload->>'description', candidate.payload->>'comment', matched_category,
    target_warehouse, target_show, target_type, target_quantity, btrim(target_unit), 'unverified', 'warehouse', auth.uid())
  returning id into created_asset;

  update stage_operations.import_items set asset_id = created_asset, resolved_by = auth.uid(), resolved_at = now()
  where id = item_id;
  return created_asset;
end;
$$;
revoke execute on function stage_operations.resolve_catalog_import(bigint,uuid,text,numeric,text,uuid) from public,anon,authenticated;
create or replace function stage_operations.resolve_import_item(
  item_id bigint,target_warehouse uuid,target_type text,target_quantity numeric,target_unit text)
returns uuid language sql security definer set search_path='' as $$
  select stage_operations.resolve_catalog_import(item_id,target_warehouse,target_type,target_quantity,target_unit,null)
$$;
create function public.stage_resolve_catalog_import(
  p_item bigint,p_warehouse uuid,p_type text,p_quantity numeric,p_unit text,p_show uuid)
returns uuid language sql security definer set search_path='' as $$
  select stage_operations.resolve_catalog_import(p_item,p_warehouse,p_type,p_quantity,p_unit,p_show)
$$;
revoke execute on function public.stage_resolve_catalog_import(bigint,uuid,text,numeric,text,uuid) from public,anon,authenticated;
grant execute on function public.stage_resolve_catalog_import(bigint,uuid,text,numeric,text,uuid) to authenticated;
commit;
