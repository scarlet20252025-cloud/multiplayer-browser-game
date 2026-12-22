import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const COOP = fs.readFileSync(new URL('../adapters/pvz2-gardendless/web/coop.js', import.meta.url), 'utf8');
function block(name) {
  const i = COOP.indexOf('function ' + name + '(');
  assert.ok(i >= 0, name + ' not found');
  const rest = COOP.slice(i);
  const end = rest.search(/\n}\n(?:async )?function /);
  return end > 0 ? rest.slice(0, end + 2) : rest.slice(0, 6000);
}

test('Round 27 native plant ghost: real plantDIS prefab, original ghost layer, idle static pose, translucent; no DOM ghost', () => {
  const fn = block('updateRemotePlantGhost');
  assert.match(fn, /getPlantEnumWithPropByPlantTypes\(h\.t\)/);
  assert.match(fn, /loadPlantsInCard\(en\.id, false, spf\.RES\)/);
  assert.match(fn, /loaded\.plantDIS/);
  // Round 35: native ghostPoint parent and no alpha override (host preview must match guest).
  assert.match(fn, /ghostPoint/);
  assert.match(fn, /playIdle\(0, 0\)/);
  assert.match(fn, /timeScale = 0/);
  assert.match(fn, /ac\.readCostumeByType\(h\.t\)/);
  assert.ok(!/255, 255, 255, 155/.test(fn), 'no faint alpha tint on remote native ghost');
  assert.ok(!COOP.includes('coop-remote-ghost-icon'));
  assert.match(block('renderRemoteCursor'), /updateRemotePlantGhost\(c\);/);
});

test('Round 27 host preview ghost pile fix: reset on power start/end, async race de-dup, snapshot normalization', () => {
  assert.match(block('resetLawnGhostState'), /cell\.indexPoint = 0/);
  const norm = block('normalizeLawnGhosts');
  assert.match(norm, /gp\.children\.length/);
  assert.match(norm, /kids = gp\.children\.slice\(0, n - 1\)/);
  assert.match(norm, /c\.indexPoint !== 1/);
  assert.match(block('hostPowerIntent'), /resetLawnGhostState\(\)/);
  assert.match(block('hostPowerBroadcastTick'), /resetLawnGhostState\(\)/);
  assert.match(block('hostTickSnapshot'), /normalizeLawnGhosts\(\)/);
});

test('Round 27 sky sun sync: snapshot includes Dropping-layer suns not yet in sunPool, keeps flying collected suns', () => {
  const build = block('buildSnapshot');
  assert.match(build, /hostAllDrops\(\)/);
  assert.match(build, /d\.kind !== 'sun'/);
  assert.match(build, /fly: true|fly: !!s\.collected/);
  assert.match(build, /sunSeen\.add\(d\.id\)/);
});

test('Round 27 ash/electric death FX: host playAsh hook records effects, guest replays native ZombieAshParticle with Shock + shockRGB and clears armor', () => {
  const hook = block('installDeathFxHooks');
  assert.match(hook, /ZP\.playAsh/);
  assert.match(hook, /state\.hostAshFx/);
  assert.match(hook, /electric: !!electric/);
  assert.match(hook, /rgb: Number\(rgb\) \|\| 0/);
  assert.match(hook, /__coopArmorDeathHook/);
  const guest = block('guestPlayZombieAsh');
  assert.match(guest, /z\.zombieAshParticle_/);
  assert.match(guest, /playAsh\(\)/);
  assert.match(guest, /playAnimation\('Shock', 2\)/);
  assert.match(guest, /TotalRGB/);
  const apply = block('applySnapshot');
  assert.match(apply, /snap\.ashFx/);
  assert.match(apply, /guestPlayZombieAsh\(z, fx\)/);
  assert.match(block('buildSnapshot'), /ashFx/);
  assert.match(COOP, /armors: \[\] \}\);/);
});

test('Round 32 plant food mirror: snapshot food flag; guest uses pure-visual foodLight/body start/end (no native food()/foodEnd side effects)', () => {
  assert.match(COOP, /food: !!p\.fooding/);
  const up = block('updatePlantMirror');
  assert.match(up, /const wantFood = !!p\.food/);
  assert.match(up, /guestPlantFoodVisualStart\(ent\)/);
  assert.match(up, /guestPlantFoodVisualEnd\(ent\)/);
  assert.doesNotMatch(up, /ent\.food\(true\)/);
  assert.doesNotMatch(up, /ent\.foodEnd\(\)/);
  const start = block('guestPlantFoodVisualStart');
  assert.match(start, /Particle\.foodLight/);
  assert.match(start, /ent\.body\.setParent\(layer, true\)/);
  assert.match(start, /fooding = true/);
  assert.match(block('guestPlantFoodVisualEnd'), /ent\.body\.setParent\(ent\.node, true\)/);
});

test('Round 27 projectile smoothness: fresh netId per shot, velocity extrapolation, infinite playTimes -1', () => {
  const hook = block('installPowerupPatches');
  assert.match(hook, /commonShot\.characterOnEnable/);
  assert.match(hook, /this\.__netId = 0/);
  assert.match(hook, /ent\.__netId = 0/);
  assert.match(block('applyAnim'), /playAnimation\(animName, -1\)/);
  assert.match(block('captureMirrorSnapVel'), /__coopVx/);
  const pred = block('predictedPositionStep');
  assert.match(pred, /ent\.worldPositionX = nx/);
  const smooth = block('smoothProjectileMirrors');
  assert.match(smooth, /predictedPositionStep\(ent, tx, ty, tz, frameDt/);
  assert.match(block('updateProjectileMirror'), /captureMirrorSnapVel\(ent, p\.x, p\.y, false\)/);
});

test('Round 27 Toss: host processes exact received drag segment (start + tossUpdate) so crossing segment is not lost', () => {
  const proc = block('hostProcessTossLine');
  assert.match(proc, /pf\.index\) \| 0\) !== 2/);
  assert.match(proc, /judgeCrossLine/);
  assert.match(proc, /pf\.powerUpStart\(\)/);
  assert.match(proc, /pf\.tossUpdate\(0\.016\)/);
  const intent = block('hostPowerIntent');
  assert.match(intent, /setMousePowerState\(m\); try \{ hostProcessTossLine\(pf\)/);
});

test('Round 27 world map guest safety: follow waits for !isBusy and valid WMSlot before retrying switchWM; no aggressive unload/teardown calls', () => {
  const match = block('guestSceneMatches');
  assert.ok(!/isBusy/.test(match), 'busy map must not be treated as a scene mismatch during normal transitions');
  const apply = block('guestApplyHostScene');
  assert.match(apply, /wmBusyNow/);
  assert.match(apply, /slotOk/);
  assert.match(apply, /wmComp\.WMSlot && wmComp\.WMSlot\.node/);
  assert.match(apply, /if \(cur !== wantWM\) wmComp\.switchWM\(wantWM\)/);
  assert.ok(!/wmComp\.unloadWM\(\)/.test(apply), 'no forced unloadWM during transitions');
  assert.match(block('preloadCurrentWorldMap'), /cc\.resources\.preload/);
});


test('Round 28 world map native wait: no forced mainScene re-entry (prevents loadWM _prefab/WMSlot race); waits up to 15s and guards WMSlot before switchWM', () => {
  const apply = block('guestApplyHostScene');
  assert.match(apply, /15000, 'guest worldmap initialized'/);
  assert.ok(!COOP.includes('guest worldmap not initialized after enter'), 'no forced mainScene re-entry after world map enter');
  assert.match(apply, /slotOk/);
  assert.match(apply, /guest worldmap component uninitialized \(WMSlot null\)/);
});
