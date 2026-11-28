'use strict';

const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

function supabaseFixture(){
  const calls=[];
  const show='00000000-0000-4000-8000-000000000111';
  const warehouse='00000000-0000-4000-8000-000000000112';
  const asset='00000000-0000-4000-8000-000000000113';
  const real=[{id:asset,name:'Акустична система',inventory_number:'REAL-1',warehouse_id:warehouse,
    show_id:show,location_type:'warehouse',condition:'good',quantity:1,unit:'шт.',created_at:'2024-01-01',updated_at:'2025-01-01'}];
  const imported=Array.from({length:1063},(_,i)=>({
    import_id:i+1,inventory_number:'IMP-'+(i+1),name:i===1062?'Яскрава Фінальна декорація':'Реквізит '+(i+1),
    show_id:i%2===0?show:null,warehouse_id:warehouse,show_hint:i%2===0?'Тестове шоу':null,
    quantity:null,created_at:'2025-01-01',updated_at:'2026-01-01'
  }));
  const tables={profiles:{id:'fixture',full_name:'Test',role_id:'producer',is_admin:true},roles:{code:'creative_producer',name:'Producer'},
    assets:real,shows:[{id:show,name:'Тестове шоу'}],warehouses:[{id:warehouse,name:'Тестовий склад'}]};
  function from(table) {
    let selected=tables[table]??[];
    const chain={then(f,r){return Promise.resolve({data:selected,error:null}).then(f,r);},
      select(){return this;},eq(){return this;},order(){return this;},range(){return this;},limit(){return this;},
      single(){return this;},maybeSingle(){selected=null;return this;}};
    return chain;
  }
  window.catalogTestCalls=calls;
  window.supabase={createClient:()=>({
    auth:{getSession:async()=>({data:{session:{user:{id:'fixture',email:'fixture@example.invalid'}}}})},
    from,
    rpc:async(name,args)=>{
      calls.push(name);
      if(name==='stage_import_catalog_page') return {data:imported.slice(args.p_after,args.p_after+250)};
      if(name==='has_permission')return {data:true};
      if(name==='stage_import_catalog_history')return {data:[]};
      return {data:false};
    }
  })};
}

async function test(){
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
  try {
    for(const width of [320,390,834,1440]) {
      const page=await browser.newPage({viewport:{width,height:820}});
      const errors=[];
      page.on('pageerror',e=>errors.push(e.message));
      await page.route('**/supabase.js',r=>r.fulfill({contentType:'application/javascript',body:`(${supabaseFixture.toString()})()`}));
      await page.goto(process.env.STAGE_CATALOG_TEST_URL||'http://127.0.0.1:18824/');
      await page.waitForFunction(()=>!!me?.catalogPermissions);
      await page.evaluate(()=>go('catalog'));
      await page.getByText('1064 позицій',{exact:true}).waitFor();
      const cards=page.locator('.catalog-item');
      assert.equal(await cards.count(),36);
      assert((await cards.first().boundingBox()).y<450,'First catalog card is below the fold');
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);

      const cols=await page.locator('.asset-grid').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length);
      assert.equal(cols,width<650?2:width<920?3:4);

      await page.getByText('Майно та склад',{exact:true}).click();
      assert.equal(await page.locator('#catalog-metrics div').filter({hasText:'Записів у каталозі'}).locator('strong').textContent(),'1064');
      assert.equal(await page.locator('#catalog-metrics div').filter({hasText:'Не перевірено'}).locator('strong').textContent(),'1063');
      assert.equal(await page.locator('#catalog-metrics div').filter({hasText:'На складах'}).locator('strong').textContent(),'1');
      await page.getByText('Майно та склад',{exact:true}).click();
      await page.getByRole('button',{name:'Фільтри',exact:true}).click();
      assert(await page.locator('dialog').isVisible());
      const box=await page.locator('dialog').boundingBox();
      if(width<600) assert(box.y+box.height>=818,'Mobile filters should open at the bottom');
      await page.locator('dialog select[name=show]').selectOption({label:'Тестове шоу'});
      await page.getByRole('button',{name:'Застосувати'}).click();
      assert.equal(await page.locator('#catalog-filter-count').textContent(),'1');
      await page.getByRole('searchbox',{name:'Пошук майна'}).fill('Фінальна декорація');
      assert.equal(await cards.count(),1);
      await page.getByRole('button',{name:'Список',exact:true}).click();
      assert.equal(await page.locator('.asset-list').count(),1);
      await cards.first().click();
      await page.getByRole('heading',{name:'Яскрава Фінальна декорація'}).waitFor();
      assert.equal(await page.getByRole('button',{name:'Друк QR-етикетки'}).count(),0);
      await page.getByRole('button',{name:'Редагувати'}).click();
      assert.equal(await page.locator('dialog [name=name]').inputValue(),'Яскрава Фінальна декорація');
      await page.getByRole('button',{name:'Скасувати'}).click();
      await page.getByRole('button',{name:'← Каталог'}).click();
      assert.equal(await page.getByRole('searchbox',{name:'Пошук майна'}).inputValue(),'Фінальна декорація');
      assert.equal(await page.locator('#catalog-filter-count').textContent(),'1');
      assert.equal(await page.evaluate(()=>localStorage.getItem('stage.catalog.layout')),'list');
      await page.getByRole('button',{name:'Прибрати фільтр Тестове шоу'}).click();
      assert(await page.locator('#catalog-filter-count').isHidden());

      // Return from an item reached after scrolling a dense list.
      await page.getByRole('searchbox',{name:'Пошук майна'}).fill('');
      await page.getByRole('combobox',{name:'Сортування'}).selectOption('updated_at');
      await page.evaluate(()=>window.scrollTo(0,850));
      const anchor=await page.evaluate(()=>Array.from(document.querySelectorAll('.catalog-item')).findIndex(el=>{
        const box=el.getBoundingClientRect();return box.top>40&&box.bottom<window.innerHeight-80;
      }));
      assert(anchor>=0);
      await cards.nth(anchor).click();
      await page.getByRole('button',{name:'← Каталог'}).click();
      await page.waitForFunction(()=>window.scrollY>=800);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
      assert.deepEqual(errors,[]);
      await page.close();
    }
    console.log('PASS catalog UX: 1064 rows, 320/390/834/1440 px, filters, layouts, sort, statistics and return scroll');
  } finally {await browser.close();}
}
test().catch(error=>{console.error(error);process.exitCode=1;});
