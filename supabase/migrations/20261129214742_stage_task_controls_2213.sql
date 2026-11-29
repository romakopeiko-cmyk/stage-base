begin;

insert into public.permissions(code,name,module) values
 ('tasks.read','Перегляд завдань','tasks'),('tasks.create','Створення завдань','tasks'),
 ('tasks.edit','Редагування завдань і матеріалів','tasks'),('tasks.assign','Призначення завдань','tasks'),
 ('tasks.status','Зміна статусу завдань','tasks'),('tasks.delete','Видалення та відновлення завдань','tasks')
on conflict(code) do nothing;

-- Existing users retain the personal-task capabilities supported in 2.2.12.
insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r cross join public.permissions p
where p.code in ('tasks.read','tasks.create','tasks.edit','tasks.status')
   or (p.code='tasks.assign' and exists (select 1 from public.role_permissions rp join public.permissions d on d.id=rp.permission_id
      where rp.role_id=r.id and d.code='team.manage'))
   or (p.code='tasks.delete' and r.code in ('executive_producer','creative_producer'))
on conflict do nothing;

create function stage_operations.task_has_permission(p_code text)
returns boolean language sql stable security definer set search_path='' as $$
  select case when p_code='tasks.assign' then
    exists(select 1 from public.profiles p where p.id=(select auth.uid()) and p.is_active)
    and coalesce((select up.is_allowed from public.user_permissions up join public.permissions d on d.id=up.permission_id
      where up.user_id=(select auth.uid()) and d.code=p_code and (up.expires_at is null or up.expires_at>now())),
      public.has_permission('team.manage'))
  else p_code in ('tasks.read','tasks.create','tasks.edit','tasks.status','tasks.delete') and public.has_permission(p_code) end
$$;

create function public.stage_task_capabilities() returns jsonb
language sql stable security invoker set search_path='' as $$
 select jsonb_object_agg(p,stage_operations.task_has_permission(p))
 from unnest(array['tasks.read','tasks.create','tasks.edit','tasks.assign','tasks.status','tasks.delete']) p
$$;
revoke execute on function stage_operations.task_has_permission(text), public.stage_task_capabilities() from public,anon,authenticated;
grant execute on function stage_operations.task_has_permission(text), public.stage_task_capabilities() to authenticated;

alter table public.stage_tasks add column archived_at timestamptz, add column archived_by uuid references public.profiles(id);
alter table public.stage_tasks add constraint stage_tasks_archive_valid
  check ((archived_at is null and archived_by is null) or (archived_at is not null and archived_by is not null and status='done' and inspection_id is null));

create policy stage_tasks_capability_read on public.stage_tasks as restrictive for select to authenticated using
 ((select stage_operations.task_has_permission('tasks.read')) and
 (archived_at is null or (select stage_operations.task_has_permission('tasks.delete'))));
create policy stage_tasks_capability_insert on public.stage_tasks as restrictive for insert to authenticated with check
 ((select stage_operations.task_has_permission('tasks.read')) and (select stage_operations.task_has_permission('tasks.create')));
create policy stage_tasks_live_update on public.stage_tasks as restrictive for update to authenticated
 using (archived_at is null) with check (archived_at is null);

create function stage_operations.guard_task_capabilities() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if current_user='authenticated' then
   if (new.status is distinct from old.status and not stage_operations.task_has_permission('tasks.status'))
   or (row(new.title,new.description,new.priority,new.starts_at,new.due_at)
       is distinct from row(old.title,old.description,old.priority,old.starts_at,old.due_at)
       and not stage_operations.task_has_permission('tasks.edit')) then
     raise insufficient_privilege;
   end if;
 end if;
 return new;
end $$;
revoke execute on function stage_operations.guard_task_capabilities() from public,anon,authenticated;
create trigger stage_guard_task_capabilities before update on public.stage_tasks
 for each row execute function stage_operations.guard_task_capabilities();

create function public.stage_archive_task(p_task bigint,p_archive boolean,p_expected timestamptz)
returns void language plpgsql security definer set search_path='' as $$
declare t public.stage_tasks%rowtype;
begin
 if auth.uid() is null or p_archive is null or p_expected is null
   or not stage_operations.task_has_permission('tasks.read') or not stage_operations.task_has_permission('tasks.delete') then
   raise insufficient_privilege; end if;
 select * into t from public.stage_tasks where id=p_task for update;
 if not found or t.inspection_id is not null
   or (t.owner_id<>auth.uid() and (t.assigned_by is distinct from auth.uid() or not stage_operations.task_has_permission('tasks.assign')))
   or (t.show_id is not null and not public.has_show_access(t.show_id)) then raise insufficient_privilege; end if;
 if t.status<>'done' or t.updated_at is distinct from p_expected or (t.archived_at is not null)=p_archive then
   raise exception 'Оновіть завдання перед зміною архіву.' using errcode='40001';
 end if;
 update public.stage_tasks set archived_at=case when p_archive then statement_timestamp() end,
   archived_by=case when p_archive then auth.uid() end where id=t.id;
end $$;
revoke execute on function public.stage_archive_task(bigint,boolean,timestamptz) from public,anon,authenticated;
grant execute on function public.stage_archive_task(bigint,boolean,timestamptz) to authenticated;

create policy stage_task_step_edit_insert on public.stage_task_steps as restrictive for insert to authenticated with check
 ((select stage_operations.task_has_permission('tasks.edit')) and exists(select 1 from public.stage_tasks t where t.id=task_id and t.archived_at is null));
create policy stage_task_step_edit_update on public.stage_task_steps as restrictive for update to authenticated
 using ((select stage_operations.task_has_permission('tasks.edit')) and exists(select 1 from public.stage_tasks t where t.id=task_id and t.archived_at is null))
 with check ((select stage_operations.task_has_permission('tasks.edit')) and exists(select 1 from public.stage_tasks t where t.id=task_id and t.archived_at is null));
create policy stage_task_comment_edit on public.stage_task_comments as restrictive for insert to authenticated with check
 ((select stage_operations.task_has_permission('tasks.edit')) and exists(select 1 from public.stage_tasks t where t.id=task_id and t.archived_at is null));
create policy stage_task_asset_edit on public.stage_task_assets as restrictive for insert to authenticated with check
 ((select stage_operations.task_has_permission('tasks.edit')) and exists(select 1 from public.stage_tasks t where t.id=task_id and t.archived_at is null));
create policy stage_task_file_edit on storage.objects as restrictive for insert to authenticated with check
 (bucket_id<>'stage-task-files' or ((select stage_operations.task_has_permission('tasks.edit')) and exists(
  select 1 from public.stage_tasks t where t.id::text=split_part(objects.name,'/',1) and t.archived_at is null)));

create or replace function stage_operations.team_task_people(target_show uuid)
returns table(id uuid,name text) language sql stable security definer set search_path=''
as $$
 select p.id,p.full_name from public.profiles p join public.roles r on r.id=p.role_id
 where auth.uid() is not null and stage_operations.task_has_permission('tasks.read')
   and stage_operations.task_has_permission('tasks.assign') and public.has_show_access(target_show)
   and exists (select 1 from public.shows where shows.id=target_show and status='active')
   and p.is_active and p.id<>auth.uid() and not exists(
     select 1 from public.user_permissions up join public.permissions d on d.id=up.permission_id
     where up.user_id=p.id and d.code='tasks.read' and not up.is_allowed and (up.expires_at is null or up.expires_at>now())
   ) and (
     r.code in ('executive_producer','creative_producer','director','finance_director','warehouse_manager')
     or exists (select 1 from public.user_show_access a where a.user_id=p.id and a.show_id=target_show)
   )
 order by p.full_name,p.id;
$$;

create or replace function stage_operations.team_task_assign(target_show uuid, assignee uuid, task_title text,
 task_description text, task_priority text, task_start timestamptz, task_due timestamptz)
returns bigint language plpgsql security definer set search_path=''
as $$
declare
  task_id bigint;
begin
  if not stage_operations.task_has_permission('tasks.create') or not exists (select 1 from stage_operations.team_task_people(target_show) person where person.id=assignee) then
    raise exception 'Виконавець або шоу недоступні' using errcode='42501';
  end if;
  insert into public.stage_tasks(owner_id,assigned_by,show_id,title,description,priority,status,starts_at,due_at)
  values(assignee,auth.uid(),target_show,btrim(task_title),task_description,task_priority,'todo',task_start,task_due)
  returning id into task_id;
  insert into public.notifications(recipient_id,notification_type,title,message,entity_type)
  values(assignee,'task_assigned','Нове завдання','Вам призначено завдання. Відкрийте «Мої завдання».','task');
  return task_id;
end;
$$;

create or replace function stage_operations.guard_team_task_review()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if old.assigned_by is null or old.status = new.status then
    return new;
  end if;

  if old.status = 'review' or new.status = 'done' then
    if old.status <> 'review'
      or new.status not in ('done', 'doing')
      or auth.uid() is distinct from old.assigned_by
      or not coalesce(stage_operations.task_has_permission('tasks.assign'), false)
      or not coalesce(public.has_show_access(old.show_id), false) then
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
  if not found or task.assigned_by is null or auth.uid() is distinct from task.assigned_by
    or not coalesce(stage_operations.task_has_permission('tasks.assign'), false)
    or not stage_operations.task_has_permission('tasks.read')
    or not stage_operations.task_has_permission('tasks.status')
    or not coalesce(public.has_show_access(task.show_id), false) then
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

create or replace function public.stage_task_assignee_names(p_tasks bigint[])
returns table(task_id bigint,name text)
language sql stable security definer set search_path=''
as $$
 select t.id,p.full_name
 from public.stage_tasks t join public.profiles p on p.id=t.owner_id
 where cardinality(p_tasks)<=100 and t.id=any(p_tasks)
   and t.assigned_by=auth.uid() and stage_operations.task_has_permission('tasks.assign')
   and stage_operations.task_has_permission('tasks.read')
   and (t.archived_at is null or stage_operations.task_has_permission('tasks.delete'))
   and public.has_show_access(t.show_id);
$$;
alter policy stage_tasks_assigner_read on public.stage_tasks
  using (
    exists(select 1 from public.profiles where id=(select auth.uid()) and is_active)
    and assigned_by=(select auth.uid()) and stage_operations.task_has_permission('tasks.assign') and public.has_show_access(show_id)
  );
alter policy stage_task_comments_reviewer_read on public.stage_task_comments
  using (exists (select 1 from public.stage_tasks t where t.id=stage_task_comments.task_id
    and t.assigned_by=(select auth.uid()) and stage_operations.task_has_permission('tasks.assign') and public.has_show_access(t.show_id)));
alter policy stage_task_steps_reviewer_read on public.stage_task_steps
  using (exists (select 1 from public.stage_tasks t where t.id=stage_task_steps.task_id
    and t.assigned_by=(select auth.uid()) and stage_operations.task_has_permission('tasks.assign') and public.has_show_access(t.show_id)));
alter policy stage_team_task_files_reviewer_read on storage.objects
  using (bucket_id='stage-task-files' and exists (select 1 from public.stage_tasks t where
    t.id::text=split_part(objects.name,'/',1) and t.assigned_by=(select auth.uid())
    and stage_operations.task_has_permission('tasks.assign') and public.has_show_access(t.show_id)));

alter policy stage_task_comments_reviewer_write on public.stage_task_comments
  with check (author_id=(select auth.uid()) and exists (select 1 from public.stage_tasks t
    where t.id=stage_task_comments.task_id and t.assigned_by=(select auth.uid())
    and stage_operations.task_has_permission('tasks.assign') and public.has_show_access(t.show_id)));

create or replace function stage_operations.catalog_permission_delegable(p_code text)
returns boolean language sql immutable security invoker set search_path = ''
as $$
  select p_code in ('assets.view','assets.create','assets.edit','assets.photos','assets.documents','assets.qr_print',
    'reservations.create','reservations.view','shows.view','warehouses.view',
    'shows.create','shows.edit','warehouses.create','warehouses.edit',
    'inventory.view','inventory.create','inventory.perform','inventory.complete',
    'repairs.view','repairs.create','repairs.manage','repairs.complete','inspections.perform','tasks.read','tasks.create','tasks.edit','tasks.assign','tasks.status','tasks.delete')
$$;

create or replace function stage_operations.invitation_access(p_inviter uuid,p_code text)
returns boolean language sql stable security definer set search_path=''
as $$
  select exists (
    select 1 from public.profiles p join public.roles r on r.id=p.role_id
    join public.permissions pm on pm.code=p_code
    where p.id=p_inviter and p.is_active and p.is_admin
      and (p_code<>'tasks.assign' or coalesce((
      select u.is_allowed from public.user_permissions u where u.user_id=p.id
        and u.permission_id=pm.id and (u.expires_at is null or u.expires_at>now())
    ), coalesce((
      select u.is_allowed from public.user_permissions u join public.permissions other on other.id=u.permission_id
      where u.user_id=p.id and other.code='team.manage' and (u.expires_at is null or u.expires_at>now())
    ), exists(select 1 from public.role_permissions rp join public.permissions other on other.id=rp.permission_id
      where rp.role_id=r.id and other.code='team.manage'))))
    and coalesce((
        select u.is_allowed from public.user_permissions u
        where u.user_id=p.id and u.permission_id=pm.id and (u.expires_at is null or u.expires_at>now())
      ), exists(select 1 from public.role_permissions rp where rp.role_id=r.id and rp.permission_id=pm.id))
  )
$$;


notify pgrst, 'reload schema';
commit;
