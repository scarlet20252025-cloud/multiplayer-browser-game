// Round-5 probe: does the guest mirror Kernel-pult's 'corn'/'butter' projectiles? (lostcity5 auto-start, fast)
// Usage: node local/pvz2-gardendless/dev/probe-r5-proj.mjs
import { spawn } from 'child_process';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const waitLine = (child, re, ms, label) => new Promise((res, rej) => { let b = ''; const t = setTimeout(() => { cleanup(); rej(new Error('timeout ' + label)); }, ms); const on = d => { b += d; if (re.test(b)) { cleanup(); res(); } }; const onExit = c => { cleanup(); rej(new Error(label + ' exited ' + c)); }; function cleanup() { clearTimeout(t); child.stdout.off('data', on); child.stderr.off('data', on); child.off('exit', onExit); } child.stdout.on('data', on); child.stderr.on('data', on); child.on('exit', onExit); });
const relayPort = await freePort(), servePort = await freePort();
const relay = spawn(process.execPath, [path.join(HERE, 'relay.mjs'), String(relayPort), '--host', '127.0.0.1'], { cwd: HERE });
await waitLine(relay, /coop relay listening/, 8000, 'relay');
const serve = spawn(process.execPath, [path.join(HERE, 'serve-dev.mjs'), String(servePort), '--host', '127.0.0.1'], { cwd: HERE });
await waitLine(serve, /PvZ2 dev server/, 8000, 'serve');
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server', '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
const mk = async (seat) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const p = await ctx.newPage(); const key = seat === 0 ? 'host' : 'guest';
  p.on('console', m => { const t = m.text(); if (/^\[coop\]/.test(t) && /WARN|mirror|prj|projectile|guard|intent/i.test(t)) console.log(key + ':', t.slice(0, 240)); });
  p.on('pageerror', e => console.log(key + ' PAGEERROR:', String(e && e.stack || e).slice(0, 300)));
  const q = new URLSearchParams({ seat: String(seat), room: 'probe-r5p', names: 'Host|Guest', coopws: `ws://127.0.0.1:${relayPort}/` });
  await p.goto(`http://127.0.0.1:${servePort}/?${q}`, { waitUntil: 'domcontentloaded' });
  return p;
};
const host = await mk(0), guest = await mk(1);
const waitEval = async (p, fn, ms, label, step = 250, arg) => { const t0 = Date.now(); let last = null; while (Date.now() - t0 < ms) { try { const v = arg === undefined ? await p.evaluate(fn) : await p.evaluate(fn, arg); last = v; if (v) return v; } catch (e) { last = String(e); } await sleep(step); } throw new Error('timeout ' + label + ' last=' + JSON.stringify(last).slice(0, 300)); };
try {
  await Promise.all([
    waitEval(host, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 120000, 'host menu', 300),
    waitEval(guest, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 120000, 'guest menu', 300),
  ]);
  await host.evaluate(() => window.__coop.switchLevel('lostcity5'));
  await waitEval(host, () => { const s = window.__coop.state(); return s.scene === 'inGameScene' && s.gameStarted && s.currentLevelId === 'lostcity5' ? 1 : null; }, 30000, 'host lostcity5', 300);
  await waitEval(guest, () => { const s = window.__coop.state(); return s.scene === 'inGameScene' && s.gameStarted && s.frozen ? 1 : null; }, 40000, 'guest lostcity5 frozen', 300);
  console.log('both in lostcity5');
  console.log('spawn:', JSON.stringify(await host.evaluate(async () => { const m = window.__coop.modules; const SQ = m.Square; const out = {}; try { const p1 = await SQ.getLnC(3, 0).SpawnPlantByType('kernelpult', false, false, false, true, false, true); out.kernel = !!p1; const p2 = await SQ.getLnC(3, 1).SpawnPlantByType('cabbagepult', false, false, false, true, false, true); out.cabbage = !!p2; const p3 = await SQ.getLnC(3, 2).SpawnPlantByType('bloomerang', false, false, false, true, false, true); out.boom = !!p3; await SQ.getLnC(3, 7).SpawnZombieByZombieType('basic', undefined, false, 0.5); } catch (e) { out.err = String(e); } return out; })));
  const hostSeen = {}; const guestSeen = {};
  const t0 = Date.now(); let lastTarget = Date.now();
  while (Date.now() - t0 < 28000) {
    if (Date.now() - lastTarget > 4500) { lastTarget = Date.now(); await host.evaluate(async () => { try { await window.__coop.modules.Square.getLnC(3, 7).SpawnZombieByZombieType('basic', undefined, false, 0.5); } catch (e) {} }); }
    const hs = await host.evaluate(() => { const s = window.__coop.lastSnapshot || {}; return (s.projectiles || []).filter(p => p.type && !/^pea/.test(p.type)).map(p => ({ id: p.id, type: p.type })); });
    for (const p of hs) hostSeen[p.type] = (hostSeen[p.type] || 0) + 1;
    const gm = await guest.evaluate(() => window.__coop.mirrorInfo().projectiles.map(x => ({ id: x.id, type: x.type, has: x.has, pending: x.pending, failed: x.failed })));
    for (const g of gm) {
      const k = g.type || 'null'; guestSeen[k] = guestSeen[k] || { n: 0, has: 0, pending: 0, failed: 0 };
      guestSeen[k].n++; if (g.has) guestSeen[k].has++; if (g.pending) guestSeen[k].pending++; if (g.failed) guestSeen[k].failed++;
    }
    const types = Object.keys(hostSeen);
    if (types.includes('corn') && types.includes('butter') && guestSeen.corn && guestSeen.butter && guestSeen.corn.has > 0 && guestSeen.butter && guestSeen.butter.has > 0) break;
    await sleep(150);
  }
  console.log('HOST SEEN:', JSON.stringify(hostSeen));
  console.log('GUEST SEEN:', JSON.stringify(guestSeen));
  console.log('guest state projectiles:', JSON.stringify(await guest.evaluate(() => window.__coop.state().projectiles)).slice(0, 900));
  console.log('guest warnings:', JSON.stringify(await guest.evaluate(() => window.__coop.state().warnings)));
} catch (e) { console.log('PROBE ERROR', e.stack || e); }
finally { try { await browser.close(); } catch { /* */ } relay.kill(); serve.kill(); }
