import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const source = stripTypeScriptTypes(await readFile(new URL('../supabase/functions/stage-v1-invite/index.ts',import.meta.url),'utf8'));
const host = 'https://romakopeiko-cmyk.github.io';
const prod = 'https://xyjbhmoeczfzxplfvjtu.supabase.co';
const calls = [];
let handler,confirmed = false,allowed = true,rateLimited = false;
vm.runInNewContext(source,{
  URL,Response,
  Deno:{serve(fn){handler=fn;},env:{get:key=>({
    SUPABASE_URL:prod,SUPABASE_ANON_KEY:'fixture-anon',SUPABASE_SERVICE_ROLE_KEY:'fixture-service'
  })[key]}},
  fetch:async (url,options)=>{
    calls.push({url,options});
    if (url.endsWith('/user')) return new Response('{}');
    if (url.includes('/rest/v1/rpc/')) {
      if (!allowed) return new Response('{}',{status:403});
      return Response.json({email:'server@example.invalid',name:'Працівник',confirmed});
    }
    if (rateLimited) return new Response('{}',{status:429});
    return Response.json({});
  }
});

const request = (body,origin=host) => handler(new Request(host,{
  method:'POST',headers:{Origin:origin,Authorization:'Bearer fixture-user'},body:JSON.stringify(body)
}));
const initial = await request({email:' New@example.invalid ',name:'Новий',actions:['assets.view']});
assert.equal(initial.status,200);
assert.equal(new URL(calls.at(-1).url).searchParams.get('redirect_to'),host+'/stage-base/');
assert.deepEqual(JSON.parse(calls.at(-1).options.body),{email:'new@example.invalid',data:{full_name:'Новий'}});
assert.equal(calls.at(-2).options.headers.Authorization,'Bearer fixture-user');

const retry = {invitation_id:'fixture-id',email:'unsolicited@example.invalid'};
assert.equal((await request(retry)).status,200);
assert.deepEqual(JSON.parse(calls.at(-2).options.body),{p_id:retry.invitation_id});
assert.equal(JSON.parse(calls.at(-1).options.body).email,'server@example.invalid');
assert.equal(new URL(calls.at(-1).url).pathname,'/auth/v1/invite');

confirmed = true;
assert.equal((await request(retry)).status,200);
assert.equal(new URL(calls.at(-1).url).pathname,'/auth/v1/recover');
assert.equal(new URL(calls.at(-1).url).searchParams.get('redirect_to'),host+'/stage-base/');
rateLimited = true;
const throttled = await request(retry);
assert.equal(throttled.status,429);
assert.equal((await throttled.json()).code,'invitation_saved');
allowed = false;
assert.equal((await request(retry)).status,403);
assert(new URL(calls.at(-1).url).pathname.startsWith('/rest/v1/rpc/'));
const before = calls.length;
assert.equal((await request(retry,'http://localhost:3000')).status,403);
assert.equal(calls.length,before);
console.log('PASS invite Edge handler: Production URL, retry targets, throttling, rejected delegation and localhost');
