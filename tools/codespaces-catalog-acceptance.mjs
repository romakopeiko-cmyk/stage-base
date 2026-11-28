import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {readFile, writeFile} from 'node:fs/promises';
import {resolve, sep, extname} from 'node:path';
import {Readable} from 'node:stream';

const upstream = 'http://127.0.0.1:54321';
const anon = process.env.ANON_KEY ?? process.env.PUBLISHABLE_KEY;
const service = process.env.SERVICE_ROLE_KEY;
assert(anon, 'Local publishable API key is missing');
const domain=process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN;
assert(domain && /^[a-z0-9.-]+$/i.test(domain));

const fixtureId = {
  show:'00000000-0000-4000-8000-000000005001',
  warehouse:'00000000-0000-4000-8000-000000005002',
  asset:'00000000-0000-4000-8000-000000005003'
};
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS5UAAAAASUVORK5CYII=','base64');

async function api(path,{method='GET',token,body,type}={}){
  const headers = {apikey:token===service?service:anon};
  if(token) headers.Authorization=`Bearer ${token}`;
  const json=body !== undefined && !Buffer.isBuffer(body);
  if(body!==undefined) headers['Content-Type']=type ?? (json?'application/json':'application/octet-stream');
  return fetch(upstream+path,{method,headers,body:json?JSON.stringify(body):body,redirect:'error'});
}
async function ok(path,options){
  const response=await api(path,options);
  assert(response.ok,`${options?.method??'GET'} ${path.split('/').slice(0,4).join('/')} HTTP ${response.status}`);
  return response;
}
async function seedUser(prefix){
  const email=`${prefix}-${randomUUID()}@example.invalid`;
  const password=randomUUID()+randomUUID();
  const user=await (await ok('/auth/v1/admin/users',{method:'POST',token:service,body:{email,password,email_confirm:true}})).json();
  assert.match(user.id,/^[0-9a-f-]{36}$/);
  const login=await (await ok('/auth/v1/token?grant_type=password',{method:'POST',body:{email,password}})).json();
  assert(login.access_token);
  return {id:user.id,email,password,token:login.access_token};
}
async function prepare(root,plaintext){
  assert(service?.startsWith('eyJ'),'Local service-role JWT is missing');
  for(const bucket of ['asset-photos','asset-documents','stage-recovery']) {
    await ok('/storage/v1/bucket',{method:'POST',token:service,body:{id:bucket,name:bucket,public:false}});
  }

  const original=await readFile(plaintext);
  const recovery='/stage-recovery/restored-photo';
  await ok('/storage/v1/object'+recovery,{method:'POST',token:service,body:original});
  try {
    assert.deepEqual(Buffer.from(await (await ok('/storage/v1/object/authenticated'+recovery,{token:service})).arrayBuffer()),original);
  } finally {
    await ok('/storage/v1/object/stage-recovery',{method:'DELETE',token:service,body:{prefixes:['restored-photo']}});
  }
  console.log('PASS encrypted file recovery and byte-for-byte Storage readback');

  const uploader=await seedUser('uploader');
  const outsider=await seedUser('outsider');
  const {show,warehouse,asset}=fixtureId;
  const sql=`
    insert into public.roles(code,name) values ('creative_producer','Test administrator'),('employee','Test worker');
    insert into public.profiles(id,full_name,role_id,is_admin,is_active)
      select '${uploader.id}','Test administrator',id,true,true from public.roles where code='creative_producer';
    insert into public.profiles(id,full_name,role_id,is_admin,is_active)
      select '${outsider.id}','Test worker',id,false,true from public.roles where code='employee';
    insert into public.permissions(code,name,module)
      select code,code,'fixture' from unnest(array['assets.view','assets.create','assets.edit','assets.photos','team.invite','team.permissions']) code;
    insert into public.role_permissions(role_id,permission_id)
      select r.id,p.id from public.roles r cross join public.permissions p where r.code='creative_producer' or p.code in ('assets.view','assets.photos');
    insert into public.shows(id,name) values ('${show}','Тестове шоу');
    insert into public.warehouses(id,name) values ('${warehouse}','Тестовий склад');
    insert into public.assets(id,name,inventory_number,warehouse_id,show_id,original_show_id,created_by)
      values ('${asset}','Тестовий реквізит','PREVIEW-01','${warehouse}','${show}','${show}','${uploader.id}');
  `;
  execFileSync('docker',['exec','-i','supabase_db_stage-catalog-acceptance','psql','-Xq','-U','postgres','-v','ON_ERROR_STOP=1'],{input:sql,stdio:['pipe','ignore','inherit']});
  const path=asset+'/'+randomUUID();
  const photo='/asset-photos/'+path;
  await ok('/storage/v1/object'+photo,{method:'POST',token:uploader.token,type:'image/png',body:png});
  await ok('/rest/v1/asset_photos',{method:'POST',token:uploader.token,body:{asset_id:asset,storage_path:path}});
  const download='/storage/v1/object/authenticated'+photo;
  assert.deepEqual(Buffer.from(await (await ok(download,{token:uploader.token})).arrayBuffer()),png);
  for(const token of [undefined,outsider.token]) {
    const denied=await api(download,{token});
    assert([400,401,403,404].includes(denied.status),`Storage unexpectedly returned ${denied.status}`);
  }
  console.log('PASS synthetic photo upload, registration, direct read, and out-of-scope denial');
  await writeFile(resolve(root,'private/synthetic-login'),`Synthetic PWA account: ${uploader.email}\nPassword: ${uploader.password}\n`,{mode:0o600});
  await writeFile(resolve(root,'version'),'2.2.2\n');
}
function serve(root){
  assert(root?.startsWith('/tmp/stage-catalog-acceptance.'));
  const types={'.js':'application/javascript','.html':'text/html; charset=utf-8','.webmanifest':'application/manifest+json','.svg':'image/svg+xml','.png':'image/png'};
  const server=createServer(async(req,res)=>{
    try {
      const url=new URL(req.url,'http://localhost');
      const path=decodeURIComponent(url.pathname);
      if (/^\/(auth|rest|storage)\/v1\//.test(path)) {
        if (/^\/(auth\/v1\/(admin|invite|signup)|storage\/v1\/.*stage-recovery)/.test(path)) {
          res.writeHead(404).end();return;
        }
        const headers={...req.headers};
        delete headers.host; delete headers.connection; delete headers['accept-encoding'];
        const result=await fetch(upstream+url.pathname+url.search,{
          method:req.method,headers,body:['GET','HEAD'].includes(req.method)?undefined:req,
          duplex:'half',redirect:'manual'
        });
        res.writeHead(result.status,{
          'Content-Type':result.headers.get('Content-Type') ?? 'application/octet-stream',
          'Cache-Control':'no-store'
        });
        if(result.body) Readable.fromWeb(result.body).pipe(res);else res.end();
        return;
      }
      const version=(await readFile(resolve(root,'version'),'utf8')).trim();
      assert(['2.2.2','2.2.3'].includes(version));
      const base=resolve(root,version);
      const file=resolve(base,'.'+(path==='/'?'/index.html':path));
      if(!file.startsWith(base+sep)){res.writeHead(404).end();return;}
      let content=await readFile(file);
      if(file.endsWith('/index.html')){
        const html=content.toString().replace(/window\.supabase\.createClient\(\s*'[^']+'\s*,\s*'[^']+'\s*\)/,
          `window.supabase.createClient(window.location.origin,${JSON.stringify(anon)})`);
        assert(!html.includes('xyjbhmoeczfzxplfvjtu.supabase.co'),'Production API remained in preview');
        content=html;
      }
      res.writeHead(200,{'Content-Type':types[extname(file)]??'application/octet-stream','Cache-Control':'no-store'});
      res.end(content);
    }catch{if(!res.headersSent)res.writeHead(404);res.end();}
  });
  server.listen(4173,'0.0.0.0');
}

const [mode,root,plain]=process.argv.slice(2);
if(mode==='prepare') await prepare(root,plain);
else if(mode==='serve') serve(process.env.STAGE_PREVIEW_ROOT);
else throw Error('Expected prepare or serve');
