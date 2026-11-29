'use strict';

const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

async function test() {
  const root = path.join(__dirname,'..');
  const olderRef = process.env.STAGE_UPDATE_BASE || '3935f5808a46b84eea2ee756edca02994434798e';
  const scripts = ['release.js','offline.js'];
  const older = Object.fromEntries(scripts.map(file => [file,
    execFileSync('git',['show',olderRef+':'+file],{cwd:root,encoding:'utf8'})]));
  const candidate = Object.fromEntries(scripts.map(file => [file,fs.readFileSync(path.join(root,file),'utf8')]));
  const versionOf=source=>source.match(/const stageRelease = '([^']+)'/)[1];
  const earlierVersion=versionOf(older['release.js']);
  const candidateVersion=versionOf(candidate['release.js']);
  const futureVersion=candidateVersion+'-test';
  const future=Object.fromEntries(scripts.map(file=>[file,candidate[file].replaceAll(candidateVersion,futureVersion)]));
  let current=older;
  const server=http.createServer((request,response)=>{
    const file=request.url.split('?')[0].slice(1);
    response.setHeader('Cache-Control','no-store');
    if(scripts.includes(file)){
      response.setHeader('Content-Type','application/javascript');
      response.end(current[file]);
    }else if(file===''){
      response.setHeader('Content-Type','text/html;charset=utf-8');
      const version=current===older?'legacy':current===future?'future':'candidate';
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
    assert.equal(await page.evaluate(()=>stageRelease),earlierVersion);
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
    assert.notEqual(version,earlierVersion);
    assert.equal(version,candidateVersion);
    assert.equal(await page.getByRole('heading').textContent(),'candidate');
    assert.deepEqual(await page.evaluate(()=>caches.keys()),[]);
    current=future;
    await page.evaluate(async()=>{await (await navigator.serviceWorker.getRegistration()).update();});
    await notice.waitFor({state:'visible'});
    await page.evaluate(()=>{
      window.testForegroundVisit=()=>{
        Object.defineProperty(document,'hidden',{configurable:true,value:true});
        document.dispatchEvent(new Event('visibilitychange'));
        Object.defineProperty(document,'hidden',{configurable:true,value:false});
        document.dispatchEvent(new Event('visibilitychange'));
      };
      document.querySelector('dialog').showModal();
      window.testForegroundVisit();
    });
    assert.equal(await page.evaluate(()=>stageRelease),version);
    assert.equal(await notice.getByRole('button',{name:'Оновити'}).isEnabled(),true);
    await Promise.all([page.waitForNavigation(),page.evaluate(()=>{
      document.querySelector('dialog').close();
      window.testForegroundVisit();
    })]);
    assert.equal(await page.getByRole('heading').textContent(),'future');
    assert.equal(await page.evaluate(()=>stageRelease),futureVersion);
    // Disconnect the actual server so that the worker must handle offline navigation.
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    const offline=await page.goto(base);
    assert.equal(offline.status(),503);
    assert.equal(offline.headers()['x-stage-version'],futureVersion);
    await page.getByRole('heading',{name:'Немає підключення'}).waitFor();
    console.log('PASS PWA worker transition '+earlierVersion+' → '+version+', automatic next update on foreground, editor protection and offline response');
  }finally{
    await browser?.close();
    if(server.listening) await new Promise(resolve=>server.close(resolve));
  }
}

test().catch(error=>{console.error(error);process.exitCode=1;});
