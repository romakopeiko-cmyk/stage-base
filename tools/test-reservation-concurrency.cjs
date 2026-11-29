'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const container=process.env.STAGE_TEST_PG_CONTAINER;
const template=process.env.STAGE_TEST_PG_DATABASE;
assert(container&&template,'Specify the Docker container and empty local database with Stage Base migrations');
const db='stage_reservation_test_'+process.pid;
const docker=(args,options={})=>execFileSync('docker',args,{encoding:'utf8',...options});
const sql=(database,input)=>docker(['exec','-i',container,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d',database],{input});
const id=value=>'00000000-0000-4000-8000-'+String(value).padStart(12,'0');
const [first,second,show,warehouse,asset,r1,r2]=Array.from({length:7},(_,i)=>id(9101+i));

function session() {
  const process=spawn('docker',['exec','-i',container,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d',db]);
  let output='',errors='';
  process.stdout.on('data',chunk=>{output+=chunk;});
  process.stderr.on('data',chunk=>{errors+=chunk;});
  const finished=new Promise((resolve,reject)=>{
    process.once('error',reject);
    process.once('close',code=>resolve({code,output,errors}));
  });
  return {process,finished,output:()=>output};
}

async function until(check) {
  const stop=Date.now()+8000;
  while(Date.now()<stop){
    if(check()) return;
    await delay(100);
  }
  throw new Error('Timed out waiting for isolated approval transactions');
}

function approval(actor,reservation) {
  return `begin;
    set local statement_timeout='15s';
    set local role authenticated;
    set local request.jwt.claim.sub='${actor}';
    select public.stage_decide_reservation('${reservation}',true,null);
    \\echo approved
  `;
}

async function test() {
  assert.equal(sql(template,'select count(*) from auth.users;').trim(),'0','Template must contain no Auth accounts');
  assert.equal(sql(template,'select count(*) from public.assets;').trim(),'0','Template must contain no assets');
  docker(['exec',container,'createdb','-U','postgres','-T',template,db]);
  let a,b;
  try{
    sql(db,`insert into auth.users(id,email) values ('${first}','approval-one@example.invalid'),('${second}','approval-two@example.invalid');
      insert into public.roles(code,name) values ('executive_producer','Test producer') on conflict(code) do nothing;
      insert into public.profiles(id,full_name,role_id,is_active)
        select u.id,'Test approver',r.id,true from auth.users u cross join public.roles r where r.code='executive_producer';
      insert into public.permissions(code,name,module) values ('reservations.approve','Approve','reservations') on conflict(code) do nothing;
      insert into public.role_permissions(role_id,permission_id)
        select r.id,p.id from public.roles r cross join public.permissions p
        where r.code='executive_producer' and p.code='reservations.approve' on conflict do nothing;
      insert into public.shows(id,name,status) values ('${show}','Test show','active');
      insert into public.warehouses(id,name) values ('${warehouse}','Test warehouse');
      insert into public.assets(id,name,inventory_number,warehouse_id,show_id,original_show_id,tracking_type,condition,quantity)
        values ('${asset}','Test item','CONCURRENCY-1','${warehouse}','${show}','${show}','individual','good',1);
      insert into public.reservations(id,show_id,requested_by,responsible_id,start_date,end_date,status)
        values ('${r1}','${show}','${first}','${first}',now(),now()+interval '1 day','pending'),
               ('${r2}','${show}','${second}','${second}',now(),now()+interval '1 day','pending');
      insert into public.reservation_items(reservation_id,asset_id,quantity) values ('${r1}','${asset}',1),('${r2}','${asset}',1);
    `);
    a=session();
    a.process.stdin.write(approval(first,r1)+'\n');
    await until(()=>a.output().includes('approved'));
    b=session();
    b.process.stdin.end("set application_name='stage_concurrent_approval';\n"+approval(second,r2)+'commit;\n');
    await until(()=>sql(db,`select exists(select 1 from pg_stat_activity
      where datname=current_database() and application_name='stage_concurrent_approval' and cardinality(pg_blocking_pids(pid))>0);`).trim()==='t');
    a.process.stdin.end('commit;\n');
    const [winner,loser]=await Promise.all([a.finished,b.finished]);
    assert.equal(winner.code,0,winner.errors);
    assert.notEqual(loser.code,0);
    assert.match(loser.errors,/Майно вже заброньоване/);
    assert.equal(sql(db,"select count(*) from public.reservations where status='approved';").trim(),'1');
    assert.equal(sql(db,`select status from public.reservations where id='${r2}';`).trim(),'pending');
    console.log('PASS concurrent approval: one reservation approved for one physical item');
  }finally{
    a?.process.kill();
    b?.process.kill();
    docker(['exec',container,'dropdb','-U','postgres','--force',db]);
  }
}

test().catch(error=>{console.error(error);process.exitCode=1;});
