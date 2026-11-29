'use strict';

const assert=require('node:assert/strict');
const {mkdir}=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright-core');
const {fixture}=require('./capture-brand-master.cjs');

const base=new URL(process.env.STAGE_TEST_URL||'http://127.0.0.1:19187/');
assert(['127.0.0.1','localhost'].includes(base.hostname));
const widths=[320,375,390,430,768,834,1024,1280,1440,1920,2560];
const scenarios=widths.map(width=>({width,height:width<500?844:900,touch:width<1024}));
scenarios.push({width:844,height:390,touch:true},{width:1024,height:768,touch:true});
const out=process.env.STAGE_PROFILE_SCREENSHOTS;
const media=process.env.STAGE_REFERENCE_MEDIA;

async function run(){
  if(out) await mkdir(out,{recursive:true});
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
  try{
    for(const {width,height,touch} of scenarios){
      const page=await browser.newPage({viewport:{width,height},isMobile:touch&&width<500,hasTouch:touch,serviceWorkers:'block'});
      const errors=[];
      page.on('pageerror',e=>errors.push(e.message));
      await page.route('**/*',async route=>{
        const url=new URL(route.request().url());
        if(url.pathname.endsWith('/supabase.js'))
          await route.fulfill({contentType:'application/javascript',body:`(${fixture.toString()})(true)`});
        else if(media&&url.hostname==='fixture.invalid') await route.fulfill({path:path.join(media,path.basename(url.pathname))});
        else if(url.origin===base.origin) await route.continue();
        else await route.abort();
      });
      const label=`${width}x${height}${touch?'-touch':''}`;
      const button=name=>page.getByRole('button',{name,exact:true});
      const nav=page.getByRole('navigation',{name:'Основна навігація'});
      const dialog=page.getByRole('dialog');
      const shot=async name=>{
        if(out&&['390x844-touch','834x900-touch','1440x900','2560x900'].includes(label)){
          await page.evaluate(()=>Promise.all([...document.images].filter(img=>img.currentSrc).map(img=>img.decode().catch(()=>{}))));
          await page.screenshot({path:path.join(out,`${label}-${name}.jpg`),type:'jpeg',quality:78,animations:'disabled'});
        }
      };
      const bounds=async (selector,name)=>{
        await page.locator(selector).first().waitFor({state:'visible'});
        const geometry=await page.evaluate(()=>({
          page:document.documentElement.scrollWidth,
          modal:[...document.querySelectorAll('dialog[open]')].every(e=>e.scrollWidth<=e.clientWidth+1)
        }));
        assert(geometry.page<=width+1&&geometry.modal,`${label} ${name} overflow: ${JSON.stringify(geometry)}`);
      };
      await page.goto(base.href);
      await bounds('.task-card-open','tasks');
      const bar=await nav.boundingBox();
      if(!touch&&width>=1024){
        assert(bar.x===0&&bar.y===0&&bar.height>=height-1,`${label} desktop sidebar`);
      }else{
        assert(bar.y+bar.height>=height-1&&bar.height<height/2,`${label} bottom navigation`);
      }
      await nav.getByRole('button',{name:'Каталог',exact:true}).click();
      await bounds('.asset-grid .catalog-item','catalog gallery');
      const columns=await page.locator('.asset-grid').evaluate(e=>getComputedStyle(e).gridTemplateColumns.split(' ').length);
      assert(columns>=(width<500?2:width<1280?3:4),`${label} catalog columns ${columns}`);
      await shot('catalog');
      await button('Список').click();
      await bounds('.asset-list .catalog-item','catalog list');
      assert.equal(await page.locator('.catalog-table-heading').isVisible(),!touch&&width>=1024);
      if(!touch&&width===1440) await shot('table');
      await page.locator('.asset-list .catalog-item').first().click();
      await bounds('.asset-detail-title','asset detail');
      if(width>=768){
        const mediaBox=await page.locator('.stage-asset-media').boundingBox();
        const detailsBox=await page.locator('.stage-asset-content').boundingBox();
        assert(mediaBox.x+mediaBox.width<=detailsBox.x+1,`${label} asset workspace split`);
      }
      await button('Редагувати').click();
      await bounds('dialog[open] form','asset editor');
      await button('Скасувати').click();
      await nav.getByRole('button',{name:'Шоу',exact:true}).click();
      await bounds('.catalog-location-card','shows');
      await page.locator('[data-location-tab=warehouses]').click();
      await bounds('.catalog-location-card','warehouses');
      await nav.getByRole('button',{name:'Профіль',exact:true}).click();
      await bounds('.stage-profile-identity','profile');
      if(width===834) await shot('profile');
      await button('Команда').click();
      await bounds('#team-members article','team');
      if(width===1440) await shot('team');
      await page.getByRole('button',{name:'Дії працівника'}).last().click();
      await dialog.getByRole('button',{name:'Права доступу',exact:true}).click();
      await bounds('dialog[open] .team-admin-status','access editor');
      if(width===390) await shot('permissions');
      await button('Скасувати').click();
      await page.getByRole('button',{name:'Запросити працівника'}).click();
      await dialog.getByLabel('Електронна пошта').fill('worker@example.invalid');
      await bounds('dialog[open] .team-form','invitation');
      if(width===834) await shot('invitation');
      assert.deepEqual(errors,[]);
      await page.close();
      console.log(`PASS ${label}`);
    }
  }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
