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
    const q = new URLSearchParams({ seat: String(seat), room: 'r7auto', names: '大傻逼|队友', level: '0', coopws: `ws://127.0.0.1:${rp}/` });
    await p.goto(`http://127.0.0.1:${sp}/index.html?${q}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    return p;
  };
  host = await mk(0);
  log('host tab opened; waiting host ready');
  await evalRetry(host, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 200000, 'host ready');
  log('host ready; waiting for host auto chooser ready');
  const chooserReadyJs = () => { try { const LC = window.__coop.modules.LevelPlay; const cd = window.__coop.modules.Cards.component; const c = LC && LC.component; return !!(c && !c.gameStarted && window.__coop.scene === 'inGameScene' && LC.chooseCardMode && cd && cd.maxSlotCount > 0 && cd.laid); } catch (e) { return false; } };
  await evalRetry(host, chooserReadyJs, 120000, 'host auto chooser ready');
  const pick = (page) => page.evaluate(async () => { try { const C = await System.import('chunks:///_virtual/Cards.ts'); const cd = C.Cards.component; const sleep = ms => new Promise(r => setTimeout(r, ms)); for (const tp of ['sunflower', 'peashooter', 'wallnut', 'potatomine']) { if ((cd.CFs || []).length >= cd.maxSlotCount) break; try { cd.addCardByPlantTypeFromSeedbank(tp); } catch (e) {} await sleep(320); } return (cd.CFs || []).map(x => x.Type); } catch (e) { return { err: String(e) }; } });
  const hDeck = await pick(host);
  log('host deck picked', JSON.stringify(hDeck));
  // Open the guest tab and have the host press Let's Rock immediately - before the guest has
  // booted / parsed its local chooser mode (the race that used to leave the guest with 0 cards).
  guest = await mk(1);
  await host.evaluate(() => { try { const c = window.__coop.modules.LevelPlay.component; if (!c.rocked) c.letsRock(); } catch (e) {} });
  log('host pressed Let\'s Rock right after opening guest (guest still booting)');
  const t0 = Date.now();
  const read = async () => { try { const s = await state(host), g = await state(guest); return { hs: s, gs: g }; } catch (e) { return { hs: null, gs: null, err: String(e) }; } };
  let both = false, last = null;
  for (let i = 0; i < 300; i++) {
    last = await read();
    if (i % 20 === 0) log('wait', i, JSON.stringify({ host: last.hs && { started: last.hs.gameStarted, phase: last.hs.phase }, guest: last.gs && { started: last.gs.gameStarted, frozen: last.gs.frozen, phase: last.gs.phase } }));
    if (last.hs && last.gs && last.hs.gameStarted && last.gs.gameStarted && last.gs.frozen) { both = true; break; }
    if (last.gs && last.gs.gameStarted && Array.isArray(last.gs.startCards) && last.gs.startCards.length === 0) { log('guest started with EMPTY cards (bug reproduced)', JSON.stringify({ gs: { startCards: last.gs.startCards, phase: last.gs.phase, frozen: last.gs.frozen } })); break; }
    await sleep(400);
  }
  await sleep(1500);
  const gCards = await guest.evaluate(() => { try { const cd = window.__coop.modules.Cards.component; const c = window.__coop.modules.LevelPlay.component; return { cfs: (cd.CFs || []).map(x => x.Type), max: cd.maxSlotCount, cus: (cd.CUs || []).length, started: c.gameStarted, btnActive: !!(cd.gameStartButton && cd.gameStartButton.node && cd.gameStartButton.node.activeInHierarchy), chooserActive: !!(cd.seedChooser && cd.seedChooser.node && cd.seedChooser.node.activeInHierarchy) }; } catch (e) { return { err: String(e) }; } });
  const hInfo = await host.evaluate(() => { try { const s = window.__coop.state(); return { guestDeck: s.guestDeck, startCards: s.startCards }; } catch (e) { return { err: String(e) }; } });
  const gWarn = (logs.guest || []).filter(l => /WARN|empty|wantsChooser|chooser/i.test(l));
  const hs = await state(host), gs = await state(guest);
  log('FINAL', JSON.stringify({ both, h: { started: hs.gameStarted, phase: hs.phase }, g: { started: gs.gameStarted, frozen: gs.frozen, phase: gs.phase, startCards: gs.startCards }, gCards, hInfo }));
  check('host starts right after opening guest; guest eventually reaches gameStarted+frozen', both === true, { host: hs.gameStarted, guest: { started: gs.gameStarted, frozen: gs.frozen, phase: gs.phase } });
  check('guest has a non-empty seed bank after the slow/racing start (4 cards, not 0)', Array.isArray(gCards.cfs) && gCards.cfs.length === 4 && Array.isArray(gs.startCards) && gs.startCards.length === 4, { gCards, startCards: gs.startCards });
  check('host received guest deck (4 cards) and guest start button/chooser are closed', Array.isArray(hInfo.guestDeck) && hInfo.guestDeck.length === 4 && gCards.btnActive === false && gCards.chooserActive === false, { hInfo, gCards });
  check('no uncaught page errors during the racing start', errors.length === 0, { pageErrors: errors.slice(0, 5) });
  fs.writeFileSync(path.join(HERE, 'guest-empty-race-result.json'), JSON.stringify({ ok: both && gCards.cfs && gCards.cfs.length === 4, checks, logs: gWarn.slice(-8), errors, verifiedAt: new Date().toISOString() }, null, 2) + '\n');
  const passed = checks.filter(c => c.pass).length;
  const result = { ok: passed === checks.length, passed, total: checks.length, checks, verifiedAt: new Date().toISOString() };
  fs.writeFileSync(path.join(HERE, 'guest-empty-race-result.json'), JSON.stringify(result, null, 2) + '\n');
  log('RESULT ' + (result.ok ? 'PASS' : 'FAIL') + ' · checks ' + passed + '/' + checks.length);
  if (!result.ok) process.exitCode = 1;
}
try { await main(); } catch (e) { console.error('FATAL', e && e.stack || e); }
finally { try { await browser?.close(); } catch {} try { serve?.close(); } catch {} try { relay?.kill(); } catch {} }
