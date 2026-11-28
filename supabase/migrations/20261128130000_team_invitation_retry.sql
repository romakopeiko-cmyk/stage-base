begin;

create function public.stage_v1_retry_invitation(p_id uuid)
returns jsonb
language plpgsql security definer set search_path=''
as $$
declare
  actor uuid := auth.uid();
  email_address text;
  invite public.user_invitations%rowtype;
begin
  if not stage_operations.invitation_access(actor,'team.invite')
    or not stage_operations.invitation_access(actor,'team.permissions') then raise insufficient_privilege; end if;

  select lower(i.email) into email_address from public.user_invitations i
    where i.id=p_id and i.invited_by=actor and i.onboarding is not null;
  if not found then raise insufficient_privilege; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(email_address,90210));

  select * into invite from public.user_invitations i
    where i.id=p_id and i.invited_by=actor and i.status='pending' and i.onboarding is not null
    for update;
  if not found then raise insufficient_privilege; end if;
  if exists(select 1 from auth.users u join public.profiles p on p.id=u.id where lower(u.email)=email_address)
    or exists(select 1 from public.user_invitations i where lower(i.email)=email_address and i.id<>p_id
      and i.status='pending' and i.expires_at>now()) then
    raise unique_violation;
  end if;

  update public.user_invitations set expires_at=now()+interval '7 days' where id=invite.id;
  return jsonb_build_object('email',email_address,'name',invite.onboarding->>'name',
    'confirmed',exists(select 1 from auth.users u where lower(u.email)=email_address and u.email_confirmed_at is not null));
end;
$$;

revoke execute on function public.stage_v1_retry_invitation(uuid) from public,anon,authenticated;
grant execute on function public.stage_v1_retry_invitation(uuid) to authenticated;

commit;
