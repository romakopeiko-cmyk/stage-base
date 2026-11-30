import assert from 'node:assert/strict';
import { composeStageMail } from '../supabase/functions/_shared/stage-mail.ts';

const link=new URL('https://romakopeiko-cmyk.github.io/stage-base/#asset-archive=synthetic&key=test');
const mail=composeStageMail({
  recipient:'Тест <script>',subject:'Погодження',body:'Майно & документи',action:'Відкрити',
  url:link,footer:'Лист діє до погодження'
});
assert.match(mail.html,/&lt;script&gt;/);
assert.match(mail.html,/synthetic&amp;key=test/);
assert.match(mail.text,/synthetic&key=test/);
assert.throws(()=>composeStageMail({url:new URL('http://example.invalid')}));
console.log('PASS branded email HTML, text fallback, escaping and HTTPS');

const env = new Map([
  ['STAGE_ARCHIVE_MAIL_WORKER_TOKEN','synthetic-worker'],
  ['SUPABASE_URL','https://xyjbhmoeczfzxplfvjtu.supabase.co'],
  ['SUPABASE_SERVICE_ROLE_KEY','synthetic-service-role'],
  ['STAGE_MAIL_FROM','no-reply@example.invalid'],
  ['STAGE_MAIL_RESEND_API_KEY','synthetic-provider']
]);
const job = {
  id:'00000000-0000-4000-8100-000000000031',lease:'synthetic-lease',
  token:'00000000-0000-4000-8100-00000000003200000000-0000-4000-8100-000000000033',
  email:'approver@example.invalid',name:'Реквізит & декорації',recipient:'Тестовий погоджувач'
};
const fetchOriginal = globalThis.fetch;
let handle;
let deliveryStatus = 202;
let claimed = 0;
let finalized;
globalThis.Deno = {env:{get:key=>env.get(key)},serve:handler=>{handle=handler;}};
globalThis.fetch = async (input, options) => {
  const url = new URL(input);
  const body = JSON.parse(options.body);
  if (url.hostname === 'api.resend.com') {
    assert.equal(options.headers.Authorization,'Bearer synthetic-provider');
    assert.deepEqual(body.to,[job.email]);
    assert.match(body.from,/Stage Base.*<no-reply@example.invalid>/);
    assert.match(body.html,/Тестовий погоджувач/);
    assert.match(body.html,/Реквізит &amp; декорації/);
    const action = new URL(body.text.match(/https:\/\/[^\s]+/)[0]);
    const params = new URLSearchParams(action.hash.slice(1));
    assert.equal(action.origin,'https://romakopeiko-cmyk.github.io');
    assert.equal(action.pathname,'/stage-base/');
    assert.equal(params.get('asset-archive'),job.id);
    assert.equal(params.get('key'),job.token);
    assert.equal(action.search,'');
    return new Response(null,{status:deliveryStatus});
  }
  assert.equal(url.hostname,'xyjbhmoeczfzxplfvjtu.supabase.co');
  assert.equal(options.headers.Authorization,'Bearer synthetic-service-role');
  if(url.pathname==='/rest/v1/rpc/stage_claim_asset_archive_mail'){
    claimed++;
    return Response.json([job]);
  }
  assert.equal(url.pathname,'/rest/v1/rpc/stage_finish_asset_archive_mail');
  finalized = body;
  return Response.json(true);
};

try{
  await import('../supabase/functions/stage-asset-archive-mail/index.ts');
  const request = headers=>new Request('https://worker.example.invalid/',{method:'POST',headers});
  assert.equal((await handle(request({}))).status,403);
  assert.equal(claimed,0);
  const authorization = {Authorization:'Bearer synthetic-worker'};
  env.delete('STAGE_MAIL_RESEND_API_KEY');
  assert.equal((await handle(request(authorization))).status,503);
  assert.equal(claimed,0);
  env.set('STAGE_MAIL_RESEND_API_KEY','synthetic-provider');
  assert.deepEqual(await (await handle(request(authorization))).json(),{processed:1,sent:1});
  assert.deepEqual(finalized,{p_request:job.id,p_lease:job.lease,p_sent:true});
  deliveryStatus = 429;
  assert.deepEqual(await (await handle(request(authorization))).json(),{processed:1,sent:0});
  assert.deepEqual(finalized,{p_request:job.id,p_lease:job.lease,p_sent:false});
  console.log('PASS archive email worker, test delivery, link routing and retry state');
} finally {
  globalThis.fetch = fetchOriginal;
  delete globalThis.Deno;
}
