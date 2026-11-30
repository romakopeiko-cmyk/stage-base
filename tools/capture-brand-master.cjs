'use strict';

const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { mkdir, readFile } = require('node:fs/promises');
const path = require('node:path');

function fixture(signedIn) {
  const ids = Array.from({length:16}, (_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
  const [userId,showId,warehouseId,assetId,kitId,categoryId]=ids;
  const user={id:userId,email:'fixture@example.invalid'};
  const date=(days,hours=10)=>new Date(2026,10,28+days,hours).toISOString();
  const assets=[
    {id:assetId,name:'Кружка',inventory_number:'IMP-2-0038',tracking_type:'individual',condition:'unverified',quantity:1},
    {id:ids[6],name:'Кіл для дрезини',inventory_number:'IMP-2-0022',condition:'unverified'},
    {id:ids[7],name:'Букет + цукерка',inventory_number:'IMP-2-0030',condition:'unverified'},
    {id:ids[8],name:'Зірки + антени для зірок',inventory_number:'IMP-2-0028',condition:'unverified'},
    {id:kitId,name:'Арка театральна (комплект)',inventory_number:'D-0287',tracking_type:'set',condition:'good',quantity:1,
      width_cm:400,height_cm:300,depth_cm:60,weight_kg:120,color:'Бежевий',material:'Фанера, дерево',completeness:'5 елементів',
      description:'Модульна театральна арка для оформлення сцени. Складається з центральної арки та чотирьох бічних панелей.'}
  ].map((asset,i)=>({...asset,unit:asset.quantity?'шт.':null,show_id:showId,location_type:'warehouse',warehouse_id:warehouseId,
    category_id:categoryId,qr_code:asset.inventory_number,is_archived:false,created_at:date(-i),updated_at:date(-i),tags:[]}));
  const photo=(id,i,file)=>({id:ids[10+i],asset_id:id,storage_path:file,created_at:date(-i),is_primary:i===0});
  const tasks=[
    {id:427,title:'Підготувати декорації',description:'Зібрати, перевірити комплектність і підготувати до монтажу на шоу «Вартові мрій».',priority:'high',status:'doing',starts_at:date(0),due_at:date(0,12)},
    {id:428,title:'Перевірити реквізит',description:'Звірити наявність зі списком.',priority:'medium',status:'review',starts_at:date(0,13),due_at:date(0,15)},
    {id:429,title:'Додати фото майна',description:'Оновити фото в каталозі.',priority:'low',status:'todo',starts_at:date(0,16),due_at:date(0,17)},
    {id:430,title:'Підготувати майданчик',priority:'low',status:'planned',due_at:date(2)},
    {id:431,title:'Звірити список комплектів',priority:'medium',status:'done',due_at:date(-2)}
  ].map(task=>({...task,owner_id:userId,updated_at:date(-1)}));
  const shows=[{id:showId,name:'Вартові мрій',status:'active',description:'Велике сценічне шоу про силу уяви, дружбу та віру в мрію. Поєднання театру, музики та мультимедійних проєкцій.',venue:'Київ, Палац культури',starts_on:'2026-01-10',ends_on:'2026-02-28',cover_url:'https://fixture.invalid/show-1.webp'},
    {id:ids[9],name:'Тіні міста',status:'planned',venue:'Львів, Lviv Expo',starts_on:'2026-03-01',ends_on:'2026-04-20',cover_url:'https://fixture.invalid/show-2.webp'},
    {id:ids[10],name:'Час навпаки',status:'active',venue:'Одеса, Театр музкомедії',starts_on:'2026-01-05',ends_on:'2026-02-15',cover_url:'https://fixture.invalid/show-3.webp'},
    {id:ids[11],name:'Ніч у палаці',status:'archived',venue:'Харків, Оперний театр',starts_on:'2025-09-10',ends_on:'2025-11-30',cover_url:'https://fixture.invalid/show-4.webp'}];
  const warehouses=[{id:warehouseId,name:'Основний склад',address:'Київ, вул. Магнітогорська, 1',kind:'main',cover_url:'https://fixture.invalid/warehouse-1.webp',is_active:true},
    {id:ids[12],name:'Виїзний склад',address:'Мобільний / на локації шоу',kind:'mobile',cover_url:'https://fixture.invalid/warehouse-2.webp',is_active:true},
    {id:ids[13],name:'Архівний склад',address:'Київ, вул. Промислова, 9',kind:'archive',cover_url:'https://fixture.invalid/warehouse-3.webp',is_active:false}];
  const rows={
    profiles:[{id:userId,full_name:'Марія Дорошенко',job_title:'Продюсер',contact_phone:'+380 00 000 00 00',role_id:1,is_admin:true}],
    roles:[{id:1,code:'creative_producer',name:'Креативний продюсер'}],shows,warehouses,
    categories:[{id:categoryId,name:'Декорація'}],assets,stage_tasks:tasks,
    stage_show_phases:[
      {show_id:showId,phase:'preparation',starts_on:'2026-01-01',ends_on:'2026-01-05'},
      {show_id:showId,phase:'setup',starts_on:'2026-01-07',ends_on:'2026-01-09'},
      {show_id:showId,phase:'performances',starts_on:'2026-01-10',ends_on:'2026-02-28'},
      {show_id:showId,phase:'strike',starts_on:'2026-03-01',ends_on:'2026-03-02'}
    ],
    stage_show_files:[{show_id:showId,name:'Технічний райдер.pdf',bytes:154624,storage_path:showId+'/fixture.pdf'}],
    asset_photos:[...assets.map((asset,i)=>photo(asset.id,0,`asset-${i}.webp`)),photo(assetId,1,'asset-1.webp'),photo(assetId,2,'asset-4.webp'),photo(kitId,1,'asset-5.webp')],
    asset_documents:[{id:1,asset_id:kitId,name:'Схема монтажу.pdf',storage_path:'schema.pdf'}],
    asset_components:[{id:1,asset_id:kitId,name:'Центральна арка',quantity:1,condition:'good'},
      {id:2,asset_id:kitId,name:'Бічна панель',quantity:4,condition:'good'}],
    stage_task_steps:['Зібрати всі елементи декорації','Перевірити стан та цілісність','Перевірити комплектність за списком',
      'Підготувати до транспортування','Підтвердити готовність'].map((title,i)=>({id:i+1,task_id:427,title,is_done:i<2})),
    stage_task_comments:[{task_id:427,author_id:userId,body:'Декорації зібрані. Залишилось перевірити комплектність.',created_at:date(0)}],
    stage_task_history:[{task_id:427,changes:{before:null},created_at:date(-1)}],
    notifications:[{id:1,title:'Завдання потребує перевірки',entity_type:'task',message:'Перевірити реквізит до 15:00.',is_read:false,created_at:date(0)},
      {id:2,title:'Погоджене бронювання',entity_type:'reservation',message:'Вартові мрій',is_read:true,created_at:date(-1)}]
  };
  function from(table) {
    let list=rows[table]||[], one=false;
    return {
      select(){return this;},order(){return this;},limit(count){list=list.slice(0,count);return this;},
      eq(key,value){list=list.filter(row=>row[key]===value);return this;},
      range(start,end){list=list.slice(start,end+1);return this;},
      single(){one=true;return this;},maybeSingle(){one=true;return this;},
      then(resolve,reject){return Promise.resolve({data:one?list[0]??null:list,error:null}).then(resolve,reject);}
    };
  }
  window.supabase={createClient:()=>({
    auth:{getSession:async()=>({data:{session:signedIn?{user}:null}})},
    from,
    rpc:async name=>({data:({
      has_permission:true,stage_catalog_favorites:[],stage_catalog_stock_now:[{asset_id:kitId,state:'available',free_quantity:1}],stage_list_reservations:{reservations:[]},stage_import_catalog_page:[],
      stage_task_party_options:[{id:userId,name:'Марія Дорошенко'},{id:ids[14],name:'Андрій Коваленко'}],
      stage_v1_invitation_options:{permissions:[{code:'assets.view',name:'Перегляд каталогу'},{code:'assets.edit',name:'Редагування майна'}],invitations:[],shows,warehouses},
      stage_v1_catalog_members:[
        {id:userId,name:'Марія Дорошенко',email:'fixture@example.invalid',job:'Продюсер',admin:true,active:true},
        {id:ids[14],name:'Андрій Коваленко',email:'andriy@example.invalid',job:'Реквізитор',admin:false,active:true,editable:true,actions:['assets.view'],shows:[showId],warehouses:[warehouseId]},
        {id:ids[15],name:'Олег Савчук',email:'oleh@example.invalid',job:'Комірник',admin:false,active:false,editable:true,actions:[],shows:[],warehouses:[]}
      ]
    })[name]??false}),
    storage:{from:()=>({
      createSignedUrl:async file=>({data:{signedUrl:'https://fixture.invalid/'+(file.includes('/')?file.split('/').at(-1).slice(37)==='YXNzZXQtNC53ZWJw'?'asset-4.webp':'asset-5.webp':file)}}),
      list:async()=>({data:[
        {name:'00000000-0000-4000-8000-000000000001-YXNzZXQtNC53ZWJw',metadata:{mimetype:'image/webp'}},
        {name:'00000000-0000-4000-8000-000000000002-YXNzZXQtNS53ZWJw',metadata:{mimetype:'image/webp'}},
        {name:'00000000-0000-4000-8000-000000000003-U2NoZW1hLnBkZg'}
      ]})
    })}
  })};
}

async function capture() {
  const out=process.argv[2];
  assert(out,'Provide a private directory for screenshots');
  const base=process.env.STAGE_TEST_URL||'http://127.0.0.1:18887/';
  assert(['127.0.0.1','localhost'].includes(new URL(base).hostname),'Screenshots require a local server');
  await mkdir(out,{recursive:true});
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
  const errors=[];
  const context=await browser.newContext({viewport:{width:390,height:845},isMobile:true,hasTouch:true,deviceScaleFactor:3,
    locale:'uk-UA',timezoneId:'Europe/Kyiv',serviceWorkers:'block'});
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.pathname.endsWith('/supabase.js')){
      await route.fulfill({contentType:'application/javascript',body:`(${fixture.toString()})(true)`});
      return;
    }
    if(url.hostname==='fixture.invalid' && process.env.STAGE_REFERENCE_MEDIA){
      const file=path.basename(url.pathname);
      try{await route.fulfill({path:path.join(process.env.STAGE_REFERENCE_MEDIA,file)});return;}catch {}
    }
    if(url.origin===new URL(base).origin) await route.continue();
    else await route.abort();
  });
  const page=await context.newPage();
  page.on('pageerror',error=>errors.push(error.message));
  const captureScreen=async(number,name,ready)=>{
    await page.locator(ready).first().waitFor({state:'visible'});
    await page.evaluate(()=>document.fonts.ready);
    await page.evaluate(()=>Promise.all([...document.images].filter(image=>image.currentSrc)
      .map(image=>image.decode().catch(()=>{}))));
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390,`Screen ${number} overflows`);
    assert(await page.locator('dialog[open]').evaluateAll(dialogs=>dialogs.every(dialog=>dialog.scrollWidth<=dialog.clientWidth+1)),
      `Screen ${number} dialog overflows`);
    await page.screenshot({path:path.join(out,String(number).padStart(2,'0')+'.png'),animations:'disabled'});
    console.log(`PASS ${number}. ${name}`);
  };
  const button=(label)=>page.getByRole('button',{name:label,exact:true});
  const turn=route=>page.evaluate(route=>go(route),route);
  const detail=number=>page.evaluate(number=>liveDetail(records.find(asset=>asset.inventory_number===number).id),number);
  try{
    await page.clock.setFixedTime(new Date('2026-11-28T10:00:00+02:00'));
    await page.goto(base);
    await page.waitForFunction(()=>typeof me!=='undefined'&&me);
    await page.evaluate(()=>{
      document.documentElement.style.setProperty('--stage-safe-top','44px');
      document.documentElement.style.setProperty('--stage-safe-bottom','32px');
    });
    await turn('catalog');
    await button('Список').click();
    await captureScreen(1,'Каталог, список','.asset-list .catalog-item');
    await button('Сітка').click();
    await captureScreen(2,'Каталог, сітка','.asset-grid .catalog-item');
    await detail('IMP-2-0038');
    await captureScreen(3,'Картка майна','.asset-gallery-main img');
    await detail('D-0287');
    await captureScreen(4,'Комплект','#liveextra h2');
    await turn('catalog');
    await button('Додати майно').click();
    await captureScreen(5,'Додавання майна','dialog .asset-add-photo');
    await button('Скасувати').click();
    await detail('IMP-2-0038');
    await button('Редагувати').click();
    await captureScreen(6,'Редагування майна','dialog .asset-form-context');
    await button('Скасувати').click();
    await turn('tasks');
    await captureScreen(7,'Список завдань','.task-card-open');
    await button('Календар').click();
    await captureScreen(8,'Календар','.task-week button');
    await button('Дошка').click();
    await captureScreen(9,'Дошка','.task-column');
    await page.getByText('Підготувати декорації',{exact:true}).click();
    await captureScreen(10,'Картка завдання','dialog [data-task-steps] label');
    await button('Закрити завдання').click();
    await button('Нове завдання').click();
    await captureScreen(11,'Форма завдання','dialog [name=title]');
    await button('Скасувати').click();
    await turn('lookup');
    await page.locator('#asset-lookup input').fill('D-0287');
    await button('Знайти').click();
    await captureScreen(12,'Сканер, ручний пошук','#scan-open-result');
    await turn('shows');
    await captureScreen(13,'Список шоу','.catalog-location-card');
    await page.locator('.catalog-location-card').filter({hasText:'Вартові мрій'}).click();
    await captureScreen(14,'Картка шоу','#location-collection');
    await button('← Шоу').click();
    await page.locator('[data-location-tab=warehouses]').click();
    await captureScreen(15,'Склади','.catalog-location-card');
    await turn('profile');
    await captureScreen(16,'Профіль','.stage-profile-identity');
    await button('Команда').click();
    await captureScreen(17,'Команда','#team-members .team-entry');
    await page.locator('#team-add').click();
    await captureScreen(18,'Запрошення працівника','dialog .team-form');
    await button('Скасувати').click();
    await turn('notifications');
    await captureScreen(19,'Сповіщення','#inbox [data-unread]');
    await context.route('**/supabase.js',route=>route.fulfill({
      contentType:'application/javascript',body:`(${fixture.toString()})(false)`
    }));
    await page.reload();
    await page.evaluate(()=>{
      document.documentElement.style.setProperty('--stage-safe-top','44px');
      document.documentElement.style.setProperty('--stage-safe-bottom','32px');
    });
    await captureScreen(20,'Авторизація','.loginform input[name=email]');
    await page.evaluate(()=>showAuthScreen('invite'));
    await captureScreen('20-password','Створення пароля','.loginform input[name=confirm]');
    const template=await readFile(path.join(__dirname,'../supabase/templates/invite.html'),'utf8');
    await page.setContent(template.replaceAll('https://romakopeiko-cmyk.github.io/stage-base/',base)
      .replace(/\{\{\s*with \.Data\.full_name\s*\}\}/,'').replace(/\{\{\s*end\s*\}\}/,'')
      .replace(/\{\{\s*\.\s*\}\}/,'Маріє').replace('{{ .ConfirmationURL }}','#invite'));
    await captureScreen(21,'Шаблон запрошення','a[href="#invite"]');
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
}

module.exports={fixture};
if(require.main===module) capture().catch(error=>{console.error(error);process.exitCode=1;});
