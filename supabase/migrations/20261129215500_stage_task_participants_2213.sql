begin;

alter table public.stage_tasks add column created_by uuid references public.profiles(id);
alter table public.stage_tasks disable trigger stage_task_timestamps, disable trigger stage_task_history;
update public.stage_tasks t set created_by=coalesce((
 select h.actor_id from public.stage_task_history h
 where h.task_id=t.id and h.changes->'before'='null'::jsonb order by h.id limit 1
),t.assigned_by,case when t.inspection_id is null then t.owner_id end);
alter table public.stage_tasks enable trigger stage_task_timestamps, enable trigger stage_task_history;

-- The backfill retains the original history and timestamps. Future inserts
-- capture the authenticated actor separately from the task participants.
create function stage_operations.task_set_author() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  new.created_by:=coalesce(new.created_by,auth.uid());
  return new;
end $$;
revoke execute on function stage_operations.task_set_author() from public,anon,authenticated;
create trigger stage_task_set_author before insert on public.stage_tasks for each row execute function stage_operations.task_set_author();

insert into public.permissions(code,name,module)
values('tasks.assign_on_behalf','Постановка завдань від іншого працівника','tasks') on conflict(code) do nothing;
insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r cross join public.permissions p
where r.code in ('executive_producer','creative_producer') and p.code='tasks.assign_on_behalf'
on conflict do nothing;

create policy stage_tasks_creator_read on public.stage_tasks for select to authenticated using
 (created_by=(select auth.uid()) and assigned_by is not null
  and (select stage_operations.task_has_permission('tasks.assign')) and public.has_show_access(show_id));

create function public.stage_task_party_options(p_show uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if auth.uid() is null or p_show is null or not stage_operations.task_has_permission('tasks.read')
  or not stage_operations.task_has_permission('tasks.assign')
  or not public.has_show_access(p_show)
  or not exists(select 1 from public.shows where id=p_show and status='active')
 then raise insufficient_privilege; end if;
 return coalesce((select jsonb_agg(to_jsonb(p)||jsonb_build_object('can_issue',stage_operations.task_issuer_can_review(p.id)) order by p.name,p.id) from (
  select id,name from stage_operations.team_task_people(p_show)
  union all select id,full_name from public.profiles where id=auth.uid() and is_active
 ) p),'[]'::jsonb);
end $$;

create function stage_operations.task_issuer_can_review(actor uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.profiles p where p.id=actor and p.is_active and
   coalesce((select up.is_allowed from public.user_permissions up join public.permissions d on d.id=up.permission_id
     where up.user_id=actor and d.code='tasks.assign' and (up.expires_at is null or up.expires_at>now())),
     coalesce((select up.is_allowed from public.user_permissions up join public.permissions d on d.id=up.permission_id
       where up.user_id=actor and d.code='team.manage' and (up.expires_at is null or up.expires_at>now())),
       exists(select 1 from public.role_permissions rp join public.permissions d on d.id=rp.permission_id
         where rp.role_id=p.role_id and d.code='team.manage')))
   and not exists (select 1 from public.user_permissions up join public.permissions d on d.id=up.permission_id
     where up.user_id=actor and not up.is_allowed and d.code in ('tasks.status','tasks.read')
       and (up.expires_at is null or up.expires_at>now())))
$$;
revoke execute on function stage_operations.task_issuer_can_review(uuid) from public,anon,authenticated;

create function public.stage_assign_task_with_issuer(p_show uuid,p_issuer uuid,p_assignee uuid,p_title text,
 p_description text,p_priority text,p_start timestamptz,p_due timestamptz)
returns bigint language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); options jsonb; new_task bigint;
begin
 if not stage_operations.task_has_permission('tasks.create') then raise insufficient_privilege; end if;
 options:=public.stage_task_party_options(p_show);
 if p_issuer is null or p_assignee is null or (p_issuer<>actor and not public.has_permission('tasks.assign_on_behalf'))
  or not stage_operations.task_issuer_can_review(p_issuer)
  or not exists(select 1 from jsonb_array_elements(options) x where x->>'id'=p_issuer::text)
  or not exists(select 1 from jsonb_array_elements(options) x where x->>'id'=p_assignee::text)
 then raise insufficient_privilege; end if;
 insert into public.stage_tasks(owner_id,assigned_by,created_by,show_id,title,description,priority,status,starts_at,due_at)
 values(p_assignee,p_issuer,actor,p_show,btrim(p_title),p_description,p_priority,'todo',p_start,p_due)
 returning id into new_task;
 insert into public.notifications(recipient_id,notification_type,title,message,entity_type)
 select distinct recipient,'task_assigned','Нове завдання','Відкрийте завдання у Stage Base.','task'
 from unnest(array[p_assignee,p_issuer]) recipient where recipient<>actor;
 return new_task;
end $$;

create function public.stage_reassign_task(p_task bigint,p_assignee uuid,p_expected timestamptz)
returns void language plpgsql security definer set search_path='' as $$
declare t public.stage_tasks%rowtype; options jsonb;
begin
 select * into t from public.stage_tasks where id=p_task for update;
 if auth.uid() is null or not found or t.assigned_by is null or t.inspection_id is not null
  or (t.assigned_by is distinct from auth.uid() and t.created_by is distinct from auth.uid())
  or not stage_operations.task_has_permission('tasks.read') or not stage_operations.task_has_permission('tasks.assign')
  or not public.has_show_access(t.show_id)
 then raise insufficient_privilege; end if;
 if t.archived_at is not null or t.status in ('review','done') or t.updated_at is distinct from p_expected then
  raise exception 'Завдання змінилося або очікує перевірки.' using errcode='40001';
 end if;
 options:=public.stage_task_party_options(t.show_id);
 if p_assignee is null or not exists(select 1 from jsonb_array_elements(options) x where x->>'id'=p_assignee::text)
 then raise insufficient_privilege; end if;
 if t.owner_id=p_assignee then return; end if;
 update public.stage_tasks set owner_id=p_assignee where id=t.id;
end $$;

create function public.stage_task_participants(p_tasks bigint[])
returns table(task_id bigint,assignee_name text,issuer_name text,creator_name text)
language sql stable security definer set search_path='' as $$
 select t.id,owner.full_name,issuer.full_name,creator.full_name
 from public.stage_tasks t
 join public.profiles owner on owner.id=t.owner_id
 left join public.profiles issuer on issuer.id=coalesce(t.assigned_by,case when t.inspection_id is null then coalesce(t.created_by,t.owner_id) end)
 left join public.profiles creator on creator.id=t.created_by
 where auth.uid() is not null and cardinality(p_tasks)<=100 and t.id=any(p_tasks)
   and stage_operations.task_has_permission('tasks.read') and (t.show_id is null or public.has_show_access(t.show_id))
   and (t.archived_at is null or stage_operations.task_has_permission('tasks.delete'))
   and (t.owner_id=auth.uid() or (t.assigned_by is not null and stage_operations.task_has_permission('tasks.assign')
     and (t.assigned_by=auth.uid() or t.created_by=auth.uid())))
$$;

create function stage_operations.task_notify_issuer() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if new.owner_id is distinct from old.owner_id and new.inspection_id is null then
   insert into public.notifications(recipient_id,notification_type,title,message,entity_type)
   select distinct recipient,'task_reassigned','Змінено виконавця завдання','Відкрийте завдання у Stage Base.','task'
   from unnest(array[old.owner_id,new.owner_id,coalesce(new.assigned_by,new.created_by)]) recipient
   where recipient is not null and recipient is distinct from auth.uid();
 end if;
 if new.status='done' and old.status<>'done' and new.inspection_id is null
    and coalesce(new.assigned_by,new.created_by) is not null then
   insert into public.notifications(recipient_id,notification_type,title,message,entity_type)
   values(coalesce(new.assigned_by,new.created_by),'task_done','Завдання виконано','Результат збережено в історії завдання.','task');
 end if;
 return new;
end $$;
revoke execute on function stage_operations.task_notify_issuer(),public.stage_task_party_options(uuid),
 public.stage_assign_task_with_issuer(uuid,uuid,uuid,text,text,text,timestamptz,timestamptz),
 public.stage_reassign_task(bigint,uuid,timestamptz),public.stage_task_participants(bigint[]) from public,anon,authenticated;
grant execute on function public.stage_task_party_options(uuid),
 public.stage_assign_task_with_issuer(uuid,uuid,uuid,text,text,text,timestamptz,timestamptz),
 public.stage_reassign_task(bigint,uuid,timestamptz),public.stage_task_participants(bigint[]) to authenticated;
create trigger stage_task_notify_issuer after update of owner_id,status on public.stage_tasks for each row execute function stage_operations.task_notify_issuer();
create or replace function public.stage_v2_transfer_tasks(p_member uuid,p_recipient uuid) returns integer
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); moved integer;
begin
  if p_member=p_recipient or not stage_operations.invitation_access(actor,'team.permissions')
    or not public.has_permission('team.manage') or not stage_operations.task_has_permission('tasks.assign') or not stage_operations.team_employee_visible(p_member)
    or not stage_operations.team_employee_visible(p_recipient) then raise insufficient_privilege; end if;
  perform pg_advisory_xact_lock(25110281);
  if not exists(select 1 from public.profiles where id=p_recipient and is_active and team_removed_at is null)
    or exists(select 1 from public.user_permissions u join public.permissions p on p.id=u.permission_id
      where u.user_id=p_recipient and p.code='tasks.read' and not u.is_allowed and (u.expires_at is null or u.expires_at>now()))
    then raise insufficient_privilege; end if;
  -- Warehouse inspection ownership follows the separate warehouse procedure.
  update public.stage_tasks t set owner_id=p_recipient
  where t.owner_id=p_member and t.status<>'done' and t.inspection_id is null
    and t.assigned_by is distinct from p_recipient
    and (t.show_id is null or (public.has_show_access(t.show_id) and exists(
      select 1 from public.user_show_access s where s.user_id=p_recipient and s.show_id=t.show_id)));
  get diagnostics moved = row_count;
  insert into public.audit_log(actor_id,action_type,entity_type,entity_id,description,new_values)
  values(actor,'team_tasks_transferred','profile',p_member,'Передано активні завдання',
    jsonb_build_object('recipient',p_recipient,'count',moved));
  return moved;
end $$;


notify pgrst,'reload schema';
commit;
