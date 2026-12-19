// Round-5 probe: enter lostcity5 (conveyor, chooseCardMode=false) via switchLevel from main menu,
// inspect Conveyor/slots/cards on host & guest, try selecting + planting a conveyor card.
// Usage: node local/pvz2-gardendless/dev/probe-r5-conveyor.mjs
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
const logs = { host: [], guest: [], relay: [] };
const mark = (k, d) => { logs[k].push(d.toString()); if (logs[k].length > 120) logs[k].shift(); if (process.env.PROBE_VERBOSE) process.stdout.write(`[${k}] ${d}`); };
const relay = spawn(process.execPath, [path.join(HERE, 'relay.mjs'), String(relayPort), '--host', '127.0.0.1', '--verbose'], { cwd: HERE });
relay.stdout.on('data', d => mark('relay', d)); relay.stderr.on('data', d => mark('relay', 'ERR ' + d));
await waitLine(relay, /coop relay listening/, 8000, 'relay');
const serve = spawn(process.execPath, [path.join(HERE, 'serve-dev.mjs'), String(servePort), '--host', '127.0.0.1'], { cwd: HERE });
await waitLine(serve, /PvZ2 dev server/, 8000, 'serve');
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server', '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
const mk = async (seat) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const p = await ctx.newPage(); const key = seat === 0 ? 'host' : 'guest';
  p.on('console', m => { const t = m.text(); if (/^\[coop\]/.test(t) || m.type() === 'error') mark(key, `${m.type()}: ${t.slice(0, 240)}\n`); });
  p.on('pageerror', e => mark(key, 'PAGEERROR: ' + String(e && e.stack || e).slice(0, 500) + '\n'));
  const q = new URLSearchParams({ seat: String(seat), room: 'probe-r5c', names: 'Host|Guest', coopws: `ws://127.0.0.1:${relayPort}/` });
  await p.goto(`http://127.0.0.1:${servePort}/?${q}`, { waitUntil: 'domcontentloaded' });
  return p;
};
const host = await mk(0), guest = await mk(1);
const st = async (p) => { try { return await p.evaluate(() => { const s = window.__coop.state(); return { phase: s.phase, scene: s.scene, ready: s.ready, paired: s.paired, lvl: s.currentLevelId, gameStarted: s.gameStarted, choosing: s.choosing, frozen: s.frozen, guestHoldSim: s.guestHoldSim, lang: s.lang, err: s.error, warnings: s.warnings.slice(-4), conv: s.conveyor || null, gamedTime: s.gamedTime }; }); } catch (e) { return { evalErr: String(e) }; } };
const waitEval = async (p, fn, ms, label, step = 250, arg) => { const t0 = Date.now(); let last = null; while (Date.now() - t0 < ms) { try { const v = arg === undefined ? await p.evaluate(fn) : await p.evaluate(fn, arg); last = v; if (v) return v; } catch (e) { last = String(e); } await sleep(step); } throw new Error('timeout ' + label + ' last=' + JSON.stringify(last)); };
const convInfo = (p) => p.evaluate(async () => {
  try {
    const m = window.__coop.modules;
    const CV = m.Conveyor; const comp = CV && CV.component;
    if (!comp) return { noComp: true, hasModule: !!CV };
    const slotInfo = (arr) => (arr || []).map((s, i) => ({ i, card: s && s.card ? { type: s.card.Type, chosen: s.card.ca && s.card.ca.Chosen, sel: !!(s.card.ca && s.card.ca.getSelectable && s.card.ca.getSelectable()), free: !!(s.card.ca && s.card.ca.free) } : null }));
    let cards = [];
    try { cards = (comp.getCards ? comp.getCards() : []).map(c => ({ type: c && c.Type, chosen: c && c.ca && c.ca.Chosen, sel: !!(c && c.ca && c.ca.getSelectable && c.ca.getSelectable()) })); } catch (e) { cards = ['err:' + e.message]; }
    return {
      isVertical: comp.isVertical, shown: comp.shown, ManualPacketSpawning: comp.ManualPacketSpawning,
      dropCountdown: comp.dropCountdown, dropDelay: comp.dropDelayConditions && comp.dropDelayConditions.length,
      plantList: (comp.plantList || []).map(p => p && (p.PlantType || p.Type || p.CODENAME || JSON.stringify(p).slice(0, 60))).slice(0, 20),
      lane1: slotInfo(comp.lane1slots), lane2: slotInfo(comp.lane2slots), laneVert: slotInfo(comp.laneVertslots),
      cards, lane1len: (comp.lane1slots || []).length, lane2len: (comp.lane2slots || []).length,
      uiIndex: window.__coop.modules.UI ? (window.__coop.modules.UI.component && (window.__coop.modules.UI.component.index ?? window.__coop.modules.UIInGame?.component?.index)) : null,
      cardsComp: (() => { try { const c = window.__coop.modules.Cards?.component; return c ? { max: c.maxSlotCount, cfs: (c.CFs || []).length, laid: c.laid } : null; } catch { return null; } })(),
    };
  } catch (e) { return { err: String(e) }; }
});
try {
  const t0 = Date.now();
  await Promise.all([
    waitEval(host, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 120000, 'host menu', 300),
    waitEval(guest, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 120000, 'guest menu', 300),
  ]);
  console.log('BOOT ms', Date.now() - t0, 'host:', JSON.stringify(await st(host), null, 0).slice(0, 500));
  console.log('BOOT guest:', JSON.stringify(await st(guest)).slice(0, 500));
  await sleep(1200);
  const sw = await host.evaluate(() => { try { window.__coop.switchLevel('lostcity5'); return { ok: true }; } catch (e) { return { err: String(e) }; } });
  console.log('switchLevel:', JSON.stringify(sw));
  let h, g;
  for (let i = 0; i < 80; i++) {
    h = await st(host); g = await st(guest);
    if (i % 2 === 0) console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] host`, JSON.stringify(h).slice(0, 420), '\n              guest', JSON.stringify(g).slice(0, 420));
    if (h.scene === 'inGameScene' && g.scene === 'inGameScene' && h.gameStarted && g.gameStarted) break;
    await sleep(1000);
  }
  console.log('--- after enter wait ---');
  console.log('host state:', JSON.stringify(await st(host)).slice(0, 700));
  console.log('guest state:', JSON.stringify(await st(guest)).slice(0, 700));
  console.log('host conv:', JSON.stringify(await convInfo(host), null, 1).slice(0, 2600));
  console.log('guest conv:', JSON.stringify(await convInfo(guest), null, 1).slice(0, 2600));
  await host.screenshot({ path: path.join(HERE, 'shots', 'probe-r5-lostcity5-host.png') });
  await guest.screenshot({ path: path.join(HERE, 'shots', 'probe-r5-lostcity5-guest.png') });
  // host selects first conveyor card and plants at (2,3)
  const pick = await host.evaluate(async () => {
    const m = window.__coop.modules; const CV = m.Conveyor; const comp = CV && CV.component; const UI = m.UI;
    try {
      const cards = comp.getCards();
      const card = cards[0];
      if (!card) return { err: 'no card' };
      comp.chooseCard(card, card.ca);
      await new Promise(r => setTimeout(r, 250));
      const ui = UI.component;
      const idxBefore = ui.index;
      const hadCF = !!ui.currentCF;
      const lnc = m.Square.getLnC(2, 3);
      lnc.PlaceUIPlant();
      await new Promise(r => setTimeout(r, 1200));
      const plants = lnc.getAllPlants().map(p => ({ t: p.Plant_Type, id: p.__netId }));
      return { picked: card.Type, idxBefore, hadCF, plants };
    } catch (e) { return { err: String(e && e.stack || e) }; }
  });
  console.log('HOST PICK:', JSON.stringify(pick).slice(0, 1200));
  await sleep(1200);
  console.log('host conv after:', JSON.stringify(await convInfo(host)).slice(0, 1200));
  console.log('guest conv after:', JSON.stringify(await convInfo(guest)).slice(0, 1200));
  console.log('host state after:', JSON.stringify(await st(host)).slice(0, 700));
  console.log('guest state after:', JSON.stringify(await st(guest)).slice(0, 700));
  // sample conveyor for 6s to see queue progression & guest behavior
  for (let i = 0; i < 6; i++) {
    await sleep(1000);
    const hc = await convInfo(host), gc = await convInfo(guest);
    console.log(`sample+${i + 1}s host cards=`, JSON.stringify(hc.cards || hc.err || hc.noComp), 'drop=', hc.dropCountdown, 'guest cards=', JSON.stringify(gc.cards || gc.err || gc.noComp), 'drop=', gc.dropCountdown);
  }
  await host.screenshot({ path: path.join(HERE, 'shots', 'probe-r5-lostcity5-host2.png') });
  await guest.screenshot({ path: path.join(HERE, 'shots', 'probe-r5-lostcity5-guest2.png') });
  console.log('--- host logs ---\n' + logs.host.slice(-30).join(''));
  console.log('--- guest logs ---\n' + logs.guest.slice(-30).join(''));
} catch (e) { console.log('PROBE ERROR:', e.stack || e); console.log('--- host logs ---\n' + logs.host.slice(-25).join('')); console.log('--- guest logs ---\n' + logs.guest.slice(-25).join('')); }
finally { try { await browser.close(); } catch { /* */ } relay.kill(); serve.kill(); }
