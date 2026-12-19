// Round-6 probe: serve the provisioned package (with #pvz2-shell) from a static server,
// boot host(1440x900)+guest(1000x760), dump shell DOM/geometry/fullscreen baseline.
// Usage: node local/pvz2-gardendless/dev/probe-r6-shell.mjs [pkgDir]
import { spawn } from 'child_process';
import net from 'net';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = process.argv[2] || 'C:/Users/63526/AppData/Local/Temp/pvz2-gardendless-r6-pkg';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const waitLine = (child, re, ms, label) => new Promise((res, rej) => { let b = ''; const t = setTimeout(() => { cleanup(); rej(new Error('timeout ' + label + ' ' + b.slice(-200))); }, ms); const on = d => { b += d; if (re.test(b)) { cleanup(); res(); } }; const onExit = c => { cleanup(); rej(new Error(label + ' exited ' + c)); }; function cleanup() { clearTimeout(t); child.stdout.off('data', on); child.stderr.off('data', on); child.off('exit', onExit); } child.stdout.on('data', on); child.stderr.on('data', on); child.on('exit', onExit); });
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm', '.bin': 'application/octet-stream', '.cconb': 'application/octet-stream', '.xml': 'application/xml', '.html': 'text/html; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.fnt': 'text/plain', '.atlas': 'text/plain', '.plist': 'application/xml' };
function startStatic(root, port) {
  const server = http.createServer((req, res) => {
    try {
      const u = new URL(req.url, 'http://x');
      let rel = decodeURIComponent(u.pathname);
      if (rel === '/') rel = '/index.html';
      const file = path.join(root, rel);
      if (!file.startsWith(root)) { res.writeHead(403); return res.end('forbidden'); }
      fs.stat(file, (err, st) => {
        if (err || !st.isFile()) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('404 ' + rel); }
        res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'content-length': st.size, 'cache-control': 'no-store' });
        fs.createReadStream(file).pipe(res);
      });
    } catch (e) { res.writeHead(500); res.end('err'); }
  });
  return new Promise((res) => server.listen(port, '127.0.0.1', () => res(server)));
}
const relayPort = await freePort(), servePort = await freePort();
const relay = spawn(process.execPath, [path.join(HERE, 'relay.mjs'), String(relayPort), '--host', '127.0.0.1'], { cwd: HERE });
await waitLine(relay, /coop relay listening/, 8000, 'relay');
const server = await startStatic(path.resolve(PKG), servePort);
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server', '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
const mk = async (seat, viewport, names) => {
  const ctx = await browser.newContext({ viewport });
  const p = await ctx.newPage(); const key = seat === 0 ? 'host' : 'guest';
  p.on('console', m => { const t = m.text(); if (/^\[coop\]/.test(t) || m.type() === 'error') console.log(key + ':', m.type(), t.slice(0, 220)); });
  p.on('pageerror', e => console.log(key + ' PAGEERROR:', String(e && e.stack || e).slice(0, 500)));
  p.on('response', r => { if (r.status() >= 400) console.log(key + ' BADRESP:', r.status(), r.url().slice(0, 160)); });
  const q = new URLSearchParams({ seat: String(seat), room: 'r6probe', names: names || '向日葵队长|豌豆射手', coopws: `ws://127.0.0.1:${relayPort}/` });
  await p.goto(`http://127.0.0.1:${servePort}/?${q}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  return p;
};
const host = await mk(0, { width: 1440, height: 900 }), guest = await mk(1, { width: 1000, height: 760 });
const waitEval = async (p, fn, ms, label, step = 250) => { const t0 = Date.now(); let last = null; while (Date.now() - t0 < ms) { try { const v = await p.evaluate(fn); last = v; if (v) return v; } catch (e) { last = String(e); } await sleep(step); } throw new Error('timeout ' + label + ' last=' + JSON.stringify(last).slice(0, 300)); };
try {
  const t0 = Date.now();
  await Promise.all([
    waitEval(host, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 120000, 'host menu', 300),
    waitEval(guest, () => window.__coop && window.__coop.ready === true && window.__coop.state().phase === 'menu', 120000, 'guest menu', 300),
  ]);
  console.log('BOOT ms', Date.now() - t0);
  const geom = (p) => p.evaluate(() => {
    const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }; };
    const cs = (el) => { if (!el) return null; const s = getComputedStyle(el); return { display: s.display, position: s.position, bg: s.backgroundColor, bgImg: s.backgroundImage.slice(0, 80), color: s.color, border: s.border, radius: s.borderRadius, z: s.zIndex, pe: s.pointerEvents }; };
    const ids = ['pvz2-shell', 'pz-stage', 'GameDiv', 'GameCanvas', 'pz-players', 'pz-actions', 'pz-hud-slot', 'pz-nav', 'pz-copy-invite', 'pz-fullscreen', 'pvz2-return-lobby', 'coop-hud', 'coop-status', 'coop-debug', 'coop-debug-btn', 'coop-restart-btn', 'coop-level-btn', 'coop-conn-text', 'pz-level-text', 'pz-room-code', 'coop-cursor-layer', 'coop-remote-cursor', 'coop-level-panel', 'coop-offline-overlay', 'pvz2-ended-overlay', 'coop-toast', 'pz-banner'];
    const out = { win: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio }, bodyBg: getComputedStyle(document.body).backgroundImage.slice(0, 120), shell: !!document.getElementById('pvz2-shell'), els: {} };
    for (const id of ids) { const el = document.getElementById(id); out.els[id] = el ? { rect: r(el), css: cs(el), parent: el.parentElement && (el.parentElement.id || el.parentElement.className), text: (el.textContent || '').slice(0, 60) } : null; }
    out.players = [...document.querySelectorAll('#pz-players .pz-player, #pz-players > *')].map(el => ({ cls: el.className, text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80), html: el.innerHTML.slice(0, 200) }));
    const cv = document.querySelector('#pz-stage canvas') || document.querySelector('canvas');
    out.canvas = cv ? r(cv) : null;
    out.stage = r(document.getElementById('pz-stage'));
    out.pageScroll = { sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight, cw: document.documentElement.clientWidth, ch: document.documentElement.clientHeight };
    return out;
  });
  console.log('HOST GEOM:', JSON.stringify(await geom(host), null, 1).slice(0, 5500));
  console.log('GUEST GEOM:', JSON.stringify(await geom(guest), null, 1).slice(0, 2500));
  await host.screenshot({ path: path.join(HERE, 'shots', 'probe-r6-host.png') });
  await guest.screenshot({ path: path.join(HERE, 'shots', 'probe-r6-guest.png') });
  // test fullscreen via #pz-fullscreen click
  const fsBtn = await host.evaluate(() => { const el = document.getElementById('pz-fullscreen'); if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2), text: el.textContent }; });
  console.log('fsBtn:', JSON.stringify(fsBtn));
  if (fsBtn) {
    await host.mouse.move(fsBtn.x, fsBtn.y); await sleep(120); await host.mouse.down(); await sleep(60); await host.mouse.up();
    await sleep(900);
    const fs = await host.evaluate(() => ({ fsEl: document.fullscreenElement && (document.fullscreenElement.id || document.fullscreenElement.tagName), stage: (() => { const e = document.getElementById('pz-stage'); const b = e.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }; })(), cv: (() => { const e = document.querySelector('#pz-stage canvas') || document.querySelector('canvas'); const b = e.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }; })(), btn: document.getElementById('pz-fullscreen')?.textContent, win: { w: innerWidth, h: innerHeight } }));
    console.log('FULLSCREEN STATE:', JSON.stringify(fs));
    await host.screenshot({ path: path.join(HERE, 'shots', 'probe-r6-host-fs.png') });
    // exit via button
    await host.mouse.move(fsBtn.x, fsBtn.y); await sleep(120); await host.mouse.down(); await sleep(60); await host.mouse.up();
    await sleep(900);
    console.log('AFTER EXIT:', JSON.stringify(await host.evaluate(() => ({ fsEl: document.fullscreenElement && document.fullscreenElement.id, stage: (() => { const b = document.getElementById('pz-stage').getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height) }; })(), btn: document.getElementById('pz-fullscreen')?.textContent }))));
  }
  // cursor baseline: move guest mouse inside guest canvas
  const gcv = await guest.evaluate(() => { const b = (document.querySelector('#pz-stage canvas') || document.querySelector('canvas')).getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; });
  console.log('guest canvas:', JSON.stringify(gcv));
  await guest.mouse.move(gcv.x + gcv.w * 0.72, gcv.y + gcv.h * 0.35, { steps: 4 });
  await sleep(600);
  console.log('HOST cursor after guest move:', JSON.stringify(await host.evaluate(() => { const el = document.getElementById('coop-remote-cursor'); const b = el && el.getBoundingClientRect(); const cv = (document.querySelector('#pz-stage canvas') || document.querySelector('canvas')).getBoundingClientRect(); return { stateCursor: window.__coop.state().cursor, el: b ? { left: Math.round(b.left), top: Math.round(b.top), display: getComputedStyle(el).display } : null, canvas: { l: Math.round(cv.left), t: Math.round(cv.top), w: Math.round(cv.width), h: Math.round(cv.height) }, win: { w: innerWidth, h: innerHeight }, expectCanvas: { x: Math.round(cv.left + 0.72 * cv.width), y: Math.round(cv.top + 0.35 * cv.height) } }; })));
} catch (e) { console.log('PROBE ERROR', e.stack || e); }
finally { try { await browser.close(); } catch { /* */ } relay.kill(); server.close(); }
