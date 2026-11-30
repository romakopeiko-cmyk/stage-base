import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';

const authUrl=new URL(process.env.STAGE_TEST_AUTH_URL||'http://127.0.0.1:19183/');
const restUrl=new URL(process.env.STAGE_TEST_REST_URL||'http://127.0.0.1:19196/');
for(const url of [authUrl,restUrl]) assert.equal(url.hostname,'127.0.0.1');
assert.equal(process.env.PGHOST,'127.0.0.1');
assert.match(process.env.PGDATABASE||'',/^stage_/);
const secret=process.env.STAGE_LOCAL_AUTH_KEY;
assert(secret?.startsWith('local-synthetic-'),'Use a synthetic Auth signing key');
const encode=v=>Buffer.from(JSON.stringify(v)).toString('base64url');
const jwt=encode({alg:'HS256',typ:'JWT'})+'.'+encode({role:'service_role',exp:Math.floor(Date.now()/1000)+600});
const service=jwt+'.'+createHmac('sha256',secret).update(jwt).digest('base64url');
const run=sql=>execFileSync(process.env.STAGE_LOCAL_PSQL||'psql',['-Xq','-v','ON_ERROR_STOP=1','-c',sql]);
const marker=randomUUID();
const password='Local-only-'+marker;

async function request(base,path,{body,method=body?'POST':'GET',token,expected}={}){
  const response=await fetch(new URL(path,base),{method,
    headers:{...(token?{authorization:'Bearer '+token}:{}),'content-type':'application/json'},
    body:body?JSON.stringify(body):undefined});
  if(expected) assert.equal(response.status,expected,path);
  else assert(response.ok,path+' '+response.status+' '+await response.clone().text());
  return response.headers.get('content-type')?.includes('json')?response.json():null;
}

async function user(index){
  const email='task-2214-'+index+'-'+marker+'@example.invalid';
  const {id}=await request(authUrl,'admin/users',{body:{email,password,email_confirm:true},token:service});
  assert.match(id,/^[0-9a-f-]{36}$/);
  run(`insert into public.profiles(id,full_name,role_id,is_active)
    select '${id}','Працівник ${index}',id,true from public.roles where code='employee';`);
  const session=await request(authUrl,'token?grant_type=password',{body:{email,password}});
  assert(session.access_token);
  return {id,token:session.access_token};
}

const [author,issuer,assignee,unrelated]=await Promise.all([1,2,3,4].map(user));
const rpc=(actor,name,body,expected)=>request(restUrl,'rpc/'+name,{body,token:actor?.token,expected});
const cap=await rpc(author,'stage_task_capabilities',{});
assert.equal(cap['tasks.create'],true);
assert.equal(cap['tasks.assign'],false);
const options=await rpc(author,'stage_task_party_options',{p_show:null});
assert(options.some(p=>p.id===issuer.id));
assert(options.some(p=>p.id===assignee.id));
const args={p_show:null,p_issuer:issuer.id,p_assignee:assignee.id,p_title:'Ізольований тест '+marker,
  p_description:'Синтетичне завдання',p_priority:'medium',p_start:null,p_due:null};
await rpc(null,'stage_assign_task_with_issuer',args,401);
const id=await rpc(author,'stage_assign_task_with_issuer',args);
assert(Number.isInteger(id));
const task=actor=>request(restUrl,'stage_tasks?id=eq.'+id+'&select=id,owner_id,assigned_by,created_by,status',{token:actor.token});
for(const person of [author,issuer,assignee]){
  const [row]=await task(person);
  assert.equal(row.created_by,author.id);
  assert.equal(row.assigned_by,issuer.id);
  assert.equal(row.owner_id,assignee.id);
}
assert.deepEqual(await task(unrelated),[]);
await request(restUrl,'stage_tasks?id=eq.'+id,{method:'PATCH',token:author.token,body:{created_by:issuer.id},expected:403});
const history=await request(restUrl,'stage_task_history?task_id=eq.'+id+'&select=actor_id',{token:author.token});
assert.deepEqual(history,[{actor_id:author.id}]);
for(const status of ['doing','review'])
  await request(restUrl,'stage_tasks?id=eq.'+id,{method:'PATCH',token:assignee.token,body:{status}});
await rpc(assignee,'stage_decide_team_task',{p_task:id,p_accept:true},403);
await rpc(issuer,'stage_decide_team_task',{p_task:id,p_accept:true});
assert.equal((await task(assignee))[0].status,'done');
const notices=await request(restUrl,'notifications?notification_type=eq.task_done&select=notification_type',{token:issuer.token});
assert(notices.length>0);

run(`update public.profiles set is_active=false where id='${author.id}';`);
await rpc(author,'stage_assign_task_with_issuer',args,403);
assert.deepEqual(await task(author),[]);
console.log('PASS GoTrue sign-in and real PostgREST across four synthetic employees, review, notifications and deactivation');
