begin;

create table stage_operations.asset_archive_requests (
 id uuid primary key default gen_random_uuid(),
 asset_id uuid references public.assets(id),
 import_id bigint references stage_operations.import_items(id),
 requested_by uuid not null references public.profiles(id),
 approver_id uuid not null references public.profiles(id),
 asset_name text not null,
 reason text not null check(length(reason) between 1 and 2000),
 status text not null default 'pending' check(status in ('pending','approved','declined')),
 requested_at timestamptz not null default now(),
 decided_at timestamptz,
 link_hash bytea,
 link_expires_at timestamptz,
 mail_attempts integer not null default 0,
 mail_after timestamptz not null default now(),
 mail_lease uuid,
 mail_sent_at timestamptz,
 check(num_nonnulls(asset_id,import_id)=1 and requested_by<>approver_id)
);
alter table stage_operations.asset_archive_requests enable row level security;
revoke all on stage_operations.asset_archive_requests from public,anon,authenticated;
create unique index stage_asset_archive_pending_native on stage_operations.asset_archive_requests(asset_id) where status='pending' and asset_id is not null;
create unique index stage_asset_archive_pending_import on stage_operations.asset_archive_requests(import_id) where status='pending' and import_id is not null;
create unique index stage_asset_archive_import_approved on stage_operations.asset_archive_requests(import_id) where status='approved' and import_id is not null;
create index stage_asset_archive_mail_pending on stage_operations.asset_archive_requests(mail_after,id) where status='pending' and mail_sent_at is null;
grant select(entity_id) on public.notifications to authenticated;

create function stage_operations.asset_archive_visible(a uuid,i bigint)
returns text language sql stable security definer set search_path='' as $$
 select case when num_nonnulls(a,i)<>1 or not public.has_permission('assets.view')
   or not public.has_permission('assets.edit') then null
   when a is not null then (select x.name from public.assets x where x.id=a and not x.is_archived
     and public.has_show_access(x.show_id) and (x.physical_show_id is null or public.has_show_access(x.physical_show_id))
     and public.has_warehouse_access(x.warehouse_id)
     and (not x.is_marketing_asset or public.has_permission('assets.marketing')))
   else (select stage_operations.catalog_import_current(x.id)->>'name' from stage_operations.import_items x
     where x.id=i and x.asset_id is null) end
$$;

create function stage_operations.asset_archive_authorized(p_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select stage_operations.team_lead_admin(p_id) and stage_operations.invitation_access(p_id,'assets.edit')
$$;

create function public.stage_asset_archive_people(p_asset uuid,p_import bigint) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if auth.uid() is null or stage_operations.asset_archive_visible(p_asset,p_import) is null then
   raise insufficient_privilege; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'name',p.full_name) order by p.full_name,p.id)
   from public.profiles p join auth.users u on u.id=p.id
   where p.id<>auth.uid() and u.email is not null and stage_operations.asset_archive_authorized(p.id)),'[]'::jsonb);
end $$;

create function public.stage_request_asset_archive(p_asset uuid,p_import bigint,p_approver uuid,p_reason text) returns uuid
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); item_name text; request_id uuid;
begin
 if actor is null or p_approver is null or p_approver=actor
  or not stage_operations.asset_archive_authorized(p_approver)
  or not exists(select 1 from auth.users u where u.id=p_approver and u.email is not null) then
   raise insufficient_privilege; end if;
 if coalesce(length(btrim(p_reason)),0) not between 1 and 2000 then raise invalid_parameter_value; end if;
 if p_asset is not null then perform 1 from public.assets where id=p_asset for update;
 else perform 1 from stage_operations.import_items where id=p_import for update; end if;
 item_name:=stage_operations.asset_archive_visible(p_asset,p_import);
 if item_name is null then raise insufficient_privilege; end if;
 insert into stage_operations.asset_archive_requests(asset_id,import_id,requested_by,approver_id,asset_name,reason)
 values(p_asset,p_import,actor,p_approver,item_name,btrim(p_reason)) returning id into request_id;
 insert into public.notifications(recipient_id,notification_type,title,message,entity_type,entity_id)
 values(p_approver,'asset_archive_requested','Запит на видалення майна','Відкрийте запит і перевірте причину.',
   'asset_archive_request',request_id);
 return request_id;
end $$;

create function public.stage_get_asset_archive(p_request uuid,p_token text default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare r stage_operations.asset_archive_requests%rowtype;
begin
 select * into r from stage_operations.asset_archive_requests where id=p_request;
 if not found or r.approver_id is distinct from auth.uid() or not stage_operations.asset_archive_authorized(auth.uid())
 or (p_token is not null and (r.status<>'pending' or r.link_expires_at is null or r.link_expires_at<=now() or
   r.link_hash is distinct from sha256(convert_to(p_token,'UTF8'))))
 or (r.status='pending' and stage_operations.asset_archive_visible(r.asset_id,r.import_id) is null)
 then raise insufficient_privilege; end if;
 return jsonb_build_object('name',r.asset_name,'reason',r.reason,'status',r.status,'requested_at',r.requested_at,'asset_id',r.asset_id,'import_id',r.import_id);
end $$;

create function public.stage_decide_asset_archive(p_request uuid,p_approve boolean,p_token text default null) returns void
language plpgsql security definer set search_path='' as $$
declare r stage_operations.asset_archive_requests%rowtype; a public.assets%rowtype;
begin
 select * into r from stage_operations.asset_archive_requests where id=p_request for update;
 if not found or r.approver_id is distinct from auth.uid() or auth.uid() is null then raise insufficient_privilege; end if;
 if r.status<>'pending' or p_approve is null then raise invalid_parameter_value; end if;
 if r.asset_id is not null then
   select * into a from public.assets where id=r.asset_id for update;
 else
   perform 1 from stage_operations.import_items where id=r.import_id for update;
 end if;
 perform public.stage_get_asset_archive(p_request,p_token);
 if p_approve and r.asset_id is not null then
   if a.location_type is distinct from 'warehouse' or a.warehouse_id is null or a.physical_show_id is not null
    or exists(select 1 from stage_operations.stock_custody c where c.asset_id=a.id and c.outstanding>0)
    or exists(select 1 from public.reservation_items l join public.reservations x on x.id=l.reservation_id
      where l.asset_id=a.id and x.status in ('pending','approved','issued'))
    or exists(select 1 from public.movement_items l join public.movements x on x.id=l.movement_id
      where l.asset_id=a.id and x.status not in ('completed','cancelled'))
    or exists(select 1 from public.asset_writeoffs x where x.asset_id=a.id and x.status in ('initiated','authorized'))
    or exists(select 1 from public.repairs x where x.asset_id=a.id and x.status not in ('completed','irreparable','cancelled'))
    or exists(select 1 from public.inspections x where x.asset_id=a.id and x.status in ('pending','in_progress'))
    or exists(select 1 from public.inventory_items l join public.inventory_sessions x on x.id=l.session_id
      where l.asset_id=a.id and x.status not in ('completed','cancelled'))
   then raise exception 'Майно має незавершену операцію або перебуває поза складом.' using errcode='23514'; end if;
   update public.assets set is_archived=true where id=a.id;
 end if;
 update stage_operations.asset_archive_requests set status=case when p_approve then 'approved' else 'declined' end,
   decided_at=statement_timestamp(),link_hash=null,link_expires_at=null where id=r.id;
 insert into public.audit_log(actor_id,action_type,entity_type,entity_id,asset_id,description,new_values)
 values(auth.uid(),'asset_archive_decided','asset_archive_request',r.id,r.asset_id,'Рішення щодо архівування каталогу',
   jsonb_build_object('approved',p_approve,'import_id',r.import_id));
 insert into public.notifications(recipient_id,notification_type,title,message,entity_type,entity_id)
 values(r.requested_by,'asset_archive_decided',case when p_approve then 'Запит погоджено' else 'Запит відхилено' end,
   r.asset_name,'asset_archive_result',r.id);
end $$;

-- The plain token is returned only to the service worker that sends the message.
create function public.stage_claim_asset_archive_mail() returns jsonb
language plpgsql security definer set search_path='' as $$
declare entry record; token text; claimed jsonb:='[]'::jsonb;
begin
 for entry in
   select r.id,r.asset_name,u.email,p.full_name
   from stage_operations.asset_archive_requests r join auth.users u on u.id=r.approver_id
   join public.profiles p on p.id=r.approver_id
   where r.status='pending' and r.mail_sent_at is null and r.mail_after<=now() and r.mail_attempts<5
     and stage_operations.asset_archive_authorized(r.approver_id)
   order by r.mail_after,r.id limit 10 for update of r skip locked
 loop
   token:=gen_random_uuid()::text||gen_random_uuid()::text;
   update stage_operations.asset_archive_requests set link_hash=sha256(convert_to(token,'UTF8')),
      link_expires_at=now()+interval '48 hours',mail_attempts=mail_attempts+1,
      mail_after=now()+interval '10 minutes',mail_lease=gen_random_uuid()
   where id=entry.id;
   claimed:=claimed||jsonb_build_object('id',entry.id,'name',entry.asset_name,'email',entry.email,
     'recipient',entry.full_name,'token',token,
     'lease',(select mail_lease from stage_operations.asset_archive_requests where id=entry.id));
 end loop;
 return claimed;
end $$;

create function public.stage_finish_asset_archive_mail(p_request uuid,p_lease uuid,p_sent boolean)
returns boolean language sql security definer set search_path='' as $$
 with done as (update stage_operations.asset_archive_requests
   set mail_sent_at=case when p_sent then now() end,mail_lease=null
   where id=p_request and status='pending' and mail_lease=p_lease and p_sent is not null returning id)
 select exists(select 1 from done)
$$;

revoke execute on function stage_operations.asset_archive_visible(uuid,bigint),stage_operations.asset_archive_authorized(uuid),
 public.stage_asset_archive_people(uuid,bigint),public.stage_request_asset_archive(uuid,bigint,uuid,text),
 public.stage_get_asset_archive(uuid,text),public.stage_decide_asset_archive(uuid,boolean,text),
 public.stage_claim_asset_archive_mail(),public.stage_finish_asset_archive_mail(uuid,uuid,boolean)
 from public,anon,authenticated;
grant execute on function public.stage_asset_archive_people(uuid,bigint),public.stage_request_asset_archive(uuid,bigint,uuid,text),
 public.stage_get_asset_archive(uuid,text),public.stage_decide_asset_archive(uuid,boolean,text) to authenticated;
grant execute on function public.stage_claim_asset_archive_mail(),public.stage_finish_asset_archive_mail(uuid,uuid,boolean) to service_role;

create or replace function stage_operations.catalog_import_current(p_item bigint)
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
    and not exists(select 1 from stage_operations.asset_archive_requests a where a.import_id=i.id and a.status='approved')
    and public.has_show_access(scope.show_id)
    and public.has_warehouse_access(scope.warehouse_id)
    and public.has_show_access(case when rev.fields ? 'show_id' then (rev.fields->>'show_id')::uuid else scope.show_id end)
    and public.has_warehouse_access(case when rev.fields ? 'warehouse_id' then (rev.fields->>'warehouse_id')::uuid else scope.warehouse_id end)
$$;

notify pgrst, 'reload schema';
commit;
