begin;

insert into auth.users(id,email,email_confirmed_at) values
 ('00000000-0000-4000-8000-000000003501','team-owner@example.invalid',now()),
 ('00000000-0000-4000-8000-000000003502','team-receiver@example.invalid',null),
 ('00000000-0000-4000-8000-000000003503','team-other@example.invalid',now());
insert into public.roles(code,name) values ('creative_producer','Producer'),('employee','Employee');
insert into public.profiles(id,full_name,role_id,is_admin,is_active)
select u.id,'Test user',r.id,true,true from auth.users u cross join public.roles r
  where u.email in ('team-owner@example.invalid','team-other@example.invalid') and r.code='creative_producer';
insert into public.permissions(code,name,module)
select code,code,'fixture' from unnest(array['assets.view','team.invite','team.permissions']) code;
insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r cross join public.permissions p where r.code='creative_producer';

set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000003501';
select public.stage_v1_prepare_invitation('team-receiver@example.invalid','Receiver',null,'Реквізитор',
 array['assets.view'],'{}','{}') as invite_id \gset
select set_config('stage.test_invitation_id',:'invite_id',true);
reset role;

update public.user_invitations set expires_at=now()-interval '1 second' where id=:'invite_id';

set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000003503';
do $$
begin
  perform public.stage_v1_retry_invitation(current_setting('stage.test_invitation_id')::uuid);
  raise exception 'Other administrator renewed an invitation';
exception when insufficient_privilege then null;
end;
$$;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000003501';
do $$
declare res jsonb;
begin
  res:=public.stage_v1_retry_invitation(current_setting('stage.test_invitation_id')::uuid);
  if res->>'email' is distinct from 'team-receiver@example.invalid'
    or res->>'name' is distinct from 'Receiver'
    or (res->'confirmed') is distinct from 'false'::jsonb then raise exception 'Incorrect pending invitation'; end if;
end;
$$;
reset role;
do $$
begin
  if (select count(*) from public.user_invitations where email='team-receiver@example.invalid')<>1
    or not exists(select 1 from public.user_invitations where id=current_setting('stage.test_invitation_id')::uuid
      and expires_at>now() and onboarding->'actions'='["assets.view"]'::jsonb) then
    raise exception 'Renewal changed identity or permission scope';
  end if;
end;
$$;
update auth.users set email_confirmed_at=now() where email='team-receiver@example.invalid';

set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000003501';
do $$ begin
  if public.stage_v1_retry_invitation(current_setting('stage.test_invitation_id')::uuid)->'confirmed' is distinct from 'true'::jsonb
    then raise exception 'Confirmed recipient should recover password'; end if;
end $$;
select public.stage_v1_cancel_invitation(:'invite_id');
do $$
begin
  perform public.stage_v1_retry_invitation(current_setting('stage.test_invitation_id')::uuid);
  raise exception 'Cancelled invitation was renewed';
exception when insufficient_privilege then null;
end;
$$;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000003502';
do $$ begin
  if public.stage_v1_claim_invitation() then raise exception 'Cancelled invitation was claimed'; end if;
end $$;
reset role;
do $$ begin
  if has_function_privilege('anon','public.stage_v1_retry_invitation(uuid)','EXECUTE') then raise exception 'Anonymous retry access'; end if;
end $$;
rollback;
