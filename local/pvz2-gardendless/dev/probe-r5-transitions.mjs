// Round-5 probe: host transition paths (menu -> lostcity5; restartLevel; switchLevel egypt1; switchLevel lostcity5)
// with timings + [coop] logs. Usage: node local/pvz2-gardendless/dev/probe-r5-transitions.mjs
import { spawn } from 'child_process';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const waitLine = (child, re, ms, label) => new Promise((res, rej) => { let b = ''; const t = setTimeout(() => { cleanup(); rej(new Error('timeout ' + label + ' ' + b.slice(-300))); }, ms); const on = d => { b += d; if (re.test(b)) { cleanup(); res(); } }; const onExit = c => { cleanup(); rej(new Error(label + ' exited ' + c)); }; function cleanup() { clearTimeout(t); child.stdout.off('data', on); child.stderr.off('data', on); child.off('exit', onExit); } child.stdout.on('data', on); child.stderr.on('data', on); child.on('exit', onExit); });
const relayPort = await freePort(), servePort = await freePort();
const T0 = Date.now(); const log = (...a) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s]`, ...a);
const logs = { host: [], guest: [] };
const relay = spawn(process.execPath, [path.join(HERE, 'relay.mjs'), String(relayPort), '--host', '127.0.0.1'], { cwd: HERE });
await waitLine(relay, /coop relay listening/, 8000, 'relay');
const serve = spawn(process.execPath, [path.join(HERE, 'serve-dev.mjs'), String(servePort), '--host', '127.0.0.1'], { cwd: HERE });
await waitLine(serve, /PvZ2 dev server/, 8000, 'serve');
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server', '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
const mk = async (seat) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const p = await ctx.newPage(); const key = seat === 0 ? 'host' : 'guest';
  p.on('console', m => { const t = m.text(); if (/^\[coop\]/.test(t)) { logs[key].push(`${((Date.now() - T0) / 1000).toFixed(1)} ${t}`); if (logs[key].length > 250) logs[key].shift(); } else if (m.type() === 'error') { logs[key].push(`${((Date.now() - T0) / 1000).toFixed(1)} ERR: ${t.slice(0, 220)}`); } });
  p.on('pageerror', e => logs[key].push(`${((Date.now() - T0) / 1000).toFixed(1)} PAGEERROR: ${String(e && e.stack || e).slice(0, 400)}`));
  const q = new URLSearchParams({ seat: String(seat), room: 'r5trans', names: 'Host|Guest', coopws: `ws://127.0.0.1:${relayPort}/` });
  await p.goto(`http://127.0.0.1:${servePort}/?${q}`, { waitUntil: 'domcontentloaded' });
  return p;
};
const host = await mk(0), guest = await mk(1);
const waitEval = async (p, fn, ms, label, step = 250, arg) => { const t0 = Date.now(); let last = null; while (Date.now() - t0 < ms) { try { const v = arg === undefined ? await p.evaluate(fn) : await p.evaluate(fn, arg); last = v; if (v) return v; } catch (e) { last = String(e); } await sleep(step); } throw new Error('timeout ' + label + ' last=' + JSON.stringify(last).slice(0, 300)); };
const hs = (p) => p.evaluate(() => { const s = window.__coop.state(); const M = window.__coop.modules; let tw = null, cp = null; try { tw = !!M.KeyListener.screenColorTweening; cp = !!(M.LevelJsonAssets && M.LevelJsonAssets.cp); } catch (e) { /* */ } return { phase: s.phase, scene: s.scene, lvl: s.currentLevelId, started: s.gameStarted, frozen: s.frozen, hold: s.guestHoldSim, choosing: s.choosing, awaiting: s.awaitingNewLc, rc: s.restartCount, sc: s.switchCount, ts: s.startTs, snaps: s.snapshots, convCards: (s.conveyor && (s.conveyor.host || s.conveyor.guest) || {}).cards ? ((s.conveyor.host || s.conveyor.guest).cards || []).map(c => c.lane + ':' + c.type).join('|') : null, tween: tw, cp, err: s.error, warnings: s.warnings.slice(-4) }; });
const fmt = (o) => JSON.stringify(o).slice(0, 380);
try {
  await Promise.all([
    waitEval(host, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 120000, 'host menu', 300),
    waitEval(guest, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 120000, 'guest menu', 300),
  ]);
  log('booted');
  async function runStep(name, trigger, predHost, predGuest, maxMs) {
    log('=== STEP', name, '===');
    const before = { h: await hs(host), g: await hs(guest) };
    log('before h', fmt(before.h)); log('before g', fmt(before.g));
    const t0 = Date.now();
    await trigger();
    let okH = null, okG = null;
    try { okH = await waitEval(host, predHost, maxMs, name + ' host', 300); } catch (e) { log('HOST TIMEOUT', e.message.slice(0, 300)); }
    try { okG = await waitEval(guest, predGuest, okH ? maxMs : 12000, name + ' guest', 300); } catch (e) { log('GUEST TIMEOUT', e.message.slice(0, 300)); }
    log(name, 'done in', Date.now() - t0, 'ms hostOk=', !!okH, 'guestOk=', !!okG);
    log('after h', fmt(await hs(host))); log('after g', fmt(await hs(guest)));
    await sleep(1200);
    log('after+1.2s h', fmt(await hs(host))); log('after+1.2s g', fmt(await hs(guest)));
    return { okH: !!okH, okG: !!okG, ms: Date.now() - t0 };
  }
  const r1 = await runStep('A menu -> lostcity5',
    async () => { await host.evaluate(() => window.__coop.switchLevel('lostcity5')); },
    () => { const s = window.__coop.state(); return s.scene === 'inGameScene' && s.currentLevelId === 'lostcity5' && s.gameStarted === true && s.phase === 'started' ? { lvl: s.currentLevelId, ts: s.startTs } : null; },
    () => { const s = window.__coop.state(); return s.scene === 'inGameScene' && s.currentLevelId === 'lostcity5' && s.gameStarted === true && s.frozen === true && s.snapshots > 0 ? { lvl: s.currentLevelId, frozen: s.frozen, ts: s.startTs } : null; }, 30000).catch(e => ({ err: String(e) }));
  const r2 = await runStep('B restartLevel lostcity5',
    async () => { await host.evaluate(() => window.__coop.restartLevel()); },
    () => { const s = window.__coop.state(); return s.scene === 'inGameScene' && s.currentLevelId === 'lostcity5' && s.gameStarted === true && s.phase === 'started' && s.awaitingNewLc === false && s.restartCount > 0 ? { lvl: s.currentLevelId, rc: s.restartCount, ts: s.startTs } : null; },
    () => { const s = window.__coop.state(); return s.scene === 'inGameScene' && s.currentLevelId === 'lostcity5' && s.gameStarted === true && s.frozen === true && s.restartCount > 0 ? { lvl: s.currentLevelId, frozen: s.frozen, ts: s.startTs } : null; }, 30000).catch(e => ({ err: String(e) }));
  const r3 = await runStep('C switchLevel egypt1 chooser',
    async () => { await host.evaluate(() => window.__coop.switchLevel('egypt1')); },
    async () => { const s = window.__coop.state(); if (!(s.scene === 'inGameScene' && s.currentLevelId === 'egypt1' && s.phase === 'choosing' && s.choosing === true)) return null; const C = await System.import('chunks:///_virtual/Cards.ts'); const cd = C.Cards.component; return cd && cd.maxSlotCount > 0 && cd.laid ? { lvl: s.currentLevelId, phase: s.phase } : null; },
    async () => { const s = window.__coop.state(); if (!(s.scene === 'inGameScene' && s.currentLevelId === 'egypt1' && s.phase === 'choosing' && s.guestHoldSim === true)) return null; const C = await System.import('chunks:///_virtual/Cards.ts'); const cd = C.Cards.component; return cd && cd.maxSlotCount > 0 && cd.laid ? { lvl: s.currentLevelId, phase: s.phase } : null; }, 40000).catch(e => ({ err: String(e) }));
  // pick cards on host + Let's Rock if chooser ready
  if (r3.okH && r3.okG) {
    log('picking 4 cards on host');
    await host.evaluate(async () => { const C = await System.import('chunks:///_virtual/Cards.ts'); const cd = C.Cards.component; const list = (cd.seedChooser && cd.seedChooser.CFs || []).map(x => x.Type); for (const tp of list) { if (cd.CFs.length >= cd.maxSlotCount) break; try { cd.addCardByPlantTypeFromSeedbank(tp); } catch (e) { /* */ } await new Promise(r => setTimeout(r, 320)); } });
    await sleep(800);
    log('pressing letsRock (native)');
    await host.evaluate(async () => { const LC = await System.import('chunks:///_virtual/levelController.ts'); if (!LC.LevelPlay.component.gameStarted) LC.LevelPlay.component.letsRock(); });
    try { await waitEval(host, async () => { const LC = await System.import('chunks:///_virtual/levelController.ts'); return LC.LevelPlay.component.gameStarted === true; }, 15000, 'host started egypt1', 150); } catch (e) { log('host started timeout'); }
    try { await waitEval(guest, () => { const s = window.__coop.state(); return s.gameStarted === true && s.frozen === true ? { f: s.frozen } : null; }, 25000, 'guest started egypt1', 200); } catch (e) { log('guest started timeout'); }
    log('after C started h', fmt(await hs(host))); log('after C started g', fmt(await hs(guest)));
  }
  const r4 = await runStep('D switchLevel lostcity5 (from egypt1 started)',
    async () => { await host.evaluate(() => window.__coop.switchLevel('lostcity5')); },
    () => { const s = window.__coop.state(); return s.scene === 'inGameScene' && s.currentLevelId === 'lostcity5' && s.gameStarted === true && s.phase === 'started' && s.awaitingNewLc === false ? { lvl: s.currentLevelId, ts: s.startTs } : null; },
    () => { const s = window.__coop.state(); return s.scene === 'inGameScene' && s.currentLevelId === 'lostcity5' && s.gameStarted === true && s.frozen === true ? { lvl: s.currentLevelId, frozen: s.frozen, ts: s.startTs } : null; }, 40000).catch(e => ({ err: String(e) }));
  log('SUMMARY', JSON.stringify({ r1, r2, r3, r4 }));
  log('--- host logs (tail) ---\n' + logs.host.slice(-45).join('\n'));
  log('--- guest logs (tail) ---\n' + logs.guest.slice(-35).join('\n'));
} catch (e) { log('PROBE ERROR', e.stack || e); log('--- host logs ---\n' + logs.host.slice(-30).join('\n')); log('--- guest logs ---\n' + logs.guest.slice(-30).join('\n')); }
finally { try { await browser.close(); } catch { /* */ } relay.kill(); serve.kill(); }
