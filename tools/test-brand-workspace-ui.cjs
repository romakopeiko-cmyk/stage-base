'use strict';

const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');

function fixture(board=false) {
  const id='00000000-0000-4000-8000-000000000061';
  const show='00000000-0000-4000-8000-000000000062';
  const store='00000000-0000-4000-8000-000000000063';
  const worker='00000000-0000-4000-8000-000000000064';
  const asset='00000000-0000-4000-8000-000000000065';
  const profile={id,full_name:'Тестовий працівник',job_title:'Реквізитор',role_id:'staff',is_admin:false};
  const rows={
    profiles:[profile],roles:[{code:'employee',name:'Працівник'}],
    shows:[{id:show,name:'Тестове шоу',status:'active',description:'Опис шоу'}],
    warehouses:[{id:store,name:'Тестовий склад',address:'Сценічна 1'}],
    stage_tasks:[{id:41,owner_id:id,title:'Підготувати декорації',description:'Перевірити комплектність',priority:'high',status:board?'planned':'doing'}],
    assets:[{id:asset,name:'Тестова арка для завдання',inventory_number:'LINK-ASSET-1',tracking_type:'set',
      warehouse_id:store,show_id:show,location_type:'warehouse',is_archived:false,condition:'good',quantity:1,unit:'компл.'}],
    stage_task_assets:[],stage_show_phases:[],stage_show_files:[],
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
          ...item,id:table==='stage_tasks'?43:rows[table].length+index+1,owner_id:id,author_id:id,
          status:'planned',created_at:'2026-11-28T15:00:00Z'
        }));
        rows[table].push(...added);
        list=added;
        return this;
      },
      then(resolve,reject){
        if(patch && table==='stage_tasks'&&window.rejectNextTaskMove){
          window.rejectNextTaskMove=false;
          return Promise.resolve({data:null,error:{code:'42501',message:'Сервер відхилив зміну'}}).then(resolve,reject);
        }
        if(patch) list.forEach(row=>Object.assign(row,patch));
        return Promise.resolve({data:one?list[0]:list,error:null}).then(resolve,reject);
      }
    };
    return chain;
  }
  const rpcResults={
    has_permission:true,stage_list_reservations:{reservations:[]},stage_import_catalog_page:[],
    stage_catalog_favorites:[],stage_catalog_stock_now:[],
    stage_list_stock:{can_transfer:true,approved:[],outstanding:[]},
    stage_warehouse_inventory:{can_create:true,sessions:[],items:[]},
    stage_list_repairs:{can_report:true,repairs:[]},
    stage_task_capabilities:{'tasks.read':true,'tasks.create':true,'tasks.edit':true,'tasks.status':true,'tasks.assign':false},
    stage_task_party_options:[{id,name:profile.full_name},{id:worker,name:'Виконавець'},
      {id:'00000000-0000-4000-8000-000000000067',name:'Постановник з довгим подвійним прізвищем'}]
  };
  window.supabase={createClient:()=>({
    auth:{getSession:async()=>({data:{session:{user:{id,email:'fixture@example.invalid'}}}})},
    rpc:async (name,options)=>{
      if(name==='stage_save_show' || name==='stage_save_warehouse'){
        const isShow=name==='stage_save_show';
        const list=rows[isShow?'shows':'warehouses'];
        const existing=list.find(row=>row.id===options.p_id);
        const id=existing?.id||'00000000-0000-4000-8000-000000000066';
        const patch={id,name:options.p_name,description:options.p_description,cover_url:options.p_cover_url,
          revision:(existing?.revision??-1)+1};
        if(isShow) Object.assign(patch,{status:options.p_status==='planned'?'paused':options.p_status,
          is_planned:options.p_status==='planned',venue:options.p_venue,starts_on:options.p_starts,ends_on:options.p_ends});
        else Object.assign(patch,{kind:options.p_kind,address:options.p_address,is_active:true});
        if(existing) Object.assign(existing,patch); else list.push(patch);
        return {data:id};
      }
      if(name==='stage_assign_task_with_issuer'){
        const task={id:rows.stage_tasks.at(-1).id+1,title:options.p_title,description:options.p_description,
          owner_id:options.p_assignee,assigned_by:options.p_issuer,created_by:id,show_id:options.p_show,
          priority:options.p_priority,status:options.p_assignee===options.p_issuer?'planned':options.p_show?'review':'doing'};
        rows.stage_tasks.push(task);
        return {data:task.id};
      }
      if(name==='stage_task_participants'){
        const name=id=>rpcResults.stage_task_party_options.find(person=>person.id===id)?.name;
        return {data:rows.stage_tasks.filter(task=>options.p_tasks.includes(task.id)).map(task=>({
          task_id:task.id,assignee_name:name(task.owner_id),issuer_name:name(task.assigned_by||task.owner_id),creator_name:name(task.created_by)
        }))};
      }
      if(name==='stage_save_show_phases'){
        const show=rows.shows.find(row=>row.id===options.p_show);
        rows.stage_show_phases=options.p_phases.map(phase=>({...phase,show_id:show.id}));
        return {data:show.revision=(show.revision??0)+1};
      }
      if(name==='stage_register_show_file'){
        rows.stage_show_files.push({show_id:options.p_show,name:options.p_name,
          storage_path:options.p_path,bytes:options.p_bytes});
        return {data:'fixture-file-id'};
      }
      if(name==='stage_decide_team_task'){
        rows.stage_tasks.find(task=>task.id===options.p_task).status='done';
        return {data:null};
      }
      return {data:rpcResults[name]??false};
    },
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
    for(const width of (process.env.STAGE_WIDTHS||'320,390,834,1440').split(',').map(Number)){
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
      await page.getByRole('button',{name:'Нове завдання',exact:true}).click();
      const taskForm=page.getByRole('dialog',{name:'Створити завдання'});
      await taskForm.locator('select[name=show]').selectOption({label:'Тестове шоу'});
      await taskForm.locator('#task-person-recipient').click();
      await taskForm.getByRole('searchbox',{name:'Пошук працівника · Кому'}).fill('вико');
      await taskForm.getByRole('button',{name:'Виконавець',exact:true}).click();
      await taskForm.getByLabel('Назва',{exact:true}).fill('Командне завдання');
      await taskForm.getByRole('button',{name:'Створити завдання',exact:true}).click();
      await page.locator('.task-filter-panel summary').click();
      await page.locator('#task-scope').selectOption('team');
      await page.locator('.task-card').getByText('Підготувати декорації',{exact:true}).waitFor({state:'hidden'});
      await page.getByLabel('Шоу',{exact:true}).selectOption({label:'Тестове шоу'});
      await page.getByRole('main').getByText('Командне завдання',{exact:true}).click();
      await page.getByRole('dialog',{name:'Командне завдання'}).getByRole('button',{name:'Перевірити результат'}).click();
      await page.getByRole('dialog').getByRole('button',{name:'Зберегти'}).click();
      await page.getByRole('button',{name:'Виконані',exact:true}).click();
      await page.getByRole('main').getByText('Командне завдання',{exact:true}).waitFor();
      await page.getByRole('button',{name:'Календар',exact:true}).click();
      await page.getByRole('button',{name:'Місяць',exact:true}).click();
      await page.getByRole('button',{name:'Нове завдання',exact:true}).click();
      const editor=page.getByRole('dialog');
      await editor.locator('#task-person-issuer').click();
      await editor.getByRole('searchbox',{name:'Пошук працівника · Від кого'}).fill('ДОВГИМ');
      await editor.getByRole('button',{name:'Постановник з довгим подвійним прізвищем'}).click();
      await editor.getByLabel('Назва',{exact:true}).fill('Нове завдання з вкладенням');
      await editor.getByRole('button',{name:'Додати пункт'}).click();
      await editor.getByLabel('Пункт чекліста').fill('Підготувати кріплення');
      await editor.getByLabel('Додати вкладення').setInputFiles({
        name:'Інструкція.pdf',mimeType:'application/pdf',buffer:Buffer.from('fixture')
      });
      await editor.getByRole('button',{name:'Створити завдання',exact:true}).click();
      await editor.waitFor({state:'hidden'});
      await page.getByRole('button',{name:'Список',exact:true}).click();
      await page.getByRole('button',{name:'Поставлені мною',exact:true}).click();
      await page.getByText('Нове завдання з вкладенням',{exact:true}).waitFor({state:'hidden'});
      if(!await page.locator('#task-scope').isVisible()) await page.locator('.task-filter-panel summary').click();
      await page.locator('#task-scope').selectOption('created');
      await page.getByText('Нове завдання з вкладенням',{exact:true}).click();
      await card.waitFor({state:'hidden'});
      const created=page.getByRole('dialog',{name:'Нове завдання з вкладенням'});
      await created.getByText('Автор запису',{exact:true}).waitFor();
      await created.getByLabel('Підготувати кріплення').waitFor();
      await created.getByRole('button',{name:'Інструкція.pdf'}).waitFor();
      await created.getByRole('button',{name:'Закрити завдання'}).click();
      await page.getByRole('button',{name:'Сканувати QR або знайти за номером'}).click();
      await page.locator('#asset-lookup [name=code]').fill('LINK-ASSET-1');
      await page.getByRole('button',{name:'Знайти',exact:true}).click();
      await page.getByRole('button',{name:'Відкрити картку майна'}).click();
      await page.getByRole('button',{name:'Додати в завдання'}).click();
      await page.getByRole('dialog').locator('select[name=task]').selectOption({label:'SB-043 · Нове завдання з вкладенням'});
      await page.getByRole('dialog').getByRole('button',{name:'Додати майно',exact:true}).click();
      await page.getByRole('dialog').waitFor({state:'hidden'});
      await page.getByRole('navigation').getByRole('button',{name:'Завдання'}).click();
      await page.getByText('Нове завдання з вкладенням',{exact:true}).click();
      await created.getByRole('button',{name:/Тестова арка для завдання/}).click();
      await page.getByRole('heading',{name:'Тестова арка для завдання'}).waitFor();

      await page.getByRole('navigation').getByRole('button',{name:'Шоу'}).click();
      await page.getByRole('button',{name:'Додати шоу'}).click();
      const locationForm=page.locator('dialog .location-editor');
      await locationForm.locator('[name=name]').fill('Нова вистава');
      await locationForm.locator('[name=venue]').fill('Тестова локація');
      await locationForm.locator('[name=starts]').fill('2027-01-18');
      await locationForm.getByRole('button',{name:'Зберегти'}).click();
      await page.getByRole('heading',{name:'Нова вистава',exact:true}).waitFor();
      await page.locator('#location-edit').click();
      await locationForm.locator('[name=name]').fill('Вистава після редагування');
      await locationForm.getByRole('button',{name:'Зберегти'}).click();
      await page.getByRole('heading',{name:'Вистава після редагування',exact:true}).waitFor();
      await page.getByRole('button',{name:'← Шоу'}).click();
      await page.locator('.catalog-location-card').filter({hasText:'Тестове шоу'}).click();
      await page.getByText('Опис шоу',{exact:true}).waitFor();
      await page.getByRole('button',{name:'Редагувати графік'}).click();
      const phases=page.getByRole('dialog');
      await phases.locator('[name=setup_start]').fill('2027-01-19');
      await phases.getByRole('button',{name:'Зберегти',exact:true}).click();
      await phases.getByRole('alert').getByText(/Вкажіть обидві дати/).waitFor();
      await phases.locator('[name=setup_end]').fill('2027-01-20');
      await phases.getByRole('button',{name:'Зберегти',exact:true}).click();
      await phases.waitFor({state:'hidden'});
      await page.locator('.show-phase-line li[data-phase-state=planned]').filter({hasText:'Монтаж'}).waitFor();
      const addShowFile=page.locator('#show-add-file');
      const fileHeading=page.locator('[data-show-file-count]');
      if(!await addShowFile.isVisible()) await fileHeading.click();
      await addShowFile.click();
      await page.getByRole('dialog').locator('[name=file]').setInputFiles({
        name:'План монтажу.pdf',mimeType:'application/pdf',buffer:Buffer.from('fixture')
      });
      await page.getByRole('dialog').getByRole('button',{name:'Зберегти',exact:true}).click();
      const showFile=page.getByRole('button',{name:/План монтажу\.pdf/});
      await page.getByRole('dialog').waitFor({state:'hidden'});
      if(!await showFile.isVisible()) await fileHeading.click();
      await showFile.waitFor();
      const [download]=await Promise.all([page.waitForEvent('download'),showFile.click()]);
      assert.equal(download.suggestedFilename(),'План монтажу.pdf');
      await page.getByRole('button',{name:'← Шоу'}).click();
      await page.getByRole('button',{name:'Склади',exact:true}).click();
      await page.getByRole('button',{name:'Додати склад'}).click();
      await locationForm.locator('[name=name]').fill('Новий склад');
      await locationForm.locator('[name=kind]').selectOption('mobile');
      await locationForm.locator('[name=address]').fill('Вулиця тестова 1');
      await locationForm.getByRole('button',{name:'Зберегти'}).click();
      await page.getByRole('heading',{name:'Новий склад',exact:true}).waitFor();
      await page.locator('#location-edit').click();
      await locationForm.locator('[name=address]').fill('Вулиця тестова 2');
      await locationForm.getByRole('button',{name:'Зберегти'}).click();
      await page.getByText('Вулиця тестова 2',{exact:true}).waitFor();
      await page.getByRole('button',{name:'← Склади'}).click();
      await page.getByRole('button',{name:'Виїзні (1)',exact:true}).click();
      await page.locator('.catalog-location-card').filter({hasText:'Новий склад'}).waitFor();
      await page.getByRole('button',{name:'Усі склади (2)',exact:true}).click();
      await page.locator('.catalog-location-card').filter({hasText:'Тестовий склад'}).click();
      await page.getByText('Сценічна 1',{exact:true}).waitFor();
      await page.getByRole('button',{name:'Переглянути майно'}).click();
      await page.getByRole('button',{name:'Склад: Тестовий склад'}).waitFor();
      await page.getByText('Майно та склад',{exact:true}).click();
      await page.getByRole('button',{name:'Складські операції'}).click();
      await page.getByRole('button',{name:'Видача, отримання, повернення та переміщення'}).click();
      await page.getByRole('button',{name:'Перемістити між складами'}).click();
      await page.getByRole('dialog').getByText('Підтвердити переміщення між складами').waitFor();
      await page.getByRole('button',{name:'Скасувати'}).click();
      await page.evaluate(()=>go('operations'));
      await page.getByRole('button',{name:'Інвентаризація'}).click();
      await page.getByRole('button',{name:'Почати облік'}).waitFor();
      await page.evaluate(()=>go('operations'));
      await page.getByRole('button',{name:'Ремонти'}).click();
      await page.getByRole('button',{name:'Створити заявку'}).waitFor();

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
  console.log('PASS BRAND MASTER workflow on '+(process.env.STAGE_WIDTHS||'320,390,834,1440')+' px');
}

module.exports={fixture};
if(require.main===module) test().catch(error=>{console.error(error);process.exitCode=1;});
