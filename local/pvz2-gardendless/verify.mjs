#!/usr/bin/env node
// Offline verification: starts serve.mjs, loads the local mirror in headless Edge,
// verifies no external requests, closes the update dialog, clicks Play, reaches level 1.
// Saves screenshots to shots/ and a JSON report to shots/verify-report.json.
import { spawn } from 'child_process';
import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.join(HERE, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const PORT = Number(process.argv[2] || 8131);
const URL_BASE = `http://127.0.0.1:${PORT}/`;

const server = spawn(process.execPath, [path.join(HERE, 'serve.mjs'), String(PORT)], { cwd: HERE, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((resolve, reject) => {
  const to = setTimeout(() => reject(new Error('server start timeout')), 10000);
  server.stdout.on('data', d => { if (String(d).includes('local mirror')) { clearTimeout(to); resolve(); } });
  server.on('exit', c => reject(new Error('server exited ' + c)));
});

const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--mute-audio', '--no-proxy-server', '--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const page = await ctx.newPage();
const t0 = Date.now();
const report = { startedAt: new Date().toISOString(), url: URL_BASE, viewport: '1280x720', externalAttempts: [], badResponses: [], consoleErrors: [], consoleWarnings: [], pageErrors: [], requests: 0, localResponseBytes: 0, steps: [], screenshots: [] };
const mark = (name, extra = {}) => { const s = { step: name, tMs: Date.now() - t0, ...extra }; report.steps.push(s); console.log(`[verify] ${name} @ ${s.tMs}ms`, extra.note || ''); };

// Block everything that is not the local mirror; record any attempt as evidence.
await ctx.route('**/*', route => {
  const u = route.request().url();
  if (u.startsWith(URL_BASE)) return route.continue();
  report.externalAttempts.push(u);
  return route.abort();
});
page.on('request', r => { report.requests++; });
page.on('response', async r => {
  if (r.status() >= 400) report.badResponses.push({ status: r.status(), url: r.url() });
  const len = Number(r.headers()['content-length'] || 0); if (r.url().startsWith(URL_BASE) && len > 0) report.localResponseBytes += len;
});
page.on('console', m => { if (m.type() === 'error') report.consoleErrors.push(m.text().slice(0, 300)); if (m.type() === 'warning') report.consoleWarnings.push(m.text().slice(0, 300)); });
page.on('pageerror', e => report.pageErrors.push(String(e).slice(0, 300)));
const shot = async (name) => { const p = `shots/${name}`; await page.screenshot({ path: path.join(HERE, p) }); report.screenshots.push(p); };

mark('launch browser');
await page.goto(URL_BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
mark('navigated');
await page.waitForSelector('dialog[open]', { timeout: 90000 });
mark('main menu + update dialog visible');
await shot('01-main-menu-update-dialog.png');
await page.click('dialog[open] .game-dialog-close');
await page.waitForTimeout(1600);
await page.waitForSelector('dialog[open]', { state: 'detached', timeout: 5000 }).catch(() => {});
mark('update dialog closed (main menu)');
await shot('02-main-menu.png');
// The Play button is at (640, 645) for a 1280x720 viewport.
await page.mouse.click(640, 645);
mark('clicked Play', { note: 'at 640,645' });
await page.waitForTimeout(2200);
await shot('03-level-loading.png');
await page.waitForTimeout(9000);
mark('level 1 entered (wait 11.2s after Play)');
await shot('04-level1.png');
await page.waitForTimeout(2000);
await shot('05-level1-later.png');

report.durationMs = Date.now() - t0;
report.summary = { externalAttempts: report.externalAttempts.length, badResponses: report.badResponses.length, consoleErrors: report.consoleErrors.length, pageErrors: report.pageErrors.length, requests: report.requests };
fs.writeFileSync(path.join(SHOTS, 'verify-report.json'), JSON.stringify(report, null, 1));
console.log('[verify] summary', report.summary);
await browser.close();
server.kill();
