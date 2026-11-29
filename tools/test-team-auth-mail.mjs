import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';

// Targets one disposable local PostgreSQL, GoTrue and Mailpit installation.
const auth='http://127.0.0.1:19084';
const mail='http://127.0.0.1:19085';
const callback='http://127.0.0.1:19086/';
const key=process.env.STAGE_LOCAL_AUTH_KEY;
assert(key?.startsWith('local-synthetic-'),'Use a synthetic GoTrue secret');
const psql=process.env.STAGE_LOCAL_PSQL||'psql';
const db=statement=>execFileSync(psql,['-XAtq','-h','127.0.0.1','-p','19083','-d','postgres',
  '-v','ON_ERROR_STOP=1','-c',statement],{encoding:'utf8'}).trim();
const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
const header=encode({alg:'HS256',typ:'JWT'});
const payload=encode({role:'service_role',exp:Math.floor(Date.now()/1000)+300});
const signature=createHmac('sha256',key).update(header+'.'+payload).digest('base64url');
const service=header+'.'+payload+'.'+signature;
const send=(path,body,token=service,method='POST')=>fetch(auth+path,{
  method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)
});
const leader=randomUUID();
const email='stage-test-'+randomUUID()+'@example.invalid';
const password='Fixture-stage-member-228-'+randomUUID();
const authenticated=(id,statement)=>db(`set role authenticated; set request.jwt.claim.sub='${id}'; ${statement}`);

db(`insert into auth.users(id,email,email_confirmed_at) values('${leader}','lead-${leader}@example.invalid',now());
insert into public.roles(code,name) values('creative_producer','Test lead'),('employee','Test worker') on conflict do nothing;
insert into public.profiles(id,full_name,role_id,is_active,is_admin)
 select '${leader}','Test administrator',id,true,true from public.roles where code='creative_producer';
insert into public.permissions(code,name,module) values ('team.invite','Invite','team'),
 ('team.permissions','Permissions','team'),('assets.view','Inventory','assets') on conflict do nothing;
insert into public.role_permissions(role_id,permission_id)
 select r.id,p.id from public.roles r,public.permissions p where r.code='creative_producer' on conflict do nothing;`);
const invitation=authenticated(leader,`select public.stage_v2_prepare_invitation('${email}','New employee',null,'Lighting',
 array['assets.view'],null,null,false,false);`);
const metadata=JSON.parse(db(`set role service_role; select public.stage_v2_start_invite_delivery('${invitation}','${leader}');`));
const destination=new URL(callback);
destination.searchParams.set('stage_invite',metadata.attempt);
assert.equal((await send('/invite?redirect_to='+encodeURIComponent(destination.href),{email})).status,200);
assert.equal(db(`set role service_role; select public.stage_v2_finish_invite_delivery('${invitation}','${metadata.attempt}',null);`),'t');

const inbox=await (await fetch(mail+'/api/v1/messages')).json();
const envelope=inbox.messages.find(message=>message.To.some(address=>address.Address===email));
assert(envelope,'No invitation received by Mailpit');
const message=await (await fetch(mail+'/api/v1/message/'+envelope.ID)).json();
const url=(message.Text||message.HTML).match(/http:\/\/127\.0\.0\.1:19084\/verify[^"\s<]+/)[0].replaceAll('&amp;','&');
const redirect=await fetch(url,{redirect:'manual'});
assert.equal(redirect.status,303);
const verified=new URL(redirect.headers.get('location'));
assert.equal(verified.searchParams.get('stage_invite'),metadata.attempt);
const query=new URLSearchParams(verified.hash.slice(1));
assert.equal(query.get('type'),'invite');
const token=query.get('access_token');
assert(token);
const {sub:id}=JSON.parse(Buffer.from(token.split('.')[1],'base64url'));
assert.match(id,/^[0-9a-f-]{36}$/);
assert.equal(authenticated(id,`select public.stage_v2_claim_invitation('${metadata.attempt}');`),'f');
assert.equal(authenticated(id,`select public.stage_v2_password_setup_allowed('${metadata.attempt}');`),'t');
assert.equal(authenticated(id,`select public.stage_v2_claim_invitation('${metadata.attempt}');`),'f');
assert.equal((await send('/user',{password},token,'PUT')).status,200);
assert.equal(authenticated(id,`select public.stage_v2_claim_invitation('${metadata.attempt}');`),'t');
assert.equal(authenticated(id,"select public.has_permission('assets.view'),public.has_permission('team.permissions');"),'t|f');
assert.equal((await send('/logout',{},token)).status,204);
assert.equal((await send('/token?grant_type=password',{email,password})).status,200);
assert.equal(db(`select status from public.user_invitations where id='${invitation}';`),'accepted');
console.log('PASS local GoTrue + Mailpit + PostgreSQL: email, redirect, password, scoped profile and re-login');
