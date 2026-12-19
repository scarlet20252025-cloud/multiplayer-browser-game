// One-off probe: why does entering lostcity5 get stuck at the seed chooser?
// Usage: node local/pvz2-gardendless/dev/probe-lostcity.mjs [levelId]
import { spawn } from 'child_process';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const LEVEL = process.argv[2] || 'lostcity5';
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
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const p = await ctx.newPage();
  p.on('console', m => { const t = m.text(); if (/^\[coop\]/.test(t) || m.type() === 'error') logs.push(`${m.type()}: ${t.slice(0, 260)}`); });
  p.on('pageerror', e => logs.push('PAGEERROR: ' + String(e).slice(0, 300)));
  const q = new URLSearchParams({ seat: '0', room: 'probe', level: LEVEL, names: 'H|G', coopws: `ws://127.0.0.1:${relayPort}/` });
  await p.goto(`http://127.0.0.1:${servePort}/?${q}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  const t0 = Date.now(); let last = null;
  // Phase 1: only read window.__coop.state() (never System.import before the game bundle is registered).
  while (Date.now() - t0 < 60000) {
    last = await p.evaluate(() => { if (!window.__coop) return { no: true }; const s = window.__coop.state(); return { phase: s.phase, ready: s.ready, scene: s.scene, err: s.error, warnings: s.warnings }; });
    if (last && (last.phase === 'chooser' || last.phase === 'started' || last.phase === 'error')) break;
    await sleep(400);
  }
  // Phase 2: inspect level/cards internals from the in-game instance.
  if (last && last.phase === 'chooser') {
    await sleep(1500);
    const extra = await p.evaluate(async () => {
      try {
        const LC = await System.import('chunks:///_virtual/levelController.ts'); const c = LC.LevelPlay.component;
        const C = await System.import('chunks:///_virtual/Cards.ts'); const cd = C.Cards.component;
        if (!c || !cd) return { no: true };
        return {
          lvlName: c.levelNameString, nameLabel: c.levelNameLabel?.string, descLabel: c.levelDescriptionLabel?.string,
          objActive: !!c.levelObjectiveShower?.node?.active, objFaded: !!c.levelObjectiveShower?.faded,
          intro: !!c.isIntroNarrating, chooseCardMode: LC.LevelPlay.chooseCardMode, maxSlotCount: cd.maxSlotCount, laid: cd.laid, cfCount: cd.CFs?.length, preset: (cd.CFs || []).map(x => x && x.Type),
          seedCFs: (cd.seedChooser?.CFs || []).map(x => x && x.Type), seedChooserActive: cd.seedChooser?.node?.active,
          startable: (() => { try { return cd.GameStartable ? cd.GameStartable() : 'n/a'; } catch (e) { return String(e); } })(),
          started: c.gameStarted, scene: cc.director.getScene().name, thisLevelsID: (await System.import('chunks:///_virtual/Levels.ts')).Levels ? 'has' : 'no',
          cardsNodeActive: cd.node?.active, cardsEnabled: cd.enabled,
        };
      } catch (e) { return { err: String(e) }; }
    });
    last.extra = extra;
  }
  console.log('STATE:', JSON.stringify(last, null, 1));
  console.log('LOGS:\n' + logs.join('\n'));
  await p.screenshot({ path: path.join(HERE, 'shots', 'probe-' + LEVEL + '.png') });
} finally { try { await browser.close(); } catch { /* */ } relay.kill(); serve.kill(); }
