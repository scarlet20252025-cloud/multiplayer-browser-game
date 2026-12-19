import {chromium} from 'playwright';
const browser = await chromium.launch({channel:'msedge', headless:true, args:['--mute-audio','--no-proxy-server']});
const page = await browser.newPage();
page.on('request', r=>{ if(/\.ttf($|\?)/.test(r.url())) { const h=r.headers(); console.log('REQ', r.url().slice(-60), 'range=',h['range'],'ae=',h['accept-encoding'],'purpose=',h['sec-purpose']); } });
page.on('response', async r=>{ if(/\.ttf($|\?)/.test(r.url())) { const h=r.headers(); console.log('RESP', r.status(), r.url().slice(-60), 'cl=',h['content-length'],'ce=',h['content-encoding'],'len=', (()=>{try{return r.headers()['content-length']}catch{return '?'}})()); try{ const b=await r.body(); console.log('  bodylen', b.length); }catch(e){ console.log('  bodyerr', String(e).slice(0,120)); } } });
page.on('requestfailed', r=>{ if(/\.ttf($|\?)/.test(r.url())) console.log('FAILED', r.url().slice(-60), r.failure()?.errorText); });
await page.goto('http://39.108.93.52:10011/pvz2-gardendless/index.html?room=probe&game=pvz2-gardendless&level=0&seat=0&names=A%7CB#token=000000000000000000000000000000000000000000000000', {waitUntil:'domcontentloaded', timeout:60000});
await page.waitForTimeout(40000);
await browser.close();
