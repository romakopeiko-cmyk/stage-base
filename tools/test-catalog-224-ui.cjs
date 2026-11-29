'use strict';

const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

function supabaseFixture(){
  const calls=[];
  const favorites=new Set();
  const show='00000000-0000-4000-8000-000000000111';
  const warehouse='00000000-0000-4000-8000-000000000112';
  const asset='00000000-0000-4000-8000-000000000113';
  const category='00000000-0000-4000-8000-000000000114';
  const real=[{id:asset,name:'Акустична система',inventory_number:'REAL-1',warehouse_id:warehouse,category_id:category,
    show_id:show,location_type:'warehouse',condition:'good',tracking_type:'set',quantity:1,unit:'шт.',created_at:'2024-01-01',updated_at:'2025-01-01'}];
  const imported=Array.from({length:1063},(_,i)=>({
    import_id:i+1,inventory_number:i===0?'IMP-01-VERY-LONG-INVENTORY-CODE-0001':'IMP-'+(i+1),
    name:i===1062?'  -- “яскрава   фінальна декорація”  —  ':i===0?'Арка зі складним описом для перевірки кількох рядків у картці майна':'Реквізит '+(i+1),
    show_id:i%2===0?show:null,warehouse_id:warehouse,show_hint:i%2===0?'Тестове шоу':null,
    quantity:null,created_at:'2025-01-01',updated_at:'2026-01-01'
  }));
  const tables={profiles:{id:'fixture',full_name:'Test',role_id:'producer',is_admin:true},roles:{code:'creative_producer',name:'Producer'},
    assets:real,categories:[{id:category,name:'Техніка'}],shows:[{id:show,name:'Тестове шоу'}],warehouses:[{id:warehouse,name:'Тестовий склад'}]};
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
      if(name==='stage_catalog_favorites')return {data:[...favorites]};
      if(name==='stage_catalog_stock_now')return {data:[{asset_id:asset,state:'available',free_quantity:1}]};
      if(name==='stage_set_catalog_favorite'){
        if(args.p_favorite)favorites.add(args.p_item);else favorites.delete(args.p_item);
        return {data:null};
      }
      return {data:false};
    }
  })};
}

async function test(){
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
  try {
    for(const width of [320,390,834,1440]) {
      const height=width===320?560:820;
      const page=await browser.newPage({viewport:{width,height},hasTouch:width<=834,isMobile:width<600});
      const errors=[];
      page.on('pageerror',e=>errors.push(e.message));
      await page.route('**/supabase.js',r=>r.fulfill({contentType:'application/javascript',body:`(${supabaseFixture.toString()})()`}));
      await page.goto(process.env.STAGE_CATALOG_TEST_URL||'http://127.0.0.1:18824/');
      await page.waitForFunction(()=>!!me?.catalogPermissions);
      await page.evaluate(()=>go('catalog'));
      await page.getByText('Знайдено 1064 позиції',{exact:true}).waitFor();
      const cards=page.locator('.catalog-item');
      assert.equal(await cards.count(),36);
      assert((await cards.first().boundingBox()).y<450,'First catalog card is below the fold');
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
      const geometry=await page.locator('.catalog-grid-card').evaluateAll(entries=>{
        const heights=entries.map(entry=>entry.getBoundingClientRect().height);
        return {heightSpread:Math.max(...heights)-Math.min(...heights),visibleCodes:entries.every(entry=>{
          const code=entry.querySelector('.catalog-identifier');
          return code.title===code.textContent && getComputedStyle(code).whiteSpace==='nowrap';
        })};
      });
      assert(geometry.heightSpread<=1,'Gallery cards must preserve a single geometry');
      assert(geometry.visibleCodes,'Full inventory numbers must remain available');
      const filterFits=await page.locator('.catalog-quick').evaluate(row=>{
        const outer=row.getBoundingClientRect();
        return [...row.children].every(item=>item.getBoundingClientRect().right<=outer.right+1);
      });
      assert(filterFits,'Quick filters must fit without clipping');

      const cols=await page.locator('.asset-grid').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length);
      assert.equal(cols,width<650?2:width<920?3:4);

      const kinds=page.getByRole('group',{name:'Розділи каталогу'});
      await kinds.getByRole('button',{name:'Конструкції'}).waitFor();
      await page.getByRole('button',{name:'Фільтри',exact:true}).click();
      const typeSheet=page.getByRole('dialog');
      await typeSheet.locator('summary').filter({hasText:'Розділ каталогу'}).click();
      await typeSheet.getByRole('button',{name:'Комплекти',exact:true}).click();
      await typeSheet.getByRole('button',{name:'Застосувати',exact:true}).click();
      await page.getByText('Знайдено 1 позицію',{exact:true}).waitFor();
      assert.match(await cards.first().textContent(),/Акустична система/);
      await kinds.getByRole('button',{name:'Всі позиції'}).click();
      await page.getByText('Знайдено 1064 позиції',{exact:true}).waitFor();

      await page.getByRole('button',{name:'Наявність зараз',exact:true}).click();
      await page.getByRole('dialog').getByRole('button',{name:'В наявності',exact:true}).click();
      await page.getByText('Знайдено 1 позицію',{exact:true}).waitFor();
      await page.locator('.catalog-grid-card').getByRole('button',{name:'Додати в обране'}).click();
      await page.getByRole('button',{name:'Прибрати з обраного'}).waitFor();
      await page.getByRole('button',{name:'Прибрати фільтр В наявності'}).click();
      await page.getByRole('button',{name:'Фільтри',exact:true}).click();
      const favoriteSheet=page.getByRole('dialog');
      await favoriteSheet.locator('summary').filter({hasText:'Обране'}).click();
      await favoriteSheet.getByRole('button',{name:'В обраному',exact:true}).click();
      await favoriteSheet.getByRole('button',{name:'Застосувати',exact:true}).click();
      await page.getByText('Знайдено 1 позицію',{exact:true}).waitFor();
      await page.getByRole('button',{name:'Прибрати з обраного'}).click();
      await page.getByText('Знайдено 0 позицій',{exact:true}).waitFor();
      await page.getByRole('button',{name:'Фільтри',exact:true}).click();
      await favoriteSheet.getByRole('button',{name:'Скинути всі',exact:true}).click();
      await page.getByText('Знайдено 1064 позиції',{exact:true}).waitFor();

      await page.getByText('Майно та склад',{exact:true}).click();
      assert.equal(await page.locator('#catalog-metrics div').filter({hasText:'Записів у каталозі'}).locator('strong').textContent(),'1064');
      assert.equal(await page.locator('#catalog-metrics div').filter({hasText:'Не перевірено'}).locator('strong').textContent(),'1063');
      assert.equal(await page.locator('#catalog-metrics div').filter({hasText:'На складах'}).locator('strong').textContent(),'1');
      await page.getByText('Майно та склад',{exact:true}).click();
      await page.getByRole('button',{name:'Список',exact:true}).click();
      const filterButton=page.locator('#catalog-filters');
      const counter=page.locator('#catalog-filter-count');
      await page.locator('.catalog-quick').getByRole('button',{name:'Шоу',exact:true}).click();
      const dialog=page.getByRole('dialog');
      await dialog.getByRole('heading',{name:'Шоу',exact:true}).waitFor();
      assert.equal(await page.locator('dialog[open]').count(),1);
      assert.equal(await dialog.locator('select').count(),0);
      const box=await dialog.boundingBox();
      if(width<600) assert(box.y+box.height>=height-2,'Mobile filters should open at the bottom');
      await dialog.getByRole('button',{name:'Тестове шоу',exact:true}).click();
      assert(await dialog.isHidden());
      assert.equal(await counter.textContent(),'1');
      await page.getByRole('button',{name:'Шоу: Тестове шоу'}).waitFor();
      await page.getByText('Знайдено 533 позиції',{exact:true}).waitFor();

      await filterButton.click();
      assert.equal(await dialog.locator('select').count(),0);
      await dialog.locator('summary').filter({hasText:'Стан'}).click();
      await dialog.getByRole('button',{name:'Не перевірено',exact:true}).click();
      assert.equal(await counter.textContent(),'1','Draft should not change the catalog');
      await page.keyboard.press('Escape');
      assert(await dialog.isHidden());
      assert.equal(await counter.textContent(),'1');
      await filterButton.click();
      await dialog.locator('summary').filter({hasText:'Стан'}).click();
      await dialog.getByRole('button',{name:'Не перевірено',exact:true}).click();
      await dialog.getByRole('button',{name:'Застосувати'}).click();
      assert.equal(await counter.textContent(),'2');
      await page.getByText('Знайдено 532 позиції',{exact:true}).waitFor();

      await page.getByRole('button',{name:'Пошук',exact:true}).click();
      const search=page.getByRole('searchbox',{name:'Пошук майна'});
      await search.fill('Яскрава фінальна декорація');
      assert.equal(await cards.count(),1);
      await page.getByRole('button',{name:'Список',exact:true}).click();
      assert.equal(await page.locator('.asset-list').count(),1);
      const card=cards.first();
      assert.match(await card.locator('.catalog-item-info').textContent(),/IMP-1063/);
      assert.equal(await card.locator('.catalog-item-side strong').getAttribute('aria-label'),'Кількість не уточнено');
      assert.match(await card.textContent(),/Тестове шоу \(за джерелом\)Місце потребує уточнення/);
      assert.equal(await card.locator('.catalog-condition').getAttribute('data-condition'),'unverified');
      assert((await card.locator('.catalog-thumb').boundingBox()).width<=66,'Compact thumbnail');
      const textFits=await card.locator('.catalog-item-info').evaluate(el=>
        [...el.querySelectorAll('strong,small')].every(text=>text.scrollWidth<=text.clientWidth+1));
      assert(textFits,'List content must wrap without truncation');
      await card.click();
      await page.getByRole('heading',{name:'Яскрава фінальна декорація',exact:true}).waitFor();
      assert.equal(await page.getByRole('button',{name:'Друк QR-етикетки'}).count(),0);
      await page.getByRole('button',{name:'Редагувати'}).click();
      assert.equal(await page.locator('dialog [name=name]').inputValue(),'  -- “яскрава   фінальна декорація”  —  ');
      await page.getByRole('button',{name:'Скасувати'}).click();
      await page.goBack();
      assert.equal(await search.inputValue(),'Яскрава фінальна декорація');
      assert.equal(await counter.textContent(),'2');
      await page.getByRole('button',{name:'Прибрати фільтр Тестове шоу'}).click();
      assert.equal(await counter.textContent(),'1');
      await filterButton.click();
      await dialog.getByRole('button',{name:'Скинути всі'}).click();
      assert(await counter.isHidden());
      await search.fill('');
      await page.getByRole('button',{name:'Категорія',exact:true}).click();
      await dialog.getByRole('button',{name:'Техніка',exact:true}).click();
      assert.equal(await cards.count(),1);
      await page.getByRole('button',{name:'Прибрати фільтр Техніка'}).click();
      await page.getByRole('button',{name:'Склад',exact:true}).click();
      await dialog.getByRole('button',{name:'Тестовий склад',exact:true}).click();
      await page.getByRole('button',{name:'Прибрати фільтр Тестовий склад'}).click();

      await page.reload();
      await page.waitForFunction(()=>!!me?.catalogPermissions);
      await page.evaluate(()=>go('catalog'));
      await page.getByText('Знайдено 1064 позиції',{exact:true}).waitFor();
      assert.equal(await page.getByRole('button',{name:'Список',exact:true}).getAttribute('aria-pressed'),'true');
      await page.getByRole('button',{name:'Сортування'}).click();
      assert.equal(await dialog.locator('select').count(),0);
      await dialog.getByRole('button',{name:'Нещодавно змінені'}).click();
      assert(await dialog.isHidden());
      assert.match(await page.getByRole('button',{name:'Сортування'}).textContent(),/Нещодавно змінені/);
      const preserveModels=await page.evaluate(()=>[
        displayAssetName({import_id:2,name:' -12 ARRI LED-200 '}),
        displayAssetName({import_id:3,name:'Рама «Дім»'}),
        displayAssetName({name:'  «Назва співробітника»  '})
      ]);
      assert.deepEqual(preserveModels,['-12 ARRI LED-200','Рама «Дім»','  «Назва співробітника»  ']);

      // Return from an item reached after scrolling a dense list.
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
    console.log('PASS catalog UX: 1064 rows, quick and combined sheets, list layout, original names, sorting and return scroll at 320/390/834/1440 px');
  } finally {await browser.close();}
}
test().catch(error=>{console.error(error);process.exitCode=1;});
