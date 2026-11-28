begin;

create table stage_operations.import_catalog_revisions (
  id bigint generated always as identity primary key,
  item_id bigint not null references stage_operations.import_items(id),
  actor_id uuid not null references public.profiles(id),
  fields jsonb not null check(jsonb_typeof(fields)='object'),
  created_at timestamptz not null default now()
);
create index import_catalog_revisions_item_latest on stage_operations.import_catalog_revisions(item_id,id desc);
alter table stage_operations.import_catalog_revisions enable row level security;
revoke all on stage_operations.import_catalog_revisions from public,anon,authenticated;

-- Translate only exact generic words in display names. Source payloads, technical
-- identifiers, uppercase marks and hyphenated model codes are left intact.
create function stage_operations.catalog_uk_name(p_name text)
returns text language sql immutable strict security invoker set search_path='' as $$
  select coalesce(string_agg(case
    when lex.uk is null then t.part[1]
    when t.part[1]=initcap(t.part[1]) then initcap(lex.uk)
    else lex.uk end,'' order by t.pos),'')
  from regexp_matches(p_name,'([[:alpha:]][[:alpha:][:digit:]_-]*|[^[:alpha:]]+)','g')
    with ordinality t(part,pos)
  left join (values
    ('аэрограф','аерограф'),('эльф','ельф'),('эльфа','ельфа'),
    ('эльфийская','ельфійська'),('эльфийские','ельфійські'),
    ('багатофункціональный','багатофункціональний'),('штаны','штани'),
    ('кеды','кеди'),('красные','червоні'),('лосины','лосини'),
    ('петличный','петличний'),('подарочные','подарункові'),
    ('ремонтные','ремонтні'),('телефонный','телефонний'),
    ('трибуны','трибуни'),('туалеты','туалети'),('удлиненный','подовжений'),
    ('фотозоны','фотозони'),('электроэнергии','електроенергії'),
    ('волшебницы','чарівниці'),('зрительный','глядацький')
  ) lex(ru,uk) on lower(t.part[1])=lex.ru
    and (t.part[1]=lower(t.part[1]) or t.part[1]=initcap(t.part[1]))
$$;
revoke execute on function stage_operations.catalog_uk_name(text) from public,anon,authenticated;

create function stage_operations.catalog_import_current(p_item bigint)
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object(
    'import_id',i.id,'inventory_number',i.inventory_number,
    'name',stage_operations.catalog_uk_name(i.payload->>'name'),'description',i.payload->>'description','notes',i.payload->>'comment',
    'quantity',i.payload->>'quantity','unit',i.payload->>'unit','tracking_type',i.payload->>'tracking_type',
    'color',i.payload->>'color','material',i.payload->>'material','completeness',i.payload->>'completeness',
    'width_cm',i.payload->>'width_cm','height_cm',i.payload->>'height_cm','depth_cm',i.payload->>'depth_cm',
    'weight_kg',i.payload->>'weight_kg','tags',case when jsonb_typeof(i.payload->'tags')='array' then i.payload->'tags' else '[]'::jsonb end,
    'show_hint',i.payload->>'show_hint','warehouse_hint',i.payload->>'warehouse_hint',
    'category_hint',i.payload->>'category','show_id',scope.show_id,'warehouse_id',scope.warehouse_id,
    'category_id',c.id,'created_at',b.created_at,'updated_at',coalesce(rev.created_at,b.created_at)
  ) || coalesce(rev.fields,'{}'::jsonb)
  from stage_operations.import_items i
  join stage_operations.import_batches b on b.source_sha256=i.source_sha256
  cross join lateral stage_operations.import_scope(i.payload) scope
  left join lateral (
    select (array_agg(id))[1] id from public.categories
    where is_active and lower(btrim(name))=lower(btrim(i.payload->>'category')) having count(*)=1
  ) c on true
  left join lateral (
    select r.created_at,r.fields from stage_operations.import_catalog_revisions r
    where r.item_id=i.id order by r.id desc limit 1
  ) rev on true
  where i.id=p_item
    and public.has_show_access(scope.show_id)
    and public.has_warehouse_access(scope.warehouse_id)
    and public.has_show_access(case when rev.fields ? 'show_id' then (rev.fields->>'show_id')::uuid else scope.show_id end)
    and public.has_warehouse_access(case when rev.fields ? 'warehouse_id' then (rev.fields->>'warehouse_id')::uuid else scope.warehouse_id end)
$$;
revoke execute on function stage_operations.catalog_import_current(bigint) from public,anon,authenticated;

create or replace function public.stage_import_catalog_page(p_after bigint default 0)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if not public.has_permission('assets.view') then raise insufficient_privilege; end if;
  return coalesce((
    select jsonb_agg(result.row order by result.id) from (
      select i.id,d.row from stage_operations.import_items i
      cross join lateral (select stage_operations.catalog_import_current(i.id) as row) d
      where i.asset_id is null and i.id>greatest(coalesce(p_after,0),0)
        and d.row is not null
        and not exists(select from public.assets a where lower(btrim(a.inventory_number))=i.inventory_key)
      order by i.id limit 250
    ) result
  ),'[]'::jsonb);
end;
$$;

create function public.stage_edit_import_catalog_item(p_item bigint,p_fields jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  entry stage_operations.import_items%rowtype;
  before_fields jsonb;
  latest jsonb;
  patch jsonb;
begin
  if not(public.has_permission('assets.view') and public.has_permission('assets.edit')) then raise insufficient_privilege; end if;
  if jsonb_typeof(p_fields) is distinct from 'object' or octet_length(p_fields::text)>24000
    or exists(select from jsonb_each(p_fields) f where f.key not in (
      'name','category_id','show_id','warehouse_id','tracking_type','quantity','unit','color','material',
      'width_cm','height_cm','depth_cm','weight_kg','description','notes','tags')
      or (f.key<>'tags' and jsonb_typeof(f.value) not in ('string','null','number'))
      or length(f.value #>> '{}')>4000) then raise invalid_parameter_value; end if;
  select * into entry from stage_operations.import_items where id=p_item for update;
  if not found or entry.asset_id is not null then raise insufficient_privilege; end if;
  before_fields:=stage_operations.catalog_import_current(p_item);
  if before_fields is null then raise insufficient_privilege; end if;
  if p_fields ? 'name' and coalesce(length(btrim(p_fields->>'name')),0) not between 1 and 1000 then
    raise invalid_parameter_value;
  end if;
  if exists(select from jsonb_each_text(p_fields) f
      where f.key in ('quantity','width_cm','height_cm','depth_cm','weight_kg')
        and f.value is not null and f.value !~ '^[0-9]{1,8}(\.[0-9]{1,3})?$')
    or (p_fields->>'tracking_type') not in ('individual','set','consumable')
    or (p_fields ? 'tags' and (jsonb_typeof(p_fields->'tags') is distinct from 'array'
       or jsonb_array_length(p_fields->'tags')>40
       or exists(select from jsonb_array_elements(p_fields->'tags') t where jsonb_typeof(t)<>'string' or length(t #>> '{}')>100))) then
    raise invalid_parameter_value;
  end if;
  if (p_fields->>'category_id' is not null and not exists(select from public.categories where id=(p_fields->>'category_id')::uuid and is_active))
    or (p_fields ? 'show_id' and (not public.has_show_access((p_fields->>'show_id')::uuid)
      or (p_fields->>'show_id' is not null and not exists(select from public.shows where id=(p_fields->>'show_id')::uuid))))
    or (p_fields ? 'warehouse_id' and (not public.has_warehouse_access((p_fields->>'warehouse_id')::uuid)
      or (p_fields->>'warehouse_id' is not null and not exists(select from public.warehouses where id=(p_fields->>'warehouse_id')::uuid and is_active)))) then
    raise insufficient_privilege;
  end if;
  select coalesce(jsonb_object_agg(f.key,f.value),'{}'::jsonb) into patch
  from jsonb_each(p_fields) f where f.value is distinct from before_fields->f.key;
  if patch='{}'::jsonb then return before_fields; end if;
  select fields into latest from stage_operations.import_catalog_revisions where item_id=p_item order by id desc limit 1;
  insert into stage_operations.import_catalog_revisions(item_id,actor_id,fields)
  values(p_item,auth.uid(),coalesce(latest,'{}'::jsonb)||patch);
  return stage_operations.catalog_import_current(p_item);
end;
$$;

create function public.stage_import_catalog_history(p_item bigint)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if not public.has_permission('assets.view') or stage_operations.catalog_import_current(p_item) is null
    or not exists(select from stage_operations.import_items where id=p_item and asset_id is null) then raise insufficient_privilege; end if;
  return coalesce((select jsonb_agg(to_jsonb(h) order by h.id desc) from (
    select r.id,p.full_name author,r.created_at,
      array(select f.key from jsonb_each(r.fields) f where f.value is distinct from r.previous->f.key order by f.key) changed
    from (
      select i.*,lag(i.fields,1,'{}'::jsonb) over(order by i.id) previous
      from stage_operations.import_catalog_revisions i where i.item_id=p_item
    ) r join public.profiles p on p.id=r.actor_id order by r.id desc limit 100
  ) h),'[]'::jsonb);
end;
$$;
revoke execute on function public.stage_edit_import_catalog_item(bigint,jsonb), public.stage_import_catalog_history(bigint) from public,anon,authenticated;
grant execute on function public.stage_edit_import_catalog_item(bigint,jsonb), public.stage_import_catalog_history(bigint) to authenticated;

create or replace function stage_operations.resolve_catalog_import(
  item_id bigint,target_warehouse uuid,target_type text,target_quantity numeric,target_unit text,target_show uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  candidate stage_operations.import_items%rowtype;
  created_asset uuid;
  catalog_draft jsonb;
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

  catalog_draft:=stage_operations.catalog_import_current(item_id);
  if catalog_draft is null then raise insufficient_privilege; end if;
  insert into public.assets(inventory_number, name, description, notes, category_id,
    warehouse_id, show_id, tracking_type, quantity, unit, condition, location_type, created_by,
    color, material, width_cm, height_cm, depth_cm, weight_kg, tags)
  values (candidate.inventory_number, catalog_draft->>'name',
    catalog_draft->>'description', catalog_draft->>'notes', (catalog_draft->>'category_id')::uuid,
    target_warehouse, target_show, target_type, target_quantity, btrim(target_unit), 'unverified', 'warehouse', auth.uid(),
    catalog_draft->>'color',catalog_draft->>'material',
    case when catalog_draft->>'width_cm' ~ '^[0-9]{1,8}(\.[0-9]{1,3})?$' then (catalog_draft->>'width_cm')::numeric end,
    case when catalog_draft->>'height_cm' ~ '^[0-9]{1,8}(\.[0-9]{1,3})?$' then (catalog_draft->>'height_cm')::numeric end,
    case when catalog_draft->>'depth_cm' ~ '^[0-9]{1,8}(\.[0-9]{1,3})?$' then (catalog_draft->>'depth_cm')::numeric end,
    case when catalog_draft->>'weight_kg' ~ '^[0-9]{1,8}(\.[0-9]{1,3})?$' then (catalog_draft->>'weight_kg')::numeric end,
    array(select jsonb_array_elements_text(catalog_draft->'tags')))
  returning id into created_asset;

  insert into public.audit_log(actor_id,actor_name,action_type,entity_type,entity_id,asset_id,show_id,warehouse_id,description,created_at)
    select r.actor_id,p.full_name,'import_draft_edited','asset',created_asset,created_asset,target_show,target_warehouse,
      'Уточнення імпортованої позиції',r.created_at
    from stage_operations.import_catalog_revisions r join public.profiles p on p.id=r.actor_id
    where r.item_id=candidate.id;
  update stage_operations.import_items set asset_id = created_asset, resolved_by = auth.uid(), resolved_at = now()
  where id = item_id;
  return created_asset;
end;
$$;

commit;
