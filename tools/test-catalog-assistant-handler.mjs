import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';

const source=stripTypeScriptTypes(await readFile(new URL('../supabase/functions/stage-catalog-assistant/index.ts',import.meta.url),'utf8'));
const origin='https://romakopeiko-cmyk.github.io';
const endpoint='https://example.invalid/functions/v1/stage-catalog-assistant';
let handler, authenticated=true, view=true, create=true, enabled=false, quota=true;
const providerCalls=[];
vm.runInNewContext(source,{
  URL,TextDecoder,AbortSignal,Response,
  Deno:{serve:fn=>{handler=fn;},env:{get:key=>({
    SUPABASE_URL:'https://production.example.invalid',SUPABASE_ANON_KEY:'fixture-anon',
    OPENAI_API_KEY:'fixture-openai',STAGE_CATALOG_AI_ENABLED:String(enabled)
  })[key]}},
  fetch:async (url,options)=>{
    if(url.endsWith('/auth/v1/user'))return Response.json({},{status:authenticated?200:401});
    if(url.endsWith('/rpc/has_permission')){
      assert.equal(options.headers.Authorization,'Bearer fixture-session');
      return Response.json(JSON.parse(options.body).permission_code==='assets.create'?create:view);
    }
    if(url.endsWith('/rpc/stage_consume_catalog_ai_slot'))return Response.json(quota);
    assert.equal(url,'https://api.openai.com/v1/responses');
    providerCalls.push(JSON.parse(options.body));
    return Response.json({output:[{content:[{type:'output_text',text:JSON.stringify({
      name:'Арка',category:'Декорації',description:'Арка для сцени',material:'Дерево',color:'',
      tags:['арка','сцена'],terms:['арка','декорац']
    })}]}]});
  }
});
const call=(body,{capability=false,sender=origin,authorization='Bearer fixture-session'}={})=>
  handler(new Request(endpoint+(capability?'?capability=1':''),{
    method:'POST',headers:{Origin:sender,Authorization:authorization},body:JSON.stringify(body)
  }));

assert.equal((await call({mode:'search',prompt:'арка'},{sender:'https://external.example.invalid'})).status,403);
assert.equal((await call({mode:'search',prompt:'арка'},{authorization:''})).status,401);
assert.equal((await (await call({},{capability:true})).json()).enabled,false);
assert.equal((await call({mode:'search',prompt:'арка'})).status,503);
enabled=true; authenticated=false;
assert.equal((await call({mode:'search',prompt:'арка'})).status,401);
authenticated=true; view=false;
assert.equal((await call({mode:'search',prompt:'арка'})).status,403);
view=true; create=false;
assert.equal((await call({mode:'draft',image:'data:image/jpeg;base64,YQ=='})).status,403);
assert.equal((await call({mode:'reference',image:'https://example.invalid/photo.jpg'})).status,400);
assert.equal(providerCalls.length,0);
assert.equal((await (await call({},{capability:true})).json()).enabled,true);
create=true; quota=false;
assert.equal((await call({mode:'search',prompt:'арка'})).status,429);
quota=true;
assert.equal((await (await call({mode:'draft',image:'data:image/jpeg;base64,YQ=='})).json()).name,'Арка');
assert.equal((await call({mode:'search',prompt:'арка'})).status,200);
assert.equal(providerCalls.at(-1).store,false);
assert.equal(providerCalls.length,2);
assert.deepEqual(providerCalls.at(-1).input,[{role:'user',content:[{type:'input_text',text:'арка'}]}]);
console.log('PASS AI capability, authorization, images, request scope and output');
