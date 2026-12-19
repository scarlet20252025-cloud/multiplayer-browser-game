// Round-4 smoke probe: boot to main menu -> room save -> host Play -> worldmap -> level -> chooser -> gameStarted.
import { spawn } from 'child_process';
import net from 'net';
import path from 'path';
import fs from 'fs';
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
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server', '--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
const mk = async (seat) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const p = await ctx.newPage(); const key = seat === 0 ? 'host' : 'guest';
  p.on('console', m => { const t = m.text(); if (/^\[coop\]/.test(t) || m.type() === 'error') mark(key, `${m.type()}: ${t.slice(0, 240)}\n`); });
  p.on('pageerror', e => mark(key, 'PAGEERROR: ' + String(e).slice(0, 300) + '\n'));
  const q = new URLSearchParams({ seat: String(seat), room: 'probe4', names: 'Host|Guest', coopws: `ws://127.0.0.1:${relayPort}/` });
  await p.goto(`http://127.0.0.1:${servePort}/?${q}`, { waitUntil: 'domcontentloaded' });
  return p;
};
const host = await mk(0), guest = await mk(1);
const dump = async (p) => { try { return await p.evaluate(() => { const s = window.__coop.state(); return { phase: s.phase, scene: s.scene, ready: s.ready, paired: s.paired, ws: s.wsState, save: s.save, sceneSync: s.sceneSync, conn: s.conn, gameStarted: s.gameStarted, choosing: s.choosing, chosen: s.chosenCards, lvl: s.currentLevelId, lang: s.lang, err: s.error, warnings: s.warnings.slice(-4) }; }); } catch (e) { return { evalErr: String(e) }; } };
const waitEval = async (p, fn, ms, label, step = 250, arg) => { const t0 = Date.now(); let last = null; while (Date.now() - t0 < ms) { try { const v = arg === undefined ? await p.evaluate(fn) : await p.evaluate(fn, arg); last = v; if (v) return v; } catch (e) { last = String(e); } await sleep(step); } throw new Error('timeout ' + label + ' last=' + JSON.stringify(last)); };
try {
  // wait both boot to menu
  const t0 = Date.now();
  for (let i = 0; i < 120; i++) {
    const h = await dump(host), g = await dump(guest);
    if (i % 4 === 0) console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] host`, JSON.stringify({ phase: h.phase, scene: h.scene, ready: h.ready, paired: h.paired, saveRev: h.save && h.save.ackRev, err: h.err || h.evalErr, w: h.warnings }));
    if (h.phase === 'menu' && g.phase === 'menu') break;
    await sleep(500);
  }
  console.log('BOOT host:', JSON.stringify(await dump(host)));
  console.log('BOOT guest:', JSON.stringify(await dump(guest)));
  await sleep(1500);
  console.log('AFTER 1.5s host:', JSON.stringify(await dump(host)));
  console.log('AFTER 1.5s guest:', JSON.stringify(await dump(guest)));
  // Host clicks Play natively (real mouse at PlayButton world -> client coords)
  const pos = await host.evaluate(async () => {
    if (window.__coop._applyingHost) { /* */ }
    return null;
  });
  const playPos = await host.evaluate(() => {
    const btn = cc.find('Canvas/PlayButton'); if (!btn) return null;
    const wp = btn.worldPosition; const vis = cc.view.getVisibleSize(); const vp = cc.view.getViewportRect(); const rect = document.getElementById('GameCanvas').getBoundingClientRect();
    const x = rect.left + vp.x + wp.x * (vp.width / vis.width);
    const y = rect.top + vp.y + (vis.height - wp.y) * (vp.height / vis.height);
    return { x: Math.round(x), y: Math.round(y), wp: { x: wp.x, y: wp.y } };
  });
  console.log('PlayButton client pos:', JSON.stringify(playPos));
  await host.mouse.move(playPos.x, playPos.y); await sleep(150);
  await host.mouse.down(); await sleep(60); await host.mouse.up();
  await sleep(4000);
  let h = await dump(host), g = await dump(guest);
  console.log('AFTER PLAY host:', JSON.stringify(h));
  console.log('AFTER PLAY guest:', JSON.stringify(g));
  await sleep(4000);
  h = await dump(host); g = await dump(guest);
  console.log('AFTER PLAY+8s host:', JSON.stringify(h));
  console.log('AFTER PLAY+8s guest:', JSON.stringify(g));
  await host.screenshot({ path: path.join(HERE, 'shots', 'probe-r4-host.png') });
  await guest.screenshot({ path: path.join(HERE, 'shots', 'probe-r4-guest.png') });
  // Host clicks egypt1 level node (world map): default node client pos ~ (640, 360)
  const nodeInfo = await host.evaluate(async () => {
    const WM = await System.import('chunks:///_virtual/worldMapScene.ts');
    const comp = WM.worldMapScene.component; const wm = comp && comp.currentWM;
    const out = { hasWM: !!wm, cur: comp && comp.currentWM && comp.currentWM.displayEnum, keys: wm ? Object.keys(wm).filter(k => /level|node|island/i.test(k)) : [] };
    try {
      const nodes = wm.levelNodes || [];
      out.n = nodes.length;
      if (nodes[0]) out.first = { keys: Object.keys(nodes[0]), name: nodes[0].node && nodes[0].node.name, child: nodes[0].getChildByName ? !!nodes[0].getChildByName('listener') : null };
      // try to find the node for egypt1
      let target = null;
      for (const n of nodes) { if ((n.levelJsonsID && n.levelJsonsID.includes && n.levelJsonsID.includes('egypt1')) || (n.levelNodeName && /egypt1/i.test(n.levelNodeName))) { target = n; break; } }
      out.targetFound = !!target;
      const nd = target ? (target.getChildByName ? target.getChildByName('listener') : target.node) : (nodes[0] && nodes[0].getChildByName ? nodes[0].getChildByName('listener') : null);
      if (nd) { const wp = nd.worldPosition; const vis = cc.view.getVisibleSize(); const vp = cc.view.getViewportRect(); const rect = document.getElementById('GameCanvas').getBoundingClientRect(); out.pos = { x: Math.round(rect.left + vp.x + wp.x * (vp.width / vis.width)), y: Math.round(rect.top + vp.y + (vis.height - wp.y) * (vp.height / vis.height)) }; }
    } catch (e) { out.err = String(e); }
    return out;
  });
  console.log('NODE INFO:', JSON.stringify(nodeInfo));
  const clickX = nodeInfo.pos ? nodeInfo.pos.x : 640, clickY = nodeInfo.pos ? nodeInfo.pos.y : 360;
  await host.mouse.move(clickX, clickY); await sleep(200); await host.mouse.down(); await sleep(60); await host.mouse.up();
  await sleep(3000);
  h = await dump(host); g = await dump(guest);
  console.log('AFTER NODE CLICK+3s host:', JSON.stringify(h));
  console.log('AFTER NODE CLICK+3s guest:', JSON.stringify(g));
  await sleep(6000);
  h = await dump(host); g = await dump(guest);
  console.log('AFTER NODE CLICK+9s host:', JSON.stringify(h));
  console.log('AFTER NODE CLICK+9s guest:', JSON.stringify(g));
  const chooserInfo = async (p) => p.evaluate(async () => {
    try {
      const LC = await System.import('chunks:///_virtual/levelController.ts'); const C = await System.import('chunks:///_virtual/Cards.ts');
      const c = LC.LevelPlay.component; const cd = C.Cards.component;
      let all = [];
      try { all = cc.director.getScene().getComponentsInChildren(C.Cards).map(x => ({ node: x.node && x.node.name, parent: x.node && x.node.parent && x.node.parent.name, laid: x.laid, cus: (x.CUs || []).length, max: x.maxSlotCount, cfs: (x.CFs || []).length, eq: x === cd, active: x.node && x.node.activeInHierarchy })); } catch (e) { all = ['err:' + e.message]; }
      return { chooseCardMode: LC.LevelPlay.chooseCardMode, thisLevelsID: LC.LevelPlay.thisLevelsID, lvl: c && c.levelNameString, max: cd && cd.maxSlotCount, laid: cd && cd.laid, cfs: (cd && cd.CFs || []).map(x => x.Type), seed: (cd && cd.seedChooser && cd.seedChooser.CFs || []).map(x => x.Type), startable: cd && cd.GameStartable && cd.GameStartable(), gameStarted: LC.LevelPlay.component && LC.LevelPlay.component.gameStarted, allCards: all };
    } catch (e) { return { err: String(e) }; }
  });
  console.log('CHOOSER host:', JSON.stringify(await chooserInfo(host)));
  console.log('CHOOSER guest:', JSON.stringify(await chooserInfo(guest)));
  // Host picks all 4 cards natively then letsRock; watch guest mirror
  const pick = await host.evaluate(async () => {
    const C = await System.import('chunks:///_virtual/Cards.ts'); const LC = await System.import('chunks:///_virtual/levelController.ts');
    const cd = C.Cards.component; const sleepMs = ms => new Promise(r => setTimeout(r, ms));
    const chosen = [];
    const seedList = (cd.seedChooser && cd.seedChooser.CFs || []).map(x => x.Type);
    const errs = [];
    for (const tp of seedList) {
      if (cd.CFs.length >= cd.maxSlotCount) break;
      try { cd.addCardByPlantTypeFromSeedbank(tp); chosen.push(tp); await sleepMs(280); } catch (e) { errs.push(tp + ': ' + (e && e.message)); }
    }
    const out = { chosen, errs, cfs: cd.CFs.map(x => x.Type), startable: cd.GameStartable(), laid: cd.laid, cus: cd.CUs.length, maxSlotCount: cd.maxSlotCount };
    return out;
  });
  console.log('PICK:', JSON.stringify(pick));
  await sleep(1200);
  console.log('CHOOSER guest after pick:', JSON.stringify(await chooserInfo(guest)));
  await sleep(400);
  await host.evaluate(async () => { const LC = await System.import('chunks:///_virtual/levelController.ts'); LC.LevelPlay.component.letsRock(); });
  await sleep(6500);
  h = await dump(host); g = await dump(guest);
  console.log('AFTER LETSROCK host:', JSON.stringify({ phase: h.phase, scene: h.scene, gameStarted: h.gameStarted, choosing: h.choosing, chosen: h.chosen, lvl: h.lvl }));
  console.log('AFTER LETSROCK guest:', JSON.stringify({ phase: g.phase, scene: g.scene, gameStarted: g.gameStarted, choosing: g.choosing, chosen: g.chosen, frozen: g.frozen }));
  await host.screenshot({ path: path.join(HERE, 'shots', 'probe-r4-host2.png') });
  await guest.screenshot({ path: path.join(HERE, 'shots', 'probe-r4-guest2.png') });
  console.log('--- host logs ---\n' + logs.host.slice(-25).join(''));
  console.log('--- guest logs ---\n' + logs.guest.slice(-25).join(''));
  console.log('--- relay logs ---\n' + logs.relay.slice(-12).join(''));
} catch (e) { console.log('PROBE ERROR:', e.stack || e); console.log('--- host logs ---\n' + logs.host.slice(-25).join('')); console.log('--- guest logs ---\n' + logs.guest.slice(-25).join('')); }
finally { try { await browser.close(); } catch { /* */ } relay.kill(); serve.kill(); }
