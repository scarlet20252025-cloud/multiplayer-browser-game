// Repro Round 7: real user-like flow on the provisioned package with TWO TABS IN ONE BROWSER
// (shared localStorage): host real-clicks Play/worldmap/level/chooser cards/Let's Rock, then
// real-clicks card+cell to plant; observe guest scene/mirror/screenshot.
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
    const q = new URLSearchParams({ seat: String(seat), room: 'r7', names: '大傻逼|队友', coopws: `ws://127.0.0.1:${rp}/` });
    await p.goto(`http://127.0.0.1:${sp}/index.html?${q}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    return p;
  };
  host = await mk(0);
  log('host tab opened; waiting host ready');
  await evalRetry(host, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 200000, 'host ready');
  log('host ready; opening guest tab in same browser');
  guest = await mk(1);
  await evalRetry(guest, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 200000, 'guest ready');
  log('both ready at menu');
  await sleep(1500);

  // Host real-clicks Play -> worldmap
  await nodeClick(host, "cc.find('Canvas/PlayButton')");
  await evalRetry(host, () => window.__coop.scene === 'worldMapScene', 20000, 'host worldmap');
  await evalRetry(guest, () => window.__coop.scene === 'worldMapScene', 25000, 'guest worldmap');
  log('worldmap both'); await sleep(1500);

  // Host real-clicks egypt1 node
  const wm = await host.evaluate(() => { try { const WM = window.__coop.modules.WorldMapScene; const comp = WM && WM.component; const wm = comp && comp.currentWM; const ns = (wm && wm.levelNodes) || []; let target = ns[0]; for (const n of ns) { try { const ids = n.levelJsonsID || n.levelIDs || n.levelName || ''; if (String(JSON.stringify(ids)).includes('egypt1')) { target = n; break; } } catch (e) {} } const nd = target && (target.getChildByName ? (target.getChildByName('listener') || target.node || target) : target.node); if (!nd || !nd.worldPosition) return { err: 'no node', n: ns.length }; return { fx: nd.worldPosition.x / cc.view.getVisibleSize().width, fy: 1 - nd.worldPosition.y / cc.view.getVisibleSize().height, n: ns.length }; } catch (e) { return { err: String(e) }; } });
  log('egypt1 node', JSON.stringify(wm)); await realClickFrac(host, wm.fx, wm.fy);
  await evalRetry(host, () => window.__coop.scene === 'inGameScene', 60000, 'host ingame');
  await evalRetry(guest, () => window.__coop.scene === 'inGameScene', 30000, 'guest ingame');
  log('ingame both; waiting chooser ready');
  await sleep(9000);
  const diag = await host.evaluate(async () => { try { const m = window.__coop.modules; const c = m.LevelPlay.component; const cd = m.Cards.component; const f1 = cc.director.getTotalFrames(); const gt1 = c && c.gamedTime; await new Promise(r => setTimeout(r, 1000)); const f2 = cc.director.getTotalFrames(); const gt2 = c && c.gamedTime; const nc = m.NPCNs && m.NPCNs.npc_controller; return {phase: window.__coop.state().phase, levelName: c && c.levelNameString, chooseCardMode: m.LevelPlay.chooseCardMode, intro: c && c.isIntroNarrating, objectiveActive: !!(c && c.levelObjectiveShower && c.levelObjectiveShower.node && c.levelObjectiveShower.node.active), desc: c && c.levelDescriptionLabel && c.levelDescriptionLabel.string, max: cd && cd.maxSlotCount, laid: cd && cd.laid, cus: cd && (cd.CUs||[]).length, seed: !!(cd && cd.seedChooser), started: c && c.gameStarted, rocked: c && c.rocked, hasFocus: document.hasFocus(), vis: document.visibilityState, gamePaused: cc.game.isPaused && cc.game.isPaused(), framesPerSec: f2 - f1, gtDelta: (gt2 || 0) - (gt1 || 0), npcHasFlow: !!(nc && nc.HasFlow && nc.HasFlow()), ncpCount: !!(nc && nc.npcs && nc.npcs.length), lsShim: !!window.__pvz2SeatStorage, modal: [...document.querySelectorAll('dialog')].filter(d=>d.open).map(d=>d.id||d.className)}; } catch(e){ return {err:String(e && e.stack || e)}; } });
  log('HOST DIAG', JSON.stringify(diag));
  await host.screenshot({ path: path.join(OUT, 'r7-diag-host.png') });
  await guest.screenshot({ path: path.join(OUT, 'r7-diag-guest.png') });
  // wait chooser ready
  await evalRetry(host, () => { try { const s = window.__coop.state(); return s.phase === 'chooser' || s.choosing === true; } catch { return false; } }, 120000, 'chooser ready (coop phase)');
  await sleep(1200);
  await host.screenshot({ path: path.join(OUT, 'r7-01-host-chooser.png') });
  await guest.screenshot({ path: path.join(OUT, 'r7-02-guest-chooser.png') });

  // Host picks ALL seeds by real clicks on seed packets (seedChooser CFs) until full
  for (let k = 0; k < 8; k++) {
    const info = await host.evaluate(async () => { try { const cd = window.__coop.modules.Cards.component; const sc = cd.seedChooser; const out = []; const cfs = (sc && sc.CFs) || []; for (const cf of cfs) { const n = cf && cf.node; if (!n || n.activeInHierarchy === false) continue; out.push({ type: cf.Type, x: n.worldPosition.x, y: n.worldPosition.y }); } const vis = cc.view.getVisibleSize(); const gs = cd.gameStartButton ? cd.gameStartButton.node : null; const g = gs ? { x: gs.worldPosition.x, y: gs.worldPosition.y, active: gs.activeInHierarchy } : null; return { chosen: cd.CFs.map(x => x.Type), max: cd.maxSlotCount, cus: (cd.CUs || []).length, laid: cd.laid, startable: cd.GameStartable && cd.GameStartable(), cfs: out.map(o => ({ type: o.type, fx: o.x / vis.width, fy: 1 - o.y / vis.height })), gs: g ? { fx: g.x / vis.width, fy: 1 - g.y / vis.height, active: g.active } : null }; } catch (e) { return { err: String(e) }; } });
    if (!info || info.err) { log('chooser info err', info); break; }
    if (info.chosen.length >= info.max || !info.cfs.length) { log('chooser full', JSON.stringify({ chosen: info.chosen, max: info.max, gs: info.gs, startable: info.startable })); break; }
    const seedPkt = info.cfs.find(o => !info.chosen.includes(o.type)) || info.cfs[0];
    log('click seed', seedPkt.type, 'chosen', JSON.stringify(info.chosen));
    await realClickFrac(host, seedPkt.fx, seedPkt.fy);
    await sleep(700);
  }
  // let's rock button real click
  const rockInfo = await host.evaluate(async () => { try { const cd = window.__coop.modules.Cards.component; const gs = cd.gameStartButton && cd.gameStartButton.node; if (!gs) return { err: 'no gs' }; const vis = cc.view.getVisibleSize(); return { fx: gs.worldPosition.x / vis.width, fy: 1 - gs.worldPosition.y / vis.height, active: gs.activeInHierarchy, wp: { x: gs.worldPosition.x, y: gs.worldPosition.y }, chosen: cd.CFs.map(x => x.Type), startable: cd.GameStartable && cd.GameStartable() }; } catch (e) { return { err: String(e) }; } });
  log('rock btn', JSON.stringify(rockInfo));
  if (rockInfo && !rockInfo.err && rockInfo.wp && rockInfo.wp.y > 0 && rockInfo.wp.y < 2000) await realClickFrac(host, rockInfo.fx, rockInfo.fy);
  await sleep(1500);
  let gst = await state(host);
  log('after rock host scene/gameStarted', gst.scene, gst.gameStarted, 'phase', gst.phase);
  if (!gst.gameStarted) { // try clicking center / native button
    const viaBtn = await host.evaluate(async () => { try { const cd = window.__coop.modules.Cards.component; const gs = cd.gameStartButton; const btn = gs && gs.node && gs.node.getComponent(cc.Button); return { hasBtn: !!btn, active: gs && gs.node.activeInHierarchy }; } catch (e) { return { err: String(e) }; } });
    log('button comp', JSON.stringify(viaBtn));
  }
  await sleep(1500);
  log('HOST', JSON.stringify({ scene: (await state(host)).scene, started: (await state(host)).gameStarted, phase: (await state(host)).phase }));
  log('GUEST', JSON.stringify({ scene: (await state(guest)).scene, started: (await state(guest)).gameStarted, phase: (await state(guest)).phase, frozen: (await state(guest)).frozen, snapshots: (await state(guest)).snapshots }));
  await host.screenshot({ path: path.join(OUT, 'r7-03-host-after-rock.png') });
  await guest.screenshot({ path: path.join(OUT, 'r7-04-guest-after-rock.png') });

  // Host real-clicks card 0 then cell (2,2) to plant sunflower
  const cardPos = await host.evaluate(() => { try { const c = window.__coop.modules.Cards.component; const vis = cc.view.getVisibleSize(); const out = []; for (let i = 0; i < (c.CUs || []).length; i++) { const n = c.CUs[i] && c.CUs[i].node; if (!n) continue; out.push({ i, type: c.CFs[i] && c.CFs[i].Type, fx: n.worldPosition.x / vis.width, fy: 1 - n.worldPosition.y / vis.height }); } return out; } catch (e) { return { err: String(e) }; } });
  log('host card positions', JSON.stringify(cardPos));
  if (Array.isArray(cardPos) && cardPos.length) {
    // pick first card that is selectable
    const sel = await host.evaluate(() => { try { const c = window.__coop.modules.Cards.component; return (c.CFs || []).map((cf, i) => ({ i, type: cf.Type, sel: !!(cf.ca && cf.ca.getSelectable && cf.ca.getSelectable()) })); } catch (e) { return []; } });
    log('host selectable', JSON.stringify(sel));
    const pick = cardPos.find(p => (sel.find(s => s.i === p.i) || {}).sel) || cardPos[0];
    log('click host card', JSON.stringify(pick));
    await realClickFrac(host, pick.fx, pick.fy); await sleep(400);
    const cellF = await host.evaluate(({ l, c }) => { const m = window.__coop.modules; const p = m.Square.getSquareWorldPosition(l, c, 0.5, 0.5); const vis = cc.view.getVisibleSize(); return { fx: p.x / vis.width, fy: 1 - p.y / vis.height, x: p.x, y: p.y }; }, { l: 2, c: 2 });
    log('click cell', JSON.stringify(cellF));
    await realClickFrac(host, cellF.fx, cellF.fy); await sleep(1800);
    const hs = await state(host), gs2 = await state(guest);
    const hp = await host.evaluate(() => { try { const m = window.__coop.modules; return m.Square.getLnC(2, 2).getAllPlants().filter(p => p && p.__netId != null).map(p => ({ id: p.__netId, type: p.Plant_Type, l: p.lIndex, c: p.cIndex })); } catch (e) { return { err: String(e) }; } });
    log('AFTER PLANT host cell (2,2)', JSON.stringify(hp));
    log('HOST state', JSON.stringify({ scene: hs.scene, started: hs.gameStarted, phase: hs.phase, sun: hs.sun, snapshots: hs.snapshots, freeze: hs.freeze, selecting: hs.selection }));
    log('GUEST state', JSON.stringify({ scene: gs2.scene, started: gs2.gameStarted, phase: gs2.phase, frozen: gs2.frozen, snapshots: gs2.snapshots, seq: gs2.seq, mirror: gs2.mirror, sun: gs2.sun, err: gs2.error, warnings: gs2.warnings, mirrorErrors: gs2.mirrorErrors, currentLevelId: gs2.currentLevelId, levelId: gs2.levelId, guestGameStarted: gs2.guestGameStarted }));
    await host.screenshot({ path: path.join(OUT, 'r7-05-host-planted.png') });
    await guest.screenshot({ path: path.join(OUT, 'r7-06-guest-after-host-plant.png') });
    fs.writeFileSync(path.join(OUT, 'r7-report.json'), JSON.stringify({ host: hs, guest: gs2, hostPlants: hp, rockInfo, cardPos, logs }, null, 2));
  }
}
try { await main(); } catch (e) { console.error('FATAL', e && e.stack || e); }
finally { try { await browser?.close(); } catch {} try { serve?.close(); } catch {} try { relay?.kill(); } catch {} }
