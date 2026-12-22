import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const COOP = fs.readFileSync(new URL('../adapters/pvz2-gardendless/web/coop.js', import.meta.url), 'utf8');
const PROV = fs.readFileSync(new URL('../scripts/provision-pvz2-gardendless.mjs', import.meta.url), 'utf8');
function block(name) {
  const i = COOP.indexOf('function ' + name + '(');
  assert.ok(i >= 0, name + ' not found');
  const rest = COOP.slice(i);
  const end = rest.search(/\n}\n(?:async )?function /);
  return end > 0 ? rest.slice(0, end + 2) : rest.slice(0, 5000);
}

test('Round 25 mower snapshot: host scans lane.prjLayer for a launched mower after lane.mower is cleared', () => {
  const fn = block('hostFindMower');
  assert.match(fn, /lane\.mower/);
  assert.match(fn, /lane\.prjLayer/);
  assert.match(fn, /getComponent\(M\.LawnMower\)/);
  assert.match(fn, /launched:\s*true/);
  const build = block('buildSnapshot');
  assert.match(build, /hostFindMower\(M\.Square\?\.getLane\(l\)\)/);
  assert.match(build, /\(launched \|\| mw\.switching\) \? 'launch' : 'idle'/);
});

test('Round 25 mower guest mirror: native Trans animation is triggered, x follows the host target, extras are deduped', () => {
  const launch = block('guestLaunchMower');
  assert.match(launch, /mw\.__coopMowerLaunching = true/);
  assert.match(launch, /mw\.inLane\.mower = null/);
  assert.match(launch, /playAnimation\('Trans', 1 \/ 0\)/);
  const rec = block('reconcileMowers');
  assert.match(rec, /co\._mowerRefs\[m\.l\] = mw/);
  assert.match(rec, /if \(m\.st === 'launch'\)/);
  assert.match(rec, /mw\.__coopMowerTx = m\.x/);
  assert.match(rec, /co\._mowerEverHad\[m\.l\]/);
  assert.match(rec, /__coopMowerGone >= 2/);
  const smooth = block('smoothProjectileMirrors');
  assert.match(smooth, /co\._mowerRefs/);
  assert.match(smooth, /mw\.worldPositionX = mx \+ \(tx - mx\) \* 0\.35/);
  const dedupe = block('dedupeLaneMowers');
  assert.match(dedupe, /x\.c\.switching \|\| x\.c\.__coopMowerLaunching/);
  assert.match(dedupe, /x\.n\.destroy\(\)/);
  assert.match(COOP, /try \{ dedupeLaneMowers\(\); \} catch \(e\) \{ \/\* ignore \*\/ \}/);
  assert.match(COOP, /co\._mowerRefs = \{\}; co\._mowerEverHad = \{\};/);
});

test('Round 25 touch bridge: canvas touches become synthetic mouse events; raw touch/scroll/zoom/double-click stay suppressed', () => {
  const fn = block('installTouchBridge');
  assert.match(fn, /addEventListener\('touchstart'/);
  assert.match(fn, /addEventListener\('touchmove'/);
  assert.match(fn, /addEventListener\('touchend'/);
  assert.match(fn, /addEventListener\('touchcancel'/);
  assert.match(fn, /new MouseEvent\(type,/);
  assert.match(fn, /synth\('mousedown', lastX, lastY, 1\)/);
  assert.match(fn, /synth\('mousemove', lastX, lastY, 1\)/);
  assert.match(fn, /synth\('mouseup', lastX, lastY, 0\)/);
  assert.match(fn, /ev\.preventDefault\(\); ev\.stopImmediatePropagation\(\)/);
  assert.match(fn, /addEventListener\('gesturestart'/);
  assert.match(fn, /addEventListener\('dblclick'/);
  assert.match(COOP, /installTouchBridge\(\);/);
});

test('Round 25 mobile shell: touch viewport, responsive stage, touch-action and portrait hint are provisioned', () => {
  assert.match(PROV, /viewport-fit=cover/);
  assert.match(PROV, /touch-action:none/);
  assert.match(PROV, /@media \(pointer:coarse\) and \(max-width:1100px\),\(max-width:780px\)/);
  assert.match(PROV, /#pvz2-shell \.pz-panel\{display:none\}/);
  assert.match(PROV, /#pvz2-shell \.pz-rotate-hint\{display:block\}/);
  assert.match(PROV, /id="pz-rotate-hint"/);
  assert.match(PROV, /100dvh/);
  assert.match(PROV, /orientation:portrait/);
});

test('Round 25 native event safety: Character.soundEventListener tolerates entities without an inLnC cell (mower fall event)', () => {
  assert.match(COOP, /Character\.prototype\.soundEventListener|CSp = M\.Character && M\.Character\.prototype/);
  assert.match(COOP, /if \(!this \|\| !this\.inLnC \|\| \(this\.inLnC\.node && !this\.inLnC\.node\.isValid\)\) return;/);
  assert.match(COOP, /soundEventListener null-inLnC guard installed/);
});

test('Round 25 DragonBones event safety: mirrors silence body.db too, mower filters only SOUND_EVENT and keeps switchingFalse', () => {
  const sil = block('silenceMirrorDb');
  assert.match(sil, /ent\.body && ent\.body\.db/);
  assert.match(sil, /db\.dispatchDBEvent = function \(\) \{/);
  const guard = block('guardMowerSoundEvents');
  assert.match(guard, /mw\.body && mw\.body\.db/);
  assert.match(guard, /\/sound\/i\.test\(String\(tp\)\)/);
  assert.match(guard, /return orig\.apply\(this, arguments\)/);
  assert.match(COOP, /guardMowerSoundEvents\(mw\);/);
  assert.match(COOP, /guardMowerSoundEvents\(keep\.c\);/);
});

test('Round 27: custom DOM ghost is gone; peer held plant uses the original native plantDIS ghost (all pointer types)', () => {
  const rr = block('renderRemoteCursor');
  assert.match(rr, /updateRemotePlantGhost\(c\);/);
  assert.ok(!COOP.includes('coop-remote-ghost-icon'), 'custom glyph ghost removed');
  assert.ok(!PROV.includes('#coop-remote-ghost{width:58px!important'), 'obsolete custom ghost CSS removed from provision? no-op check');
  const ng = block('updateRemotePlantGhost');
  assert.match(ng, /getPlantEnumWithPropByPlantTypes\(h\.t\)/);
  assert.match(ng, /loadPlantsInCard\(en\.id, false, spf\.RES\)/);
  // Round 35: remote ghost is created under the cell's ghostPoint like native LnC.plantGhost
  // and no longer gets a faint Color alpha override.
  assert.match(ng, /ghostPoint/);
  assert.match(ng, /playIdle\(0, 0\)/);
  assert.match(ng, /timeScale = 0/);
  assert.ok(!/255, 255, 255, 155/.test(ng), 'no faint alpha tint on remote native ghost');
});
