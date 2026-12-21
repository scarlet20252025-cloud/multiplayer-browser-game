import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const COOP = fs.readFileSync(new URL('../adapters/pvz2-gardendless/web/coop.js', import.meta.url), 'utf8');
const MONITOR = fs.readFileSync(new URL('../adapters/pvz2-gardendless/web/boot-monitor.js', import.meta.url), 'utf8');

test('host snapshot carries progress bars and guest mirrors active/fill/head/flags', () => {
  assert.match(COOP, /progActive, progFlags, progWaves, cdActive, cdPct, bghActive, bghPct, bossActive, bossPct/);
  assert.match(COOP, /function applyGuestProgressBars\(snap\)/);
  assert.match(COOP, /bar\.node\.active = wantActive/);
  assert.match(COOP, /flags\[i\]\.node\.active = i >= hideN/);
  assert.match(COOP, /cd\.node\.active = !!snap\.cdActive/);
  assert.match(COOP, /function smoothGuestProgress\(\)/);
  assert.match(COOP, /smoothGuestProgress\(\);\s*\n\}/);
});

test('guest cheat add buttons forward to host; host broadcasts cheatFx; guest plays FX', () => {
  assert.match(COOP, /SunCount\.prototype/);
  assert.match(COOP, /SunCount\.prototype[\s\S]{0,600}__coopCheatPatch/);
  assert.match(COOP, /sendIntent\('cheat', \{ cheat: 'sun', delta \}\)/);
  assert.match(COOP, /sendIntent\('cheat', \{ cheat: 'plantfood', delta: 1 \}\)/);
  assert.match(COOP, /t: 'cheatFx', kind: 'sun'/);
  assert.match(COOP, /t: 'cheatFx', kind: 'plantfood'/);
  assert.match(COOP, /if \(m\.t === 'cheatFx'\)/);
  assert.match(COOP, /async function playGuestCheatFx\(kind, delta\)/);
  assert.match(COOP, /kind === 'sun'[\s\S]{0,400}playCheatAdd/);
  assert.match(COOP, /kind === 'plantfood'[\s\S]{0,700}Game_PlantFoodCollect/);
});

test('freeze watchdog records errors/WebGL loss and never auto-reloads: manual overlay, focus guard and in-place resume', () => {
  assert.match(COOP, /function installFreezeWatchdog\(\)/);
  assert.match(COOP, /function freezeWatchTick\(\)/);
  assert.match(COOP, /getTotalFrames/);
  assert.match(COOP, /webglcontextlost/);
  assert.match(COOP, /webglcontextrestored/);
  assert.match(COOP, /lastPageError/);
  assert.match(COOP, /document\.hasFocus\(\)/);
  assert.match(COOP, /auto resume/);
  assert.match(COOP, /showFreezeOverlay\(diag\)/);
  assert.match(COOP, /pz-coop-freeze-reload/);
  assert.match(COOP, /pz-coop-freeze-wait/);
  assert.doesNotMatch(COOP, /pvz2_freeze_reload_at/);
  const tick = COOP.match(/function freezeWatchTick\(\)[\s\S]*?\n\}/);
  assert.ok(tick, 'freezeWatchTick not found');
  assert.doesNotMatch(tick[0], /location\.reload/);
  assert.match(COOP, /setInterval\(\(\) => \{ try \{ if \(Date\.now\(\) - \(freezeWatch\._rafAt \|\| 0\) > 1200\) freezeWatchTick\(\); \}/);
  assert.match(COOP, /installFreezeWatchdog\(\);/);
});

test('mirror animations play one pass and only replay looping states reported again after the clip ends', () => {
  const applyEx = COOP.match(/function applyAnimEx\(e, animName, animT\)[\s\S]*?\n\}/);
  assert.ok(applyEx, 'applyAnimEx not found');
  assert.match(applyEx[0], /e\.db\.playAnimation\(animName, 1\)/);
  assert.doesNotMatch(applyEx[0], /1 \/ 0/);
  assert.match(COOP, /function maintainMirrorAnim\(ent\)/);
  assert.match(COOP, /let arm = ent\.db\.armature;/);
  assert.match(COOP, /if \(typeof arm === 'function'\) arm = arm\.call\(ent\.db\)/);
  assert.match(COOP, /\(ent\.__coopAnimLastSnapAt \|\| 0\) > ent\.__coopAnimEndedAt/);
  assert.match(COOP, /const oneShotClip = \/\^\(Shoot\|Plant\|AbsorbStart\|Death\|Die\)/);
  assert.match(COOP, /if \(oneShotClip\) return;/);
  assert.match(COOP, /if \(\(ent\.__coopAnimLastSnapAt \|\| 0\) > ent\.__coopAnimEndedAt\)/);
  assert.match(COOP, /maintainMirrorAnim\(ent\)/);
});

test('boot monitor ignores fullscreen/generic unhandled rejections and binds retry controls on paint', () => {
  assert.match(MONITOR, /quietFullscreen\(window\.Document && Document\.prototype/);
  assert.match(MONITOR, /quietFullscreen\(window\.Element && Element\.prototype/);
  assert.match(MONITOR, /addEventListener\('unhandledrejection'[\s\S]{0,1600}s\.lastRejection/);
  assert.doesNotMatch(MONITOR, /addEventListener\('unhandledrejection'[\s\S]{0,1600}s\.fail\(/);
  assert.match(MONITOR, /if \(!s\._bound\) \{\s*\n\s*var rb0 = el\('pz-loading-retry'\)/);
});
