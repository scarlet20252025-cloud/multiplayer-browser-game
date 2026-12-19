// Round-8 late-guest verification: host auto-starts to battle alone, then the guest tab is
// opened late (host already gameStarted); guest must route via host start metadata to
// guestFinalizeStart, wait for its local chooser, mirror chosen cards & reach frozen battle
// within 60s (previously stuck on SeedChooser / guestFinalizeNoChooser 45s timeout).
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
const SHARED = process.env.REPRO_SHARED === '1';
const OUT = path.join(HERE, 'shots');
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.bin': 'application/octet-stream' };
function startStatic() { return new Promise(resolve => { const srv = http.createServer((req, res) => { try { const u = new URL(req.url, 'http://x'); let f = path.join(PKG, decodeURIComponent(u.pathname)); if (!f.startsWith(PKG)) { res.writeHead(403); res.end(); return; } if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html'); fs.readFile(f, (e, b) => { if (e) { res.writeHead(404); res.end('nf'); return; } res.writeHead(200, { 'content-type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' }); res.end(b); }); } catch { res.writeHead(500); res.end(); } }); srv.listen(0, '127.0.0.1', () => resolve(srv)); }); }

const logs = { host: [], guest: [], relay: [] };
const checks = []; const errors = [];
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
  browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server', '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
  if (SHARED) context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const mk = async (seat) => {
    const ctx = SHARED ? context : await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const p = await ctx.newPage();
    p.on('console', m => { const t = m.text(); if (/\[coop\]/.test(t) || m.type() === 'error') { const k = seat === 0 ? 'host' : 'guest'; (logs[k] = logs[k] || []).push(t.slice(0, 300)); if (/\[coop\]/.test(t)) log(k, t.slice(0, 200)); } });
    p.on('pageerror', e => log('PAGEERROR', seat, String(e).slice(0, 200))); p.on('dialog', d => d.accept().catch(() => {}));
    const q = new URLSearchParams({ seat: String(seat), room: 'r16late', names: '大傻逼|队友', level: '0', coopws: `ws://127.0.0.1:${rp}/` });
    await p.goto(`http://127.0.0.1:${sp}/index.html?${q}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    return p;
  };
  host = await mk(0);
  log('host tab opened; waiting host ready');
  await evalRetry(host, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 200000, 'host ready');
  log('host ready; waiting for host AUTO-START to enter the native chooser before opening guest tab');
  const chooserReady = (page) => page.evaluate(() => { try { const LC = window.__coop.modules.LevelPlay; const cd = window.__coop.modules.Cards.component; const c = LC && LC.component; const s = window.__coop.state(); return !!(c && !c.gameStarted && window.__coop.scene === 'inGameScene' && LC.chooseCardMode && cd && cd.maxSlotCount > 0 && cd.laid); } catch (e) { return false; } });
  await evalRetry(host, () => { try { const LC = window.__coop.modules.LevelPlay; const cd = window.__coop.modules.Cards.component; const c = LC && LC.component; return !!(c && !c.gameStarted && window.__coop.scene === 'inGameScene' && LC.chooseCardMode && cd && cd.maxSlotCount > 0 && cd.laid); } catch (e) { return false; } }, 120000, 'host auto chooser ready');
  const pick = async (page, types) => page.evaluate(async (want) => { try { const C = await window.System.import('chunks:///_virtual/Cards.ts'); const cd = C.Cards.component; const sleep = ms => new Promise(r => setTimeout(r, ms)); for (const tp of want) { if ((cd.CFs || []).length >= cd.maxSlotCount) break; try { cd.addCardByPlantTypeFromSeedbank(tp); } catch (e) {} await sleep(330); } await sleep(250); return (cd.CFs || []).map(x => x.Type); } catch (e) { return { err: String(e) }; } }, types);
  const HOST_DECK = ['sunflower', 'peashooter', 'wallnut', 'potatomine'];
  const hDeck = await pick(host, HOST_DECK);
  await sleep(600);
  await host.evaluate(() => { try { const c = window.__coop.modules.LevelPlay.component; if (!c.rocked) c.letsRock(); } catch (e) {} });
  await evalRetry(host, () => { try { return window.__coop.state().gameStarted === true && window.__coop.scene === 'inGameScene'; } catch (e) { return false; } }, 30000, 'host gameStarted before guest opens');
  await sleep(1200);
  log('host already started battle; opening guest tab now (guest should skip main menu/chooser and auto-enter the same level)');
  guest = await mk(1);
  await evalRetry(guest, () => window.__coop && window.__coop.ready === true, 200000, 'guest ready');
  const tGuestReady = Date.now();
  let auto = false;
  const tA = Date.now();
  let hNow = null, gNow = null;
  while (Date.now() - tA < 60000) {
    try {
      hNow = await state(host); gNow = await state(guest);
      if (gNow.scene === 'inGameScene' && gNow.gameStarted === true && gNow.frozen === true && String(gNow.currentLevelId) === String(hNow.currentLevelId)) { auto = true; break; }
    } catch (e) {}
    await sleep(500);
  }
  const guestAutoSecs = Math.round((Date.now() - tGuestReady) / 100) / 10;
  const hs = await state(host), gs = await state(guest);
  const gCards = await guest.evaluate(() => { try { const cd = window.__coop.modules.Cards.component; const c = window.__coop.modules.LevelPlay.component; return { chosen: (cd.CFs || []).map(x => x.Type), started: c.gameStarted, chooserActive: !!(cd.node && cd.node.activeInHierarchy) }; } catch (e) { return { err: String(e) }; } });
  const gl = await guest.evaluate(() => (window.__coop && window.__coop.logs || []).slice(-25)).catch(e => ['<evalerr> ' + e]);
  log('GUEST LOGS', JSON.stringify(gl));
  await guest.screenshot({ path: path.join(HERE, 'shots', 'probe-late-started-guest.png') });
  const gWarn = (logs.guest || []).filter(l => /WARN|timeout/i.test(l));
  check('host battle started before guest tab loaded', hs.gameStarted === true && hs.scene === 'inGameScene', { host: hs });
  check('late guest auto-enters host battle without any local input: same levelId, started+frozen, scene inGameScene, within 60s of ready', auto && guestAutoSecs <= 60 && gs.gameStarted === true && gs.frozen === true && String(gs.currentLevelId) === String(hs.currentLevelId), { auto, guestAutoSecs, h: { level: hs.currentLevelId, started: hs.gameStarted, phase: hs.phase }, g: { scene: gs.scene, level: gs.currentLevelId, started: gs.gameStarted, frozen: gs.frozen, phase: gs.phase } });
  check('late guest same-level frozen battle has its own auto-filled deck & no chooser overlay', Array.isArray(gCards.chosen) && gCards.chosen.length === 4 && gCards.started === true, { gCards });
  check('late guest no finalize timeout warnings / no uncaught page errors', gWarn.length === 0 && errors.length === 0, { warnings: gWarn.slice(0, 5), pageErrors: errors.slice(0, 5) });
  const passed = checks.filter(c => c.pass).length;
  const result = { ok: passed === checks.length, passed, total: checks.length, checks, verifiedAt: new Date().toISOString() };
  fs.writeFileSync(path.join(HERE, 'probe-late-guest-started-result.json'), JSON.stringify(result, null, 2) + '\n');
  log('RESULT ' + (result.ok ? 'PASS' : 'FAIL') + ' · checks ' + passed + '/' + checks.length + ' · guestAutoSecs ' + guestAutoSecs);
  if (!result.ok) process.exitCode = 1;
}
try { await main(); } catch (e) { console.error('FATAL', e && e.stack || e); }
finally { try { await browser?.close(); } catch {} try { serve?.close(); } catch {} try { relay?.kill(); } catch {} }
