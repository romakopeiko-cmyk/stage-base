'use strict';

const {chromium} = require('playwright-core');
const assert = require('node:assert/strict');

function fixture(signedIn) {
  const show = '00000000-0000-4000-8000-000000006201';
  const warehouse = '00000000-0000-4000-8000-000000006202';
  const invitationId = '00000000-0000-4000-8000-000000006203';
  const user = {id:'fixture',email:'fixture@example.invalid'};
  let session = signedIn ? {user} : null;
  let invitations = [{id:invitationId,email:'pending@example.invalid',status:'pending',expires_at:'2099-01-01'}];
  const tables = {
    profiles:{id:user.id,full_name:'Test',role_id:'fixture-producer',is_admin:true},
    roles:{code:'creative_producer',name:'Producer'}
  };
  window.teamCalls = [];
  function from(table) {
    const selected = tables[table] || [];
    return {
      then(resolve,reject){return Promise.resolve({data:selected,error:null}).then(resolve,reject);},
      select(){return this;},eq(){return this;},order(){return this;},range(){return this;},
      single(){return this;},limit(){return this;}
    };
  }
  window.supabase = {createClient:()=>({
    auth:{
      getSession:async()=>({data:{session}}),
      setSession:async args=>{
        window.teamCalls.push(['callback',args]);
        return {data:{session:session={user}}};
      },
      resetPasswordForEmail:async (email,options)=>{
        window.teamCalls.push(['recover',email,options.redirectTo]);
        return {data:{}};
      },
      updateUser:async args=>{window.teamCalls.push(['password',args]);return {data:{user}};},
      signOut:async()=>{session=null;}
    },
    from,
    rpc:async(name,args)=>{
      window.teamCalls.push([name,args]);
      if (name==='stage_v1_invitation_options') return {data:{
        can_delegate_admin:true, permissions:[{code:'assets.view',name:'Перегляд'},{code:'assets.edit',name:'Редагування'},{code:'reservations.view',name:'Бронювання'}],
        shows:[{id:show,name:'Мавка'}],warehouses:[{id:warehouse,name:'ВДНГ'}],invitations
      }};
      if (name==='stage_v1_catalog_members') return {data:[{
        id:'member',name:'Синтетичний працівник',email:'employee@example.invalid',job:'Реквізитор',active:true,admin:false,editable:true,
        actions:['assets.view'],shows:[show],warehouses:[warehouse]
      }]};
      if (name==='stage_v2_password_setup_allowed'||name==='stage_v2_claim_invitation') return {data:true};
      if (name==='stage_v2_archive_invitation') invitations=invitations.map(item=>({...item,status:'cancelled'}));
      return {data:false};
    },
    functions:{invoke:async(name,{body})=>{
      window.teamCalls.push(['send',body]);
      if (body.email === 'delivery-error@example.invalid') {
        invitations = [...invitations,{id:'failed',email:body.email,status:'pending',expires_at:'2099-01-01'}];
        return {error:{context:{json:async()=>({code:'invitation_saved',invitation_id:'failed',message:'Запрошення збережено. Поштова служба не прийняла запит.'})}}};
      }
      return {data:{message:'Запрошення новому працівнику надіслано.'}};
    }}
  })};
}

async function test() {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
  const base = process.env.STAGE_TEST_URL||'http://127.0.0.1:18825/';
  try {
    for (const width of [320,390,834,1440]) {
      const page = await browser.newPage({viewport:{width,height:780}});
      const errors = [];
      page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/supabase.js',route=>route.fulfill({contentType:'application/javascript',body:`(${fixture.toString()})(true)`}));
      await page.goto(base);
      await page.waitForFunction(()=>Boolean(me));
      await page.evaluate(()=>go('team-onboarding'));
      await page.getByRole('button',{name:'Запросити працівника'}).click();
      const dialog = page.locator('dialog');
      await dialog.locator('[name=name]').fill('Новий працівник');
      await dialog.locator('[name=email]').fill('delivery-error@example.invalid');
      await dialog.locator('[name=job]').fill('Сценограф');
      await dialog.getByText('Каталог і файли').click();
      await dialog.getByRole('button',{name:'Вибрати всі'}).click();
      await dialog.getByText('Доступ до шоу').click();
      await dialog.getByLabel('Мавка').check();
      await dialog.getByText('Доступ до складів').click();
      await dialog.getByLabel('Усі доступні',{exact:true}).last().check();
      assert.match(await dialog.locator('.team-summary').textContent(),/Дозволи 2 · Шоу 1 · Склади усі доступні/);
      assert.equal(await dialog.getByLabel('ВДНГ').isChecked(),true);
      assert.equal(await dialog.getByLabel('Адміністратор',{exact:true}).isChecked(),false);
      await dialog.getByLabel('Повний доступ',{exact:true}).check();
      assert.equal(await dialog.locator('[data-individual]').isVisible(),false);
      await dialog.getByLabel('Індивідуальні права',{exact:true}).check();
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
      const bounds = await dialog.boundingBox();
      assert(bounds.x>=0 && bounds.x+bounds.width<=width+1);
      await dialog.getByRole('button',{name:'Надіслати запрошення'}).click();
      await dialog.getByRole('alert').getByText(/Поштова служба/).waitFor();
      assert.equal(await dialog.locator('[name=job]').inputValue(),'Сценограф');
      const sent = await page.evaluate(()=>teamCalls.find(call=>call[0]==='send')[1]);
      assert.deepEqual(sent.actions,['assets.view','assets.edit']);
      assert.equal(sent.warehouses,null);
      assert.equal(sent.shows.length,1);
      await dialog.getByRole('button',{name:'Надіслати повторно'}).click();
      await dialog.waitFor({state:'hidden'});
      assert.deepEqual(await page.evaluate(()=>teamCalls.filter(call=>call[0]==='send').at(-1)[1]),{invitation_id:'failed'});
      assert.equal(await page.locator('#team-panel-members').isVisible(),false);
      await page.getByRole('button',{name:'Працівники',exact:true}).click();
      await page.getByLabel('Дії працівника').first().click();
      await page.getByRole('button',{name:'Права доступу'}).click();
      assert.match(await dialog.locator('.team-summary').textContent(),/Дозволи 1 · Шоу усі доступні · Склади усі доступні/);
      await dialog.getByRole('button',{name:'Скасувати'}).click();
      assert.deepEqual(errors,[]);
      await page.close();
    }

    const page = await browser.newPage({viewport:{width:390,height:780}});
    const errors = [];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/supabase.js',route=>route.fulfill({contentType:'application/javascript',body:`(${fixture.toString()})(false)`}));
    await page.goto(base);
    await page.getByRole('button',{name:'Забули пароль?'}).click();
    await page.getByLabel('Електронна пошта').fill('fixture@example.invalid');
    await page.getByRole('button',{name:'Надіслати посилання'}).click();
    await page.getByRole('status').getByText(/надіслано посилання/).waitFor();
    assert.deepEqual(await page.evaluate(()=>teamCalls.at(-1)),['recover','fixture@example.invalid',base]);
    await page.goto(base+'?stage_invite=00000000-0000-4000-8000-000000009988#access_token=fixture&refresh_token=fixture&type=recovery');
    await page.getByRole('heading',{name:'Створіть пароль'}).waitFor();
    assert.equal(new URL(page.url()).hash,'');
    assert.equal(new URL(page.url()).searchParams.has('stage_invite'),false);
    await page.getByLabel('Новий пароль',{exact:true}).fill('1234');
    await page.getByLabel('Повторіть пароль').fill('4321');
    await page.getByRole('button',{name:'Зберегти пароль'}).click();
    await page.getByText('Введіть щонайменше 6 символів.').waitFor();
    await page.getByText('Паролі не збігаються.').waitFor();
    await page.getByLabel('Новий пароль',{exact:true}).fill('Fixture-password-9001');
    await page.getByLabel('Повторіть пароль').fill('Fixture-password-9001');
    await page.getByRole('button',{name:'Зберегти пароль'}).click();
    await page.waitForFunction(()=>Boolean(me));
    assert.deepEqual(await page.evaluate(()=>teamCalls.find(call=>call[0]==='password')[1]),{password:'Fixture-password-9001'});
    await page.goto(base+'?test=invalid#error_code=otp_expired');
    await page.getByRole('heading',{name:'Посилання недійсне'}).waitFor();
    assert.equal(new URL(page.url()).hash,'');
    await page.goto(base+'?test=recovery#access_token=fixture&refresh_token=fixture&type=recovery');
    await page.getByRole('heading',{name:'Новий пароль'}).waitFor();
    await page.reload();
    // The mock has no persisted SDK session. The app must reject the orphaned setup marker.
    await page.getByRole('heading',{name:'Увійти в акаунт'}).waitFor();
    assert.deepEqual(errors,[]);
    console.log('PASS Team form and invitation/password flows at 320, 390, 834 and 1440 px');
  } finally { await browser.close(); }
}

if(require.main===module) test().catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={fixture};
