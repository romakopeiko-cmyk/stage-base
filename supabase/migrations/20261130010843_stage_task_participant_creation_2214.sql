begin;

-- A task may have explicit participants without being linked to a show.
alter table public.stage_tasks add constraint stage_task_show_requires_issuer
  check (show_id is null or assigned_by is not null);
alter table public.stage_tasks drop constraint stage_task_assignment_scope;

create function stage_operations.task_creation_allowed()
returns boolean language sql stable security definer set search_path='' as $$
 select stage_operations.task_has_permission('tasks.create') and exists (
   select 1 from public.profiles where id=auth.uid() and is_active and team_removed_at is null)
$$;

create function stage_operations.task_people(p_show uuid)
returns table(id uuid,name text) language sql stable security definer set search_path='' as $$
 select p.id,p.full_name
 from public.profiles p join public.roles r on r.id=p.role_id
 where p.is_active and p.team_removed_at is null and (
   p_show is null or r.code in ('executive_producer','creative_producer','director','finance_director','warehouse_manager')
   or exists(select 1 from public.user_show_access s where s.user_id=p.id and s.show_id=p_show))
$$;

create function stage_operations.task_creation_show_allowed(p_show uuid)
returns boolean language sql stable security invoker set search_path='' as $$
 select p_show is null or (public.has_show_access(p_show)
   and exists(select 1 from public.shows where id=p_show and status='active'))
$$;

revoke execute on function stage_operations.task_people(uuid),stage_operations.task_creation_allowed(),
 stage_operations.task_creation_show_allowed(uuid) from public,anon,authenticated;

create or replace function public.stage_task_party_options(p_show uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if not exists(select 1 from public.profiles where id=auth.uid() and is_active and team_removed_at is null)
    or not (stage_operations.task_creation_allowed() or
        (stage_operations.task_has_permission('tasks.read') and stage_operations.task_has_permission('tasks.assign')))
    or not stage_operations.task_creation_show_allowed(p_show) then raise insufficient_privilege; end if;
 return (select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'can_issue',true)
   order by p.name,p.id),'[]'::jsonb) from stage_operations.task_people(p_show) p);
end $$;

create or replace function public.stage_assign_task_with_issuer(p_show uuid,p_issuer uuid,p_assignee uuid,p_title text,
 p_description text,p_priority text,p_start timestamptz,p_due timestamptz)
returns bigint language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); new_task bigint;
begin
 if not stage_operations.task_creation_allowed() or not stage_operations.task_creation_show_allowed(p_show)
 then raise insufficient_privilege; end if;
 perform id from public.profiles where id in (actor,p_issuer,p_assignee) order by id for share;
 if p_show is not null then
   perform id from public.shows where id=p_show and status='active' for share;
   if not found then raise insufficient_privilege; end if;
 end if;
 if not stage_operations.task_creation_allowed()
   or not exists(select 1 from stage_operations.task_people(p_show) where id=p_issuer)
   or not exists(select 1 from stage_operations.task_people(p_show) where id=p_assignee)
 then raise insufficient_privilege; end if;
 insert into public.stage_tasks(owner_id,assigned_by,created_by,show_id,title,description,priority,status,starts_at,due_at)
 values(p_assignee,p_issuer,actor,p_show,btrim(p_title),p_description,p_priority,
   case when actor=p_issuer and actor=p_assignee then 'planned' else 'todo' end,p_start,p_due)
 returning id into new_task;
 insert into public.notifications(recipient_id,notification_type,title,message,entity_type)
 select distinct recipient,'task_assigned','Нове завдання',
   case when recipient=p_assignee then 'Вам призначено завдання.' else 'Завдання поставлено від вашого імені.' end,'task'
 from unnest(array[p_assignee,p_issuer]) recipient where recipient<>actor;
 return new_task;
end $$;

-- Direct writes cannot overwrite the authenticated author. Server jobs
-- without a signed-in actor may still supply the author as before.
create or replace function stage_operations.task_set_author() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if tg_op='UPDATE' then
   if new.created_by is distinct from old.created_by then raise insufficient_privilege; end if;
 elsif auth.uid() is not null then
   new.created_by:=auth.uid();
 end if;
 return new;
end $$;
create trigger stage_task_keep_author before update of created_by on public.stage_tasks
 for each row execute function stage_operations.task_set_author();

alter policy stage_tasks_creator_read on public.stage_tasks using
 (created_by=(select auth.uid()) and assigned_by is not null and (show_id is null or public.has_show_access(show_id)));
alter policy stage_tasks_assigner_read on public.stage_tasks using
 (assigned_by=(select auth.uid()) and (show_id is null or public.has_show_access(show_id)));

-- The visible task row is the source of truth for names and private evidence.
create or replace function public.stage_task_participants(p_tasks bigint[])
returns table(task_id bigint,assignee_name text,issuer_name text,creator_name text)
language sql stable security definer set search_path='' as $$
 select t.id,owner.full_name,issuer.full_name,creator.full_name
 from public.stage_tasks t
 join public.profiles owner on owner.id=t.owner_id
 left join public.profiles issuer on issuer.id=coalesce(t.assigned_by,case when t.inspection_id is null then coalesce(t.created_by,t.owner_id) end)
 left join public.profiles creator on creator.id=t.created_by
 where cardinality(p_tasks)<=100 and t.id=any(p_tasks)
   and stage_operations.task_has_permission('tasks.read') and (t.show_id is null or public.has_show_access(t.show_id))
   and (t.archived_at is null or stage_operations.task_has_permission('tasks.delete'))
   and auth.uid() in (t.owner_id,t.assigned_by,case when t.assigned_by is not null then t.created_by end)
$$;

alter policy stage_task_comments_read on public.stage_task_comments using
 (exists(select 1 from public.stage_tasks t where t.id=task_id));
alter policy stage_task_steps_read on public.stage_task_steps using
 (exists(select 1 from public.stage_tasks t where t.id=task_id));
alter policy stage_personal_task_files_read on storage.objects using
 (bucket_id='stage-task-files' and exists(select 1 from public.stage_tasks t where t.id::text=split_part(objects.name,'/',1)));
alter policy stage_task_assets_read on public.stage_task_assets using
 (exists(select 1 from public.stage_tasks t where t.id=stage_task_assets.task_id)
  and exists(select 1 from public.assets a where a.id=stage_task_assets.asset_id));
alter policy stage_task_comments_reviewer_write on public.stage_task_comments with check
 (author_id=(select auth.uid()) and exists(select 1 from public.stage_tasks t where t.id=stage_task_comments.task_id
   and t.assigned_by=(select auth.uid())));

-- Authors can attach initial material during setup. Subsequent working
-- materials still belong to the assignee and require task edit permission.
alter policy stage_task_steps_add on public.stage_task_steps with check
 (exists(select 1 from public.stage_tasks t where t.id=task_id
   and (t.owner_id=(select auth.uid()) or (t.created_by=(select auth.uid()) and t.status='todo'))));
alter policy stage_task_steps_assignee_add on public.stage_task_steps with check
 (exists(select 1 from public.stage_tasks t where t.id=task_id
   and ((t.owner_id=(select auth.uid()) and (t.assigned_by is null or t.assigned_by=t.owner_id or t.status='doing'))
     or (t.created_by=(select auth.uid()) and t.status='todo'))));
alter policy stage_task_steps_assignee_update on public.stage_task_steps
 using (exists(select 1 from public.stage_tasks t where t.id=task_id and t.owner_id=(select auth.uid())
         and (t.assigned_by is null or t.assigned_by=t.owner_id or t.status='doing')))
 with check (exists(select 1 from public.stage_tasks t where t.id=task_id and t.owner_id=(select auth.uid())
         and (t.assigned_by is null or t.assigned_by=t.owner_id or t.status='doing')));
alter policy stage_personal_task_files_upload on storage.objects with check
 (bucket_id='stage-task-files' and name ~ '^[0-9]+/[0-9a-f-]{36}/[0-9a-f-]{36}-[^/]+$'
  and split_part(name,'/',2)=(select auth.uid())::text and exists (
    select 1 from public.stage_tasks t where t.id::text=split_part(objects.name,'/',1)
      and ((t.owner_id=(select auth.uid()) and (t.assigned_by is null or t.assigned_by=t.owner_id or t.status='doing'))
        or (t.created_by=(select auth.uid()) and t.status='todo'))));
alter policy stage_task_assets_insert on public.stage_task_assets with check
 (linked_by=(select auth.uid()) and exists(select 1 from public.stage_tasks t where t.id=stage_task_assets.task_id
   and t.inspection_id is null and t.status<>'done'
   and ((t.owner_id=(select auth.uid()) and (t.assigned_by is null or t.assigned_by=t.owner_id or t.status='doing'))
      or (t.created_by=(select auth.uid()) and t.status='todo')))
 and exists(select 1 from public.assets a where a.id=stage_task_assets.asset_id and not a.is_archived));


create or replace function stage_operations.guard_team_task_fields()
returns trigger language plpgsql security invoker set search_path=''
as $$
begin
  if old.assigned_by is not null and old.assigned_by<>old.owner_id and current_user='authenticated'
    and row(new.title,new.description,new.priority,new.starts_at,new.due_at)
        is distinct from row(old.title,old.description,old.priority,old.starts_at,old.due_at) then
    raise exception 'Виконавець може змінювати статус командного завдання' using errcode='42501';
  end if;
  return new;
end;
$$;

create or replace function stage_operations.guard_team_task_review()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if old.assigned_by is null or old.assigned_by=old.owner_id or old.status = new.status then
    return new;
  end if;

  if old.status = 'review' or new.status = 'done' then
    if old.status <> 'review'
      or new.status not in ('done', 'doing')
      or auth.uid() is distinct from old.assigned_by
      or not stage_operations.task_has_permission('tasks.status')
      or not stage_operations.task_has_permission('tasks.read')
      or (old.show_id is not null and not public.has_show_access(old.show_id)) then
      raise exception 'Рішення за результатом перевірки доступне постановнику завдання' using errcode = '42501';
    end if;
  elsif new.status = 'review' then
    if old.status <> 'doing' or auth.uid() is distinct from old.owner_id then
      raise exception 'Передати на перевірку може виконавець завдання в роботі' using errcode = '42501';
    end if;
    insert into public.notifications (recipient_id, notification_type, title, message, entity_type)
    values (old.assigned_by, 'task_review_requested', 'Завдання на перевірці',
      'Виконавець передав вам завдання на перевірку.', 'task');
  end if;
  return new;
end;
$$;

create or replace function public.stage_decide_team_task(p_task bigint, p_accept boolean, p_reason text default null)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  task public.stage_tasks%rowtype;
begin
  select * into task from public.stage_tasks where id = p_task for update;
  if not found or task.archived_at is not null or task.assigned_by is null or task.assigned_by=task.owner_id or auth.uid() is distinct from task.assigned_by
    or not stage_operations.task_has_permission('tasks.read')
    or not stage_operations.task_has_permission('tasks.status')
    or (task.show_id is not null and not public.has_show_access(task.show_id)) then
    raise exception 'Завдання недоступне для погодження' using errcode = '42501';
  end if;

  if task.status <> 'review' or p_accept is null then
    raise exception 'Завдання має очікувати перевірку' using errcode = '22023';
  end if;
  if not p_accept and coalesce(length(btrim(p_reason)), 0) not between 1 and 4000 then
    raise exception 'Укажіть причину повернення на доопрацювання' using errcode = '22023';
  end if;

  update public.stage_tasks set status = case when p_accept then 'done' else 'doing' end where id = task.id;
  if not p_accept then
    insert into public.stage_task_comments (task_id, author_id, body)
    values (task.id, auth.uid(), btrim(p_reason));
  end if;

  insert into public.notifications (recipient_id, notification_type, title, message, entity_type)
  values (task.owner_id, case when p_accept then 'task_review_accepted' else 'task_review_returned' end,
    case when p_accept then 'Результат прийнято' else 'На доопрацювання' end,
    'Відкрийте завдання, щоб переглянути рішення постановника.', 'task');
end;
$$;

create or replace function public.stage_reassign_task(p_task bigint,p_assignee uuid,p_expected timestamptz)
returns void language plpgsql security definer set search_path='' as $$
declare t public.stage_tasks%rowtype;
begin
 select * into t from public.stage_tasks where id=p_task for update;
 if auth.uid() is null or not found or t.assigned_by is null or t.inspection_id is not null
  or (t.assigned_by is distinct from auth.uid() and t.created_by is distinct from auth.uid())
  or not stage_operations.task_has_permission('tasks.read') or not stage_operations.task_has_permission('tasks.assign')
  or (t.show_id is not null and not public.has_show_access(t.show_id))
 then raise insufficient_privilege; end if;
 if t.archived_at is not null or t.status in ('review','done') or t.updated_at is distinct from p_expected then
  raise exception 'Завдання змінилося або очікує перевірки.' using errcode='40001';
 end if;
 if not stage_operations.task_creation_show_allowed(t.show_id)
   or not exists(select 1 from stage_operations.task_people(t.show_id) where id=p_assignee)
   or exists(select 1 from public.user_permissions u join public.permissions p on p.id=u.permission_id
      where u.user_id=p_assignee and p.code='tasks.read' and not u.is_allowed and (u.expires_at is null or u.expires_at>now()))
 then raise insufficient_privilege; end if;
 if t.owner_id=p_assignee then return; end if;
 update public.stage_tasks set owner_id=p_assignee where id=t.id;
end $$;

notify pgrst,'reload schema';
commit;
