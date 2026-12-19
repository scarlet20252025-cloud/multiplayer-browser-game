import http from 'http';
import { chromium } from 'playwright';
const srv = http.createServer((q, r) => { r.writeHead(200, {'content-type':'text/html'}); r.end(`<!doctype html><html><body><canvas id="c" width="1280" height="800"></canvas><script>
window.__stats = { raf: 0, timer16: 0, timer250: 0, worker: 0, vis: document.visibilityState };
let n = 0;
function rafLoop(){ window.__stats.raf++; requestAnimationFrame(rafLoop); }
requestAnimationFrame(rafLoop);
setInterval(() => { window.__stats.timer16++; }, 16);
setInterval(() => { window.__stats.timer250++; window.__stats.vis = document.visibilityState; }, 250);
const src = 'let n=0; setInterval(()=>{ n++; postMessage(n); }, 16);';
const w = new Worker(URL.createObjectURL(new Blob([src], {type:'text/javascript'})));
w.onmessage = (e) => { window.__stats.worker = e.data; };
window.__start = () => { window.__stats.raf = 0; window.__stats.timer16 = 0; window.__stats.worker = 0; window.__stats.timer250 = 0; };
</script></body></html>`); });
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${srv.address().port}/`;
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server'] });
const ctx = await browser.newContext();
const p1 = await ctx.newPage(); await p1.goto(url);
const p2 = await ctx.newPage(); await p2.goto(url);
await p2.bringToFront();
await p1.evaluate(() => window.__start());
await new Promise(r => setTimeout(r, 5000));
const s1 = await p1.evaluate(() => ({ ...window.__stats, vis: document.visibilityState, hidden: document.hidden }));
const s2 = await p2.evaluate(() => ({ ...window.__stats, vis: document.visibilityState }));
console.log('page1 (background):', JSON.stringify(s1));
console.log('page2 (front):', JSON.stringify(s2));
// now try visibilitychange to hidden page: does a worker-driven rAF shim work?
const r = await p1.evaluate(async () => {
  const t0 = performance.now();
  const src = 'let t=null; onmessage=(m)=>{ if(m===\"start\"){ t=setInterval(()=>postMessage(0), 16);} else if(m===\"stop\"){clearInterval(t);} };';
  const w = new Worker(URL.createObjectURL(new Blob([src], {type:'text/javascript'})));
  let n = 0; w.onmessage = () => { n++; };
  w.postMessage('start');
  await new Promise(r => setTimeout(r, 3000));
  w.postMessage('stop');
  return { workerMsgs3s: n, elapsed: Math.round(performance.now() - t0) };
});
console.log('page1 worker 3s:', JSON.stringify(r));
await browser.close(); srv.close();
