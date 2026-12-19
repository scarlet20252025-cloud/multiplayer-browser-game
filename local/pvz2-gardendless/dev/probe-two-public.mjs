import {chromium} from 'playwright';
const t0=Date.now();
const b1=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio','--no-proxy-server']});
const b2=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio','--no-proxy-server']});
const urls=[0,1].map(seat=>`http://39.108.93.52:10011/pvz2-gardendless/index.html?room=probe&game=pvz2-gardendless&level=0&seat=${seat}&names=A%7CB#token=000000000000000000000000000000000000000000000000`);
const pages=[await b1.newPage(),await b2.newPage()];
const fail=[[],[]];
for(const [i,p] of pages.entries()){
  p.on('requestfailed',r=>{ if(fail[i].length<10) fail[i].push(r.url().slice(-70)+' :: '+r.failure()?.errorText); });
  p.on('console',m=>{ if(m.type()==='error'&&fail[i].length<10) fail[i].push('CE '+m.text().slice(0,100)); });
}
await Promise.all(pages.map((p,i)=>p.goto(urls[i],{waitUntil:'domcontentloaded',timeout:60000}).catch(e=>console.log('goto err',i,String(e).slice(0,100)))));
let done=[false,false];
for(let t=0;t<100;t++){
  await new Promise(r=>setTimeout(r,2000));
  for(const i of [0,1]){
    if(done[i]) continue;
    const s=await pages[i].evaluate(()=>({scene:window.cc?.director?.getScene?.()?.name||null, coop:window.__coop?.state?.()?.phase||null})).catch(()=>({}));
    if(s.scene==='mainScene'||s.scene==='inGameScene'){ done[i]=true; console.log('page',i,'scene',s.scene,'t=',((Date.now()-t0)/1000).toFixed(0)); }
  }
  if(done.every(Boolean)) break;
}
console.log('done', done.map((d,i)=>`p${i}=${d}`).join(' '), 't', ((Date.now()-t0)/1000).toFixed(0));
console.log('fails', JSON.stringify(fail,null,1));
await Promise.all([b1.close().catch(()=>{}), b2.close().catch(()=>{})]); process.exit(0);
