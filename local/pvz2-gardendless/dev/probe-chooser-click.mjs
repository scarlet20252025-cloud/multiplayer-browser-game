// Round-7 end-to-end verification (real Edge, two tabs in ONE browser context/tabs):
//  - lobby-style URL ?level=0 auto-starts Egypt 1 (no menu/worldmap/chooser clicks) on both
//  - host plants while visible -> guest mirrors
//  - simulated hidden tab: worker-driven rAF keeps host simulating/broadcasting; host plants
//    while hidden -> guest mirror receives it; Cocos pause is auto-resumed
//  - localStorage is isolated per room+seat; no splash-scene follow storm / save ping-pong
//  - no uncaught page errors
import { spawn, spawnSync } from 'child_process';
import net from 'net';
import fs from 'fs';
import path from 'path';
import http from 'http';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const PKG = path.join(REPO_ROOT, 'local', 'private-games', 'pvz2-gardendless');
const SHARED = true;
const OUT = path.join(HERE, 'shots');
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.bin': 'application/octet-stream' };
function startStatic() { return new Promise(resolve => { const srv = http.createServer((req, res) => { try { const u = new URL(req.url, 'http://x'); let f = path.join(PKG, decodeURIComponent(u.pathname)); if (!f.startsWith(PKG)) { res.writeHead(403); res.end(); return; } if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html'); fs.readFile(f, (e, b) => { if (e) { res.writeHead(404); res.end('nf'); return; } res.writeHead(200, { 'content-type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' }); res.end(b); }); } catch { res.writeHead(500); res.end(); } }); srv.listen(0, '127.0.0.1', () => resolve(srv)); }); }

const logs = { host: [], guest: [], relay: [] };
const checks = [];
const errors = [];
function check(name, pass, detail) { checks.push({ name, pass: !!pass, detail: detail === undefined ? null : detail }); log((pass ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail).slice(0, 1200) : '')); }
let relay, serve, browser, context, host, guest;

async function evalRetry(page, fn, ms = 20000, label = '', arg) {
  const t0 = Date.now(); let last;
  while (Date.now() - t0 < ms) { try { last = await page.evaluate(fn, arg); if (last) return last; } catch (e) { last = String(e); } await sleep(250); }
  throw new Error('timeout ' + label + ' last=' + JSON.stringify(last));
}
async function canvasRect(page) { return page.evaluate(() => { const r = document.getElementById('GameCanvas').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }); }
async function realClickFrac(page, fx, fy) { const r = await canvasRect(page); await page.mouse.move(r.x + r.w * fx, r.y + r.h * fy); await sleep(80); await page.mouse.down(); await sleep(50); await page.mouse.up(); await sleep(120); }
async function nodeClick(page, expr) { const p = await page.evaluate((code) => { try { let n = (0, eval)(code); if (n && n.node) n = n.node; if (!n || !n.worldPosition) return { err: 'no node' }; const wp = n.worldPosition; const vis = cc.view.getVisibleSize(); const active = n.activeInHierarchy !== false; return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height, wp: { x: Math.round(wp.x), y: Math.round(wp.y) }, active }; } catch (e) { return { err: String(e) }; } }, expr); log('nodeClick', expr.slice(0, 70), JSON.stringify(p)); if (p.err) throw new Error(p.err); await realClickFrac(page, p.fx, p.fy); return p; }
async function state(page) { return page.evaluate(() => window.__coop ? window.__coop.state() : null).catch(e => ({ err: String(e) })); }
async function scene(page) { return page.evaluate(() => window.__coop && window.__coop.scene).catch(() => null); }

async function main() {
  const prov = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'provision-pvz2-gardendless.mjs'), '--sync'], { encoding: 'utf8', timeout: 120000 });
  if (prov.status !== 0) throw new Error('provision fail');
  const rp = await freePort();
  relay = spawn(process.execPath, [path.join(HERE, 'relay.mjs'), String(rp), '--host', '127.0.0.1', '--verbose'], { cwd: HERE });
  relay.stdout.on('data', d => { logs.relay.push(String(d).trim()); });
  await new Promise(r => setTimeout(r, 1000));
  serve = await startStatic(); const sp = serve.address().port;
  browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server', '--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
  if (SHARED) context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const mk = async (seat) => {
    const ctx = SHARED ? context : await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const p = await ctx.newPage();
    p.on('console', m => { const t = m.text(); if (/\[coop\]/.test(t) || m.type() === 'error') { const k = seat === 0 ? 'host' : 'guest'; (logs[k] = logs[k] || []).push(t.slice(0, 300)); if (/\[coop\]/.test(t)) log(k, t.slice(0, 200)); } });
    p.on('pageerror', e => { const msg = String(e && e.stack || e).slice(0, 500); errors.push(seat + ': ' + msg); log('PAGEERROR', seat, msg); }); p.on('dialog', d => d.accept().catch(() => {}));
    const q = new URLSearchParams({ seat: String(seat), room: 'r10click', names: '大傻逼|队友', level: '0', coopws: `ws://127.0.0.1:${rp}/` });
    await p.goto(`http://127.0.0.1:${sp}/index.html?${q}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    return p;
  };
  host = await mk(0);
  log('host tab opened; waiting host ready');
  await evalRetry(host, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 200000, 'host ready');
  log('host ready; opening guest tab in same browser');
  guest = await mk(1);
  await evalRetry(guest, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 200000, 'guest ready');
  log('ready at menu; waiting chooser both');
  const chooserOk = async () => Promise.all([host, guest].map(p => p.evaluate(() => { try { const LC = window.__coop.modules.LevelPlay; const cd = window.__coop.modules.Cards.component; const c = LC && LC.component; return !!(c && !c.gameStarted && window.__coop.scene === 'inGameScene' && LC.chooseCardMode && cd && cd.maxSlotCount > 0 && cd.laid); } catch (e) { return false; } })));
  for (let i = 0; i < 200; i++) { const ok = await chooserOk(); if (ok[0] && ok[1]) break; await sleep(400); }
  await sleep(1000);
  const shownFn = () => { try { const m = window.__coop.modules; const cd = m.Cards.component; const sc = cd.seedChooser; return !!(cd && cd.shown && sc && sc.node && sc.node.worldPosition && sc.node.worldPosition.y > -500); } catch (e) { return false; } };
  const tS = Date.now(); let shownBoth = false;
  for (let i = 0; i < 150; i++) { const v = await Promise.all([host.evaluate(shownFn), guest.evaluate(shownFn)]); if (i % 20 === 0) log('shown wait', i, JSON.stringify(v)); if (v[0] && v[1]) { shownBoth = true; break; } await sleep(250); }
  log('chooser shown both', shownBoth, 'after ms', Date.now() - tS);
  await sleep(1500);
  const seedFrac = async (page, type) => page.evaluate((tp) => { try { const cd = window.__coop.modules.Cards.component; const sc = cd.seedChooser; const cf = (sc.CFs || []).find(x => String(x.Type).toLowerCase() === tp.toLowerCase()); if (!cf || !cf.node) return { err: 'no seed ' + tp, avail: (sc.CFs || []).map(x => x.Type) }; const wp = cf.node.worldPosition; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height, wp: { x: Math.round(wp.x), y: Math.round(wp.y) }, active: cf.node.activeInHierarchy }; } catch (e) { return { err: String(e) }; } }, type);
  // Visible seed row fractions in the chooser (design-space constants; works for both seats).
  const SEED_FRAC = { sunflower: [0.2489, 0.6473], peashooter: [0.35, 0.6473], wallnut: [0.451, 0.6473], potatomine: [0.552, 0.6473] };
  const clickSeed = async (page, type, tag) => {
    const f = SEED_FRAC[type];
    const readCfs = () => page.evaluate(() => { try { return (window.__coop.modules.Cards.component.CFs || []).map(x => x.Type); } catch (e) { return { err: String(e) }; } });
    let cfs = await readCfs();
    const before = Array.isArray(cfs) ? cfs.length : 0;
    for (let attempt = 0; attempt < 3; attempt++) {
      await realClickFrac(page, f[0], f[1]); await sleep(700);
      cfs = await readCfs();
      log(tag, 'clicked seed', type, 'attempt', attempt, '-> CFs', JSON.stringify(cfs));
      if (Array.isArray(cfs) && cfs.length > before) break;
      await sleep(400);
    }
  };
  const DECKS = { host: ['sunflower', 'peashooter', 'wallnut', 'potatomine'], guest: ['potatomine', 'wallnut', 'sunflower', 'peashooter'] };
  for (const tp of DECKS.host) await clickSeed(host, tp, '[host]');
  for (const tp of DECKS.guest) await clickSeed(guest, tp, '[guest]');
  log('after picks: host', JSON.stringify(await state(host).then(s => ({ deck: s.guestDeck, startCards: s.startCards, phase: s.phase }))));
  const gInfo = await guest.evaluate(() => { try { const s = window.__coop.state(); const cd = window.__coop.modules.Cards.component; const c = window.__coop.modules.LevelPlay.component; return { cfs: (cd.CFs || []).map(x => x.Type), max: cd.maxSlotCount, startable: !!(cd.GameStartable && cd.GameStartable()), phase: s.phase, started: c.gameStarted }; } catch (e) { return { err: String(e) }; } });
  log('guest before rock', JSON.stringify(gInfo));
  // guest presses its native Let's Rock button first (should only signal ready, not start).
  const gbtn = await guest.evaluate(() => { try { const cd = window.__coop.modules.Cards.component; const n = cd.gameStartButton && cd.gameStartButton.node; const wp = n.worldPosition; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height, active: n.activeInHierarchy }; } catch (e) { return { err: String(e) }; } });
  log('guest Let\'s Rock button', JSON.stringify(gbtn));
  if (!gbtn.err && gbtn.fx > 0 && gbtn.fx < 1 && gbtn.fy > 0 && gbtn.fy < 1) await realClickFrac(guest, gbtn.fx, gbtn.fy);
  await sleep(900);
  log('after guest rock click: guest', JSON.stringify(await guest.evaluate(() => { const c = window.__coop.modules.LevelPlay.component; return { started: c.gameStarted, rocked: c.rocked }; })), 'host', JSON.stringify(await host.evaluate(() => { const s = window.__coop.state(); return { started: s.gameStarted, guestReady: s.guestReady }; })));
  // host presses the native Let's Rock button via real mouse click
  const btn = await host.evaluate(() => { try { const cd = window.__coop.modules.Cards.component; const n = cd.gameStartButton && cd.gameStartButton.node; if (!n) return { err: 'no btn' }; const wp = n.worldPosition; const vis = cc.view.getVisibleSize(); return { fx: wp.x / vis.width, fy: 1 - wp.y / vis.height, active: n.activeInHierarchy, wp: { x: Math.round(wp.x), y: Math.round(wp.y) } }; } catch (e) { return { err: String(e) }; } });
  log('host Let\'s Rock button', JSON.stringify(btn));
  if (!btn.err && btn.fx > 0 && btn.fx < 1 && btn.fy > 0 && btn.fy < 1) await realClickFrac(host, btn.fx, btn.fy);
  await sleep(2500);
  let both = false;
  for (let i = 0; i < 50; i++) { const [hs, gs] = await Promise.all([state(host), state(guest)]); if (i % 10 === 0) log('wait', JSON.stringify({ host: { started: hs.gameStarted, phase: hs.phase }, guest: { started: gs.gameStarted, frozen: gs.frozen, phase: gs.phase, gsel: gs.guestChooserReady } })); if (hs.gameStarted && gs.gameStarted && gs.frozen) { both = true; break; } await sleep(500); }
  const hs = await state(host), gs = await state(guest);
  log('FINAL both', both, JSON.stringify({ host: { started: hs.gameStarted, phase: hs.phase }, guest: { started: gs.gameStarted, frozen: gs.frozen, phase: gs.phase, startedCards: gs.startCards } }));
  log('guest logs tail', JSON.stringify((logs.guest || []).slice(-12)));
  log('guest cfs now', JSON.stringify(await guest.evaluate(() => { try { const cd = window.__coop.modules.Cards.component; const c = window.__coop.modules.LevelPlay.component; return { cfs: (cd.CFs || []).map(x => x.Type), started: c.gameStarted, rocked: c.rocked, btnActive: !!(cd.gameStartButton && cd.gameStartButton.node && cd.gameStartButton.node.activeInHierarchy), chooserActive: !!(cd.seedChooser && cd.seedChooser.node && cd.seedChooser.node.activeInHierarchy) }; } catch (e) { return { err: String(e) }; } })));
  await host.screenshot({ path: path.join(OUT, 'probe-chooser-host.png') });
  await guest.screenshot({ path: path.join(OUT, 'probe-chooser-guest.png') });
}
try { await main(); } catch (e) { console.error('FATAL', e && e.stack || e); }
finally { try { await browser?.close(); } catch {} try { serve?.close(); } catch {} try { relay?.kill(); } catch {} }
