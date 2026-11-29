begin;

alter table public.stage_tasks
  add column assigned_by uuid references public.profiles(id),
  add column show_id uuid references public.shows(id),
  add constraint stage_task_assignment_scope check ((assigned_by is null) = (show_id is null));

create index stage_tasks_assigned_by_idx on public.stage_tasks(assigned_by,id) where assigned_by is not null;

alter policy stage_tasks_owner_read on public.stage_tasks using (
  exists (select 1 from public.profiles where id=(select auth.uid()) and is_active)
  and owner_id=(select auth.uid()) and (show_id is null or public.has_show_access(show_id))
);
create policy stage_tasks_assigner_read on public.stage_tasks for select to authenticated
  using (
    exists(select 1 from public.profiles where id=(select auth.uid()) and is_active)
    and assigned_by=(select auth.uid()) and public.has_permission('team.manage') and public.has_show_access(show_id)
  );
create policy stage_tasks_show_update on public.stage_tasks as restrictive for update to authenticated
  using (show_id is null or public.has_show_access(show_id))
  with check (show_id is null or public.has_show_access(show_id));

create function stage_operations.team_task_people(target_show uuid)
returns table(id uuid,name text) language sql stable security definer set search_path=''
as $$
 select p.id,p.full_name from public.profiles p join public.roles r on r.id=p.role_id
 where auth.uid() is not null and public.has_permission('team.manage') and public.has_show_access(target_show)
   and exists (select 1 from public.shows where shows.id=target_show and status='active')
   and p.is_active and p.id<>auth.uid() and (
     r.code in ('executive_producer','creative_producer','director','finance_director','warehouse_manager')
     or exists (select 1 from public.user_show_access a where a.user_id=p.id and a.show_id=target_show)
   )
 order by p.full_name,p.id;
$$;

create function stage_operations.team_task_assign(target_show uuid, assignee uuid, task_title text,
 task_description text, task_priority text, task_start timestamptz, task_due timestamptz)
returns bigint language plpgsql security definer set search_path=''
as $$
declare
  task_id bigint;
begin
  if not exists (select 1 from stage_operations.team_task_people(target_show) person where person.id=assignee) then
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

create function stage_operations.guard_team_task_fields()
returns trigger language plpgsql security invoker set search_path=''
as $$
begin
  if old.assigned_by is not null and current_user='authenticated'
    and row(new.title,new.description,new.priority,new.starts_at,new.due_at)
        is distinct from row(old.title,old.description,old.priority,old.starts_at,old.due_at) then
    raise exception 'Виконавець може змінювати статус командного завдання' using errcode='42501';
  end if;
  return new;
end;
$$;
create trigger stage_guard_team_task_fields before update on public.stage_tasks
for each row execute function stage_operations.guard_team_task_fields();

create function public.stage_team_task_people(p_show uuid)
returns table(id uuid,name text) language sql stable security invoker set search_path=''
as $$ select * from stage_operations.team_task_people(p_show); $$;
create function public.stage_team_task_assign(p_show uuid,p_assignee uuid,p_title text,
 p_description text,p_priority text,p_start timestamptz,p_due timestamptz)
returns bigint language sql security invoker set search_path=''
as $$ select stage_operations.team_task_assign(p_show,p_assignee,p_title,p_description,p_priority,p_start,p_due); $$;

revoke execute on function stage_operations.guard_team_task_fields(),stage_operations.team_task_people(uuid),
 stage_operations.team_task_assign(uuid,uuid,text,text,text,timestamptz,timestamptz),
 public.stage_team_task_people(uuid),public.stage_team_task_assign(uuid,uuid,text,text,text,timestamptz,timestamptz)
 from public,anon,authenticated;
grant execute on function stage_operations.team_task_people(uuid),
 stage_operations.team_task_assign(uuid,uuid,text,text,text,timestamptz,timestamptz),
 public.stage_team_task_people(uuid),public.stage_team_task_assign(uuid,uuid,text,text,text,timestamptz,timestamptz)
 to authenticated;

create function stage_operations.guard_team_task_review()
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
      or not coalesce(public.has_permission('team.manage'), false)
      or not coalesce(public.has_show_access(old.show_id), false) then
      raise exception 'Рішення за результатом перевірки доступне автору завдання' using errcode = '42501';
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

create trigger stage_team_task_review before update of status on public.stage_tasks
for each row execute function stage_operations.guard_team_task_review();

create function public.stage_decide_team_task(p_task bigint, p_accept boolean, p_reason text default null)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  task public.stage_tasks%rowtype;
begin
  select * into task from public.stage_tasks where id = p_task for update;
  if not found or task.assigned_by is null or auth.uid() is distinct from task.assigned_by
    or not coalesce(public.has_permission('team.manage'), false)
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
    'Відкрийте завдання, щоб переглянути рішення автора.', 'task');
end;
$$;

revoke execute on function stage_operations.guard_team_task_review() from public, anon, authenticated;
revoke execute on function public.stage_decide_team_task(bigint, boolean, text) from public, anon, authenticated;
grant execute on function public.stage_decide_team_task(bigint, boolean, text) to authenticated;


-- Keep the owner-only read policies. Grant reviewer access only on the
-- specific task they assigned, and only while they may manage its show.
create policy stage_task_comments_reviewer_read on public.stage_task_comments for select to authenticated
  using (exists (select 1 from public.stage_tasks t where t.id=stage_task_comments.task_id
    and t.assigned_by=(select auth.uid()) and public.has_permission('team.manage') and public.has_show_access(t.show_id)));
create policy stage_task_steps_reviewer_read on public.stage_task_steps for select to authenticated
  using (exists (select 1 from public.stage_tasks t where t.id=stage_task_steps.task_id
    and t.assigned_by=(select auth.uid()) and public.has_permission('team.manage') and public.has_show_access(t.show_id)));
create policy stage_team_task_files_reviewer_read on storage.objects for select to authenticated
  using (bucket_id='stage-task-files' and exists (select 1 from public.stage_tasks t where
    t.id::text=split_part(objects.name,'/',1) and t.assigned_by=(select auth.uid())
    and public.has_permission('team.manage') and public.has_show_access(t.show_id)));

create policy stage_task_comments_reviewer_write on public.stage_task_comments for insert to authenticated
  with check (author_id=(select auth.uid()) and exists (select 1 from public.stage_tasks t
    where t.id=stage_task_comments.task_id and t.assigned_by=(select auth.uid())
    and public.has_permission('team.manage') and public.has_show_access(t.show_id)));

-- Evidence is writable by the owner of a personal task or the current
-- assignee of a team task in progress. The original owner policies remain.
create policy stage_task_steps_assignee_add on public.stage_task_steps as restrictive for insert to authenticated
  with check (exists (select 1 from public.stage_tasks t where t.id=stage_task_steps.task_id
    and t.owner_id=(select auth.uid()) and (t.assigned_by is null or t.status='doing')));
create policy stage_task_steps_assignee_update on public.stage_task_steps as restrictive for update to authenticated
  using (exists (select 1 from public.stage_tasks t where t.id=stage_task_steps.task_id
    and t.owner_id=(select auth.uid()) and (t.assigned_by is null or t.status='doing')))
  with check (exists (select 1 from public.stage_tasks t where t.id=stage_task_steps.task_id
    and t.owner_id=(select auth.uid()) and (t.assigned_by is null or t.status='doing')));
alter policy stage_personal_task_files_upload on storage.objects with check (
  bucket_id='stage-task-files'
  and name ~ '^[0-9]+/[0-9a-f-]{36}/[0-9a-f-]{36}-[^/]+$'
  and split_part(name,'/',2)=(select auth.uid())::text
  and exists (select 1 from public.stage_tasks t where t.id::text=split_part(objects.name,'/',1)
    and t.owner_id=(select auth.uid()) and (t.assigned_by is null or t.status='doing'))
);

create function public.stage_task_assignee_names(p_tasks bigint[])
returns table(task_id bigint,name text)
language sql stable security definer set search_path=''
as $$
 select t.id,p.full_name
 from public.stage_tasks t join public.profiles p on p.id=t.owner_id
 where cardinality(p_tasks)<=100 and t.id=any(p_tasks)
   and t.assigned_by=auth.uid() and public.has_permission('team.manage')
   and public.has_show_access(t.show_id);
$$;
revoke execute on function public.stage_task_assignee_names(bigint[]) from public,anon,authenticated;
grant execute on function public.stage_task_assignee_names(bigint[]) to authenticated;

commit;
