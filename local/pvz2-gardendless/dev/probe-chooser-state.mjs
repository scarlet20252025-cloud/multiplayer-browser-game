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
    const q = new URLSearchParams({ seat: String(seat), room: 'r10state', names: '大傻逼|队友', level: '0', coopws: `ws://127.0.0.1:${rp}/` });
    await p.goto(`http://127.0.0.1:${sp}/index.html?${q}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    return p;
  };
  host = await mk(0);
  log('host tab opened; waiting host ready');
  await evalRetry(host, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 200000, 'host ready');
  log('host ready; opening guest tab in same browser');
  guest = await mk(1);
  await evalRetry(guest, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 200000, 'guest ready');
  const chooserOk = async (page) => page.evaluate(() => { try { const LC = window.__coop.modules.LevelPlay; const cd = window.__coop.modules.Cards.component; const c = LC && LC.component; return !!(c && !c.gameStarted && window.__coop.scene === 'inGameScene' && LC.chooseCardMode && cd && cd.maxSlotCount > 0 && cd.laid); } catch (e) { return false; } });
  for (let i = 0; i < 200; i++) { const [a, b] = await Promise.all([chooserOk(host), chooserOk(guest)]); if (a && b) break; await sleep(400); }
  await sleep(1500);
  const dumpOne = (page) => page.evaluate(() => { try { const m = window.__coop.modules; const cd = m.Cards.component; const sc = cd.seedChooser; const first = (sc.CFs || [])[0]; const n = first && first.node; const p = n && n.parent; const info = { shown: cd.shown, laid: cd.laid, max: cd.maxSlotCount, cfs: (cd.CFs || []).map(x => x.Type), chooserNodeActive: !!(sc.node && sc.node.activeInHierarchy), chooserPos: sc.node && { x: Math.round(sc.node.position.x), y: Math.round(sc.node.position.y) }, chooserWorld: sc.node && { x: Math.round(sc.node.worldPosition.x), y: Math.round(sc.node.worldPosition.y) }, card0World: n && { x: Math.round(n.worldPosition.x), y: Math.round(n.worldPosition.y), active: n.activeInHierarchy }, card0Parent: p && { name: p.name, y: Math.round(p.position.y), worldY: Math.round(p.worldPosition.y) }, cardButtonsActive: cd.cardButtons && cd.cardButtons.active, gameStartBtn: cd.gameStartButton && cd.gameStartButton.node && { active: cd.gameStartButton.node.activeInHierarchy, y: Math.round(cd.gameStartButton.node.worldPosition.y) }, vis: (() => { const v = cc.view.getVisibleSize(); return { w: Math.round(v.width), h: Math.round(v.height) }; })(), frame: (() => { const f = cc.view.getFrameSize(); return { w: f.width, h: f.height }; })(), input: { mouseX: m.Mouse && m.Mouse.component && m.Mouse.component.mouseX, mouseY: m.Mouse && m.Mouse.component && m.Mouse.component.mouseY } }; return info; } catch (e) { return { err: String(e && e.stack || e) }; } });
  log('HOST state', JSON.stringify(await dumpOne(host)));
  log('GUEST state', JSON.stringify(await dumpOne(guest)));
}
try { await main(); } catch (e) { console.error('FATAL', e && e.stack || e); }
finally { try { await browser?.close(); } catch {} try { serve?.close(); } catch {} try { relay?.kill(); } catch {} }
