const {createServer} = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const {createHmac} = require('node:crypto');
const key=process.env.STAGE_LOCAL_AUTH_KEY;
if(!key?.startsWith('local-synthetic-')) throw new Error('Use a synthetic GoTrue secret');
const browserBundle=process.env.STAGE_LOCAL_SUPABASE_JS;
if(!browserBundle) throw new Error('Point STAGE_LOCAL_SUPABASE_JS to the pinned browser bundle');
const root=path.resolve(__dirname,'../..');
const base='http://127.0.0.1:19180';
const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
function jwt(role){
  const unsigned=encode({alg:'HS256',typ:'JWT'})+'.'+encode({role,exp:Math.floor(Date.now()/1000)+3600});
  return unsigned+'.'+createHmac('sha256',key).update(unsigned).digest('base64url');
}
const env={SUPABASE_URL:base,SUPABASE_ANON_KEY:jwt('anon'),SUPABASE_SERVICE_ROLE_KEY:jwt('service_role')};
const mails=[];
net.createServer(socket=>{
 let buf='',mail=null,data=false;
 const say=line=>socket.write(line+'\r\n');
 say('220 synthetic test SMTP');
 socket.on('data',chunk=>{
  buf+=chunk.toString();
  while(buf.includes('\r\n')){
   const pos=buf.indexOf('\r\n'),line=buf.slice(0,pos);buf=buf.slice(pos+2);
   if(data){
    if(line==='.'){mails.push(mail);data=false;say('250 queued');}
    else mail.raw+=line+'\r\n';
   }else if(/^EHLO|^HELO/i.test(line)) say('250 localhost');
   else if(/^MAIL FROM:/i.test(line)){mail={to:[],raw:''};say('250 ok');}
   else if(/^RCPT TO:/i.test(line)){mail.to.push(line.split(/[<>]/)[1]);say('250 ok');}
   else if(line==='DATA'){data=true;say('354 End with dot');}
   else if(line==='QUIT'){say('221 Bye');socket.end();}
   else say('250 ok');
  }
 });
}).listen(19181,'127.0.0.1');
let handler;
global.Deno={serve:callback=>handler=callback,env:{get:name=>env[name]}};
(async()=>{
 await import(path.join(root,'supabase/functions/stage-v2-invite/index.ts'));
 createServer(async (req,res)=>{
  try{
   const url=new URL(req.url,base);
   if(url.pathname==='/__synthetic_mail') return res.end(JSON.stringify(mails));
   if(url.pathname==='/supabase-js.js'){
    res.setHeader('Content-Type','text/javascript');
    return fs.createReadStream(browserBundle).pipe(res);
   }
   const auth=url.pathname.startsWith('/auth/v1/');
   const rest=url.pathname.startsWith('/rest/v1/');
   const edge=url.pathname==='/functions/v1/stage-v2-invite';
   if(auth||rest||edge){
    const body=[];for await(const buffer of req)body.push(buffer);
    const options={method:req.method,headers:req.headers,redirect:'manual',body:body.length?Buffer.concat(body):undefined};
    const response=edge?await handler(new Request(url,options)):await fetch(
      'http://127.0.0.1:'+(auth?'19183':'19184')+url.pathname.replace(auth?'/auth/v1/':'/rest/v1/','/')+url.search,options);
    res.writeHead(response.status,Object.fromEntries([...response.headers].filter(([name])=>!['connection','transfer-encoding','content-encoding'].includes(name))));
    return res.end(Buffer.from(await response.arrayBuffer()));
   }
   const file=path.resolve(root,'.'+(url.pathname==='/'?'/index.html':url.pathname));
   if(!file.startsWith(root+'/')||path.relative(root,file).split(path.sep).some(part=>part.startsWith('.'))||!fs.existsSync(file)){res.writeHead(404);return res.end();}
   const ext=path.extname(file);
   res.setHeader('Content-Type',({'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.webp':'image/webp','.png':'image/png','.webmanifest':'application/manifest+json'})[ext]||'text/plain');
   if(url.pathname==='/'){
    return res.end(fs.readFileSync(file,'utf8')
      .replace('https://xyjbhmoeczfzxplfvjtu.supabase.co',base)
      .replace(/sb_publishable_[\w-]+/,env.SUPABASE_ANON_KEY)
      .replace(/https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js[^"]+/,base+'/supabase-js.js'));
   }
   fs.createReadStream(file).pipe(res);
  }catch(error){console.error(error.message);if(!res.headersSent)res.writeHead(500);res.end();}
 }).listen(19180,'127.0.0.1',()=>console.log('Ready'));
})();
