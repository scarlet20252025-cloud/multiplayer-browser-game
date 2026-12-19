// Round-5 mechanism probe (host-only, lostcity5 conveyor level): dumps Conveyor slots/queue,
// Droppings layer components, tombstone spawn API/fields, zombie death lifecycle, projectile
// types (cabbage/melon/boomerang) so coop.js can mirror them with real game APIs.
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
const relay = spawn(process.execPath, [path.join(HERE, 'relay.mjs'), String(relayPort), '--host', '127.0.0.1'], { cwd: HERE });
await waitLine(relay, /coop relay listening/, 8000);
const serve = spawn(process.execPath, [path.join(HERE, 'serve-dev.mjs'), String(servePort), '--host', '127.0.0.1'], { cwd: HERE });
await waitLine(serve, /PvZ2 dev server/, 8000);
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server', '--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
const logs = [];
const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
page.on('console', m => { const t = m.text(); if (/^\[coop\]/.test(t) || m.type() === 'error') { logs.push(`${m.type()}: ${t.slice(0, 260)}`); if (logs.length > 120) logs.shift(); } });
page.on('pageerror', e => logs.push('PAGEERROR: ' + String(e && e.stack || e).slice(0, 500)));
try {
  const q = new URLSearchParams({ seat: '0', room: 'r5probe', names: 'Host|Guest', coopws: `ws://127.0.0.1:${relayPort}/` });
  await page.goto(`http://127.0.0.1:${servePort}/?${q}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  const waitEval = async (fn, ms, label, step = 300, arg) => { const t0 = Date.now(); let last = null; while (Date.now() - t0 < ms) { try { const v = arg === undefined ? await page.evaluate(fn) : await page.evaluate(fn, arg); last = v; if (v) return v; } catch (e) { last = String(e); } await sleep(step); } throw new Error('timeout ' + label + ' last=' + JSON.stringify(last)); };
  await waitEval(() => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 90000, 'menu');
  console.log('BOOT ok, save:', JSON.stringify(await page.evaluate(() => window.__coop.state().save)));
  await page.evaluate(() => window.__coop.switchLevel('lostcity5'));
  await waitEval(() => { const s = window.__coop.state(); return s.scene === 'inGameScene' && s.gameStarted === true; }, 40000, 'lostcity5 gameStarted', 400);
  await sleep(1200);
  console.log('LEVEL:', JSON.stringify(await page.evaluate(() => { const s = window.__coop.state(); return { lvl: s.currentLevelId, started: s.gameStarted, phase: s.phase, sun: s.sun, prog: s.snapshotDetail && s.snapshotDetail.prog }; })));

  // A. Conveyor
  const conv = await page.evaluate(async () => {
    try {
      const CV = await System.import('chunks:///_virtual/Conveyor.ts'); const cv = CV.Conveyor.component; if (!cv) return { none: true };
      const cardInfo = (c) => ({ type: c && c.Type, keys: c ? Object.keys(c).filter(k => /Type|ID|free|Chosen|PP|FORCE|ca$/.test(k)) : [], caFree: c && c.ca && c.ca.free, caType: c && c.ca && c.ca.Type, nodeName: c && c.node && c.node.name, chosen: c && c.ca && c.ca.Chosen, pos: c && c.node ? { x: Math.round(c.node.worldPosition.x), y: Math.round(c.node.worldPosition.y) } : null });
      const slots = (arr) => (arr || []).map((s, i) => ({ i, hasCard: !!s.card, card: s.card ? cardInfo(s.card) : null }));
      return {
        keys: Object.keys(cv), isVertical: !!cv.isVertical,
        lane1: slots(cv.lane1slots), lane2: slots(cv.lane2slots), laneVert: slots(cv.laneVertslots),
        getCards: (cv.getCards ? cv.getCards() : []).map(cardInfo),
        plantList: (cv.plantList || []).map(p => ({ type: p && p.PlantType, keys: p ? Object.keys(p).slice(0, 12) : [], maxDelivered: p && p.MaxDelivered, weight: p && p.Weight })),
        dropCountdown: cv.dropCountdown, willKeychoose: cv.willKeychooseCard && cv.willKeychooseCard.Type,
        cardsNode: !!cv.cards, cardsChildren: cv.cards ? cv.cards.children.length : null, cardsVertChildren: cv.cardsVert ? cv.cardsVert.children.length : null,
      };
    } catch (e) { return { err: String(e && e.stack || e) }; }
  });
  console.log('CONVEYOR:', JSON.stringify(conv).slice(0, 3000));

  // B. Drops
  const drops = await page.evaluate(async () => {
    try {
      const SF = await System.import('chunks:///_virtual/Sunflower.ts'); const DR = await System.import('chunks:///_virtual/Droppings.ts');
      const helper = SF.sunflower; const ctrl = DR.droppings.controller;
      const pos = new cc.Vec2(560, 300);
      const made = {};
      for (const [name, fn] of [['coinSilver', () => helper.dropOneCoin(pos.clone(), 0)], ['coinGold', () => helper.dropOneCoin(pos.clone(), 1)], ['gem', () => helper.dropOneGem ? helper.dropOneGem(pos.clone()) : null], ['plantFood', () => helper.producePlantFood(pos.clone())], ['sprout', () => helper.dropOneSprout ? helper.dropOneSprout(pos.clone()) : null]]) {
        try { const r = fn(); made[name] = r ? { ctor: r.constructor && r.constructor.name, DroppingType: r.DroppingType, value: r.value, keys: Object.keys(r).filter(k => /value|DroppingType|exist|fade|willFade|collected|height|ui$/.test(k)).slice(0, 14) } : null; } catch (e) { made[name] = 'ERR ' + (e && e.message); }
      }
      await new Promise(r => setTimeout(r, 700));
      const layer = cc.find('Canvas/UIInGameUpper/Dropping') || (ctrl && ctrl.layer);
      const children = layer ? layer.children.map(n => ({ name: n.name, comps: (n.components || []).map(c => ({ cls: c.constructor && c.constructor.name, dt: c.DroppingType, val: c.value, collected: c.collected, x: Math.round(c.worldPositionX || 0), y: Math.round(c.worldPositionY || 0), h: Math.round(c.height || 0), exist: c.existTime, fadeCd: c.fadingCountdown, willFade: c.willFade })) })) : [];
      return { layerName: layer && layer.name, layerParent: layer && layer.parent && layer.parent.name, children: children.slice(0, 10), sunPool: (ctrl.sunPool || []).length, helperKeys: Object.keys(helper).filter(k => /function/.test(typeof helper[k])), made };
    } catch (e) { return { err: String(e && e.stack || e) }; }
  });
  console.log('DROPS:', JSON.stringify(drops).slice(0, 3200));

  // C. Tombs
  const tombs = await page.evaluate(async () => {
    try {
      const TB = await System.import('chunks:///_virtual/Tombs.ts'); const SQ = await System.import('chunks:///_virtual/Square.ts'); const CM = await System.import('chunks:///_virtual/CharacterManager.ts');
      const types = TB.tombs && TB.tombs.getTombTypesByLawn ? TB.tombs.getTombTypesByLawn() : null;
      const cm = cc.find('CharacterManager').getComponent(CM.CharacterManager);
      const before = (cm.tombPool || []).length;
      let spawned = null, err = null;
      const type = types && types[0];
      if (type) { try { const r = await SQ.Square.getLnC(2, 4).SpawnTomb(type, false, false, false); spawned = !!r; } catch (e) { err = String(e && e.message); } }
      await new Promise(r => setTimeout(r, 400));
      const pool = (cm.tombPool || []).map(t => ({ cls: t.constructor && t.constructor.name, type: t.Type || t.TombType || t.Zombie_Type, ID: t.ID, keys: Object.keys(t).filter(k => /Type|ID$|Index|cIndex|lIndex|GridItem|dead|health/.test(k)).slice(0, 16), l: t.lIndex, c: t.cIndex, grid: t.GridItemCP ? { keys: Object.keys(t.GridItemCP).slice(0, 12), l: t.GridItemCP.lIndex, c: t.GridItemCP.cIndex } : null, x: Math.round(t.worldPositionX || 0), y: Math.round(t.worldPositionY || 0), node: t.node && t.node.name }));
      return { types, before, spawned, err, pool };
    } catch (e) { return { err: String(e && e.stack || e) }; }
  });
  console.log('TOMBS:', JSON.stringify(tombs).slice(0, 2600));

  // D. Zombie death lifecycle + projectile types
  const zres = await page.evaluate(async () => {
    const out = {};
    try {
      const SQ = await System.import('chunks:///_virtual/Square.ts'); const CM = await System.import('chunks:///_virtual/CharacterManager.ts'); const ZB = await System.import('chunks:///_virtual/Zombie.ts');
      await SQ.Square.getLnC(3, 7).SpawnZombieByZombieType('basic', undefined, false, 0.5);
      await new Promise(r => setTimeout(r, 500));
      const cm = cc.find('CharacterManager').getComponent(CM.CharacterManager); const z = (cm.zombiePool || []).find(x => x && x.Zombie_Type === 'basic');
      out.before = z ? { hp: z.health, dead: z.dead, keys: Object.keys(z).filter(k => /dead|dying|lie|anim|hurt|fade|death/i.test(k)).slice(0, 24) } : null;
      if (z) {
        try { z.health = 0; z.playDie(false); } catch (e) { out.dieErr = String(e && e.message); }
        const snaps = [];
        for (let i = 0; i < 8; i++) {
          await new Promise(r => setTimeout(r, 350));
          let anim = null; try { const db = z.db; const arm = db && db.armature && db.armature(); anim = arm && arm.animation && arm.animation.lastAnimationName; } catch (e) { /* */ }
          snaps.push({ t: (i + 1) * 350, inPool: cm.zombiePool.includes(z), dead: z.dead, lieEnded: z.lieEnded, fadingAway: z.fadingAway, health: z.health, anim, nodeValid: !!(z.node && z.node.isValid) });
        }
        out.snaps = snaps;
      }
    } catch (e) { out.err = String(e && e.stack || e).slice(0, 600); }
    try {
      const PD = await System.import('chunks:///_virtual/Projectiles.ts'); const PF = PD.PrjFunctions; const PM = await System.import('chunks:///_virtual/ProjectileManager.ts'); const pmc = PD.projectile.manager || (cc.find('ProjectileManager') && cc.find('ProjectileManager').getComponent(PM.ProjectileManager));
      const lane = (await System.import('chunks:///_virtual/Square.ts')).Square.getLane(1); const layer = lane.prjLayer;
      const list = [];
      const spawn = async (label, fn) => { try { const p = await fn(); list.push({ label, ok: !!p, type: p && p.__coopPrjType, cls: p && p.constructor && p.constructor.name, keys: p ? Object.keys(p).filter(k => /Prj|type|damage|gravity|rotate|boom|pierce|bounce|target/i.test(k)).slice(0, 16) : null }); } catch (e) { list.push({ label, err: String(e && e.message) }); } };
      await spawn('pea', () => PF.shootOnePea('pea', new cc.Vec2(500, 260), 0, layer, new cc.Vec2(60, 0), 1, false));
      await spawn('cabbage', () => PF.shootOnePea('cabbage', new cc.Vec2(500, 260), 0, layer, new cc.Vec2(0, 0), 1, false));
      await spawn('melon', () => PF.shootOnePea('melon', new cc.Vec2(500, 260), 0, layer, new cc.Vec2(0, 0), 1, false));
      await spawn('bloomerang', () => PF.shootOnePea('bloomerang', new cc.Vec2(500, 260), 0, layer, new cc.Vec2(8, 0), 1, false));
      await spawn('lobCabbage', () => PF.lobOneCabbageOnPos('cabbage', new cc.Vec2(500, 300), 0, layer, null, 0.4444, 1, 60, 0, false, false));
      await new Promise(r => setTimeout(r, 1500));
      out.projectiles = list;
      out.prjPool = ((pmc && pmc.prjPool) || []).slice(0, 8).map(p => ({ type: p.__coopPrjType, cls: p.constructor && p.constructor.name, x: Math.round(p.worldPositionX || 0), y: Math.round(p.worldPositionY || 0), h: Math.round(p.height || 0), dead: !!p.dead }));
    } catch (e) { out.prjErr = String(e && e.stack || e).slice(0, 600); }
    return out;
  });
  console.log('ZOMBIE+PRJ:', JSON.stringify(zres).slice(0, 3600));
  await page.screenshot({ path: path.join(HERE, 'shots', 'probe-r5-host.png') });
} catch (e) { console.log('PROBE ERROR:', String(e && e.stack || e).slice(0, 800)); }
console.log('--- logs tail ---\n' + logs.slice(-20).join('\n'));
try { await browser.close(); } catch { /* */ } relay.kill(); serve.kill();
