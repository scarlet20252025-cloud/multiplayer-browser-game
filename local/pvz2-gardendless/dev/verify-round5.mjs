// Round-5 end-to-end verification (real Edge, host + guest, scene level):
//   A) egypt1 chooser -> guest-hold freeze window (no local levelController/Character sim) -> Let's Rock
//   B) language: fresh room Chinese; guest manual EN stays across >=2s snapshots; fresh room defaults Chinese
//   C) drops: coin silver/gold + gem + plant-food mirror, guest collect -> host counters + guest counters synced
//   D) tombstones mirror (host SpawnTomb -> guest tomb node occupies same LnC; destroy -> removed)
//   E) lobbed & boomerang projectiles mirrored & moving on guest (Cabbage-pult / Kernel-pult / Bloomerang)
//   F) zombie death/fade mirror (dying list on both, fades, removed together) + hit reaction
//   G) lostcity5 conveyor: queue/slot cards equal at multiple samples while host drops cards (guest frozen,
//      does not advance locally); guest selects conveyor card + cell click plants on host & guest; host plants too
//   H) robustness: host restart + 2 level switches, no pageerror/real console errors; warnings whitelist
// Usage: node local/pvz2-gardendless/dev/verify-round5.mjs
import { spawn } from 'child_process';
import net from 'net';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const OUT_DIR = path.join(HERE, 'shots'); const RESULT_FILE = path.join(HERE, 'coop-round5-result.json');
const COOP_JS = path.join(REPO_ROOT, 'adapters', 'pvz2-gardendless', 'web', 'coop.js');
const T0 = Date.now(); const checks = []; const logs = { host: [], guest: [], host2: [], guest2: [], relay: [] }; const info = { startedAt: new Date().toISOString(), timings: {} };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s]`, ...a);
function check(name, pass, detail) { checks.push({ name, pass: !!pass, detail: detail === undefined ? null : detail }); log((pass ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail).slice(0, 700) : '')); return !!pass; }
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const waitLine = (child, re, ms, label) => new Promise((res, rej) => { let b = ''; const t = setTimeout(() => { cleanup(); rej(new Error('timeout ' + label + ' ' + b.slice(-300))); }, ms); const on = d => { b += d; if (re.test(b)) { cleanup(); res(); } }; const onExit = c => { cleanup(); rej(new Error(label + ' exited ' + c)); }; function cleanup() { clearTimeout(t); child.stdout.off('data', on); child.stderr.off('data', on); child.off('exit', onExit); } child.stdout.on('data', on); child.stderr.on('data', on); child.on('exit', onExit); });
let relay = null, serve = null, browser = null, fatal = null;
const pages = { host: null, guest: null, host2: null, guest2: null };
const contexts = {};
const noiseRe = /net::ERR|WebSocket connection|Failed to load resource|ERR_INTERNET|ERR_CONNECTION|ERR_NETWORK|ERR_TIMED_OUT|ERR_NAME|\[audio\] load error|AudioContext|play\(\) failed|The play\(\) request|NotSupportedError|AbortError|user gesture|decode audio|Wechat|weixin/i;
const infoExtras = { noiseConsole: [], pageErrors: [], consoleErrors: [], badResponses: [] };
function attach(page, key) {
  page.on('console', m => {
    const t = m.text(); const typ = m.type();
    if (/^\[coop\]/.test(t) || typ === 'error') {
      const line = `${typ}: ${t.slice(0, 300)}`;
      (logs[key] = logs[key] || []).push(line); if (logs[key].length > 400) logs[key].shift();
      if (typ === 'error') {
        if (noiseRe.test(t)) infoExtras.noiseConsole.push({ key, line: line.slice(0, 220) });
        else infoExtras.consoleErrors.push({ key, line: line.slice(0, 400) });
      }
    }
  });
  page.on('pageerror', e => { const ctx = (logs[key] || []).slice(-6).join(' || ').slice(-500); const msg = String(e && e.stack || e).slice(0, 800); (logs[key] = logs[key] || []).push('PAGEERROR: ' + msg + ' || CTX: ' + ctx); infoExtras.pageErrors.push({ key, msg, ctx }); });
  page.on('response', r => {
    try { const st = r.status(); if (st >= 400) { const u = r.url(); if (!noiseRe.test(u)) infoExtras.badResponses.push({ key, status: st, url: u.slice(0, 220) }); } } catch { /* ignore */ }
  });
}
let relayPort = 0, servePort = 0;
async function mkPage(seat, room, key, ctxKey) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  contexts[ctxKey || key] = ctx;
  const page = await ctx.newPage(); attach(page, key);
  const q = new URLSearchParams({ seat: String(seat), room: room || 'r5', names: 'Host|Guest', coopws: `ws://127.0.0.1:${relayPort}/` });
  await page.goto(`http://127.0.0.1:${servePort}/?${q}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  return page;
}
async function dump(page) { try { return await page.evaluate(() => window.__coop ? window.__coop.state() : { noCoop: true }); } catch (e) { return { evalError: String(e) }; } }
async function waitEval(page, fn, ms, label, step = 250, arg) {
  const t0 = Date.now(); let last = null;
  while (Date.now() - t0 < ms) { try { const v = arg === undefined ? await page.evaluate(fn) : await page.evaluate(fn, arg); last = v; if (v) return v; } catch (e) { last = String(e); } await sleep(step); }
  throw new Error('timeout waitEval ' + label + ' (last=' + JSON.stringify(last) + ')');
}
async function nodePos(page, expr) {
  return page.evaluate((code) => {
    let node = null; try { node = (0, eval)(code); } catch (e) { return { err: String(e) }; }
    if (!node) return null; if (node.node) node = node.node;
    try {
      const wp = node.worldPosition || node.node?.worldPosition; if (!wp) return null;
      const vis = cc.view.getVisibleSize(); const rect = document.getElementById('GameCanvas').getBoundingClientRect();
      return { x: Math.round(rect.left + wp.x * rect.width / vis.width), y: Math.round(rect.top + (vis.height - wp.y) * rect.height / vis.height), wp: { x: Math.round(wp.x), y: Math.round(wp.y) } };
    } catch (e) { return { err: String(e) }; }
  }, expr);
}
async function realClick(page, x, y) { await page.mouse.move(x, y); await sleep(140); await page.mouse.down(); await sleep(60); await page.mouse.up(); await sleep(120); }
async function waitScene(page, name, ms = 20000) { await waitEval(page, (n) => document && window.__coop && window.__coop.scene === n, ms, 'scene ' + name + ' on page', 200, name); }
const pick = (s) => s && ({ phase: s.phase, scene: s.scene, ready: s.ready, paired: s.paired, ws: s.wsState, lvl: s.currentLevelId, lvlE: s.hostLevelEpoch, gE: s.sceneSync && s.sceneSync.guestLevelEpoch, started: s.gameStarted, frozen: s.frozen, hold: s.guestHoldSim, choosing: s.choosing, chosen: s.chosenCards, sun: s.sun, pf: s.pf, lang: s.lang, manualLang: s.manualLang, langForced: s.langForced, conn: s.conn && s.conn.status, paused: s.hostPaused, save: s.save && { rev: s.save.rev, ack: s.save.ackRev, app: s.save.appliedRev, err: s.save.error }, resync: s.resync && s.resync.count, err: s.error, evalErr: s.evalError, warnings: (s.warnings || []).slice(-10) });

async function installProbes(page) {
  return page.evaluate(() => {
    const out = {};
    window.__probe = window.__probe || { lcTicks: 0, charRan: 0 };
    try {
      const M = window.__coop.modules;
      const proto = M.levelController && M.levelController.prototype;
      if (proto && typeof proto.setScreenColor === 'function' && !proto.__probeLc) {
        const orig = proto.setScreenColor;
        proto.setScreenColor = function () { try { window.__probe.lcTicks = (window.__probe.lcTicks || 0) + 1; } catch (e) { /* */ } return orig.apply(this, arguments); };
        proto.__probeLc = true; out.lc = true;
      }
      const C = M.Character;
      if (C && C.prototype && !C.prototype.__probeChar) {
        const g = C.prototype.update;
        C.prototype.update = function (dt) { const r = g.apply(this, arguments); try { if (this.runLogic === true) window.__probe.charRan = (window.__probe.charRan || 0) + 1; } catch (e) { /* */ } return r; };
        C.prototype.__probeChar = true; out.ch = true;
      }
    } catch (e) { out.err = String(e); }
    return out;
  });
}
const probeReset = (page) => page.evaluate(() => { window.__probe = { lcTicks: 0, charRan: 0 }; return true; });
const probeRead = (page) => page.evaluate(() => ({ lcTicks: (window.__probe && window.__probe.lcTicks) || 0, charRan: (window.__probe && window.__probe.charRan) || 0 }));

async function chooserReady(page) {
  return page.evaluate(async () => {
    try {
      const LC = await System.import('chunks:///_virtual/levelController.ts'); const C = await System.import('chunks:///_virtual/Cards.ts');
      const c = LC.LevelPlay.component; const cd = C.Cards.component; if (!c || !cd) return null;
      return { chooseCardMode: !!LC.LevelPlay.chooseCardMode, thisLevelsID: LC.LevelPlay.thisLevelsID, lvl: c.levelNameString || '', max: cd.maxSlotCount || 0, laid: !!cd.laid, cus: (cd.CUs || []).length, cfs: (cd.CFs || []).map(x => x.Type), seed: (cd.seedChooser && cd.seedChooser.CFs || []).map(x => x.Type), startable: !!(cd.GameStartable && cd.GameStartable()), gameStarted: !!c.gameStarted };
    } catch (e) { return { err: String(e) }; }
  });
}
async function waitChooserBoth(maxMs = 30000) {
  const t0 = Date.now(); let last = null;
  while (Date.now() - t0 < maxMs) {
    const h = await chooserReady(pages.host), g = await chooserReady(pages.guest);
    last = { h, g };
    if (h && g && !h.err && !g.err && h.chooseCardMode && g.chooseCardMode && h.max > 0 && h.laid && h.cus >= h.max && g.max > 0 && g.laid && g.cus >= g.max && h.seed.length && g.seed.length) return { h, g };
    await sleep(400);
  }
  throw new Error('timeout waitChooserBoth last=' + JSON.stringify(last).slice(0, 500));
}
async function hostPickCards() {
  return pages.host.evaluate(async () => {
    const C = await System.import('chunks:///_virtual/Cards.ts');
    const cd = C.Cards.component; const sleepMs = ms => new Promise(r => setTimeout(r, ms));
    const seedList = (cd.seedChooser && cd.seedChooser.CFs || []).map(x => x.Type);
    const errs = [];
    for (const tp of seedList) {
      if (cd.CFs.length >= cd.maxSlotCount) break;
      try { cd.addCardByPlantTypeFromSeedbank(tp); await sleepMs(320); } catch (e) { errs.push(tp + ': ' + (e && e.message)); }
    }
    return { chosen: cd.CFs.map(x => x.Type), errs, startable: cd.GameStartable() };
  });
}
async function hostLetsRock() {
  // Host Let's Rock via the game's native button handler (same method the button invokes).
  const before = await pages.host.evaluate(async () => { const LC = await System.import('chunks:///_virtual/levelController.ts'); const c = LC.LevelPlay.component; return { started: !!c.gameStarted, rocked: !!c.rocked }; });
  if (!before.started) await pages.host.evaluate(async () => { const LC = await System.import('chunks:///_virtual/levelController.ts'); const c = LC.LevelPlay.component; if (!c.gameStarted) c.letsRock(); });
  await sleep(250);
  return { native: true, before };
}
async function hostClickPlayAndEgypt1() {
  const playPos = await nodePos(pages.host, "cc.find('Canvas/PlayButton')");
  if (!playPos || !playPos.x) throw new Error('PlayButton pos missing ' + JSON.stringify(playPos));
  await realClick(pages.host, playPos.x, playPos.y);
  await waitScene(pages.host, 'worldMapScene', 15000);
  await waitEval(pages.guest, () => window.__coop.scene === 'worldMapScene', 15000, 'guest worldmap follow', 300);
  await sleep(1200);
  const node = await pages.host.evaluate(() => {
    try {
      const WM = window.__coop.modules.WorldMapScene; const comp = WM && WM.component; const wm = comp && comp.currentWM; const ns = (wm && wm.levelNodes) || [];
      let target = ns[0];
      for (const n of ns) { try { const ids = n.levelJsonsID || n.levelIDs || n.levelName || ''; if (String(JSON.stringify(ids)).includes('egypt1')) { target = n; break; } } catch (e) { /* */ } }
      const nd = target && (target.getChildByName ? (target.getChildByName('listener') || target.node || target) : target.node);
      if (!nd || !nd.worldPosition) return { err: 'no node', n: ns.length };
      const wp = nd.worldPosition; const vis = cc.view.getVisibleSize(); const rect = document.getElementById('GameCanvas').getBoundingClientRect();
      return { x: Math.round(rect.left + wp.x * rect.width / vis.width), y: Math.round(rect.top + (vis.height - wp.y) * rect.height / vis.height), n: ns.length };
    } catch (e) { return { err: String(e) }; }
  });
  if (!node || !node.x) throw new Error('egypt1 node pos missing ' + JSON.stringify(node));
  await realClick(pages.host, node.x, node.y);
  await waitScene(pages.host, 'inGameScene', 15000);
  await waitEval(pages.guest, () => window.__coop.scene === 'inGameScene', 25000, 'guest inGameScene follow', 300);
  return { playPos, node };
}

// Conveyor helpers
const convKey = (hostView) => (((hostView && hostView.cards) || []).map(c => `${c.lane}:${c.slot}:${c.type}`).join('|'));
async function convSnapshot() {
  const [h, g] = await Promise.all([pages.host.evaluate(() => window.__coop.state().conveyor), pages.guest.evaluate(() => window.__coop.state().conveyor)]);
  return { h, g };
}
async function waitConveyorReady(ms = 25000) {
  const t0 = Date.now(); let last = null;
  while (Date.now() - t0 < ms) {
    const s = await convSnapshot(); last = s;
    const hc = s.h && s.h.host, gcv = s.g && s.g.guest;
    if (hc && gcv && hc.cards && hc.cards.length >= 1 && convKey(hc) === convKey(gcv)) return s;
    await sleep(300);
  }
  throw new Error('timeout waitConveyorReady last=' + JSON.stringify(last).slice(0, 700));
}
async function convSampleSettled(t0) {
  for (let k = 0; k < 3; k++) {
    const s = await convSnapshot(); const hc = s.h && s.h.host, gc = s.g && s.g.guest;
    const ok = !!(hc && gc && convKey(hc) === convKey(gc));
    if (ok || k === 2) return { t: Date.now() - t0, hostCards: convKey(hc), guestCards: convKey(gc), hostDrop: hc && hc.drop, guestDrop: gc && gc.drop, guestHostDrop: s.g && s.g.host && s.g.host.drop, mirrored: s.g && s.g.mirrored, guestFrozen: !!(gc && gc.frozen), sel: { h: hc && hc.sel, g: gc && gc.sel } };
    await sleep(320);
  }
}
async function guestStateText() { return pages.guest.evaluate(() => { const s = window.__coop.state(); return { phase: s.phase, scene: s.scene, lvl: s.currentLevelId, gameStarted: s.gameStarted, frozen: s.frozen, hold: s.guestHoldSim, snapshots: s.snapshots, seq: s.seq, started: s.started }; }).catch((e) => ({ err: String(e) })); }
async function hostStateText() { return pages.host.evaluate(() => { const s = window.__coop.state(); return { phase: s.phase, scene: s.scene, lvl: s.currentLevelId, gameStarted: s.gameStarted, choosing: s.choosing, frozen: s.frozen, restartCount: s.restartCount, switchCount: s.switchCount, awaiting: s.awaitingNewLc, startTs: s.startTs, snapshots: s.snapshots }; }).catch((e) => ({ err: String(e) })); }

const WHITELIST = [/^guest boot: no room save yet \(will apply when host saves\)$/, /^worldmap /, /^worldMapScene\./, /^levelController\./];
const isWhitelistedWarning = (w) => WHITELIST.some(re => re.test(String(w)));

let mainStarted = false;
async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  relayPort = await freePort(); servePort = await freePort(); info.ports = { relayPort, servePort };
  try { const buf = fs.readFileSync(COOP_JS); info.coopJs = { bytes: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex'), mtime: fs.statSync(COOP_JS).mtime.toISOString() }; } catch (e) { info.coopJs = { error: String(e) }; }
  relay = spawn(process.execPath, [path.join(HERE, 'relay.mjs'), String(relayPort), '--host', '127.0.0.1', '--verbose'], { cwd: HERE });
  relay.stdout.on('data', d => { logs.relay.push(d.toString().trim()); if (logs.relay.length > 120) logs.relay.shift(); });
  await waitLine(relay, /coop relay listening/, 8000, 'relay');
  serve = spawn(process.execPath, [path.join(HERE, 'serve-dev.mjs'), String(servePort), '--host', '127.0.0.1'], { cwd: HERE });
  await waitLine(serve, /PvZ2 dev server/, 8000, 'serve');
  browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server', '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
  pages.host = await mkPage(0, 'r5a', 'host', 'host'); pages.guest = await mkPage(1, 'r5a', 'guest', 'guest');

  // ---------- Boot / room save / default language ----------
  const tBoot = Date.now();
  await Promise.all([
    waitEval(pages.host, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 120000, 'host boot menu', 300),
    waitEval(pages.guest, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 120000, 'guest boot menu', 300),
  ]);
  info.timings.bootMs = Date.now() - tBoot;
  let h = await dump(pages.host), g = await dump(pages.guest);
  check('boot: both at main menu (mainScene), paired, adapter ready', h.scene === 'mainScene' && g.scene === 'mainScene' && h.ready && g.ready && h.paired && g.paired, { bootMs: info.timings.bootMs, host: pick(h), guest: pick(g) });
  await sleep(1300);
  h = await dump(pages.host); g = await dump(pages.guest);
  const saveBoot = await pages.host.evaluate(() => { try { const pp = JSON.parse(localStorage.getItem('PvZ2_PlayerProperties') || '[]')[0] || {}; return { coin: pp.coin, gem: pp.gem, forceLevel: pp.forceLevel, egypt1: pp.levelProps?.egypt1?.progress, egypt2: pp.levelProps?.egypt2?.progress, w1: pp.worldProps?.[1]?.unlocked, w2: pp.worldProps?.[2]?.unlocked, curWM: pp.worldProps?.currentWM, free: window.__coop.state().save?.free ?? null, lang: window.__coop.state().lang }; } catch (e) { return { err: String(e) }; } });
  const gSaveBoot = await pages.guest.evaluate(() => { try { const pp = JSON.parse(localStorage.getItem('PvZ2_PlayerProperties') || '[]')[0] || {}; return { coin: pp.coin, gem: pp.gem, egypt1: pp.levelProps?.egypt1?.progress, egypt2: pp.levelProps?.egypt2?.progress, w1: pp.worldProps?.[1]?.unlocked, w2: pp.worldProps?.[2]?.unlocked, curWM: pp.worldProps?.currentWM }; } catch (e) { return { err: String(e) }; } });
  // Round 6 (normal progression): no forced all-unlocked/boosted free save. A fresh
  // room starts at the co-op post-tutorial baseline: coin/gem 0, tutorial done,
  // egypt1 unlocked, egypt2 and other worlds locked, currentWM=Egypt(1), ZH.
  check('room save: host normal-progression save (coin 0/gem 0, tutorial done, egypt1 unlocked, egypt2/w2 locked, ZH) applied on guest',
    saveBoot.coin === 0 && saveBoot.gem === 0 && saveBoot.forceLevel === '' && saveBoot.egypt1 === 1 && saveBoot.egypt2 === 0 && saveBoot.w1 === true && saveBoot.w2 === false && saveBoot.curWM === 1 && gSaveBoot.coin === saveBoot.coin && gSaveBoot.gem === saveBoot.gem && gSaveBoot.egypt1 === 1 && gSaveBoot.egypt2 === 0 && gSaveBoot.w2 === false && saveBoot.lang === 1,
    { saveBoot, gSaveBoot, saveAck: h.save, saveApp: g.save });
  const langAtBoot = { host: await pages.host.evaluate(() => ({ st: window.__coop.state().lang, ml: window.__coop.modules.MultiLanguage.currentLanguage, manual: !!window.__coop.state().manualLang, forced: window.__coop.state().langForced })), guest: await pages.guest.evaluate(() => ({ st: window.__coop.state().lang, ml: window.__coop.modules.MultiLanguage.currentLanguage, manual: !!window.__coop.state().manualLang, forced: window.__coop.state().langForced })) };
  check('language: fresh room r5a defaults Chinese on both (state.lang=1, MultiLanguage=1, manualLang=false)', langAtBoot.host.st === 1 && langAtBoot.host.ml === 1 && !langAtBoot.guest.manual && langAtBoot.guest.st === 1 && langAtBoot.guest.ml === 1 && !langAtBoot.guest.manual, langAtBoot);

  // install probes for freeze-window measurements
  const probeInstall = { host: await installProbes(pages.host), guest: await installProbes(pages.guest) };
  info.probeInstall = probeInstall;

  // ---------- egypt1 chooser -> freeze window ----------
  const nav = await hostClickPlayAndEgypt1();
  info.nav = nav;
  const ch = await waitChooserBoth(30000);
  info.chooser = { host: { max: ch.h.max, cus: ch.h.cus, seed: ch.h.seed, lvl: ch.h.lvl }, guest: { max: ch.g.max, cus: ch.g.cus, seed: ch.g.seed, lvl: ch.g.lvl } };
  check('chooser: both inGameScene egypt1, native chooser ready with same seed list & slot count',
    ch.h.chooseCardMode && ch.g.chooseCardMode && ch.h.max === ch.g.max && JSON.stringify(ch.h.seed) === JSON.stringify(ch.g.seed) && ch.h.lvl === '神秘埃及 - 第 1 天' && ch.g.lvl === ch.h.lvl, info.chooser);
  await sleep(600);
  await probeReset(pages.host); await probeReset(pages.guest);
  const holdStart = { host: await hostStateText(), guest: await guestStateText() };
  // sample 2.2s while host is still at chooser (no cards picked yet)
  const holdSamples = [];
  const holdT0 = Date.now();
  for (let i = 0; i < 9; i++) {
    const ph = await probeRead(pages.host), pg = await probeRead(pages.guest);
    const hs = await pages.host.evaluate(() => { const s = window.__coop.state(); const c = window.__coop.modules.LevelPlay.component; return { choosing: s.choosing, gameStarted: s.gameStarted, gt: c ? c.gamedTime : null, snapshots: s.snapshots }; });
    const gs = await pages.guest.evaluate(() => { const s = window.__coop.state(); const c = window.__coop.modules.LevelPlay.component; return { choosing: s.phase === 'choosing', gameStarted: s.gameStarted, gt: c ? c.gamedTime : null, hold: s.guestHoldSim, snapshots: s.snapshots, seq: s.seq }; });
    holdSamples.push({ t: Date.now() - holdT0, host: { ...ph, ...hs }, guest: { ...pg, ...gs } });
    await sleep(270);
  }
  info.freezeWindow = { holdStart, samples: holdSamples };
  const lastHold = holdSamples[holdSamples.length - 1];
  check('freeze window: host choosing (state.choosing=true, gameStarted=false); guest still inGameScene gameStarted=false, guestHoldSim=true, phase choosing',
    holdStart.host.choosing === true && holdStart.host.gameStarted === false && holdStart.guest.hold === true && holdStart.guest.gameStarted === false && holdStart.guest.scene === 'inGameScene' && holdStart.guest.phase === 'choosing' && holdSamples.every(s => s.guest.hold === true && s.guest.gameStarted === false && s.host.choosing === true && s.host.gameStarted === false),
    { atStart: { host: holdStart.host, guest: holdStart.guest }, last: { host: lastHold.host, guest: lastHold.guest } });
  check('freeze window: guest local levelController/Character hold (host lcTicks rises while choosing; guest lcTicks=0, guest gamedTime=0, guest charRan=0)',
    lastHold.host.lcTicks >= 20 && lastHold.guest.lcTicks === 0 && holdSamples.every(s => s.guest.lcTicks === 0 && s.guest.gt === 0) && (lastHold.guest.charRan || 0) === 0 && lastHold.host.snapshots > holdSamples[0].host.snapshots,
    { hostStart: holdSamples[0].host, hostEnd: lastHold.host, guestStart: holdSamples[0].guest, guestEnd: lastHold.guest, hostChar: lastHold.host.charRan, guestChar: lastHold.guest.charRan });
  // host picks cards natively; guest mirrors chosen list but must remain held (gameStarted=false, lcTicks=0)
  const pickInfo = await hostPickCards();

  const gGuest = await probeRead(pages.guest);
  const gPickState = await pages.guest.evaluate(async () => { const s = window.__coop.state(); const C = await System.import('chunks:///_virtual/Cards.ts'); const LC = await System.import('chunks:///_virtual/levelController.ts'); return { cfs: (C.Cards.component.CFs || []).map(x => x.Type), gameStarted: s.gameStarted, hold: s.guestHoldSim, gt: LC.LevelPlay.component.gamedTime, snapshots: s.snapshots }; });
  info.pick = { pickInfo, guestAfterPick: gPickState, guestProbeAfterPick: gGuest };
  // Round 10: both players pick independently; the guest's chooser is NOT filled from host cards.
  check('freeze window: while host picks 4 cards the guest keeps its own chooser (independent deck, not host cards) yet stays held (gameStarted=false, guestHoldSim=true, lcTicks=0, gamedTime=0)',
    pickInfo.chosen.length === ch.h.max && gPickState.cfs.length === 0 && gPickState.gameStarted === false && gPickState.hold === true && gGuest.lcTicks === 0 && gPickState.gt === 0,
    info.pick);
  await probeReset(pages.guest);
  const rock = await hostLetsRock();
  await waitEval(pages.host, async () => { const LC = await System.import('chunks:///_virtual/levelController.ts'); return LC.LevelPlay.component.gameStarted === true; }, 15000, 'host gameStarted', 150);
  await waitEval(pages.guest, () => { const s = window.__coop.state(); return s.frozen === true && s.gameStarted === true && s.guestHoldSim !== true; }, 25000, 'guest frozen+gameStarted', 200);
  await sleep(700);
  h = await dump(pages.host); g = await dump(pages.guest);
  await probeReset(pages.host); await probeReset(pages.guest);
  await sleep(1000);
  const hostAfterStart = await pages.host.evaluate(async () => { const s = window.__coop.state(); const LC = await System.import('chunks:///_virtual/levelController.ts'); const C = await System.import('chunks:///_virtual/Cards.ts'); return { gt: LC.LevelPlay.component.gamedTime, started: s.gameStarted, frozen: s.frozen, choosing: s.choosing, cfs: (C.Cards.component.CFs || []).map(x => x.Type) }; });
  const guestAfterStart = await pages.guest.evaluate(async () => { const s = window.__coop.state(); const LC = await System.import('chunks:///_virtual/levelController.ts'); const C = await System.import('chunks:///_virtual/Cards.ts'); return { gt: LC.LevelPlay.component.gamedTime, started: s.gameStarted, frozen: s.frozen, hold: s.guestHoldSim, cfs: (C.Cards.component.CFs || []).map(x => x.Type) }; });
  const hProbe2 = await probeRead(pages.host), gProbe2 = await probeRead(pages.guest);
  info.afterRock = { rock, host: hostAfterStart, guest: guestAfterStart, hostProbe: hProbe2, guestProbe: gProbe2, startCards: { host: h.startCards, guest: g.startCards } };
  check('Let\'s Rock: both gameStarted; guest leaves hold into frozen mirror and mirrors all chosen cards',
    rock && hostAfterStart.started === true && guestAfterStart.started === true && guestAfterStart.frozen === true && guestAfterStart.hold !== true && JSON.stringify(hostAfterStart.cfs) === JSON.stringify(guestAfterStart.cfs) && JSON.stringify(h.startCards) === JSON.stringify(g.startCards) && (g.startCards || []).length === ch.h.max,
    { rock, host: hostAfterStart, guest: guestAfterStart, startCards: info.afterRock.startCards });
  check('freeze: after start host simulation advances (levelController ticks + gamedTime) while guest stays frozen (gamedTime stable, lcTicks=0)',
    hostAfterStart.gt > 0.4 && hProbe2.lcTicks >= 20 && Math.abs(guestAfterStart.gt) < 0.2 && gProbe2.lcTicks === 0,
    { hostGt: hostAfterStart.gt, guestGt: guestAfterStart.gt, hostProbe: hProbe2, guestProbe: gProbe2 });

  // ---------- language: guest manual EN stays during snapshots ----------
  const langBefore = await pages.guest.evaluate(() => ({ ml: window.__coop.modules.MultiLanguage.currentLanguage, st: window.__coop.state().lang, seq: window.__coop.state().snapshots }));
  const setRes = await pages.guest.evaluate(() => window.__coop.setLanguage(0, { manual: true }));
  const langSamples = []; const langT0 = Date.now();
  for (let i = 0; i < 10; i++) {
    await sleep(270);
    const gs = await pages.guest.evaluate(() => { const s = window.__coop.state(); return { ml: window.__coop.modules.MultiLanguage.currentLanguage, st: s.lang, manual: !!s.manualLang, forced: !!s.langForced, snap: s.snapshots, seq: s.seq, ls: localStorage.getItem('PvZ2_Coop_LangManual'), setLang: (() => { try { return JSON.parse(localStorage.getItem('PvZ2_Settings') || '{}').Language; } catch (e) { return null; } })() }; });
    const hs = await pages.host.evaluate(() => ({ ml: window.__coop.modules.MultiLanguage.currentLanguage, st: window.__coop.state().lang, snap: window.__coop.state().snapshots }));
    langSamples.push({ t: Date.now() - langT0, guest: gs, host: hs });
  }
  info.language = { before: langBefore, setRes, samples: langSamples };
  const gL = langSamples[0].guest, gLEnd = langSamples[langSamples.length - 1].guest;
  check('language: guest manual EN (setLanguage(0,{manual:true})) persists across >=2.4s of flowing snapshots, not forced back; host stays Chinese',
    setRes === true && gL.ml === 0 && gL.st === 0 && gL.manual === true && gL.forced === false && langSamples.every(s => s.guest.ml === 0 && s.guest.st === 0 && s.guest.manual === true && s.host.st === 1 && s.host.ml === 1) && gLEnd.snap > langSamples[0].guest.snap + 10 && gLEnd.ls === '1' && gLEnd.setLang === 0,
    { before: langBefore, first: langSamples[0], last: langSamples[langSamples.length - 1], snapDelta: gLEnd.snap - langSamples[0].guest.snap });

  // ---------- drops: coin silver/gold + gem + plant food ----------
  const dropSpawn = await pages.host.evaluate(async () => {
    try {
      const m = window.__coop.modules; const SQ = m.Square; const SF = await System.import('chunks:///_virtual/Sunflower.ts');
      const pos = SQ.getSquareWorldPosition(2, 6, 0.5, 0.5); const v = new cc.Vec2(pos.x, pos.y);
      try { m.PlantFoodCount.component.setPlantFoodNum(0); } catch (e) { /* */ }
      const c1 = SF.sunflower.dropOneCoin(v, 0); const c2 = SF.sunflower.dropOneCoin(v, 1);
      const gm = SF.sunflower.dropOneGem(v, true); const pf = SF.sunflower.producePlantFood(v);
      // test fixture: extend drop lifetime so the slower guest-mirror/collect assertions never race the 7s auto-fade
      for (const c of [c1, c2, gm, pf]) { try { if (c) c.existTime = 90; } catch (e) { /* */ } }
      return { coin: !!c1, gold: !!c2, gem: !!gm, pf: !!pf, pos: { x: Math.round(pos.x), y: Math.round(pos.y) }, before: { coin: m.CoinCount.component.value, gem: m.GemCount.component.value, pf: m.PlantFoodCount.component.plantFoodNum } };
    } catch (e) { return { err: String(e && e.stack || e) }; }
  });
  info.dropSpawn = dropSpawn;
  const hDrops = await waitEval(pages.host, () => {
    const d = window.__coop.state().drops; const list = (d.host || []).filter(x => x.kind && x.kind !== 'sun');
    const kinds = list.map(x => x.kind);
    if (['coinSilver', 'coinGold', 'gem', 'plantfood'].every(k => kinds.includes(k))) return list.map(x => ({ id: x.id, kind: x.kind, value: x.value, x: x.x, y: x.y, h: x.h }));
    return null;
  }, 8000, 'host drops listed', 150).catch(() => null);
  const gDrops = hDrops && await waitEval(pages.guest, (want) => {
    const d = window.__coop.state().drops; const g = d.guest || [];
    const ents = window.__coop.mirrorEntities('drops').map(e => ({ id: e.__netId, dt: e.DroppingType, mirror: !!e.__coopMirror }));
    const ok = want.every(w => g.some(x => x.id === w.id && x.has && x.kind === w.kind)) && want.every(w => ents.some(e => e.id === w.id && e.mirror));
    return ok ? { guest: g.map(x => ({ id: x.id, kind: x.kind, has: x.has, pending: x.pending, failed: x.failed })), ents, info: window.__coop.mirrorInfo().drops.map(x => ({ id: x.id, type: x.type, has: x.has })) } : null;
  }, 10000, 'guest drops mirrored', 150, hDrops).catch(() => null);
  info.drops = { hDrops, gDrops };
  check('drops: host spawned coinSilver+coinGold+gem+plantfood via Sunflower game API -> guest mirrors all 4 kinds as live entities',
    !dropSpawn.err && !!hDrops && !!gDrops && hDrops.length >= 4 && ['coinSilver', 'coinGold', 'gem', 'plantfood'].every(k => gDrops.guest.some(x => x.kind === k && x.has && !x.pending && !x.failed)),
    { spawn: dropSpawn, host: hDrops, guest: gDrops });
  async function collectAndCheck(kind, hostEval, guestEval, expectDelta) {
    const d = hDrops.find(x => x.kind === kind);
    if (!d) return { err: 'no drop ' + kind };
    const before = { host: await pages.host.evaluate(hostEval), guest: await pages.guest.evaluate(guestEval) };
    const sent = await pages.guest.evaluate((id) => { const es = window.__coop.mirrorEntities('drops'); const e = es.find(x => x && x.__netId === id); if (!e) return { err: 'no mirror entity', ids: es.map(x => x && x.__netId) }; try { e.collect(); return { ok: true, dt: e.DroppingType }; } catch (err) { return { err: String(err) }; } }, d.id);
    const after = await waitEval(pages.host, ({ fn, bw, kind: kd, id }) => {
      const m = window.__coop.modules; let cur = null;
      if (fn === 'coin') cur = m.CoinCount.component.value;
      else if (fn === 'gem') cur = m.GemCount.component.value;
      else cur = m.PlantFoodCount.component.plantFoodNum;
      const d = window.__coop.state().drops; const still = (d.host || []).some(x => x.id === id);
      if (cur !== bw && !still) return { cur, still };
      return null;
    }, 6000, 'host ' + kind + ' collected', 120, { fn: expectDelta.fn, bw: before.host, kind, id: d.id }).catch(() => null);
    const guestSynced = after && expectDelta.guestFlag === 'pf'
      ? await waitEval(pages.guest, async (want) => { const m = window.__coop.modules; const v = m.PlantFoodCount.component.plantFoodNum; const d = window.__coop.state().drops; const still = (d.guest || []).some(x => x.id === want.id) || window.__coop.mirrorEntities('drops').some(e => e && e.__netId === want.id); return (v === want.cur && !still) ? { v, still } : null; }, 8000, 'guest pf sync', 150, { cur: after.cur, id: d.id }).catch(() => null)
      : after && await waitEval(pages.guest, (want) => {
        const m = window.__coop.modules; const v = want.fn === 'coin' ? m.CoinCount.component.value : m.GemCount.component.value;
        const pp = m.AllPlayerProperties && m.AllPlayerProperties.currentPlayer ? (want.fn === 'coin' ? m.AllPlayerProperties.currentPlayer.coin : m.AllPlayerProperties.currentPlayer.gem) : null;
        const d = window.__coop.state().drops; const still = (d.guest || []).some(x => x.id === want.id) || window.__coop.mirrorEntities('drops').some(e => e && e.__netId === want.id);
        return (v === want.cur && pp === want.cur && !still) ? { v, pp, still } : null;
      }, 10000, 'guest ' + kind + ' counter sync', 200, { fn: expectDelta.fn, cur: after.cur, id: d.id }).catch(() => null);
    const hostNow = await pages.host.evaluate(() => ({ drops: (window.__coop.state().drops.host || []).map(x => ({ id: x.id, kind: x.kind })), cnt: { coin: window.__coop.modules.CoinCount.component.value, gem: window.__coop.modules.GemCount.component.value, pf: window.__coop.modules.PlantFoodCount.component.plantFoodNum } }));
    const guestNow = await pages.guest.evaluate(() => ({ drops: (window.__coop.state().drops.guest || []).map(x => ({ id: x.id, kind: x.kind, has: x.has })), mir: window.__coop.mirrorEntities('drops').map(e => e && e.__netId), cnt: { coin: window.__coop.modules.CoinCount.component.value, gem: window.__coop.modules.GemCount.component.value, pf: window.__coop.modules.PlantFoodCount.component.plantFoodNum } }));
    const detail = { kind, drop: d, before, sent, after, guestSynced, hostNow, guestNow };
    const deltaOk = !!after && after.cur === before.host + expectDelta.delta;
    return { ok: !!(sent && !sent.err && after && deltaOk && guestSynced), detail };
  }
  const coinRes = await collectAndCheck('coinSilver', () => window.__coop.modules.CoinCount.component.value, () => window.__coop.modules.CoinCount.component.value, { fn: 'coin', delta: hDrops.find(x => x.kind === 'coinSilver').value, guestFlag: 'coin' });
  info.coinCollect = coinRes.detail;
  check('drops: guest collects silver coin -> host CoinCount +value, coin gone on both sides, guest counter syncs (CoinCount + currentPlayer.coin)',
    !!coinRes.ok, coinRes.detail);
  const gemRes = await collectAndCheck('gem', () => window.__coop.modules.GemCount.component.value, () => window.__coop.modules.GemCount.component.value, { fn: 'gem', delta: 1, guestFlag: 'gem' });
  info.gemCollect = gemRes.detail;
  check('drops: guest collects gem -> host GemCount +1, gem gone on both sides, guest gem counter syncs', !!gemRes.ok, gemRes.detail);
  const pfRes = await collectAndCheck('plantfood', () => window.__coop.modules.PlantFoodCount.component.plantFoodNum, () => window.__coop.modules.PlantFoodCount.component.plantFoodNum, { fn: 'pf', delta: 1, guestFlag: 'pf' });
  info.pfCollect = pfRes.detail;
  check('drops: guest collects plant food -> host PlantFoodCount +1, drop gone on both sides, guest pf counter syncs', !!pfRes.ok, pfRes.detail);

  // ---------- tombstones ----------
  const tombCell = { l: 4, c: 7 };
  const tombSpawn = await pages.host.evaluate(async (cell) => {
    try {
      const m = window.__coop.modules; let lnc = m.Square.getLnC(cell.l, cell.c);
      let t = await lnc.SpawnTomb('gravestone_egypt');
      if (!t) { cell = { l: 4, c: 6 }; lnc = m.Square.getLnC(cell.l, cell.c); t = await lnc.SpawnTomb('gravestone_egypt'); }
      await new Promise(r => setTimeout(r, 400));
      return { ok: !!t, type: t && t.Tombstone_Type, l: t && t.lIndex, c: t && t.cIndex, cell, dead: !!(t && t.dead) };
    } catch (e) { return { err: String(e && e.stack || e) }; }
  }, tombCell);
  info.tombSpawn = tombSpawn;
  const tCell = tombSpawn && tombSpawn.cell ? tombSpawn.cell : tombCell;
  const hTomb = tombSpawn && tombSpawn.ok && await waitEval(pages.host, (cell) => { const gs = window.__coop.state().gravestones; const t = (gs.host || []).find(x => x.l === cell.l && x.c === cell.c); return t ? { host: gs.host, t } : null; }, 5000, 'host gravestone listed', 150, tCell).catch(() => null);
  const gTomb = hTomb && await waitEval(pages.guest, (want) => {
    const gs = window.__coop.state().gravestones; const g = gs.guest || [];
    const e = g.find(x => x.id === want.t.id);
    const m = window.__coop.modules; const lnc = m.Square.getLnC(want.cell.l, want.cell.c); const ts = lnc && lnc.tombstone;
    const ent = window.__coop.mirrorEntities('tombs').find(t => t && t.__netId === want.t.id);
    if (e && e.has && !e.pending && ts && ent && e.l === want.cell.l && e.c === want.cell.c) return { guest: g.map(x => ({ id: x.id, type: x.type, l: x.l, c: x.c, has: x.has })), lncTomb: { type: ts.Tombstone_Type, l: ts.lIndex, c: ts.cIndex }, entity: { type: ent.Tombstone_Type, l: ent.lIndex, c: ent.cIndex }, mirrored: gs.mirrored };
    return null;
  }, 10000, 'guest gravestone mirrored', 150, { t: hTomb.t, cell: tCell }).catch(() => null);
  info.tomb = { hTomb, gTomb };
  check('gravestones: host SpawnTomb gravestone_egypt -> guest mirrors tomb node at same cell and LnC.tombstone occupies it',
    !!hTomb && !!gTomb && gTomb.lncTomb.type === hTomb.t.type && gTomb.lncTomb.l === tCell.l && gTomb.lncTomb.c === tCell.c && gTomb.entity.l === tCell.l && gTomb.entity.c === tCell.c,
    { spawn: tombSpawn, host: hTomb && hTomb.t, guest: gTomb });
  // destroy tomb on host
  const tombKill = await pages.host.evaluate(async (cell) => {
    try { const m = window.__coop.modules; const cm = cc.find('CharacterManager').getComponent(m.CharacterManager); const t = (cm.tombPool || []).find(x => x && x.lIndex === cell.l && x.cIndex === cell.c); if (!t) return { err: 'tomb not in pool' }; t.die(); await new Promise(r => setTimeout(r, 300)); return { ok: true, dead: !!t.dead }; } catch (e) { return { err: String(e) }; }
  }, tCell);
  const tombGone = await waitEval(pages.guest, (cell) => {
    const gs = window.__coop.state().gravestones; const g = gs.guest || []; const h = gs.host || [];
    const lnc = window.__coop.modules.Square.getLnC(cell.l, cell.c); const ts = lnc && lnc.tombstone;
    const ents = window.__coop.mirrorEntities('tombs');
    if (g.length === 0 && h.length === 0 && !ts && ents.length === 0) return { g: g.length, h: h.length, ts: !!ts, ents: ents.length };
    return null;
  }, 8000, 'guest tomb mirror removed', 150, tCell).catch(() => null);
  const tombGoneHost = await waitEval(pages.host, () => { const gs = window.__coop.state().gravestones; return (gs.host || []).length === 0 ? { n: 0 } : null; }, 5000, 'host tomb gone', 150).catch(() => null);
  info.tombKill = { tombKill, tombGone, tombGoneHost };
  check('gravestones: host destroys tomb -> guest mirror removed and cell unblocked together', !!tombKill.ok && !!tombGone && !!tombGoneHost, info.tombKill);

  // ---------- projectiles: lobbed & boomerang ----------
  const projSetup = await pages.host.evaluate(async () => {
    try {
      const m = window.__coop.modules; const SQ = m.Square;
      const P = await System.import('chunks:///_virtual/Plants.ts');
      let feats = [];
      try { feats = (P.plants.plantRes.PlantFeatures || []).map(f => f.CODENAME); } catch (e) { /* */ }
      if (!feats.length) { try { feats = (P.Plants.component.PlantFeatures || []).map(f => f.CODENAME); } catch (e) { /* */ } }
      if (!feats.length) feats = ['cabbagepult', 'kernelpult', 'bloomerang', 'melonpult'];
      const find = (re) => feats.find(x => re.test(x)) || null;
      const types = { cabbage: find(/^cabbagepult$/i) || find(/cabbagepult/i), kernel: find(/^kernelpult$/i) || find(/kernelpult/i), boomerang: find(/^(boomerang|bloomerang)$/i) || find(/boom/i) };
      const spawned = [];
      let col = 0;
      for (const key of ['cabbage', 'kernel', 'boomerang']) {
        const t = types[key]; if (!t) { spawned.push({ key, type: null, err: 'codename not found' }); continue; }
        try {
          const cell = { l: 3, c: col };
          const p = await SQ.getLnC(3, col).SpawnPlantByType(t, false, false, false, true, false, true);
          spawned.push({ key, type: t, ok: !!p, plantType: p && p.Plant_Type, cell });
          if (p) col++;
        } catch (e) { spawned.push({ key, type: t, err: String(e && e.message || e) }); }
      }
      await new Promise(r => setTimeout(r, 900));
      for (const s of spawned) {
        if (!s.ok || !s.cell) continue;
        try { const ps = SQ.getLnC(s.cell.l, s.cell.c).getAllPlants().filter(p => p && p.__netId != null); if (ps.length) { s.id = ps[0].__netId; s.plantType = ps[0].Plant_Type; } } catch (e) { /* */ }
      }
      return { featsMatch: feats.filter(x => /cabbage|kernel|boomer|melon/i.test(x)), types, spawned };
    } catch (e) { return { err: String(e && e.stack || e) }; }
  });
  info.projSetup = projSetup;
  const plantedIds = ((projSetup && projSetup.spawned) || []).filter(s => s.ok && s.id != null).map(s => ({ id: s.id, type: s.plantType }));
  const projPlantsMirrored = plantedIds.length ? await waitEval(pages.guest, (want) => {
    const m = window.__coop.mirrorInfo().plants; const ents = window.__coop.mirrorEntities('plants').map(e => ({ id: e.__netId, type: e.Plant_Type }));
    const ok = want.every(w => m.some(x => x.id === w.id && x.has) && ents.some(e => e.id === w.id));
    return ok ? { mirror: m.filter(x => want.some(w => w.id === x.id)).map(x => ({ id: x.id, type: x.type, has: x.has, l: x.l, c: x.c })), ents } : null;
  }, 10000, 'guest projectile plants mirrored', 150, plantedIds).catch(() => null) : null;
  check('projectiles: host planted Cabbage-pult/Kernel-pult/Bloomerang via game API -> guest mirrors the plants',
    !!projSetup && !projSetup.err && plantedIds.length >= 3 && !!projPlantsMirrored && projPlantsMirrored.mirror.every(x => x.has), { setup: projSetup, mirror: projPlantsMirrored });
  // spawn a zombie in lane 3 so the lobbers fire naturally; track host snapshot + guest mirror live in one loop
  // (lobbed shots are short-lived, so we must sample the guest mirror while the host is still firing)
  const spawnTarget = async () => { await pages.host.evaluate(async () => { try { const SQ = window.__coop.modules.Square; await SQ.getLnC(3, 7).SpawnZombieByZombieType('basic', undefined, false, 0.5); } catch (e) { /* */ } }); };
  await spawnTarget();
  const projObs = { hostTypes: {}, guest: {} };
  const projT0 = Date.now();
  let fallbackUsed = false, lastTargetAt = Date.now();
  const readGuestPrjs = () => pages.guest.evaluate(() => {
    const m = window.__coop.mirrorInfo().projectiles;
    const ents = window.__coop.mirrorEntities('projectiles');
    const out = {};
    for (const x of m) {
      if (!x || x.id == null) continue;
      const e = ents.find(v => v && v.__netId === x.id);
      out[x.id] = { id: x.id, type: x.type, has: !!x.has, valid: !!(e && e.node && e.node.isValid), x: e ? Math.round(e.worldPositionX) : null, y: e ? Math.round(e.worldPositionY) : null, h: e ? Math.round((e.height || 0) * 10) / 10 : null };
    }
    return out;
  }).catch(() => ({}));
  const guestTypesSeen = new Set();
  while (Date.now() - projT0 < 24000) {
    const elapsed = Date.now() - projT0;
    if (Date.now() - lastTargetAt > 4200) { lastTargetAt = Date.now(); await spawnTarget(); }
    const hs = await pages.host.evaluate(() => { const s = window.__coop.lastSnapshot || {}; return ((s.projectiles || []).map(p => ({ id: p.id, type: p.type, x: p.x, y: p.y, h: p.ht }))).filter(p => p.type && p.type !== 'pea' && p.type !== 'pea1' && p.type !== 'pea2'); });
    for (const p of hs) { (projObs.hostTypes[p.type] = projObs.hostTypes[p.type] || { ids: {} }); const r = projObs.hostTypes[p.type].ids[p.id] || (projObs.hostTypes[p.type].ids[p.id] = { first: p, last: p, n: 0 }); r.last = p; r.n++; }
    const g1 = await readGuestPrjs();
    await sleep(110);
    const g2 = await readGuestPrjs();
    for (const id of Object.keys(g2)) {
      const a = g1[id], b = g2[id];
      const tp = (b && b.type) || (a && a.type); if (!tp || tp === 'pea' || tp === 'pea1' || tp === 'pea2') continue;
      if (b && b.has) guestTypesSeen.add(tp);
      if (!a || !b) continue;
      if (a.type !== tp && b.type !== tp) continue;
      if (!a.valid || !b.valid || !a.has || !b.has) continue;
      if (a.x == null || b.x == null) continue;
      if (!projObs.guest[tp]) projObs.guest[tp] = { id: b.id, type: tp, has: true, s1: { x: a.x, y: a.y, h: a.h, valid: a.valid }, s2: { x: b.x, y: b.y, h: b.h, valid: b.valid }, moved: (a.x !== b.x || a.y !== b.y || a.h !== b.h) };
    }
    const seen = Object.keys(projObs.guest);
    const hasBoom = seen.includes('boomerang');
    const hasCabbage = seen.some(t => /cabbage|melon/.test(t));
    const hasKernel = seen.some(t => /kernel|butter|corn/.test(t));
    if (hasBoom && hasCabbage && hasKernel) break;
    if (!fallbackUsed && elapsed > 15000) {
      // deterministic fallback through the game's own projectile API for any kind natural shots did not cover yet
      fallbackUsed = true;
      await pages.host.evaluate(async () => {
        try {
          const m = window.__coop.modules; const PF = m.PrjFunctions; const SQ = m.Square; const lane = SQ.getLane(3); const p = SQ.getSquareWorldPosition(3, 1, 0.5, 0.5);
          if (typeof PF.shootOnePea === 'function') {
            await PF.shootOnePea('cabbage', new cc.Vec2(p.x, p.y), 20, lane.prjLayer, new cc.Vec2(6, 0), 0, false);
            await PF.shootOnePea('butter', new cc.Vec2(p.x, p.y + 8), 20, lane.prjLayer, new cc.Vec2(6, 0), 0, false);
            await PF.shootOnePea('boomerang', new cc.Vec2(p.x, p.y + 16), 20, lane.prjLayer, new cc.Vec2(6, 0), 0, false);
          }
        } catch (e) { /* */ }
      });
    }
    await sleep(30);
  }
  const hostTypes = Object.keys(projObs.hostTypes);
  const observedTypes = Object.keys(projObs.guest).filter(t => projObs.guest[t].s1.valid && projObs.guest[t].s2.valid);
  const movingTypes = observedTypes.filter(t => projObs.guest[t].moved);
  info.projectiles = { fallbackUsed, hostTypes: Object.fromEntries(Object.entries(projObs.hostTypes).map(([k, v]) => [k, { ids: Object.keys(v.ids).map(x => ({ id: x, first: v.ids[x].first, last: v.ids[x].last, n: v.ids[x].n })) }])), guest: projObs.guest, guestTypesSeen: [...guestTypesSeen], projSetup: projSetup && projSetup.types };
  check('projectiles: host Cabbage-pult/Kernel-pult/Bloomerang fire lobbed/boomerang types -> guest mirrors each type with live entities & motion',
    observedTypes.includes('boomerang') && observedTypes.some(t => /cabbage|melon/.test(t)) && observedTypes.some(t => /kernel|butter|corn/.test(t)) && movingTypes.length >= 3,
    { hostTypes, guest: projObs.guest, guestTypesSeen: [...guestTypesSeen], observedTypes, movingTypes, fallbackUsed });

  // ---------- zombie death / fade mirror ----------
  const zSpawn = await pages.host.evaluate(async () => {
    try {
      const SQ = window.__coop.modules.Square;
      await SQ.getLnC(4, 5).SpawnZombieByZombieType('basic', undefined, false, 0.5);
      const cm = cc.find('CharacterManager').getComponent(window.__coop.modules.CharacterManager);
      const z = (cm.zombiePool || []).find(x => x && !x.dead && x.Zombie_Type === 'basic');
      return z ? { id: z.__netId != null ? z.__netId : null, x: Math.round(z.worldPositionX) } : { err: 'no zombie' };
    } catch (e) { return { err: String(e) }; }
  });
  const zAlive = zSpawn && await waitEval(pages.host, () => { const cm = cc.find('CharacterManager').getComponent(window.__coop.modules.CharacterManager); const z = (cm.zombiePool || []).find(x => x && !x.dead && x.Zombie_Type === 'basic' && x.__netId != null); return z ? { id: z.__netId, x: Math.round(z.worldPositionX) } : null; }, 8000, 'host zombie netId', 150).catch(() => null);
  const zGuestAlive = zAlive && await waitEval(pages.guest, (id) => { const m = window.__coop.mirrorInfo().zombies.find(x => x.id === id && x.has); const e = window.__coop.mirrorEntities('zombies').find(x => x && x.__netId === id); return (m && e) ? { id, has: true } : null; }, 10000, 'guest zombie mirrored', 150, zAlive.id).catch(() => null);
  // hit reaction (non-lethal hit first)
  let hurtObs = null;
  if (zAlive) {
    await pages.host.evaluate((id) => { try { const cm = cc.find('CharacterManager').getComponent(window.__coop.modules.CharacterManager); const z = (cm.zombiePool || []).find(x => x && !x.dead && x.__netId === id); if (z) { z.dealDamage({ damage: 10, damageType: 0, damageDirection: new cc.Vec2(0, 0), flash: true, armorProtection: false }); } } catch (e) { /* */ } }, zAlive.id);
    const hrt = await waitEval(pages.host, (id) => { const s = window.__coop.lastSnapshot || {}; const z = (s.zombies || []).find(x => x.id === id); return z && z.hurt > 0 ? { hurt: z.hurt } : null; }, 3000, 'host snapshot hurt', 80, zAlive.id).catch(() => null);
    const grt = hrt && await waitEval(pages.guest, (id) => { const e = window.__coop.mirrorEntities('zombies').find(x => x && x.__netId === id); return e && e.hurting > 0 ? { hurting: e.hurting } : null; }, 3000, 'guest entity hurting', 80, zAlive.id).catch(() => null);
    hurtObs = { host: hrt, guest: grt };
  }
  const zKill = zAlive ? await pages.host.evaluate(async (id) => { try { const cm = cc.find('CharacterManager').getComponent(window.__coop.modules.CharacterManager); const z = (cm.zombiePool || []).find(x => x && !x.dead && x.__netId === id); if (!z) return { err: 'zombie missing' }; let how = 'dealDamage'; let dmgErr = null; try { z.dealDamage({ damage: 999999, damageType: 0, damageDirection: new cc.Vec2(0, 0), flash: true, armorProtection: false }); } catch (e) { dmgErr = String(e && e.message || e); } await new Promise(r => setTimeout(r, 250)); if (!z.dead) { how = dmgErr ? 'playDie (after dealDamage err: ' + dmgErr + ')' : 'playDie'; try { z.playDie(); } catch (e) { return { err: 'playDie: ' + (e && e.message || e) }; } await new Promise(r => setTimeout(r, 150)); } return { ok: !!z.dead, how, dmgErr, dead: !!z.dead, anim: z.db && z.db.armature ? (z.db.armature().animation.lastAnimationName || null) : null }; } catch (e) { return { err: String(e) }; } }, zAlive.id) : null;
  // observe dying window on host & guest
  const dyingObs = { startedAt: Date.now(), hostSeen: 0, guestSeen: 0, guestEntitySeen: 0, samples: [], hostRemovedAt: 0, guestRemovedAt: 0, guestDiedMs: 0 };
  let hostDyingSeen = false, guestDyingSeen = false;
  for (let i = 0; i < 90; i++) {
    const hd = await pages.host.evaluate((id) => { const s = window.__coop.state(); const dz = s.dyingZombies.host || []; const d = dz.some(x => x.id === id); const snap = window.__coop.lastSnapshot || {}; const sd = (snap.dyingZombies || []).some(x => x.id === id); return { inState: d, inSnap: sd, n: dz.length }; }, zAlive.id);
    const gd = await pages.guest.evaluate((id) => { const s = window.__coop.state(); const dz = s.dyingZombies.guest || []; const d = dz.find(x => x.id === id); const ent = window.__coop.mirrorEntities('zombies').find(x => x && x.__netId === id); const m = window.__coop.mirrorInfo().zombies.find(x => x.id === id); return { inState: !!d, has: !!(d && d.has), entity: !!ent, valid: !!(ent && ent.node && ent.node.isValid), dead: ent ? !!ent.dead : null, fading: ent ? !!ent.fadingAway : null, anim: ent && ent.db && ent.db.armature ? (ent.db.armature().animation.lastAnimationName || null) : null, mirror: !!m }; }, zAlive.id);
    const t = Date.now() - dyingObs.startedAt;
    dyingObs.samples.push({ t, host: hd, guest: gd });
    if (hd.inState || hd.inSnap) { hostDyingSeen = true; dyingObs.hostSeen++; }
    if (gd.inState || gd.has) { guestDyingSeen = true; dyingObs.guestSeen++; if (gd.entity) dyingObs.guestEntitySeen++; }
    if (hostDyingSeen && !hd.inState && !hd.inSnap && !dyingObs.hostRemovedAt) dyingObs.hostRemovedAt = t;
    if (guestDyingSeen && !gd.inState && !gd.mirror && !dyingObs.guestRemovedAt) dyingObs.guestRemovedAt = t;
    if (dyingObs.hostRemovedAt && dyingObs.guestRemovedAt) break;
    await sleep(110);
  }
  if (dyingObs.guestSeen) dyingObs.guestDiedMs = (dyingObs.guestRemovedAt || (Date.now() - dyingObs.startedAt)) - (dyingObs.samples.find(s => s.guest.inState || s.guest.has) || dyingObs.samples[0]).t;
  info.zombie = { spawn: zSpawn, zAlive, zGuestAlive, zKill, hurtObs, dying: { hostSeen: dyingObs.hostSeen, guestSeen: dyingObs.guestSeen, guestEntitySeen: dyingObs.guestEntitySeen, hostRemovedAt: dyingObs.hostRemovedAt, guestRemovedAt: dyingObs.guestRemovedAt, guestDiedMs: dyingObs.guestDiedMs, sample0: dyingObs.samples.slice(0, 3), sampleTail: dyingObs.samples.slice(-4) } };
  check('zombie hit reaction: host non-lethal hit -> snapshot zombies[].hurt>0 -> guest mirror entity hurting>0',
    !!hurtObs && !!hurtObs.host && !!hurtObs.guest && hurtObs.host.hurt > 0 && hurtObs.guest.hurting > 0, hurtObs);
  check('zombie death: host kill -> dying zombie listed on host snapshot & guest dyingZombies (guest entity present, not instant pop)',
    !!zAlive && !!zGuestAlive && !!zKill && zKill.ok === true && dyingObs.hostSeen > 0 && dyingObs.guestSeen > 0 && dyingObs.guestEntitySeen > 0 && Math.abs(dyingObs.hostSeen - dyingObs.guestSeen) <= 3,
    { zAlive, zGuestAlive, zKill, dying: info.zombie.dying });
  check('zombie death: guest plays fade (dying entity lives >=300ms) and host/guest remove it together',
    dyingObs.hostSeen > 0 && dyingObs.guestSeen > 0 && dyingObs.guestDiedMs >= 300 && dyingObs.hostRemovedAt > 0 && dyingObs.guestRemovedAt > 0 && Math.abs(dyingObs.hostRemovedAt - dyingObs.guestRemovedAt) <= 1500,
    { guestDiedMs: dyingObs.guestDiedMs, hostRemovedAt: dyingObs.hostRemovedAt, guestRemovedAt: dyingObs.guestRemovedAt, samples: dyingObs.samples.slice(0, 2) });

  // ---------- lostcity5 conveyor ----------
  const tConv = Date.now();
  const swConv = await pages.host.evaluate(() => { try { window.__coop.switchLevel('lostcity5'); return { ok: true }; } catch (e) { return { err: String(e) }; } });
  await waitEval(pages.host, () => { const s = window.__coop.state(); return s.scene === 'inGameScene' && s.currentLevelId === 'lostcity5' && s.gameStarted === true && s.phase === 'started' ? { lvl: s.currentLevelId, phase: s.phase } : null; }, 30000, 'host lostcity5 started', 250).catch(() => null);
  await waitEval(pages.guest, () => { const s = window.__coop.state(); return s.scene === 'inGameScene' && s.currentLevelId === 'lostcity5' && s.gameStarted === true && s.frozen === true ? { lvl: s.currentLevelId, frozen: s.frozen } : null; }, 35000, 'guest lostcity5 frozen', 250).catch(() => null);
  info.timings.lostcity5EnterMs = Date.now() - tConv;
  let cReady = await waitConveyorReady(25000).catch((e) => ({ err: String(e) }));
  const hConvSt = await hostStateText(), gConvSt = await guestStateText();
  check('conveyor lostcity5: both inGameScene & started, guest frozen mirror, host+guest conveyor state present with matching queue',
    !cReady.err && !!cReady.h && !!cReady.g && !!cReady.h.host && !!cReady.g.guest && convKey(cReady.h.host) === convKey(cReady.g.guest) && convKey(cReady.h.host).length > 0 && gConvSt.frozen === true,
    { switch: swConv, host: hConvSt, guest: gConvSt, hostConv: cReady.h && cReady.h.host, guestConv: cReady.g && cReady.g.guest });
  // sample multiple times while host conveyor runs; require queue match + guest drop timer mirrors host (does not drain locally)
  const convSamples = []; const convT0 = Date.now(); let sawHostDropEvent = false; let lastHostCards = cReady.err ? '' : convKey(cReady.h.host);
  for (let i = 0; i < 14; i++) {
    await sleep(520);
    const rec = await convSampleSettled(convT0);
    convSamples.push(rec);
    if (rec.hostCards !== lastHostCards && lastHostCards !== '') sawHostDropEvent = true;
    if (rec.hostCards !== lastHostCards) lastHostCards = rec.hostCards;
    if (convSamples.length >= 6 && sawHostDropEvent) break;
  }
  // wait up to +9s for a host card arrival (queue change) if not yet seen
  if (!sawHostDropEvent && !cReady.err) {
    for (let i = 0; i < 18; i++) {
      await sleep(520);
      const rec = await convSampleSettled(convT0);
      convSamples.push(rec);
      if (rec.hostCards !== lastHostCards) { sawHostDropEvent = true; lastHostCards = rec.hostCards; break; }
    }
  }
  info.conveyor = { ready: cReady, samples: convSamples, sawHostDropEvent };
  const allMatch = convSamples.length >= 5 && convSamples.every(x => x.hostCards === x.guestCards && x.guestFrozen === true && x.mirrored === true);
  const dropClose = convSamples.every(x => x.hostDrop == null || x.guestDrop == null || Math.abs(x.hostDrop - x.guestDrop) < 0.9);
  check('conveyor: host & guest queue/slot cards identical at ' + convSamples.length + ' samples across a host conveyor drop event; guest drop timer mirrors host (no local advance)',
    allMatch && sawHostDropEvent && dropClose && convSamples.some(x => x.guestCards.length >= 1),
    { samples: convSamples.map(x => ({ t: x.t, host: x.hostCards, guest: x.guestCards, hd: x.hostDrop, gd: x.guestDrop, gf: x.guestFrozen, mir: x.mirrored })), sawHostDropEvent });

  // guest selects conveyor card (real click preferred, intent fallback) then plants via cell click/intent
  const guestSelInfo = await (async () => {
    // find guest's first conveyor card node position
    const posInfo = await pages.guest.evaluate(() => {
      try {
        const m = window.__coop.modules; const cv = m.Conveyor.component; const cards = cv.getCards ? cv.getCards() : []; const c = cards[0]; if (!c || !c.node) return { err: 'no guest card' };
        const wp = c.node.worldPosition; const vis = cc.view.getVisibleSize(); const rect = document.getElementById('GameCanvas').getBoundingClientRect();
        return { x: Math.round(rect.left + wp.x * rect.width / vis.width), y: Math.round(rect.top + (vis.height - wp.y) * rect.height / vis.height), type: c.Type, wp: { x: Math.round(wp.x), y: Math.round(wp.y) } };
      } catch (e) { return { err: String(e) }; }
    });
    if (posInfo.err) return { posInfo, method: 'none' };
    let method = 'realClick';
    await realClick(pages.guest, posInfo.x, posInfo.y);
    await sleep(600);
    // Round 6: per-player selection. The guest's conveyor pick is stored for the
    // guest player on the host (state().selection) and must NOT change the host's
    // own UI/conveyor selection.
    const readSel = () => pages.host.evaluate(() => ({ conveyor: (() => { const c = window.__coop.state().conveyor.host; return c ? { sel: c.sel, cards: (c.cards || []).map(x => x.type) } : null; })(), selection: window.__coop.state().selection }));
    let hostSel = await readSel();
    const gotGuestPick = (r) => r && r.selection && (r.selection.guestConveyor === posInfo.type);
    if (!gotGuestPick(hostSel)) {
      method = 'intent';
      await pages.guest.evaluate((tp) => window.__coop.sendIntent('selectConveyor', { type: tp }), posInfo.type);
      await sleep(700);
      hostSel = await readSel();
    }
    return { posInfo, method, hostSel, guestPickOk: gotGuestPick(hostSel), hostSelectionUntouched: !!(hostSel && hostSel.selection && (hostSel.selection.hostIndex === -1 || hostSel.selection.hostIndex === 8 && hostSel.selection.guestConveyor === posInfo.type)) };
  })();
  info.guestSelect = guestSelInfo;
  // guest cell click: choose first empty cell in lane 2
  const cellPick = { l: 2, c: 3 };
  const cellPosGuest = await pages.guest.evaluate((cell) => {
    try { const m = window.__coop.modules; const lnc = m.Square.getLnC(cell.l, cell.c); const p = m.Square.getSquareWorldPosition(cell.l, cell.c, 0.5, 0.5); const vis = cc.view.getVisibleSize(); const rect = document.getElementById('GameCanvas').getBoundingClientRect(); return { x: Math.round(rect.left + p.x * rect.width / vis.width), y: Math.round(rect.top + (vis.height - p.y) * rect.height / vis.height), empty: lnc.getAllPlants().length === 0, wp: { x: Math.round(p.x), y: Math.round(p.y) } }; } catch (e) { return { err: String(e) }; }
  }, cellPick);
  let plantMethod = 'realClick';
  if (cellPosGuest && cellPosGuest.x) { await realClick(pages.guest, cellPosGuest.x, cellPosGuest.y); await sleep(1200); }
  let hostPlantG = await pages.host.evaluate((cell) => { const m = window.__coop.modules; const ps = m.Square.getLnC(cell.l, cell.c).getAllPlants().filter(p => p && p.__netId != null); return ps.length ? ps.map(p => ({ type: p.Plant_Type, id: p.__netId, l: p.lIndex, c: p.cIndex })) : null; }, cellPick).catch(() => null);
  if (!hostPlantG) {
    plantMethod = 'intent';
    await pages.guest.evaluate((cell) => window.__coop.sendIntent('cell', { l: cell.l, c: cell.c }), cellPick);
    hostPlantG = await waitEval(pages.host, (cell) => { const m = window.__coop.modules; const ps = m.Square.getLnC(cell.l, cell.c).getAllPlants().filter(p => p && p.__netId != null); return ps.length ? ps.map(p => ({ type: p.Plant_Type, id: p.__netId, l: p.lIndex, c: p.cIndex })) : null; }, 5000, 'host plant via guest cell', 150, cellPick).catch(() => null);
  }
  await sleep(700);
  const guestPlantG = hostPlantG ? await waitEval(pages.guest, (arg) => { const m = window.__coop.mirrorInfo().plants; const ents = window.__coop.mirrorEntities('plants').map(e => ({ id: e.__netId, type: e.Plant_Type, l: e.lIndex, c: e.cIndex })); const ok = arg.ids.every(w => m.some(x => x.id === w && x.has) && ents.some(e => e.id === w && e.c === arg.col)); return ok ? { mirror: m.filter(x => arg.ids.includes(x.id)), ents } : null; }, 8000, 'guest plant mirror (conveyor)', 150, { ids: hostPlantG.map(p => p.id), col: cellPick.c }).catch(() => null) : null;
  const convAfterGuest = await convSnapshot();
  const hostSelAfterGuest = await pages.host.evaluate(() => { const c = window.__coop.state().conveyor.host; const intents = (window.__coop.intents || []).slice(-8).map(i => ({ kind: i.kind, ok: i.ok, type: i.type, l: i.l, c: i.c, err: i.err })); return { conv: c, intents }; });
  info.guestPlant = { cellPick, cellPosGuest, plantMethod, hostPlant: hostPlantG, guestPlant: guestPlantG, convAfter: { host: convAfterGuest.h && convAfterGuest.h.host, guest: convAfterGuest.g && convAfterGuest.g.guest }, hostIntents: hostSelAfterGuest.intents };
  const selCardType = guestSelInfo && guestSelInfo.posInfo && guestSelInfo.posInfo.type;
  check('conveyor: guest selects conveyor card (' + (guestSelInfo && guestSelInfo.method) + ') and plants at (' + cellPick.l + ',' + cellPick.c + ') (' + plantMethod + ') -> host + guest plant exists, card removed, queues still match',
    !!guestSelInfo && !guestSelInfo.posInfo.err && !!guestSelInfo.guestPickOk && !!hostPlantG && hostPlantG.some(p => p.type === selCardType) && !!guestPlantG && convAfterGuest.h && convAfterGuest.g && convAfterGuest.h.host && convAfterGuest.g.guest && convKey(convAfterGuest.h.host) === convKey(convAfterGuest.g.guest),
    { select: guestSelInfo, plantMethod, hostPlant: hostPlantG, guestPlant: guestPlantG, hostConvAfter: convAfterGuest.h && convAfterGuest.h.host, guestConvAfter: convAfterGuest.g && convAfterGuest.g.guest, intents: hostSelAfterGuest.intents });
  // host plants a conveyor card too
  let hostPlantInfo = await pages.host.evaluate(async () => {
    const m = window.__coop.modules; const cv = m.Conveyor.component; const cards = cv.getCards ? cv.getCards() : [];
    const card = cards[0]; if (!card) return { wait: true };
    const type = card.Type;
    // find an empty cell in lane 1
    let cell = null; for (let c = 0; c < 6; c++) { const lnc = m.Square.getLnC(1, c); if (lnc && lnc.getAllPlants().length === 0 && !lnc.tombstone) { cell = { l: 1, c }; break; } }
    if (!cell) return { err: 'no empty cell' };
    cv.chooseCard(card, card.ca); await new Promise(r => setTimeout(r, 250));
    const ui = m.UI.component; const idx = ui.index; const hadCF = !!ui.currentCF;
    m.Square.getLnC(cell.l, cell.c).PlaceUIPlant(); await new Promise(r => setTimeout(r, 1400));
    const ps = m.Square.getLnC(cell.l, cell.c).getAllPlants().filter(p => p && p.__netId != null).map(p => ({ type: p.Plant_Type, id: p.__netId }));
    const cNow = window.__coop.state().conveyor.host;
    return { type, cell, idx, hadCF, plants: ps, cardsAfter: cNow ? (cNow.cards || []).map(x => x.lane + ':' + x.type) : null };
  });
  if (hostPlantInfo && hostPlantInfo.wait) {
    await sleep(4500);
    hostPlantInfo = await pages.host.evaluate(async () => {
      const m = window.__coop.modules; const cv = m.Conveyor.component; const cards = cv.getCards ? cv.getCards() : [];
      const card = cards[0]; if (!card) return { err: 'still no card' };
      const type = card.Type; let cell = null; for (let c = 0; c < 6; c++) { const lnc = m.Square.getLnC(1, c); if (lnc && lnc.getAllPlants().length === 0 && !lnc.tombstone) { cell = { l: 1, c }; break; } }
      if (!cell) return { err: 'no empty cell' };
      cv.chooseCard(card, card.ca); await new Promise(r => setTimeout(r, 250));
      const ui = m.UI.component; const idx = ui.index; const hadCF = !!ui.currentCF;
      m.Square.getLnC(cell.l, cell.c).PlaceUIPlant(); await new Promise(r => setTimeout(r, 1400));
      const ps = m.Square.getLnC(cell.l, cell.c).getAllPlants().filter(p => p && p.__netId != null).map(p => ({ type: p.Plant_Type, id: p.__netId }));
      const cNow = window.__coop.state().conveyor.host;
      return { type, cell, idx, hadCF, plants: ps, cardsAfter: cNow ? (cNow.cards || []).map(x => x.lane + ':' + x.type) : null };
    });
  }
  const guestHostPlant = hostPlantInfo && hostPlantInfo.plants && hostPlantInfo.plants.length ? await waitEval(pages.guest, (ids) => { const m = window.__coop.mirrorInfo().plants; return ids.every(id => m.some(x => x.id === id && x.has)) ? m.filter(x => ids.includes(x.id)) : null; }, 8000, 'guest mirrors host conveyor plant', 150, hostPlantInfo.plants.map(p => p.id)).catch(() => null) : null;
  await sleep(600);
  const convAfterHost = await convSnapshot();
  info.hostPlant = { hostPlantInfo, guestHostPlant, convAfter: { host: convAfterHost.h && convAfterHost.h.host, guest: convAfterHost.g && convAfterHost.g.guest } };
  check('conveyor: host selects & plants a conveyor card -> host+guest plant appears, queue decreases, host/guest queues match',
    !!hostPlantInfo && !hostPlantInfo.err && hostPlantInfo.idx === 8 && hostPlantInfo.hadCF === true && hostPlantInfo.plants && hostPlantInfo.plants.length >= 1 && !!guestHostPlant && convAfterHost.h && convAfterHost.g && convAfterHost.h.host && convAfterHost.g.guest && convKey(convAfterHost.h.host) === convKey(convAfterHost.g.guest),
    info.hostPlant);

  // ---------- robustness: restart + level switches ----------
  const errBeforeCycles = infoExtras.pageErrors.length + infoExtras.consoleErrors.length;
  const cycleResults = [];
  const waitHostCycleDone = async (label, opts) => {
    return waitEval(pages.host, (o) => {
      const s = window.__coop.state(); const c = window.__coop.modules.LevelPlay && window.__coop.modules.LevelPlay.component;
      if (!c || s.scene !== 'inGameScene' || s.awaitingNewLc || s.phase !== 'started' || s.gameStarted !== true) return null;
      if (o.lvl && s.currentLevelId !== o.lvl) return null;
      if (o.startTs && s.startTs === o.startTs) return null;
      return { lvl: s.currentLevelId, startTs: s.startTs, phase: s.phase, rc: s.restartCount, sc: s.switchCount };
    }, 45000, label, 250, opts).catch(() => null);
  };
  // cycle 1: host restart lostcity5
  const preRestart = await hostStateText();
  await pages.host.evaluate(() => { try { window.__coop.restartLevel(); } catch (e) { /* */ } });
  const cyc1Host = await waitHostCycleDone('host restart cycle', { lvl: 'lostcity5', startTs: preRestart.startTs });
  const cyc1Guest = cyc1Host && await waitEval(pages.guest, (o) => { const s = window.__coop.state(); const c = window.__coop.modules.LevelPlay.component; return (s.scene === 'inGameScene' && s.currentLevelId === 'lostcity5' && s.gameStarted === true && s.frozen === true && s.startTs === o.startTs && s.snapshots > 0) ? { lvl: s.currentLevelId, frozen: s.frozen, ts: s.startTs, snap: s.snapshots } : null; }, 35000, 'guest after host restart', 250, { startTs: cyc1Host.startTs }).catch(() => null);
  const cyc1Conv = cyc1Guest ? await waitConveyorReady(15000).catch((e) => ({ err: String(e) })) : null;
  cycleResults.push({ cycle: 'restart lostcity5', host: cyc1Host, guest: cyc1Guest, convOk: !!(cyc1Conv && !cyc1Conv.err) });
  // cycle 2: switch to egypt1 (chooser) -> pick cards & rock
  await pages.host.evaluate(() => { try { window.__coop.switchLevel('egypt1'); } catch (e) { /* */ } });
  const cyc2Chooser = await waitChooserBoth(40000).catch(() => null);
  await pages.host.evaluate(() => { const s = window.__coop.state(); return s.currentLevelId === 'egypt1'; }).catch(() => false);
  let cyc2Pick = null, cyc2Rock = null, cyc2Guest = null;
  // pick only if host is in egypt1 chooser
  const cyc2HostChooser = await pages.host.evaluate(() => { const s = window.__coop.state(); return s.scene === 'inGameScene' && s.currentLevelId === 'egypt1' && s.phase === 'choosing'; }).catch(() => false);
  if (cyc2HostChooser && cyc2Chooser) {
    cyc2Pick = await hostPickCards();
    await waitEval(pages.guest, async (want) => { const C = await System.import('chunks:///_virtual/Cards.ts'); const cd = C.Cards.component; const cur = (cd.CFs || []).map(x => x.Type); return cur.length === want.length && cur.every((t, i) => t === want[i]); }, 10000, 'guest mirrors cards (cycle 2)', 200, cyc2Pick.chosen).catch(() => null);
    cyc2Rock = await hostLetsRock();
    const cyc2Host = await waitEval(pages.host, () => { const s = window.__coop.state(); return (s.scene === 'inGameScene' && s.currentLevelId === 'egypt1' && s.phase === 'started' && s.gameStarted === true) ? { lvl: s.currentLevelId, ts: s.startTs } : null; }, 25000, 'host started cycle2', 200).catch(() => null);
    cyc2Guest = cyc2Host && await waitEval(pages.guest, (o) => { const s = window.__coop.state(); return (s.scene === 'inGameScene' && s.currentLevelId === 'egypt1' && s.gameStarted === true && s.frozen === true && s.startTs === o.ts) ? { lvl: s.currentLevelId, frozen: s.frozen, ts: s.startTs } : null; }, 35000, 'guest started cycle2', 250, { ts: cyc2Host.ts }).catch(() => null);
    cycleResults.push({ cycle: 'switch egypt1 chooser', chooser: !!cyc2Chooser, pick: cyc2Pick && cyc2Pick.chosen, hostStarted: !!cyc2Host, guest: cyc2Guest });
  } else cycleResults.push({ cycle: 'switch egypt1 chooser', chooser: !!cyc2Chooser, err: 'host not in egypt1 chooser', host: await hostStateText() });
  // cycle 3: switch back to lostcity5
  if (cyc2Guest) {
    const pre3 = await pages.host.evaluate(() => window.__coop.state().startTs);
    await pages.host.evaluate(() => { try { window.__coop.switchLevel('lostcity5'); } catch (e) { /* */ } });
    const cyc3Host = await waitHostCycleDone('host started cycle3', { lvl: 'lostcity5', startTs: pre3 });
    const cyc3Guest = cyc3Host && await waitEval(pages.guest, (o) => { const s = window.__coop.state(); return (s.scene === 'inGameScene' && s.currentLevelId === 'lostcity5' && s.gameStarted === true && s.frozen === true && s.startTs === o.startTs) ? { lvl: s.currentLevelId, frozen: s.frozen, ts: s.startTs } : null; }, 35000, 'guest started cycle3', 250, { startTs: cyc3Host.startTs }).catch(() => null);
    const cyc3Conv = cyc3Guest ? await waitConveyorReady(15000).catch((e) => ({ err: String(e) })) : null;
    cycleResults.push({ cycle: 'switch back lostcity5', host: cyc3Host, guest: cyc3Guest, convOk: !!(cyc3Conv && !cyc3Conv.err), convMatch: !!(cyc3Conv && !cyc3Conv.err && convKey(cyc3Conv.h.host) === convKey(cyc3Conv.g.guest)) });
  } else cycleResults.push({ cycle: 'switch back lostcity5', skipped: true });
  const errAfterCycles = infoExtras.pageErrors.length + infoExtras.consoleErrors.length;
  info.robustness = { cycles: cycleResults, errBeforeCycles, errAfterCycles };
  const cyclesOk = cycleResults.length === 3 && cycleResults.every(c => !c.err && !c.skipped && ((c.cycle === 'restart lostcity5' && c.host && c.guest && c.convOk) || (c.cycle === 'switch egypt1 chooser' && c.hostStarted && c.guest) || (c.cycle === 'switch back lostcity5' && c.host && c.guest && c.convOk)));
  check('robustness: host restart + 2 level switches (lostcity5 -> egypt1 chooser -> lostcity5) all settle on both sides with guest frozen & conveyor mirrored',
    cyclesOk, cycleResults);
  // warnings whitelist: gather from both sides' state at end of cycles
  const warns = { host: [], guest: [] };
  for (let i = 0; i < 12; i++) {
    const hw = (await dump(pages.host)).warnings || []; const gw = (await dump(pages.guest)).warnings || [];
    for (const w of hw) if (!warns.host.includes(w)) warns.host.push(w);
    for (const w of gw) if (!warns.guest.includes(w)) warns.guest.push(w);
    // also pull full logs from page console to catch warnings rotated out of state.warnings
    await sleep(120);
  }
  const allWarnLines = [...logs.host, ...logs.guest].filter(l => /WARN/.test(l));
  const nonWhitelisted = [];
  for (const w of warns.host) if (!isWhitelistedWarning(w)) nonWhitelisted.push({ side: 'host', w });
  for (const w of warns.guest) if (!isWhitelistedWarning(w)) nonWhitelisted.push({ side: 'guest', w });
  info.warnings = { state: warns, nonWhitelisted, whitelist: WHITELIST.map(r => String(r)), warnLogCount: allWarnLines.length };
  check('robustness: state().warnings only contains documented whitelist entries (teardown guards worldmap/worldMapScene./levelController. + boot save-race notice)',
    nonWhitelisted.length === 0, info.warnings);

  // ---------- fresh room B: default Chinese again + fresh pages boot ----------
  const tRoomB = Date.now();
  pages.host2 = await mkPage(0, 'r5b', 'host2', 'host2'); pages.guest2 = await mkPage(1, 'r5b', 'guest2', 'guest2');
  await Promise.all([
    waitEval(pages.host2, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 120000, 'room B host menu', 300),
    waitEval(pages.guest2, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 120000, 'room B guest menu', 300),
  ]);
  await sleep(1000);
  info.timings.roomBMs = Date.now() - tRoomB;
  const langB = { host: await pages.host2.evaluate(() => ({ st: window.__coop.state().lang, ml: window.__coop.modules.MultiLanguage.currentLanguage, manual: !!window.__coop.state().manualLang, forced: window.__coop.state().langForced, ls: localStorage.getItem('PvZ2_Coop_LangManual') })), guest: await pages.guest2.evaluate(() => ({ st: window.__coop.state().lang, ml: window.__coop.modules.MultiLanguage.currentLanguage, manual: !!window.__coop.state().manualLang, forced: window.__coop.state().langForced, ls: localStorage.getItem('PvZ2_Coop_LangManual') })) };
  info.roomB = { langB, room: await pages.host2.evaluate(() => window.__coop.state().room) };
  check('language: new fresh room r5b (fresh browser contexts) defaults Chinese on both (state.lang=1, MultiLanguage=1, manualLang=false)',
    info.roomB.room === 'r5b' && langB.host.st === 1 && langB.host.ml === 1 && !langB.host.manual && langB.guest.st === 1 && langB.guest.ml === 1 && !langB.guest.manual,
    info.roomB);

  // ---------- final error audit ----------
  const pageErrs = infoExtras.pageErrors.slice();
  const consoleErrs = infoExtras.consoleErrors.slice();
  const badResp = infoExtras.badResponses.slice();
  info.errors = { pageErrors: pageErrs, consoleErrors: consoleErrs, badResponses: badResp, noiseConsoleCount: infoExtras.noiseConsole.length, noiseConsole: infoExtras.noiseConsole.slice(-10) };
  const errsOk = pageErrs.length === 0 && consoleErrs.length === 0 && badResp.length === 0;
  info.finalStates = { host: pick(await dump(pages.host)), guest: pick(await dump(pages.guest)), hostErr: (await dump(pages.host)).error, guestErr: (await dump(pages.guest)).error };
  check('robustness: no uncaught page errors / real console errors / bad HTTP responses during the whole round-5 flow',
    errsOk && info.finalStates.hostErr == null && info.finalStates.guestErr == null, info.errors);
}

const watchdog = setTimeout(async () => { fatal = 'watchdog timeout (600s)'; log('WATCHDOG'); try { await finish(); } catch { process.exit(2); } }, 600000); watchdog.unref?.();
async function finish() {
  info.completedAt = new Date().toISOString(); info.durationMs = Date.now() - T0; info.fatal = fatal;
  info.passed = checks.filter(c => c.pass).length; info.failed = checks.filter(c => !c.pass).length; info.ok = !fatal && info.failed === 0 && checks.length > 0;
  info.checks = checks;
  info.logs = { host: logs.host.slice(-120), guest: logs.guest.slice(-120), host2: logs.host2.slice(-40), guest2: logs.guest2.slice(-40), relay: logs.relay.slice(-30) };
  try { const buf = fs.readFileSync(COOP_JS); info.coopJsFinal = { bytes: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex'), mtime: fs.statSync(COOP_JS).mtime.toISOString() }; } catch { /* */ }
  try { info.hostStateDump = pages.host ? await dump(pages.host) : null; info.guestStateDump = pages.guest ? await dump(pages.guest) : null; } catch { /* ignore */ }
  try { fs.writeFileSync(RESULT_FILE, JSON.stringify(info, null, 2)); } catch (e) { console.error(e); }
  if (!info.ok) {
    try { if (pages.host) await pages.host.screenshot({ path: path.join(OUT_DIR, 'r5-fail-host.png') }); if (pages.guest) await pages.guest.screenshot({ path: path.join(OUT_DIR, 'r5-fail-guest.png') }); } catch { /* */ }
    console.log('\n=== host state ===\n' + JSON.stringify(info.hostStateDump, null, 1).slice(0, 4000));
    console.log('\n=== guest state ===\n' + JSON.stringify(info.guestStateDump, null, 1).slice(0, 4000));
    console.log('\n=== host console (tail) ===\n' + logs.host.slice(-30).join('\n'));
    console.log('\n=== guest console (tail) ===\n' + logs.guest.slice(-30).join('\n'));
    console.log('\n=== relay (tail) ===\n' + logs.relay.slice(-10).join('\n'));
  }
  console.log(`\nRESULT ${info.ok ? 'PASS' : 'FAIL'} · checks ${info.passed}/${checks.length} · ${(info.durationMs / 1000).toFixed(1)}s · ${RESULT_FILE}`);
  try { await Promise.race([browser && browser.close(), sleep(2500)]); } catch { /* ignore */ }
  for (const c of [relay, serve]) if (c) { try { c.kill(); } catch { /* ignore */ } }
  setTimeout(() => process.exit(info.ok ? 0 : 1), 300);
}
try { await main(); fatal = null; } catch (e) { fatal = String(e && e.stack || e); log('FATAL', fatal.split('\n').slice(0, 5).join(' | ')); }
clearTimeout(watchdog);
await finish();
