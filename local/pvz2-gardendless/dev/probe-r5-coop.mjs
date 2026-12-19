// Round-5 co-op probe (2 pages): conveyor mirror/select, drops collect, tombstones, dying zombies
// + hurt flash, lob/boomerang projectiles, guest chooser hold-freeze, language manual preference.
import { spawn } from 'child_process';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const waitLine = (child, re, ms) => new Promise((res, rej) => { let b = ''; const t = setTimeout(() => rej(new Error('timeout ' + b.slice(-300))), ms); const on = d => { b += d; if (re.test(b)) { clearTimeout(t); res(); } }; child.stdout.on('data', on); child.stderr.on('data', on); });
const relayPort = await freePort(), servePort = await freePort();
const relay = spawn(process.execPath, [path.join(HERE, 'relay.mjs'), String(relayPort), '--host', '127.0.0.1', '--verbose'], { cwd: HERE });
await waitLine(relay, /coop relay listening/, 8000);
const serve = spawn(process.execPath, [path.join(HERE, 'serve-dev.mjs'), String(servePort), '--host', '127.0.0.1'], { cwd: HERE });
await waitLine(serve, /PvZ2 dev server/, 8000);
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server', '--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
const logs = { host: [], guest: [] };
async function mk(seat) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } }); const p = await ctx.newPage(); const key = seat === 0 ? 'host' : 'guest';
  p.on('console', m => { const t = m.text(); if (/^\[coop\]/.test(t) || m.type() === 'error') { logs[key].push(`${m.type()}: ${t.slice(0, 240)}`); if (logs[key].length > 160) logs[key].shift(); } });
  p.on('pageerror', e => logs[key].push('PAGEERROR: ' + String(e && e.message || e) + ' | ' + String(e && e.stack || '').split('\n').slice(0, 2).join(' ')));
  const q = new URLSearchParams({ seat: String(seat), room: 'r5c', names: 'Host|Guest', coopws: `ws://127.0.0.1:${relayPort}/` });
  await p.goto(`http://127.0.0.1:${servePort}/?${q}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  return p;
}
const host = await mk(0), guest = await mk(1);
const waitEval = async (p, fn, ms, label, step = 250, arg) => { const t0 = Date.now(); let last = null; while (Date.now() - t0 < ms) { try { const v = arg === undefined ? await p.evaluate(fn) : await p.evaluate(fn, arg); last = v; if (v) return v; } catch (e) { last = String(e); } await sleep(step); } throw new Error('timeout ' + label + ' last=' + JSON.stringify(last)); };
const st = async (p) => p.evaluate(() => { const s = window.__coop.state(); return { phase: s.phase, scene: s.scene, lvl: s.currentLevelId, started: s.gameStarted, frozen: s.frozen, ready: s.ready, sun: s.sun, hold: s.guestHoldSim, manual: s.manualLang, lang: s.lang, err: s.error }; });
try {
  await Promise.all([
    waitEval(host, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 90000, 'host menu'),
    waitEval(guest, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 90000, 'guest menu'),
  ]);
  console.log('BOOT ok');
  // ---- lostcity5 (conveyor, no chooser) ----
  await host.evaluate(() => window.__coop.switchLevel('lostcity5'));
  await waitEval(host, () => { const s = window.__coop.state(); return s.scene === 'inGameScene' && s.gameStarted === true && s.currentLevelId === 'lostcity5'; }, 40000, 'host lostcity5 started', 400);
  await waitEval(guest, () => { const s = window.__coop.state(); return s.scene === 'inGameScene' && s.gameStarted === true && s.frozen === true && s.currentLevelId === 'lostcity5'; }, 40000, 'guest lostcity5 frozen', 400);
  await sleep(1500);
  const conv = await waitEval(guest, () => { const c = window.__coop.state().conveyor; if (!c || !c.guest || !c.host) return null; const k = (a) => (a || []).map(x => x.lane + ':' + x.type).join('|'); return k(c.host.cards) === k(c.guest.cards) && c.host.cards.length > 0 ? c : null; }, 20000, 'guest conveyor mirrored', 400).catch((e) => ({ err: String(e) }));
  console.log('CONVEYOR GUEST MIRROR:', JSON.stringify(conv).slice(0, 900));

  // guest selects conveyor card + plants at (1,1) via intents (host authoritative)
  const pickRes = await (async () => {
    try {
      const hc = await host.evaluate(() => { const c = window.__coop.state().conveyor.host; return c ? { type: c.cards[0].type, cards: c.cards.map(x => x.type) } : null; });
      if (!hc) return { err: 'no host conveyor' };
      const before = await guest.evaluate(async (t) => { const C = await System.import('chunks:///_virtual/Cards.ts'); window.__coop.sendIntent('selectConveyor', { type: t }); await new Promise(r => setTimeout(r, 700)); return { idx: (await System.import('chunks:///_virtual/UI.ts')).UIInGame.component.index }; }, hc.type);
      await sleep(500);
      const hostSel = await host.evaluate(async () => { const UI = await System.import('chunks:///_virtual/UI.ts'); const cv = window.__coop.state().conveyor.host; return { idx: UI.UIInGame.component.index, sel: cv && cv.sel }; });
      await guest.evaluate(() => window.__coop.sendIntent('cell', { l: 1, c: 1 }));
      await sleep(2500);
      const hostPlant = await host.evaluate(async () => { const SQ = await System.import('chunks:///_virtual/Square.ts'); return (SQ.Square.getLnC(1, 1).getAllPlants() || []).map(p => p.Plant_Type); });
      const guestMir = await guest.evaluate(() => window.__coop.mirrorInfo().plants.map(p => ({ id: p.id, type: p.type, l: p.l, c: p.c, has: p.has })));
      const after = await guest.evaluate(() => { const c = window.__coop.state().conveyor; const k = (a) => (a || []).map(x => x.lane + ':' + x.type).join('|'); return { host: k(c.host.cards), guest: k(c.guest.cards), matched: k(c.host.cards) === k(c.guest.cards) }; });
      return { hc, before, hostSel, hostPlant, guestMir, after };
    } catch (e) { return { err: String(e && e.stack || e).slice(0, 500) }; }
  })();
  console.log('CONVEYOR PICK:', JSON.stringify(pickRes).slice(0, 1400));

  // ---- drops ----
  const dropHost = await host.evaluate(async () => {
    const SF = await System.import('chunks:///_virtual/Sunflower.ts'); const h = SF.sunflower; const pos = new cc.Vec2(560, 300);
    try { h.dropOneCoin(pos.clone(), 0); h.dropOneCoin(pos.clone(), 1); h.dropOneGem(pos.clone()); h.producePlantFood(pos.clone()); h.dropOneSprout(pos.clone()); } catch (e) { return { err: String(e) }; }
    await new Promise(r => setTimeout(r, 1500));
    const s = window.__coop.state();
    return { host: s.drops.host, counts: s.drops.counts.host };
  });
  console.log('DROPS HOST:', JSON.stringify(dropHost).slice(0, 1600));
  const dropGuest = await waitEval(guest, () => { const d = window.__coop.state().drops; return d.guest.filter(x => x.has).length >= 5 ? { guest: d.guest.map(x => ({ id: x.id, kind: x.kind, has: x.has })), counts: d.counts.guest, mirrored: d.mirrored } : null; }, 15000, 'guest drops mirrored', 400).catch((e) => ({ err: String(e) }));
  console.log('DROPS GUEST:', JSON.stringify(dropGuest).slice(0, 1400));
  const collect = await (async () => {
    try {
      const before = await host.evaluate(async () => { const PP = await System.import('chunks:///_virtual/PlayerProperties.ts'); return { coin: PP.AllPlayerProperties.currentPlayer.coin, gem: PP.AllPlayerProperties.currentPlayer.gem, pf: (await System.import('chunks:///_virtual/PlantFoodCount.ts')).PlantFoodCount.component.plantFoodNum }; });
      await guest.evaluate(async () => {
        const es = window.__coop.mirrorEntities('drops');
        for (const e of es) { const dt = e.DroppingType; if (dt === 'coin' || dt === 'gem') { try { e.collect(); } catch { /* */ } await new Promise(r => setTimeout(r, 500)); } }
      });
      await sleep(1800);
      const after = await host.evaluate(async () => { const PP = await System.import('chunks:///_virtual/PlayerProperties.ts'); return { coin: PP.AllPlayerProperties.currentPlayer.coin, gem: PP.AllPlayerProperties.currentPlayer.gem, pf: (await System.import('chunks:///_virtual/PlantFoodCount.ts')).PlantFoodCount.component.plantFoodNum, drops: window.__coop.state().drops.host.map(d => d.kind) }; });
      const guestVals = await guest.evaluate(async () => { const PP = await System.import('chunks:///_virtual/PlayerProperties.ts'); return { coin: PP.AllPlayerProperties.currentPlayer.coin, gem: PP.AllPlayerProperties.currentPlayer.gem }; });
      return { before, after, guestVals };
    } catch (e) { return { err: String(e) }; }
  })();
  console.log('DROPS COLLECT:', JSON.stringify(collect).slice(0, 1200));

  // ---- tombstone ----
  const tombHost = await host.evaluate(async () => {
    try {
      const SQ = await System.import('chunks:///_virtual/Square.ts');
      await SQ.Square.getLnC(2, 4).SpawnTomb('gravestone_lostcity', false, false, false);
      await new Promise(r => setTimeout(r, 400));
      return window.__coop.state().gravestones;
    } catch (e) { return { err: String(e) }; }
  });
  console.log('TOMBS HOST:', JSON.stringify(tombHost).slice(0, 700));
  const tombGuest = await waitEval(guest, () => { const g = window.__coop.state().gravestones; return g.guest.length && g.guest.every(x => x.has) ? g : null; }, 12000, 'guest tomb mirrored', 400).catch((e) => ({ err: String(e) }));
  console.log('TOMBS GUEST:', JSON.stringify(tombGuest).slice(0, 700));

  // ---- zombie hurt + death ----
  const zHost = await host.evaluate(async () => {
    const SQ = await System.import('chunks:///_virtual/Square.ts'); const CM = await System.import('chunks:///_virtual/CharacterManager.ts');
    await SQ.Square.getLnC(3, 7).SpawnZombieByZombieType('basic', undefined, false, 0.5); await new Promise(r => setTimeout(r, 700));
    const cm = cc.find('CharacterManager').getComponent(CM.CharacterManager);
    const z = (cm.zombiePool || []).find(x => x && x.Zombie_Type === 'basic' && !x.dead);
    if (!z) return { err: 'no zombie' };
    z.worldPositionX = 900; z.hurting = 60; z.judgeInLnC && z.judgeInLnC();
    return { spawned: true };
  });
  const hurtGuest = await waitEval(guest, () => { const zs = window.__coop.mirrorEntities('zombies').filter(e => e && e.Zombie_Type === 'basic'); return zs.some(e => (e.hurting || 0) > 0) ? zs.map(e => ({ id: e.__netId, hurting: Math.round(e.hurting || 0), x: Math.round(e.worldPositionX || 0) })) : null; }, 12000, 'guest zombie hurt', 90).catch((e) => ({ err: String(e) }));
  console.log('ZOMBIE HURT:', JSON.stringify({ zHost, hurtGuest }).slice(0, 600));
  await host.evaluate(async () => {
    const CM = await System.import('chunks:///_virtual/CharacterManager.ts'); const cm = cc.find('CharacterManager').getComponent(CM.CharacterManager);
    const z = (cm.zombiePool || []).find(x => x && x.Zombie_Type === 'basic' && !x.dead); if (z) { z.health = 0; try { z.playDie(false); } catch (e) { /* */ } }
  });
  await sleep(900);
  const dying = { host: await host.evaluate(() => window.__coop.state().dyingZombies), guest: await guest.evaluate(() => window.__coop.state().dyingZombies) };
  const guestDyingEnts = await guest.evaluate(() => window.__coop.mirrorEntities('zombies').filter(e => e && e.__coopHostDead).map(e => ({ id: e.__netId, anim: e.__coopAnim || null, dead: !!e.__coopHostDead })));
  console.log('DYING (0.9s):', JSON.stringify({ host: dying.host, guest: dying.guest, gEnts: guestDyingEnts }).slice(0, 1100));
  await sleep(3600);
  const afterDeath = { host: await host.evaluate(() => ({ dying: window.__coop.state().dyingZombies.host.map(z => z.id) })).catch(() => null), guest: await guest.evaluate(() => ({ dying: window.__coop.state().dyingZombies.guest.map(z => z.id), zombies: window.__coop.mirrorInfo().zombies.map(z => z.id) })) };
  console.log('AFTER DEATH (4.5s):', JSON.stringify(afterDeath).slice(0, 700));

  // ---- projectiles: cabbage/melon/boomerang ----
  const prjHost = await host.evaluate(async () => {
    const PD = await System.import('chunks:///_virtual/Projectiles.ts'); const PF = PD.PrjFunctions; const SQ = await System.import('chunks:///_virtual/Square.ts');
    const lane = SQ.Square.getLane(3); const layer = lane.prjLayer; const p0 = SQ.Square.getSquareWorldPosition(3, 1, 0.5, 0.5);
    const types = ['cabbage', 'melon', 'bloomerang'];
    const ok = [];
    for (const t of types) { try { const p = await PF.shootOnePea(t, new cc.Vec2(p0.x, p0.y + 10), 20, layer, new cc.Vec2(6, 0), 0, false); ok.push({ t, got: !!p }); } catch (e) { ok.push({ t, err: String(e && e.message || e) }); } }
    return { ok, state: window.__coop.state().projectiles.host.map(p => p.type) };
  });
  const prjGuest = await waitEval(guest, () => { const m = window.__coop.mirrorInfo().projectiles.filter(p => p.has && p.type && p.type !== 'pea'); return m.length >= 2 ? m.map(p => ({ id: p.id, type: p.type, x: p.x, y: p.y })) : null; }, 15000, 'guest lob/boomerang projectiles', 300).catch((e) => ({ err: String(e) }));
  console.log('PROJECTILES:', JSON.stringify({ prjHost, prjGuest }).slice(0, 1200));

  // ---- egypt1: guest chooser hold-freeze + mirroring + letsRock ----
  await host.evaluate(() => window.__coop.switchLevel('egypt1'));
  await waitEval(host, () => { const s = window.__coop.state(); return s.scene === 'inGameScene' && s.currentLevelId === 'egypt1'; }, 30000, 'host egypt1 scene', 300);
  await waitEval(guest, () => { const s = window.__coop.state(); return s.scene === 'inGameScene' && s.currentLevelId === 'egypt1'; }, 30000, 'guest egypt1 scene', 300);
  await waitEval(host, () => window.__coop.state().choosing === true, 20000, 'host choosing', 300);
  await sleep(900);
  const holdA = await guest.evaluate(async () => { const s = window.__coop.state(); const LC = await System.import('chunks:///_virtual/levelController.ts'); return { hold: s.guestHoldSim, gt: LC.LevelPlay.component.gamedTime, phase: s.phase, frozen: s.frozen }; });
  await sleep(1600);
  const holdB = await guest.evaluate(async () => { const s = window.__coop.state(); const LC = await System.import('chunks:///_virtual/levelController.ts'); const c = LC.LevelPlay.component; return { hold: s.guestHoldSim, gt: c.gamedTime, wave: c.currentWave, plants: c.component === c ? undefined : undefined }; });
  const hostDuring = await host.evaluate(async () => { const s = window.__coop.state(); const LC = await System.import('chunks:///_virtual/levelController.ts'); return { choosing: s.choosing, gt: LC.LevelPlay.component.gamedTime, wave: LC.LevelPlay.component.currentWave }; });
  console.log('GUEST HOLD:', JSON.stringify({ holdA, holdB, hostDuring }).slice(0, 800));
  // host picks all cards (native API) & letsRock
  const pick = await host.evaluate(async () => {
    const C = await System.import('chunks:///_virtual/Cards.ts'); const LC = await System.import('chunks:///_virtual/levelController.ts'); const cd = C.Cards.component; const sleepMs = ms => new Promise(r => setTimeout(r, ms));
    const seedList = (cd.seedChooser && cd.seedChooser.CFs || []).map(x => x.Type);
    for (const tp of seedList) { if (cd.CFs.length >= cd.maxSlotCount) break; try { cd.addCardByPlantTypeFromSeedbank(tp); await sleepMs(260); } catch { /* */ } }
    await sleepMs(900);
    const st = { cfs: cd.CFs.map(x => x.Type) };
    return st;
  });
  await sleep(1200);
  const gChosen = await guest.evaluate(async () => { const C = await System.import('chunks:///_virtual/Cards.ts'); return { cfs: C.Cards.component.CFs.map(x => x.Type), hold: window.__coop.state().guestHoldSim }; });
  await host.evaluate(async () => { const LC = await System.import('chunks:///_virtual/levelController.ts'); if (!LC.LevelPlay.component.gameStarted) LC.LevelPlay.component.letsRock(); });
  await waitEval(host, async () => { const LC = await System.import('chunks:///_virtual/levelController.ts'); return LC.LevelPlay.component.gameStarted === true; }, 15000, 'host gameStarted', 150);
  await waitEval(guest, () => { const s = window.__coop.state(); return s.frozen === true && s.gameStarted === true; }, 25000, 'guest frozen', 200);
  const afterStart = { host: await st(host), guest: await st(guest), pick, gChosen };
  console.log('CHOOSER->START:', JSON.stringify(afterStart).slice(0, 900));

  // ---- language: manual change is respected ----
  await host.evaluate(() => window.__coop.setLanguage(0));
  await sleep(2600);
  const langH1 = await host.evaluate(async () => { const ML = (await System.import('chunks:///_virtual/MultiLanguage.ts')).MultiLanguage; const s = window.__coop.state(); return { cur: ML.currentLanguage, manual: s.manualLang, forced: s.langForced, stored: localStorage.getItem('PvZ2_Coop_LangManual') }; });
  await guest.evaluate(() => window.__coop.setLanguage(0));
  await sleep(2600);
  const langG1 = await guest.evaluate(async () => { const ML = (await System.import('chunks:///_virtual/MultiLanguage.ts')).MultiLanguage; const s = window.__coop.state(); return { cur: ML.currentLanguage, manual: s.manualLang, forced: s.langForced }; });
  await host.evaluate(() => window.__coop.setLanguage(1, { manual: false }));
  await guest.evaluate(() => window.__coop.setLanguage(1, { manual: false }));
  console.log('LANGUAGE:', JSON.stringify({ langH1, langG1 }).slice(0, 600));
  console.log('FINAL host:', JSON.stringify(await st(host)), 'guest:', JSON.stringify(await st(guest)));
  console.log('warnings host:', JSON.stringify((await host.evaluate(() => window.__coop.state().warnings)).slice(-6)));
  console.log('warnings guest:', JSON.stringify((await guest.evaluate(() => window.__coop.state().warnings)).slice(-6)));
} catch (e) { console.log('PROBE ERROR:', String(e && e.stack || e).slice(0, 900)); }
console.log('--- host logs ---\n' + logs.host.slice(-28).join('\n').slice(0, 3000));
console.log('--- guest logs ---\n' + logs.guest.slice(-28).join('\n').slice(0, 3000));
try { await browser.close(); } catch { /* */ } relay.kill(); serve.kill();
