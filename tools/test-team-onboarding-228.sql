begin;
insert into auth.users(id,email,email_confirmed_at) values
 ('00000000-0000-4000-8000-000000009901','lead@example.invalid',now()),
 ('00000000-0000-4000-8000-000000009902','new@example.invalid',now()),
 ('00000000-0000-4000-8000-000000009903','existing@example.invalid',now()),
 ('00000000-0000-4000-8000-000000009904','revoked@example.invalid',now()),
 ('00000000-0000-4000-8000-000000009905','delegate@example.invalid',now());
insert into public.roles(code,name) values ('creative_producer','Lead'),('employee','Employee') on conflict(code) do nothing;
insert into public.profiles(id,full_name,role_id,is_active,is_admin)
select u.id,'Synthetic worker',r.id,true,r.code='creative_producer'
from auth.users u cross join public.roles r
where (u.id='00000000-0000-4000-8000-000000009901' and r.code='creative_producer')
   or (u.id='00000000-0000-4000-8000-000000009903' and r.code='employee');
insert into public.permissions(code,name,module) select code,code,split_part(code,'.',1)
from unnest(array['team.invite','team.permissions','team.manage','assets.view','inventory.view','repairs.view','writeoffs.authorize']) code
on conflict do nothing;
insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r,public.permissions p where r.code='creative_producer' on conflict do nothing;

set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000009901';
do $$ begin
  if not exists(select 1 from jsonb_array_elements(public.stage_v1_catalog_members()) member
    where (member->>'id')::uuid=auth.uid() and (member->>'admin')::boolean) then
    raise exception 'Directory missed current leader'; end if;
  begin
    perform public.stage_v2_prepare_invitation('existing@example.invalid','Duplicate',null,null,'{}',null,null,false,false);
    raise exception 'Existing employee invited again';
  exception when unique_violation then null; end;
end $$;
select public.stage_v2_prepare_invitation('new@example.invalid','New worker',null,'Stage lighting','{}',null,null,true,false) as fresh \gset
select public.stage_v2_prepare_invitation('revoked@example.invalid','Removed invite',null,null,'{}',null,null,false,true) as erased \gset
select public.stage_v2_prepare_invitation('delegate@example.invalid','Delegate',null,null,'{}','{}','{}',false,true) as delegate_invite \gset
select set_config('test.tracked_invite',:'fresh',true);
do $$ begin
  begin
    perform public.stage_v1_retry_invitation(current_setting('test.tracked_invite')::uuid);
    raise exception 'Old Edge Function can overwrite a tracked invitation';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
set local role service_role;
select public.stage_v2_start_invite_delivery(:'fresh','00000000-0000-4000-8000-000000009901')->>'attempt' as failed \gset
select public.stage_v2_finish_invite_delivery(:'fresh',:'failed','rate_limit');
select public.stage_v2_start_invite_delivery(:'fresh','00000000-0000-4000-8000-000000009901')->>'attempt' as fresh_attempt \gset
select public.stage_v2_finish_invite_delivery(:'fresh',:'fresh_attempt',null);
select public.stage_v2_start_invite_delivery(:'erased','00000000-0000-4000-8000-000000009901')->>'attempt' as erased_attempt \gset
select public.stage_v2_finish_invite_delivery(:'erased',:'erased_attempt',null);
select public.stage_v2_start_invite_delivery(:'delegate_invite','00000000-0000-4000-8000-000000009901')->>'attempt' as delegate_attempt \gset
select public.stage_v2_finish_invite_delivery(:'delegate_invite',:'delegate_attempt',null);
reset role;
select set_config('test.invite_attempt',:'fresh_attempt',true),set_config('test.old_attempt',:'failed',true),
  set_config('test.erased_attempt',:'erased_attempt',true);
set local role authenticated;
select public.stage_v2_archive_invitation(:'erased',true);
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000009905';
select public.stage_v2_password_setup_allowed(:'delegate_attempt');
reset role;
update auth.users set encrypted_password='synthetic-admin-fixture' where id='00000000-0000-4000-8000-000000009905';
set local role authenticated;
select public.stage_v2_claim_invitation(:'delegate_attempt');
do $$ begin
  if not public.has_permission('team.permissions') or public.has_permission('writeoffs.authorize') then
    raise exception 'Delegated admin received incorrect permissions'; end if;
  begin
    perform public.stage_v2_prepare_invitation('delegated-admin@example.invalid','No permission',null,null,'{}','{}','{}',false,true);
    raise exception 'Delegated administrator can grant administrator rights';
  exception when insufficient_privilege then null; end;
end $$;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000009904';
do $$ begin
  if public.stage_v2_password_setup_allowed(current_setting('test.erased_attempt')::uuid)
    or public.stage_v2_claim_invitation(current_setting('test.erased_attempt')::uuid) then
    raise exception 'Archived invitation can be accepted'; end if;
end $$;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000009902';
do $$ begin
  if public.stage_v2_password_setup_allowed(current_setting('test.old_attempt')::uuid)
    or not public.stage_v2_password_setup_allowed(current_setting('test.invite_attempt')::uuid)
    or public.stage_v1_claim_invitation() or public.stage_v2_claim_invitation(current_setting('test.invite_attempt')::uuid) then
    raise exception 'Password or attempt check not enforced'; end if;
  begin
    perform public.stage_v2_start_invite_delivery(gen_random_uuid(),auth.uid());
    raise exception 'Authenticated client called trusted delivery';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
update auth.users set encrypted_password='synthetic-fixture' where id='00000000-0000-4000-8000-000000009902';
set local role authenticated;
do $$ begin
  if not public.stage_v2_claim_invitation(current_setting('test.invite_attempt')::uuid) then raise exception 'Verified invitation failed'; end if;
  if not public.has_permission('inventory.view') or not public.has_permission('repairs.view')
    or public.has_permission('writeoffs.authorize') or public.has_permission('team.permissions') then
    raise exception 'Full access granted missing or reserved permissions'; end if;
  begin
    perform public.stage_v1_set_catalog_admin(auth.uid(),true);
    raise exception 'Self elevation accepted';
  exception when insufficient_privilege then null; end;
end $$;
insert into public.stage_tasks(title) values('Active task');
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000009901';
select public.stage_v2_edit_person('00000000-0000-4000-8000-000000009902','Updated worker','+380501234567','Technician');
select public.stage_v2_member_state('00000000-0000-4000-8000-000000009902','inactive');
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000009902';
do $$ begin
  if public.has_permission('assets.view') or exists(select 1 from public.stage_tasks where title='Active task') then
    raise exception 'Deactivated session can read data'; end if;
end $$;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000009901';
select public.stage_v2_member_state('00000000-0000-4000-8000-000000009902','active');
select public.stage_v2_transfer_tasks('00000000-0000-4000-8000-000000009902','00000000-0000-4000-8000-000000009903');
select public.stage_v2_member_state('00000000-0000-4000-8000-000000009902','removed');
do $$ begin
  begin
    perform public.stage_v1_save_catalog_member('00000000-0000-4000-8000-000000009902',null,true,'{}','{}','{}');
    raise exception 'Permission editor restored an archived account';
  exception when insufficient_privilege then null; end;
  begin
    perform public.stage_v2_member_state(auth.uid(),'removed');
    raise exception 'Last active administrator could be removed';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin
  if not exists(select 1 from public.stage_tasks where title='Active task' and owner_id='00000000-0000-4000-8000-000000009903')
    or not exists(select 1 from public.profiles where full_name='Updated worker' and team_removed_at is not null and not is_active)
    or not exists(select 1 from public.audit_log where action_type='team_tasks_transferred')
    then raise exception 'Transfer or removal lost historical object'; end if;
end $$;
rollback;
