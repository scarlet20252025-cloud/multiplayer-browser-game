// Focus probe: guest tombstone SpawnTomb failure + guest plantfood drop mirror on lostcity5.
import { spawn } from 'child_process'; import net from 'net'; import path from 'path'; import { fileURLToPath } from 'url'; import { chromium } from 'playwright';
const HERE = path.dirname(fileURLToPath(import.meta.url)); const sleep = ms => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const waitLine = (child, re, ms) => new Promise((res, rej) => { let b = ''; const t = setTimeout(() => rej(new Error('timeout ' + b.slice(-200))), ms); const on = d => { b += d; if (re.test(b)) { clearTimeout(t); res(); } }; child.stdout.on('data', on); child.stderr.on('data', on); });
const relayPort = await freePort(), servePort = await freePort();
const relay = spawn(process.execPath, [path.join(HERE, 'relay.mjs'), String(relayPort), '--host', '127.0.0.1'], { cwd: HERE }); await waitLine(relay, /coop relay listening/, 8000);
const serve = spawn(process.execPath, [path.join(HERE, 'serve-dev.mjs'), String(servePort), '--host', '127.0.0.1'], { cwd: HERE }); await waitLine(serve, /PvZ2 dev server/, 8000);
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server', '--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
const logs = { host: [], guest: [] };
async function mk(seat) { const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } }); const p = await ctx.newPage(); const k = seat === 0 ? 'host' : 'guest'; p.on('console', m => { const t = m.text(); if (/^\[coop\]/.test(t) || m.type() === 'error') { logs[k].push(`${m.type()}: ${t.slice(0, 220)}`); if (logs[k].length > 120) logs[k].shift(); } }); p.on('pageerror', e => logs[k].push('PAGEERROR: ' + String(e && e.message || e))); const q = new URLSearchParams({ seat: String(seat), room: 'r5t', names: 'Host|Guest', coopws: `ws://127.0.0.1:${relayPort}/` }); await p.goto(`http://127.0.0.1:${servePort}/?${q}`, { waitUntil: 'domcontentloaded' }); return p; }
const host = await mk(0), guest = await mk(1);
const waitEval = async (p, fn, ms, label, step = 300, arg) => { const t0 = Date.now(); let last = null; while (Date.now() - t0 < ms) { try { const v = arg === undefined ? await p.evaluate(fn) : await p.evaluate(fn, arg); last = v; if (v) return v; } catch (e) { last = String(e); } await sleep(step); } throw new Error('timeout ' + label + ' last=' + JSON.stringify(last)); };
try {
  await Promise.all([waitEval(host, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 90000, 'host menu'), waitEval(guest, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 90000, 'guest menu')]);
  await host.evaluate(() => window.__coop.switchLevel('lostcity5'));
  await waitEval(host, () => { const s = window.__coop.state(); return s.scene === 'inGameScene' && s.gameStarted === true && s.currentLevelId === 'lostcity5'; }, 40000, 'host lostcity5', 400);
  await waitEval(guest, () => { const s = window.__coop.state(); return s.scene === 'inGameScene' && s.gameStarted === true && s.frozen === true && s.currentLevelId === 'lostcity5'; }, 40000, 'guest lostcity5', 400);
  await sleep(1200);
  const gdiag = await guest.evaluate(async () => {
    const SQ = await System.import('chunks:///_virtual/Square.ts'); const CM = await System.import('chunks:///_virtual/CharacterManager.ts'); const TB = await System.import('chunks:///_virtual/Tombs.ts');
    const cm = cc.find('CharacterManager').getComponent(CM.CharacterManager); const out = { poolBefore: (cm.tombPool || []).map(t => ({ l: t.lIndex, c: t.cIndex, type: t.Tombstone_Type })) };
    const lnc = SQ.Square.getLnC(2, 4);
    out.cell = { l: lnc.lIndex, c: lnc.cIndex, inLawn: lnc.isInLawn && lnc.isInLawn(), squareType: lnc.squareType, haveTomb: lnc.haveTomb, tombstone: lnc.tombstone && lnc.tombstone.Tombstone_Type, plants: (lnc.getAllPlants() || []).map(p => p.Plant_Type), gridZ: lnc.GridZombiesInSquare && lnc.GridZombiesInSquare.length, slider: !!lnc.slider, plantSpawning: !!lnc.plantSpawning };
    try { out.types = TB.tombs.getTombTypesByLawn ? TB.tombs.getTombTypesByLawn() : null; } catch (e) { out.types = 'ERR ' + e.message; }
    try { const u = TB.tombs.getTombEnumWithPropByTombstoneTypes('gravestone_lostcity'); out.prop = u && u.prop; out.tbProp = (() => { try { return lnc.tombable(true, true, u && u.prop); } catch (e) { return 'ERR ' + e.message; } })(); } catch (e) { out.propErr = String(e && e.message || e); }
    try {
      const r = await lnc.SpawnTomb('gravestone_lostcity', false, false, false);
      out.retNow = r ? { l: r.lIndex, c: r.cIndex, dead: r.dead, health: r.health, inLnC: r.tombInLnC && { l: r.tombInLnC.lIndex, c: r.tombInLnC.cIndex, same: r.tombInLnC === lnc }, parent: r.node && r.node.parent && r.node.parent.name, active: r.node && r.node.activeInHierarchy, valid: !!(r.node && r.node.isValid), poolAfterCall: (cm.tombPool || []).length, lncTomb: lnc.tombstone === r } : null;
      out.inLane = { hasInLane: !!lnc.inLane, tombLayer: !!(lnc.inLane && lnc.inLane.tombLayer && lnc.inLane.tombLayer.isValid), tombLayerActive: !!(lnc.inLane && lnc.inLane.tombLayer && lnc.inLane.tombLayer.activeInHierarchy) };
      await new Promise(r2 => setTimeout(r2, 400));
      out.retLater = r ? { dead: r.dead, valid: !!(r.node && r.node.isValid), active: r.node && r.node.activeInHierarchy, inPool: (cm.tombPool || []).includes(r), parent: r.node && r.node.parent && r.node.parent.name } : null;
      out.spawnRet = { isPromise: !!(r && r.then), value: r && r.constructor && r.constructor.name, ok: !!r };
      out.after = { tombstone: lnc.tombstone && lnc.tombstone.Tombstone_Type, l: lnc.tombstone && lnc.tombstone.lIndex, c: lnc.tombstone && lnc.tombstone.cIndex, pool: (cm.tombPool || []).map(t => ({ l: t.lIndex, c: t.cIndex, type: t.Tombstone_Type })) };
      out.tombable = (() => { try { return lnc.tombable(true, true, { AllowPlantsInSquare: false }); } catch (e) { return 'ERR ' + e.message; } })();
    } catch (e) { out.spawnErr = String(e && e.stack || e).slice(0, 400); }
    // direct tomb component creation diagnostic
    try { const c = await TB.tombs.getTombCompByType('gravestone_lostcity'); out.comp = c ? { l: c.lIndex, c: c.cIndex, type: c.Tombstone_Type, keys: Object.keys(c).filter(k => /Index|GridItem|Type/.test(k)).slice(0, 12) } : null; } catch (e) { out.compErr = String(e && e.message || e); }
    return out;
  });
  console.log('GUEST TOMB DIAG:', JSON.stringify(gdiag).slice(0, 2200));
  // host spawns tomb at (2,4) and we watch guest mirror state
  await host.evaluate(async () => { const SQ = await System.import('chunks:///_virtual/Square.ts'); try { await SQ.Square.getLnC(2, 4).SpawnTomb('gravestone_lostcity', false, false, false); } catch (e) { return; } });
  await sleep(2500);
  console.log('HOST TOMBS:', JSON.stringify(await host.evaluate(() => window.__coop.state().gravestones)).slice(0, 600));
  console.log('GUEST TOMBS:', JSON.stringify(await guest.evaluate(() => window.__coop.state().gravestones)).slice(0, 800));
  // plantfood drop alone
  await host.evaluate(async () => { const SF = await System.import('chunks:///_virtual/Sunflower.ts'); SF.sunflower.producePlantFood(new cc.Vec2(560, 300)); });
  await sleep(2000);
  console.log('HOST DROPS:', JSON.stringify(await host.evaluate(() => window.__coop.state().drops.host)).slice(0, 600));
  console.log('GUEST DROPS:', JSON.stringify(await guest.evaluate(() => ({ g: window.__coop.state().drops.guest, ents: window.__coop.mirrorEntities('drops').map(e => ({ id: e.__netId, dt: e.DroppingType, x: Math.round(e.worldPositionX || 0), y: Math.round(e.worldPositionY || 0) })), me: window.__coop.state().mirrorErrors }))).slice(0, 1200));
  console.log('guest logs:', logs.guest.slice(-12).join('\n').slice(0, 1600));
} catch (e) { console.log('PROBE ERROR:', String(e && e.stack || e).slice(0, 800)); }
try { await browser.close(); } catch { /* */ } relay.kill(); serve.kill();
