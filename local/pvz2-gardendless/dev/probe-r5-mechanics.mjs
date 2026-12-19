// Round-5 probe (single host page): discover real mechanics for drops (coin/gem/plantfood),
// tombstone spawn, lobbed/boomerang projectile plants, and zombie death/fade in lostcity5.
// Usage: node local/pvz2-gardendless/dev/probe-r5-mechanics.mjs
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
const relay = spawn(process.execPath, [path.join(HERE, 'relay.mjs'), String(relayPort), '--host', '127.0.0.1'], { cwd: HERE });
await waitLine(relay, /coop relay listening/, 8000, 'relay');
const serve = spawn(process.execPath, [path.join(HERE, 'serve-dev.mjs'), String(servePort), '--host', '127.0.0.1'], { cwd: HERE });
await waitLine(serve, /PvZ2 dev server/, 8000, 'serve');
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server', '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
const page = await (async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const p = await ctx.newPage();
  p.on('console', m => { const t = m.text(); if (/^\[coop\]/.test(t) || m.type() === 'error') console.log('PAGE:', m.type(), t.slice(0, 200)); });
  p.on('pageerror', e => console.log('PAGEERROR:', String(e && e.stack || e).slice(0, 500)));
  const q = new URLSearchParams({ seat: '0', room: 'probe-r5m', names: 'Host|Guest', coopws: `ws://127.0.0.1:${relayPort}/` });
  await p.goto(`http://127.0.0.1:${servePort}/?${q}`, { waitUntil: 'domcontentloaded' });
  return p;
})();
const waitEval = async (p, fn, ms, label, step = 250, arg) => { const t0 = Date.now(); let last = null; while (Date.now() - t0 < ms) { try { const v = arg === undefined ? await p.evaluate(fn) : await p.evaluate(fn, arg); last = v; if (v) return v; } catch (e) { last = String(e); } await sleep(step); } throw new Error('timeout ' + label + ' last=' + JSON.stringify(last)); };
try {
  await waitEval(page, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 120000, 'menu', 300);
  console.log('at menu');
  await page.evaluate(() => window.__coop.switchLevel('lostcity5'));
  await waitEval(page, () => window.__coop.scene === 'inGameScene' && window.__coop.state().gameStarted === true, 60000, 'lostcity5 started', 300);
  await sleep(1500);
  console.log('in lostcity5, state:', JSON.stringify(await page.evaluate(() => { const s = window.__coop.state(); return { lvl: s.currentLevelId, phase: s.phase, gt: s.gamedTime, sun: s.sun, pf: s.pf, coin: s.coin, gem: s.gem }; })));
  // 1) plant features matching ours
  console.log('FEATURES:', JSON.stringify(await page.evaluate(async () => {
    const P = await System.import('chunks:///_virtual/Plants.ts'); const comp = P.Plants.component;
    const all = (comp.PlantFeatures || []).map(f => f.CODENAME);
    return { n: all.length, match: all.filter(x => /cabbage|kernel|boomer|melon|akee/i.test(x)), sample: all.slice(0, 12) };
  })));
  // 2) drops via Sunflower API
  const drops = await page.evaluate(async () => {
    const W = window.__coop; const m = W.modules; const SF = await System.import('chunks:///_virtual/Sunflower.ts');
    const SQ = m.Square; const pos = SQ.getSquareWorldPosition(2, 6, 0.5, 0.5);
    const p2 = new cc.Vec2(pos.x, pos.y);
    const out = {};
    try {
      const cc1 = SF.sunflower.dropOneCoin(p2, 0); out.coin = !!cc1;
      const cc2 = SF.sunflower.dropOneCoin(p2, 1); out.gold = !!cc2;
      const gm = SF.sunflower.dropOneGem(p2, true); out.gem = !!gm;
      const pf = SF.sunflower.producePlantFood(p2); out.pf = !!pf;
    } catch (e) { out.err = String(e && e.stack || e); }
    await new Promise(r => setTimeout(r, 1800));
    const layer = cc.find('Canvas/UIInGameUpper/Dropping');
    const list = [];
    for (const n of (layer ? layer.children : [])) {
      try {
        const comps = n.components || [];
        for (const c of comps) {
          if (c && typeof c.DroppingType === 'string' && c.DroppingType) {
            list.push({ node: n.name, dtype: c.DroppingType, ctor: c.constructor && c.constructor.name, value: c.value, collected: !!c.collected, x: Math.round(c.worldPositionX), y: Math.round(c.worldPositionY), h: Math.round(c.height || 0), coll: !!(c.collectable && c.collectable()) });
          }
        }
      } catch (e) { /* */ }
    }
    const sunLayer = cc.find('Canvas/UIInGameUpper/Dropping');
    out.layerChildren = sunLayer ? sunLayer.children.length : -1;
    out.list = list;
    out.coinBefore = m.CoinCount?.component?.value; out.gemBefore = m.GemCount?.component?.value; out.pfBefore = m.PlantFoodCount?.component?.plantFoodNum;
    return out;
  });
  console.log('DROPS:', JSON.stringify(drops, null, 1).slice(0, 2500));
  // collect a coin + gem + plantfood
  const collect = await page.evaluate(async () => {
    const m = window.__coop.modules; const layer = cc.find('Canvas/UIInGameUpper/Dropping');
    const found = [];
    for (const n of (layer ? layer.children : [])) {
      for (const c of (n.components || [])) {
        if (c && c.DroppingType && !c.collected && c.DroppingType !== 'sun') { found.push({ c, dtype: c.DroppingType, value: c.value }); }
      }
    }
    const before = { coin: m.CoinCount?.component?.value, gem: m.GemCount?.component?.value, pf: m.PlantFoodCount?.component?.plantFoodNum, ppCoin: m.AllPlayerProperties?.currentPlayer?.coin, ppGem: m.AllPlayerProperties?.currentPlayer?.gem };
    const res = [];
    for (const f of found) {
      try { const ok = f.c.collectable && f.c.collectable(); f.c.collect(); res.push({ t: f.dtype, ok, val: f.value }); } catch (e) { res.push({ t: f.dtype, err: String(e) }); }
    }
    await new Promise(r => setTimeout(r, 1500));
    const after = { coin: m.CoinCount?.component?.value, gem: m.GemCount?.component?.value, pf: m.PlantFoodCount?.component?.plantFoodNum, ppCoin: m.AllPlayerProperties?.currentPlayer?.coin, ppGem: m.AllPlayerProperties?.currentPlayer?.gem };
    return { found: found.map(f => f.dtype + ':' + f.value), res, before, after };
  });
  console.log('COLLECT:', JSON.stringify(collect).slice(0, 1500));
  // 3) tombstone spawn
  const tomb = await page.evaluate(async () => {
    try {
      const m = window.__coop.modules; const lnc = m.Square.getLnC(4, 7);
      const t = await lnc.SpawnTomb('gravestone_egypt');
      await new Promise(r => setTimeout(r, 500));
      const cm = cc.find('CharacterManager').getComponent(m.CharacterManager);
      return { spawned: !!t, type: t && t.Tombstone_Type, l: t && t.lIndexReal, c: t && t.cIndexReal, node: t && t.node && t.node.name, pool: (cm.tombPool || []).map(x => ({ type: x.Tombstone_Type, l: x.lIndexReal, c: x.cIndexReal, dead: !!x.dead })), lncTomb: !!lnc.tombstone };
    } catch (e) { return { err: String(e && e.stack || e) }; }
  });
  console.log('TOMB:', JSON.stringify(tomb).slice(0, 1200));
  // 4) projectile plants
  const proj = await page.evaluate(async () => {
    try {
      const m = window.__coop.modules; const SQ = m.Square;
      const out = { spawned: [] };
      const want = ['cabbagepult', 'kernelpult', 'bloomerang', 'melonpult'];
      for (let i = 0; i < want.length; i++) {
        const t = want[i];
        try {
          const p = SQ.getLnC(0 + i, 2).SpawnPlantByType(t, false, true, true, true);
          out.spawned.push({ t, ok: !!p, type: p && p.Plant_Type, plantId: p && p.__netId });
        } catch (e) { out.spawned.push({ t, err: String(e && e.message || e) }); }
      }
      const seen = []; const t0 = Date.now();
      for (let i = 0; i < 20; i++) {
        await new Promise(r => setTimeout(r, 250));
        const pmc = m.projectileHelper?.manager || null;
        const pool = (pmc && pmc.prjPool) || [];
        for (const p of pool) {
          if (!p || p.dead || !p.node) continue;
          const id = p.__netId || (p.__netId = Math.floor(Math.random() * 1e6));
          let rec = seen.find(x => x.id === id);
          if (!rec) { rec = { id, tag: p.__coopPrjType || null, traj: [] }; seen.push(rec); }
          rec.traj.push([Math.round(p.worldPositionX), Math.round(p.worldPositionY), Math.round((p.height || 0) * 10) / 10]);
        }
      }
      out.prjs = seen.slice(0, 12).map(x => ({ tag: x.tag, n: x.traj.length, first: x.traj[0], last: x.traj[x.traj.length - 1], moved: x.traj.length > 1 && JSON.stringify(x.traj[0]) !== JSON.stringify(x.traj[x.traj.length - 1]) }));
      const cm = cc.find('CharacterManager').getComponent(m.CharacterManager);
      out.plants = (cm.plantPool || []).filter(p => p && ['cabbagepult', 'kernelpult', 'bloomerang', 'melonpult'].includes(p.Plant_Type)).map(p => ({ type: p.Plant_Type, l: p.lIndex, c: p.cIndex, id: p.__netId }));
      return out;
    } catch (e) { return { err: String(e && e.stack || e) }; }
  });
  console.log('PROJ:', JSON.stringify(proj).slice(0, 2500));
  // 5) zombie kill & death/fade timing
  const death = await page.evaluate(async () => {
    try {
      const m = window.__coop.modules; const SQ = m.Square;
      await SQ.getLnC(3, 7).SpawnZombieByZombieType('basic', undefined, false, 0.5);
      await new Promise(r => setTimeout(r, 800));
      const cm = cc.find('CharacterManager').getComponent(m.CharacterManager);
      const z = (cm.zombiePool || []).find(x => x && !x.dead && x.Zombie_Type === 'basic');
      if (!z) return { err: 'no zombie' };
      const info0 = { id: z.__netId, x: Math.round(z.worldPositionX), hp: z.health, dead: !!z.dead, pool: cm.zombiePool.length };
      let killRes = null;
      try { z.dealDamage(999999); killRes = 'dealDamage'; } catch (e) { killRes = 'err:' + e.message; }
      await new Promise(r => setTimeout(r, 300));
      const timeline = [];
      for (let i = 0; i < 40; i++) {
        const alive = z && z.node && z.node.isValid;
        let fading = null, dead = null, lie = null, anim = null, alpha = null, inPool = -1;
        try { dead = !!z.dead; lie = !!z.lieEnded; fading = !!z.fadingAway; alpha = z.db ? Math.round(z.db.color.a) : null; anim = z.db && z.db.armature ? (z.db.armature().animation.lastAnimationName || null) : null; inPool = (cm.zombiePool || []).indexOf(z); } catch (e) { /* */ }
        timeline.push({ ms: 300 + i * 150, valid: alive, dead, lie, fading, alpha, anim, inPool, pool: (cm.zombiePool || []).length });
        if (!alive || inPool < 0) break;
        await new Promise(r => setTimeout(r, 150));
      }
      return { info0, killRes, timeline };
    } catch (e) { return { err: String(e && e.stack || e) }; }
  });
  console.log('DEATH:', JSON.stringify(death).slice(0, 3000));
  await page.screenshot({ path: path.join(HERE, 'shots', 'probe-r5-mechanics-host.png') });
} catch (e) { console.log('PROBE ERROR:', e.stack || e); }
finally { try { await browser.close(); } catch { /* */ } relay.kill(); serve.kill(); }
