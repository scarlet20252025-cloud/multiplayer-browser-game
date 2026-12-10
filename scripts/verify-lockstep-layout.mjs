// Real generated match shell; an authored iframe fixture avoids GPU/game load.
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {chromium} from 'playwright';
import {startHtml5ResearchHost} from './html5-research-host.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'match-layout-'));
const {values} = parseArgs({options:{origin:{type:'string'}}});
let app, browser;
try {
  await mkdir(path.join(root, 'fixture'));
  await writeFile(path.join(root, 'fixture/netplay.mjs'), 'export async function createGame(){}');
  app = values.origin ? {url:values.origin, close:async()=>{}} : await startHtml5ResearchHost({root, games: [{id:'fixture', title:'画面自适应验证', dir:'fixture', serveRoot:root,
    runtime:'browser-lockstep', bridgeFile:'netplay.mjs'}], lobbyWsUrl:'ws://127.0.0.1:1234/lobby'});
  browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(app.url + (values.origin ? '/bad-ice-cream/index.html' : '/fixture/index.html'));
  await page.waitForSelector('.game-loader[data-phase="ended"]');
  await page.evaluate(() => {
    const iframe = document.createElement('iframe');
    iframe.style.cssText = 'width:100%;aspect-ratio:550 / 550;border:0;display:block';
    document.querySelector('#match-stage').append(iframe);
  });
  const results = [];
  for (const viewport of [{width:1920,height:1080},{width:1366,height:768},{width:1280,height:600},
    {width:1067,height:600},{width:390,height:844},{width:844,height:390}]) {
    await page.setViewportSize(viewport);
    await page.waitForTimeout(80);
    const bounds = await page.evaluate(() => {
      const view = document.querySelector('#match-view').getBoundingClientRect();
      const frame = document.querySelector('#match-stage iframe').getBoundingClientRect();
      return {x:view.x,y:view.y,right:view.right,bottom:view.bottom,width:frame.width,height:frame.height,
        scrollWidth:document.documentElement.scrollWidth,scrollHeight:document.documentElement.scrollHeight};
    });
    assert.ok(bounds.x >= 0 && bounds.right <= viewport.width + 1, JSON.stringify({viewport,bounds}));
    assert.ok(bounds.bottom <= viewport.height + 1, JSON.stringify({viewport,bounds}));
    assert.ok(Math.abs(bounds.width - bounds.height) < 1, 'Square original stage must retain aspect');
    assert.ok(bounds.scrollWidth <= viewport.width, 'No horizontal page overflow');
    if (viewport.width > 760) assert.ok(bounds.scrollHeight <= viewport.height, 'Desktop shell includes its bottom padding inside viewport');
    results.push({viewport,...bounds});
  }
  await page.evaluate(async () => {
    const {mountGameLoader} = await import('/__lockstep__/loading.mjs');
    window.fixtureLoader = mountGameLoader(document.querySelector('#match-view'), {backUrl:'/?room=fixture'});
    fixtureLoader.show({phase:'result',title:'关卡通过！',detail:'双方确认后进入第 2 关。',retryLabel:'下一关 0/2',retry:()=>{}});
  });
  const card = page.locator('.game-loader[data-phase="result"]').first();
  await card.locator('.game-loader__retry').waitFor();
  assert.equal(await card.locator('.cl-route').isVisible(), false);
  assert.equal(await card.locator('.cl-number').isVisible(), false);
  await mkdir('local/evidence', {recursive:true});
  await writeFile('local/evidence/lockstep-layout'+(values.origin?'-public':'')+'.json',JSON.stringify({passed:true,origin:app.url,results},null,2)+'\n');
  console.log('PASS stage fits viewport and preserves aspect in six desktop/mobile sizes; result has no download UI');
} finally { await browser?.close(); await app?.close(); await rm(root,{recursive:true,force:true}); }
