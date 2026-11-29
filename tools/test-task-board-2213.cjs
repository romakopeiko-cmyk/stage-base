'use strict';
const assert=require('node:assert/strict');
const {chromium}=require('playwright-core');
const {fixture}=require('./test-brand-workspace-ui.cjs');

async function check(){
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
  const base=process.env.STAGE_TEST_URL||'http://127.0.0.1:19190/';
  try{
    for(const touch of [false,true]){
      const page=await browser.newPage({viewport:{width:touch?390:1600,height:900},isMobile:touch,hasTouch:touch});
      await page.route('**/supabase.js',route=>route.fulfill({contentType:'application/javascript',body:'('+fixture.toString()+')(true)'}));
      await page.goto(base);
      const metric=page.locator('#task-metrics button').filter({hasText:'В роботі'});
      await metric.click();
      assert.equal(await metric.getAttribute('aria-pressed'),'true');
      assert.equal(await page.locator('.task-card').count(),0);
      await metric.click();
      await page.locator('.task-card').first().waitFor();
      await page.getByRole('button',{name:'Дошка',exact:true}).click();
      const board=page.locator('.task-board');
      const item=board.locator('[data-column=planned] .task-card');
      const handle=item.getByRole('button',{name:'Перетягнути SB-041'});
      await handle.scrollIntoViewIfNeeded();
      const from=await handle.boundingBox();
      const x=Math.round(from.x+from.width/2),y=Math.round(from.y+from.height/2);
      const column=board.locator('[data-column=todo]');
      if(touch){
        const cdp=await page.context().newCDPSession(page);
        const rect=await board.boundingBox();
        const edge=Math.round(rect.x+rect.width-7);
        await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
        await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:edge,y}]});
        await page.waitForFunction(()=>document.querySelector('.task-board').scrollLeft>100);
        assert(await column.evaluate(el=>el.getBoundingClientRect().right>100));
        const next=await column.boundingBox();
        const targetX=Math.max(50,Math.min(300,Math.round(next.x+next.width/2)));
        await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:targetX,y}]});
        await page.waitForFunction(()=>document.querySelector('[data-column=todo]').classList.contains('task-drop-target'));
        await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      }else{
        const next=await column.boundingBox();
        await page.mouse.move(x,y);
        await page.mouse.down();
        await page.mouse.move(next.x+next.width/2,y,{steps:8});
        await column.and(page.locator('.task-drop-target')).waitFor();
        await page.mouse.up();
      }
      await column.locator('.task-card').waitFor();
      await page.evaluate(()=>{window.rejectNextTaskMove=true;});
      await column.getByRole('combobox',{name:'Змінити статус SB-041'}).selectOption('doing');
      await page.getByText('Сервер відхилив зміну',{exact:true}).waitFor();
      assert.equal(await column.locator('.task-card').count(),1);
      await column.getByRole('combobox',{name:'Змінити статус SB-041'}).selectOption('doing');
      await board.locator('[data-column=doing] .task-card').waitFor();
      await page.getByRole('button',{name:'Список',exact:true}).click();
      assert.match(await metric.innerText(),/1/);
      await metric.click();
      assert.equal(await page.locator('.task-card').count(),1);
      await page.close();
      console.log('PASS status filters, drag, alternative status control and rejected move on '+(touch?'touch':'mouse'));
    }
  }finally{await browser.close();}
}
check().catch(error=>{console.error(error);process.exitCode=1;});
