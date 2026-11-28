'use strict';

const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');

function fixture() {
  const id='00000000-0000-4000-8000-000000000061';
  const show='00000000-0000-4000-8000-000000000062';
  const store='00000000-0000-4000-8000-000000000063';
  const profile={id,full_name:'Тестовий працівник',job_title:'Реквізитор',role_id:'staff',is_admin:false};
  const rows={
    profiles:[profile],roles:[{code:'employee',name:'Працівник'}],
    shows:[{id:show,name:'Тестове шоу',status:'active',description:'Опис шоу'}],
    warehouses:[{id:store,name:'Тестовий склад',address:'Сценічна 1'}],
    stage_tasks:[{id:41,owner_id:id,title:'Підготувати декорації',description:'Перевірити комплектність',priority:'high',status:'doing'}],
    stage_task_history:[{changes:{before:null},created_at:'2026-11-28T15:00:00Z'}],
    stage_task_steps:[{id:1,task_id:41,title:'Зібрати частини',is_done:false}],
    stage_task_comments:[],
    notifications:[{id:1,title:'Нове сповіщення',message:'Доступний каталог',created_at:'2026-11-28T15:00:00Z',is_read:false}]
  };
  const files=[];
  function from(table) {
    let list=rows[table]||[],patch=null,one=false;
    const chain={
      select(){return this;},order(){return this;},limit(){return this;},range(){return this;},
      eq(key,value){if(key in (list[0]||{})) list=list.filter(row=>row[key]===value);return this;},
      single(){one=true;return this;},maybeSingle(){one=true;return this;},
      update(value){patch=value;return this;},
      insert(value){
        const added=(Array.isArray(value)?value:[value]).map((item,index)=>({
          ...item,id:table==='stage_tasks'?42:rows[table].length+index+1,owner_id:id,author_id:id,
          status:'planned',created_at:'2026-11-28T15:00:00Z'
        }));
        rows[table].push(...added);
        list=added;
        return this;
      },
      then(resolve,reject){
        if(patch) list.forEach(row=>Object.assign(row,patch));
        return Promise.resolve({data:one?list[0]:list,error:null}).then(resolve,reject);
      }
    };
    return chain;
  }
  window.supabase={createClient:()=>({
    auth:{getSession:async()=>({data:{session:{user:{id,email:'fixture@example.invalid'}}}})},
    rpc:async name=>({data:name==='has_permission'?true:name==='stage_list_reservations'?{reservations:[]}:name==='stage_import_catalog_page'?[]:false}),
    from,
    storage:{from:()=>({
      list:async prefix=>({data:files.filter(file=>file.prefix===prefix)}),
      upload:async path=>{files.push({name:path.split('/').at(-1),prefix:path.split('/').slice(0,2).join('/')});return {data:{}}},
      download:async()=>({data:new Blob(['fixture'])})
    })}
  })};
}

async function test() {
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
  try {
    for(const width of [320,390,834,1440]){
      const page=await browser.newPage({viewport:{width,height:800},isMobile:width<600,hasTouch:width<=834});
      const errors=[];
      page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/supabase.js',r=>r.fulfill({contentType:'application/javascript',body:`(${fixture.toString()})()`}));
      await page.goto(process.env.STAGE_TEST_URL||'http://127.0.0.1:18827/');
      await page.getByText('Підготувати декорації',{exact:true}).click();
      const card=page.getByRole('dialog',{name:'Підготувати декорації'});
      await card.getByLabel('Зібрати частини').check();
      await card.getByText('1 з 1',{exact:true}).waitFor();
      await card.getByText('＋ Додати пункт',{exact:true}).click();
      await card.getByLabel('Новий пункт').fill('Упакувати декорації');
      await card.getByRole('button',{name:'Додати',exact:true}).click();
      await card.getByLabel('Упакувати декорації').waitFor();
      await card.getByText('＋ Додати коментар',{exact:true}).click();
      await card.getByLabel('Написати коментар').fill('Перевірив комплектність');
      await card.getByRole('button',{name:'Надіслати',exact:true}).click();
      await card.getByText('Перевірив комплектність',{exact:true}).waitFor();
      await card.getByLabel('Додати фото або документ').setInputFiles({name:'Схема.pdf',mimeType:'application/pdf',buffer:Buffer.from('fixture')});
      await card.getByRole('button',{name:'Схема.pdf'}).waitFor();
      await card.getByText('Історія змін',{exact:true}).click();
      await card.getByText('Створено',{exact:false}).waitFor();
      await card.getByRole('button',{name:'Завершити',exact:true}).click();
      await card.waitFor({state:'hidden'});
      await page.getByRole('button',{name:'Виконані',exact:true}).click();
      await page.getByRole('main').getByText('Підготувати декорації',{exact:true}).waitFor();
      await page.getByRole('button',{name:'Календар',exact:true}).click();
      await page.getByRole('button',{name:'Місяць',exact:true}).click();
      await page.getByRole('button',{name:'Нове завдання',exact:true}).click();
      const editor=page.getByRole('dialog');
      await editor.getByLabel('Назва',{exact:true}).fill('Нове завдання з вкладенням');
      await editor.getByRole('button',{name:'Додати пункт'}).click();
      await editor.getByLabel('Пункт чекліста').fill('Підготувати кріплення');
      await editor.getByLabel('Додати вкладення').setInputFiles({
        name:'Інструкція.pdf',mimeType:'application/pdf',buffer:Buffer.from('fixture')
      });
      await editor.getByRole('button',{name:'Створити завдання',exact:true}).click();
      await editor.waitFor({state:'hidden'});
      await page.getByRole('button',{name:'Список',exact:true}).click();
      await page.getByText('Нове завдання з вкладенням',{exact:true}).click();
      await card.waitFor({state:'hidden'});
      const created=page.getByRole('dialog',{name:'Нове завдання з вкладенням'});
      await created.getByLabel('Підготувати кріплення').waitFor();
      await created.getByRole('button',{name:'Інструкція.pdf'}).waitFor();
      await created.getByRole('button',{name:'Закрити завдання'}).click();

      await page.getByRole('navigation').getByRole('button',{name:'Шоу'}).click();
      await page.getByRole('button',{name:/Тестове шоу/}).click();
      await page.getByText('Опис шоу',{exact:true}).waitFor();
      await page.getByRole('button',{name:'← Шоу'}).click();
      await page.getByRole('button',{name:'Склади',exact:true}).click();
      await page.getByRole('button',{name:/Тестовий склад/}).click();
      await page.getByText('Сценічна 1',{exact:true}).waitFor();
      await page.getByRole('button',{name:'Переглянути майно'}).click();
      await page.getByRole('button',{name:'Склад: Тестовий склад'}).waitFor();

      await page.getByRole('navigation').getByRole('button',{name:'Профіль'}).click();
      await page.locator('.stage-profile-identity').getByText('Реквізитор',{exact:true}).waitFor();
      await page.getByRole('main').getByRole('button',{name:'Сповіщення'}).click();
      await page.getByRole('button',{name:'Непрочитані'}).click();
      await page.getByRole('button',{name:'Позначити прочитаним'}).click();
      await page.getByText('Непрочитаних сповіщень немає.').waitFor();
      await page.getByRole('button',{name:'Сканувати QR або знайти за номером'}).click();
      await page.getByRole('heading',{name:'Сканер QR-кодів'}).waitFor();
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
      assert.equal(await page.evaluate(()=>getComputedStyle(document.body).backgroundColor),'rgb(9, 9, 9)');
      assert.deepEqual(errors,[]);
      await page.close();
    }
  } finally {await browser.close();}
  console.log('PASS BRAND MASTER workflow on 320, 390, 834 and 1440px');
}

test().catch(error=>{console.error(error);process.exitCode=1;});
