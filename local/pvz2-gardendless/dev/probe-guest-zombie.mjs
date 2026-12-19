// One-off probe: why does a guest-mirrored zombie render green? Dumps tint-related state.
import { spawn } from 'child_process';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const waitLine = (child, re, ms) => new Promise((res, rej) => { let b = ''; const t = setTimeout(() => rej(new Error('timeout ' + b.slice(-300))), ms); const on = d => { b += d; if (re.test(b)) { clearTimeout(t); res(); } }; child.stdout.on('data', on); child.stderr.on('data', on); });
const waitEval = async (page, fn, ms, step = 250) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = await page.evaluate(fn); if (v) return v; } catch { /* */ } await sleep(step); } throw new Error('timeout ' + fn.toString().slice(0, 80)); };
const relayPort = await freePort(), servePort = await freePort();
const relay = spawn(process.execPath, [path.join(HERE, 'relay.mjs'), String(relayPort), '--host', '127.0.0.1', '--verbose'], { cwd: HERE });
await waitLine(relay, /coop relay listening/, 8000);
const serve = spawn(process.execPath, [path.join(HERE, 'serve-dev.mjs'), String(servePort), '--host', '127.0.0.1'], { cwd: HERE });
await waitLine(serve, /PvZ2 dev server/, 8000);
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server', '--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
try {
  const mk = async (seat) => { const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } }); const p = await ctx.newPage(); const q = new URLSearchParams({ seat: String(seat), room: 'probez', level: '0', names: 'H|G', coopws: `ws://127.0.0.1:${relayPort}/` }); await p.goto(`http://127.0.0.1:${servePort}/?${q}`, { waitUntil: 'domcontentloaded' }); return p; };
  const host = await mk(0), guest = await mk(1);
  await Promise.all([waitEval(host, () => window.__coop && window.__coop.ready === true, 180000, 300), waitEval(guest, () => window.__coop && window.__coop.ready === true, 180000, 300)]);
  await host.evaluate(async () => { const SQ = await System.import('chunks:///_virtual/Square.ts'); await SQ.Square.getLnC(2, 7).SpawnZombieByZombieType('basic', undefined, false, 0.5); });
  await waitEval(host, () => { const m = window.__coop.state().mirror; return true; }, 5000);
  await sleep(600);
  await host.evaluate(async () => { const CM = await System.import('chunks:///_virtual/CharacterManager.ts'); const cm = cc.find('CharacterManager').getComponent(CM.CharacterManager); const z = cm.zombiePool.find(x => x && x.Zombie_Type === 'basic'); if (z) { z.worldPositionX = 900; z.judgeInLnC && z.judgeInLnC(); } });
  await waitEval(guest, () => window.__coop.mirrorInfo().zombies.some(z => z.has), 10000, 200);
  await sleep(1500);
  const out = await guest.evaluate(() => {
    const zs = window.__coop.mirrorEntities('zombies'); const z = zs[0]; if (!z) return { none: true };
    const db = z.body && z.body.db;
    const mat = db && db.customMaterial;
    const c = db && db.color;
    return {
      type: z.Zombie_Type, hp: z.health, hyp: z.hypnotized, usedHyp: z._usedToBeHypnotized, reversed: z.reversed, chill: z.chill, freeze: z.freeze,
      poisoned: z.poisoned, perfume: z.perfume, hurting: z.hurting, TotalRGB: z.TotalRGB, displayed: z.displayed, hiddenWhenTooFar: z.hiddenWhenTooFar,
      gummed: z.gummed, iceblocked: z.iceblocked, potionInvisible: z._potionInvisible, glittering: z.glittering, darkmatter: z.darkmatter,
      dbColor: c ? { r: c.r, g: c.g, b: c.b, a: c.a } : null,
      matName: mat ? (mat.name || mat._name || (mat.effectAsset && mat.effectAsset.name)) : null,
      matColor: mat && mat.passes && mat.passes[0] ? mat.passes[0].getHandle && mat.passes[0].getHandle('hurtingRGB') : 'n/a',
      uniforms: mat && mat.passes && mat.passes[0] && mat.passes[0]._properties ? Object.keys(mat.passes[0]._properties).slice(0, 20) : null,
      parent: z.node.parent && z.node.parent.name, nodeActive: z.node.activeInHierarchy, layer: z.node.layer,
      children: z.node.children.length, armature: !!(z.db && z.db.armature && z.db.armature()),
    };
  });
  console.log('GUEST ZOMBIE:', JSON.stringify(out, null, 1));
  const h = await host.evaluate(async () => { const CM = await System.import('chunks:///_virtual/CharacterManager.ts'); const cm = cc.find('CharacterManager').getComponent(CM.CharacterManager); const z = cm.zombiePool.find(x => x && x.Zombie_Type === 'basic'); if (!z) return null; const db = z.body.db; const c = db.color; return { hyp: z.hypnotized, reversed: z.reversed, hp: z.health, dbColor: { r: c.r, g: c.g, b: c.b, a: c.a }, matName: db.customMaterial ? (db.customMaterial.name || db.customMaterial.effectAsset?.name) : null, x: z.worldPositionX }; });
  console.log('HOST ZOMBIE:', JSON.stringify(h, null, 1));
  await guest.screenshot({ path: path.join(HERE, 'shots', 'probe-guest-zombie.png') });
  // Hypothesis: frozen guest never runs the per-frame shouldMaterial()/shouldColor(); the pooled
  // material uniforms keep another zombie's flash state. Re-apply them manually and re-shoot.
  const after = await guest.evaluate(() => {
    const z = window.__coop.mirrorEntities('zombies')[0]; if (!z) return null;
    try { z.shouldMaterial && z.shouldMaterial(); } catch (e) { return { err: String(e) }; }
    try { z.shouldColor && z.shouldColor(); } catch (e) { /* */ }
    return { called: true, matEq: z.material === (z.body.db && z.body.db.customMaterial), matName: z.material && (z.material.name || z.material.effectAsset?.name), passes: z.material && z.material.passes && z.material.passes.length };
  });
  console.log('AFTER shouldMaterial:', JSON.stringify(after));
  await sleep(500);
  await guest.screenshot({ path: path.join(HERE, 'shots', 'probe-guest-zombie2.png') });
} finally {
  try { await browser.close(); } catch { /* */ }
  relay.kill(); serve.kill();
}
