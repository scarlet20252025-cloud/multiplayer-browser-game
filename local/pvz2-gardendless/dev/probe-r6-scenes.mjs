// Round-6 probe: host-only world map scene buttons -> zenGarden / almanac / store, component APIs,
// how to go back, store purchase, zen garden nodes/tools. Uses provisioned package + static server.
// Usage: node local/pvz2-gardendless/dev/probe-r6-scenes.mjs [pkgDir]
import { spawn } from 'child_process';
import net from 'net';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = process.argv[2] || 'C:/Users/63526/AppData/Local/Temp/pvz2-gardendless-r6-pkg';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const waitLine = (child, re, ms, label) => new Promise((res, rej) => { let b = ''; const t = setTimeout(() => { cleanup(); rej(new Error('timeout ' + label)); }, ms); const on = d => { b += d; if (re.test(b)) { cleanup(); res(); } }; const onExit = c => { cleanup(); rej(new Error(label + ' exited ' + c)); }; function cleanup() { clearTimeout(t); child.stdout.off('data', on); child.stderr.off('data', on); child.off('exit', onExit); } child.stdout.on('data', on); child.stderr.on('data', on); child.on('exit', onExit); });
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm', '.bin': 'application/octet-stream', '.cconb': 'application/octet-stream', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.fnt': 'text/plain', '.atlas': 'text/plain', '.plist': 'application/xml' };
function startStatic(root, port) {
  const server = http.createServer((req, res) => {
    try { const u = new URL(req.url, 'http://x'); let rel = decodeURIComponent(u.pathname); if (rel === '/') rel = '/index.html'; const file = path.join(root, rel); if (!file.startsWith(root)) { res.writeHead(403); return res.end(); } fs.stat(file, (err, st) => { if (err || !st.isFile()) { res.writeHead(404); return res.end('404'); } res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'content-length': st.size, 'cache-control': 'no-store' }); fs.createReadStream(file).pipe(res); }); } catch (e) { res.writeHead(500); res.end(); }
  });
  return new Promise((res) => server.listen(port, '127.0.0.1', () => res(server)));
}
const relayPort = await freePort(), servePort = await freePort();
const relay = spawn(process.execPath, [path.join(HERE, 'relay.mjs'), String(relayPort), '--host', '127.0.0.1'], { cwd: HERE });
await waitLine(relay, /coop relay listening/, 8000, 'relay');
const server = await startStatic(path.resolve(PKG), servePort);
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server', '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
page.on('console', m => { const t = m.text(); if (/^\[coop\]/.test(t) && /WARN|ERR|scene|intent/i.test(t)) console.log('PAGE:', t.slice(0, 220)); else if (m.type() === 'error') console.log('PAGE ERR:', t.slice(0, 220)); });
page.on('pageerror', e => console.log('PAGEERROR:', String(e && e.stack || e).slice(0, 600)));
const q = new URLSearchParams({ seat: '0', room: 'r6sc', names: '向日葵队长|豌豆射手', coopws: `ws://127.0.0.1:${relayPort}/` });
await page.goto(`http://127.0.0.1:${servePort}/?${q}`, { waitUntil: 'domcontentloaded' });
const waitEval = async (fn, ms, label, step = 250) => { const t0 = Date.now(); let last = null; while (Date.now() - t0 < ms) { try { const v = await page.evaluate(fn); last = v; if (v) return v; } catch (e) { last = String(e); } await sleep(step); } throw new Error('timeout ' + label + ' last=' + JSON.stringify(last).slice(0, 300)); };
const canvasFracToClient = async (fx, fy) => page.evaluate(({ fx, fy }) => { const cv = document.querySelector('#pz-stage canvas') || document.querySelector('canvas'); const b = cv.getBoundingClientRect(); return { x: b.left + fx * b.width, y: b.top + fy * b.height }; }, { fx, fy });
const clickNode = async (label, expr) => {
  const info = await page.evaluate((code) => { try { let n = (0, eval)(code); if (!n) return { err: 'no node' }; if (n.node) n = n.node; const wp = n.worldPosition || (n.node && n.node.worldPosition); if (!wp) return { err: 'no wp' }; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height, w: wp.x, h: wp.y, visW: vis.width, visH: vis.height, name: n.name }; } catch (e) { return { err: String(e) }; } }, expr);
  console.log('NODE', label, JSON.stringify(info));
  if (info.err) return null;
  const pt = await canvasFracToClient(info.fx, info.fy);
  const hit = await page.evaluate(({ x, y }) => { const el = document.elementFromPoint(x, y); const cv = document.querySelector('#pz-stage canvas') || document.querySelector('canvas'); const b = cv.getBoundingClientRect(); return { el: el && (el.id || el.tagName + '.' + el.className), inside: x >= b.left && x <= b.right && y >= b.top && y <= b.bottom, scrollY: window.scrollY, cv: { l: Math.round(b.left), t: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height) } }; }, pt);
  console.log('CLICK', label, JSON.stringify({ pt: { x: Math.round(pt.x), y: Math.round(pt.y) }, hit }));
  await page.mouse.move(pt.x, pt.y); await sleep(120); await page.mouse.down(); await sleep(60); await page.mouse.up(); await sleep(150);
  return { info, pt };
};
try {
  await waitEval(() => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 120000, 'menu', 300);
  await sleep(2500);
  console.log('PP at menu:', JSON.stringify(await page.evaluate(() => { try { const pp = JSON.parse(localStorage.getItem('PvZ2_PlayerProperties') || '[]')[0] || {}; return { coin: pp.coin, gem: pp.gem, forceLevel: pp.forceLevel, tutorial1: pp.levelProps?.tutorial1?.progress, egypt1: pp.levelProps?.egypt1?.progress, egypt2: pp.levelProps?.egypt2?.progress, w1: pp.worldProps?.[1], w2: pp.worldProps?.[2], features: pp.features }; } catch (e) { return { err: String(e) }; } })));
  // click Play node
  const play = await clickNode('PlayButton', "cc.find('Canvas/PlayButton')");
  await waitEval(() => window.__coop.scene === 'worldMapScene', 15000, 'worldMapScene', 250);
  await sleep(1200);
  console.log('WORLD MAP:', JSON.stringify(await page.evaluate(() => { const W = window.__coop.modules.WorldMapScene; const c = W && W.component; if (!c) return { err: 'no comp' }; const keys = Object.keys(c).filter(k => /button|Button|pointed|busy|currentWM|level/i.test(k)); return { scene: cc.director.getScene().name, keys, hasZ: !!c.zengardenButton, hasA: !!c.almanacButton, hasS: !!c.storeButton, isBusy: c.isBusy ? c.isBusy() : null, wm: c.currentWM && c.currentWM.displayEnum }; })));
  // zen garden
  await clickNode('zengardenButton', "window.__coop.modules.WorldMapScene.component.zengardenButton");
  let zs = null; try { zs = await waitEval(() => { const n = cc.director.getScene()?.name; return n && n !== 'worldMapScene' ? n : null; }, 8000, 'zen scene', 250); } catch (e) { console.log('zen timeout'); }
  console.log('zen scene:', zs);
  await sleep(1800);
  console.log('ZEN INFO:', JSON.stringify(await page.evaluate(() => {
    try {
      const sc = cc.director.getScene(); const W = window.__coop.modules; const z = sc.getComponent('zenGardenScene') || (W.zenGardenScene && W.zenGardenScene.component);
      const names = []; try { const walk = (n, d) => { if (d > 7) return; if (/water|can|tool|glove|cart|exit|back|pot|slot|plant|flower|select|fertil|pest|juke/i.test(n.name)) names.push(n.name + ':' + n.active); for (const c of (n.children || [])) walk(c, d + 1); }; walk(sc, 0); } catch (e) { /* */ }
      const keys = z ? Object.keys(z).filter(k => /button|Button|exit|tool|water|can|select|mouse|slot|plant|zen/i.test(k)) : [];
      let plants = null, zg = null; try { const PP = W.AllPlayerProperties.currentPlayer; zg = PP.zengarden ? Object.keys(PP.zengarden) : null; plants = z && z.getPlants ? (z.getPlants(0) || []).length : null; } catch (e) { /* */ }
      return { scene: sc.name, hasComp: !!z, keys, names: names.slice(0, 40), zg, plants };
    } catch (e) { return { err: String(e) }; }
  })).slice(0, 2500));
  await page.screenshot({ path: path.join(HERE, 'shots', 'probe-r6-zen.png') });
  // try exitToMap via component
  console.log('zen exit call:', JSON.stringify(await page.evaluate(async () => { try { const sc = cc.director.getScene(); const z = sc.getComponent('zenGardenScene'); if (z && z.exitToMap) { await z.exitToMap(); return { ok: true }; } const K = window.__coop.modules.KeyListener; if (K && K.GoToWorldmap) { await K.GoToWorldmap(); return { ok: 'key' }; } return { err: 'no exit' }; } catch (e) { return { err: String(e) }; } })));
  try { await waitEval(() => window.__coop.scene === 'worldMapScene', 10000, 'back worldmap', 250); console.log('back at worldMapScene'); } catch (e) { console.log('back timeout, scene=', await page.evaluate(() => cc.director.getScene()?.name)); }
  await sleep(1500);
  // almanac
  await clickNode('almanacButton', "window.__coop.modules.WorldMapScene.component.almanacButton");
  let as = null; try { as = await waitEval(() => { const n = cc.director.getScene()?.name; return n && n !== 'worldMapScene' ? n : null; }, 8000, 'almanac scene', 250); } catch (e) { console.log('almanac timeout'); }
  console.log('almanac scene:', as);
  await sleep(1500);
  console.log('ALMANAC INFO:', JSON.stringify(await page.evaluate(() => { try { const sc = cc.director.getScene(); const comps = []; const walk = (n) => { for (const c of (n.components || n._components || [])) { const cn = c && c.constructor && c.constructor.name; if (cn && /almanac/i.test(cn)) comps.push({ node: n.name, cn, keys: Object.keys(c).filter(k => /page|Page|switch|tab|next|prev|exit|button|Button/i.test(k)).slice(0, 20) }); } for (const ch of (n.children || [])) walk(ch); }; walk(sc); const z = sc.getComponentsInChildren(cc.Component || Object).slice(0, 1); const names = []; try { const w = (n, d) => { if (d > 8) return; if (/next|prev|back|exit|page|tab|card|close|switch/i.test(n.name)) names.push(n.name + ':' + n.active); for (const c of (n.children || [])) w(c, d + 1); }; w(sc, 0); } catch (e) {} return { scene: sc.name, comps: comps.slice(0, 8), names: names.slice(0, 40) }; } catch (e) { return { err: String(e) }; } })).slice(0, 2500));
  await page.screenshot({ path: path.join(HERE, 'shots', 'probe-r6-almanac.png') });
  console.log('almanac exit:', JSON.stringify(await page.evaluate(async () => { try { const K = window.__coop.modules.KeyListener; await K.GoToWorldmap(); return { ok: true }; } catch (e) { return { err: String(e) }; } })));
  try { await waitEval(() => window.__coop.scene === 'worldMapScene', 10000, 'back worldmap2', 250); } catch (e) { console.log('back2 timeout scene=', await page.evaluate(() => cc.director.getScene()?.name)); }
  await sleep(1500);
  // store
  await clickNode('storeButton', "window.__coop.modules.WorldMapScene.component.storeButton");
  let ss = null; try { ss = await waitEval(() => { const n = cc.director.getScene()?.name; return n && n !== 'worldMapScene' ? n : null; }, 8000, 'store scene', 250); } catch (e) { console.log('store timeout'); }
  console.log('store scene:', ss);
  await sleep(1500);
  console.log('STORE INFO:', JSON.stringify(await page.evaluate(() => { try { const sc = cc.director.getScene(); const st = window.__coop.modules.Store && window.__coop.modules.Store.component; const keys = st ? Object.keys(st).filter(k => /tab|Tab|button|Button|exit|back|commodity|Commodity/i.test(k)).slice(0, 30) : null; return { scene: sc.name, hasStore: !!st, keys, tab: st && st.__coopTab }; } catch (e) { return { err: String(e) }; } })).slice(0, 1500));
  await page.screenshot({ path: path.join(HERE, 'shots', 'probe-r6-store.png') });
  console.log('store exit:', JSON.stringify(await page.evaluate(async () => { try { const K = window.__coop.modules.KeyListener; await K.GoToWorldmap(); return { ok: true }; } catch (e) { return { err: String(e) }; } })));
  try { await waitEval(() => window.__coop.scene === 'worldMapScene', 10000, 'back worldmap3', 250); } catch (e) { console.log('back3 timeout scene=', await page.evaluate(() => cc.director.getScene()?.name)); }
  console.log('done');
} catch (e) { console.log('PROBE ERROR:', e.stack || e); console.log('scene now:', await page.evaluate(() => cc.director.getScene()?.name).catch(() => '?')); }
finally { try { await browser.close(); } catch { /* */ } relay.kill(); server.close(); }
