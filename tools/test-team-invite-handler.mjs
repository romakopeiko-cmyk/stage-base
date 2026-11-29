import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';

const source=stripTypeScriptTypes(await readFile(new URL('../supabase/functions/stage-v1-invite/index.ts',import.meta.url),'utf8'));
const host='https://romakopeiko-cmyk.github.io';
const prod='https://xyjbhmoeczfzxplfvjtu.supabase.co';
const calls=[];
let handler,confirmed=false,allowed=true,mailStatus=200,mailCode;
const attempt='00000000-0000-4000-8000-000000009988';
vm.runInNewContext(source,{
  URL,Response,AbortSignal,
  Deno:{serve(fn){handler=fn;},env:{get:key=>({
    SUPABASE_URL:prod,SUPABASE_ANON_KEY:'fixture-anon',SUPABASE_SERVICE_ROLE_KEY:'fixture-service'
  })[key]}},
  fetch:async(url,options)=>{
    calls.push({url,options});
    if(url.endsWith('/user')) return Response.json({id:'server-actor'});
    if(url.endsWith('/stage_v2_prepare_invitation')){
      assert.equal(options.headers.Authorization,'Bearer fixture-user');
      return Response.json('fixture-id');
    }
    if(url.endsWith('/stage_v2_start_invite_delivery')){
      assert.equal(options.headers.Authorization,'Bearer fixture-service');
      assert.deepEqual(JSON.parse(options.body),{p_id:'fixture-id',p_actor:'server-actor'});
      return allowed?Response.json({email:'server@example.invalid',name:'Працівник',confirmed,attempt}):Response.json({},{status:403});
    }
    if(url.endsWith('/stage_v2_finish_invite_delivery')) return Response.json(true);
    return Response.json({error_code:mailCode},{status:mailStatus});
  }
});

const request=(body,origin=host)=>handler(new Request(host,{
  method:'POST',headers:{Origin:origin,Authorization:'Bearer fixture-user'},body:JSON.stringify(body)
}));
const authRequest=()=>calls.findLast(call=>/\/auth\/v1\/(invite|recover)/.test(call.url));
const redirect=()=>new URL(new URL(authRequest().url).searchParams.get('redirect_to'));
const initial=await request({email:'New@example.invalid',name:'Новий',actions:['assets.view'],admin:true,full_access:true});
assert.equal(initial.status,200);
assert.equal((await initial.json()).invitation_id,'fixture-id');
assert.equal(redirect().origin,host);
assert.equal(redirect().pathname,'/stage-base/');
assert.equal(redirect().searchParams.get('stage_invite'),attempt);
assert.deepEqual(JSON.parse(authRequest().options.body),{email:'server@example.invalid',data:{full_name:'Працівник'}});
assert.equal(JSON.parse(calls.find(call=>call.url.endsWith('/stage_v2_prepare_invitation')).options.body).p_admin,true);

const retry={invitation_id:'fixture-id',email:'ignored@example.invalid'};
assert.equal((await request(retry)).status,200);
assert.equal(JSON.parse(authRequest().options.body).email,'server@example.invalid');
confirmed=true;
assert.equal((await request(retry)).status,200);
assert.equal(new URL(authRequest().url).pathname,'/auth/v1/recover');
for(const [status,code,reason] of [[429,'over_email_send_rate_limit','rate_limit'],[422,'email_exists','already_registered'],
  [403,'email_address_not_authorized','address_restricted'],[500,'unexpected_failure','mail_unavailable']]){
  mailStatus=status;
  mailCode=code;
  const failed=await request(retry);
  const failure=await failed.json();
  assert.equal(failure.code,'invitation_saved');
  assert.equal(failure.invitation_id,'fixture-id');
  assert.equal(JSON.parse(calls.at(-1).options.body).p_error,reason);
}
allowed=false;
assert.equal((await request(retry)).status,403);
assert(calls.at(-1).url.endsWith('/stage_v2_start_invite_delivery'));
const before=calls.length;
assert.equal((await request(retry,'http://localhost:3000')).status,403);
assert.equal(calls.length,before);
console.log('PASS invite handler: scoped delivery, Production callback, recovery, saved retries and mail error classification');
