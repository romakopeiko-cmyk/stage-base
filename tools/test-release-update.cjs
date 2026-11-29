'use strict';

const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

async function test() {
  const root = path.join(__dirname,'..');
  const olderRef = process.env.STAGE_UPDATE_BASE || 'a37a47815397e5ad965ba42c9bf3461bf8c15de9';
  const scripts = ['release.js','offline.js'];
  const older = Object.fromEntries(scripts.map(file => [file,
    execFileSync('git',['show',olderRef+':'+file],{cwd:root,encoding:'utf8'})]));
  const candidate = Object.fromEntries(scripts.map(file => [file,fs.readFileSync(path.join(root,file),'utf8')]));
  let current=older;
  const server=http.createServer((request,response)=>{
    const file=request.url.split('?')[0].slice(1);
    response.setHeader('Cache-Control','no-store');
    if(scripts.includes(file)){
      response.setHeader('Content-Type','application/javascript');
      response.end(current[file]);
    }else if(file===''){
      response.setHeader('Content-Type','text/html;charset=utf-8');
      const version=current===older?'legacy':'candidate';
      response.end(`<!doctype html><title>Stage Base</title><h1>${version}</h1><dialog>Test editor</dialog><script src="./release.js?v=${version}"></script>`);
    }else{
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  let browser;
  try{
    browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
    const page=await browser.newPage({viewport:{width:390,height:845},isMobile:true,hasTouch:true});
    const base=`http://127.0.0.1:${server.address().port}/`;
    await page.goto(base);
    await page.waitForFunction(()=>Boolean(navigator.serviceWorker.controller));
    assert.equal(await page.evaluate(()=>stageRelease),'2.2.6');
    current=candidate;
    await page.evaluate(async()=>{await (await navigator.serviceWorker.getRegistration()).update();});
    const notice=page.locator('#stage-update');
    await notice.waitFor({state:'visible'});
    await page.evaluate(()=>document.querySelector('dialog').showModal());
    await notice.getByRole('button',{name:'Оновити'}).evaluate(button=>button.click());
    await notice.getByText(/Збережіть або закрийте форму/).waitFor();
    await page.evaluate(()=>document.querySelector('dialog').close());
    await Promise.all([page.waitForNavigation(),notice.getByRole('button',{name:'Оновити'}).click()]);
    const version=await page.evaluate(()=>stageRelease);
    assert.notEqual(version,'2.2.6');
    assert.equal(await page.getByRole('heading').textContent(),'candidate');
    assert.deepEqual(await page.evaluate(()=>caches.keys()),[]);
    // Disconnect the actual server so that the worker must handle offline navigation.
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    const offline=await page.goto(base);
    assert.equal(offline.status(),503);
    assert.equal(offline.headers()['x-stage-version'],version);
    await page.getByRole('heading',{name:'Немає підключення'}).waitFor();
    console.log('PASS PWA worker transition 2.2.6 → '+version+', open editor protection, offline response and empty Cache Storage');
  }finally{
    await browser?.close();
    if(server.listening) await new Promise(resolve=>server.close(resolve));
  }
}

test().catch(error=>{console.error(error);process.exitCode=1;});
