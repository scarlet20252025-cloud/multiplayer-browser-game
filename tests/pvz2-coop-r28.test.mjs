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

test('Round 28 animation playhead activity: one-shot Grow/Spawn/Charging hold final pose, drift re-asserts host clip', () => {
  const build = block('buildSnapshot');
  assert.match(build, /anim: animNameOf\(p\), animT: animTimeOf\(p\), food: !!p\.fooding/);
  assert.match(build, /anim: animNameOf\(z\), animT: animTimeOf\(z\)/);
  const ap = block('applyAnimEx');
  assert.match(ap, /__coopHostAnimT/);
  assert.match(ap, /progressed = hasT/);
  assert.match(ap, /drifted = !!\(actualName && actualName !== animName\)/);
  assert.match(ap, /if \(nameChanged \|\| drifted\)/);
  assert.match(block('maintainMirrorAnim'), /Grow\|Activate\|Charging\|Explode/);
  assert.match(block('maintainMirrorAnim'), /__coopHostAnimActive === false\) return/);
});

test('Round 28 explosion FX mirror: hooks spudow/spudow3x3/cherry, snapshot explosions, guest spawns native Particles prefabs', () => {
  assert.match(COOP, /'Particles'/);
  assert.match(COOP, /M\.Particle = ns\.Particles/);
  const hook = block('installExplosionFxHooks');
  assert.match(hook, /explodeSqudow1x1', 'spudow'/);
  assert.match(hook, /explodeSpudow3x3', 'spudowPrimal'/);
  assert.match(hook, /explodeCherry3x3', 'cherry'/);
  assert.match(hook, /state\.hostExplosions\.push/);
  const guest = block('guestPlayExplosionFx');
  assert.match(guest, /P\.explosion \? P\.explosion\(fx\.cherry !== false\)/);
  assert.match(guest, /P\.spudowPrimal/);
  assert.match(guest, /P\.spudow \? P\.spudow\(\)/);
  assert.match(guest, /node\.scale = new cc\.Vec3\(0\.7, 0\.7, 0\.7\)/);
  assert.match(block('buildSnapshot'), /explosions = \(state\.hostExplosions/);
  assert.match(block('applySnapshot'), /guestPlayExplosionFx\(ex\)/);
  assert.match(COOP, /installExplosionFxHooks\(\)/);
});

test('Round 28 guest armor mirror never calls native throwAllArmors (no dropped hats left on lawn)', () => {
  const upd = block('updateZombieMirror');
  assert.ok(!COOP.includes("typeof ent.throwAllArmors === 'function'"), 'guest mirror must not spawn native armor drops');
  assert.match(upd, /Round 28: NEVER call native ent\.throwAllArmors/);
  assert.match(upd, /for \(const a of cur\) \{ if \(a && a\.node && a\.node\.isValid\)/);
  assert.match(upd, /ent\.armors = \[\]/);
});

test('Round 28 guest pause cleanup when host leaves battle (pause screen/paused cleared before world map follow)', () => {
  const apply = block('guestApplyHostScene');
  assert.match(apply, /Round 28: if the host exits from the pause menu/);
  assert.match(apply, /uiP0\.paused && typeof M\.UI\.prototype\.pauseMenu === 'function'/);
  assert.match(apply, /uiP0\.paused = false/);
  assert.match(apply, /uiP0\.pauseScreen\.node\.active = false/);
  assert.match(apply, /connState\.hostPaused = false/);
  assert.match(apply, /setFrozen\(false\)/);
});

test('Round 28 plant mirror destruction mid plant-food finishes foodEnd/light cleanup; freeze detection no longer requires focus', () => {
  const dm = block('destroyMirror');
  assert.match(dm, /if \(e\.__coopFooding\) \{ try \{ guestPlantFoodVisualEnd\(e\); \} catch \(e2\)/);
  assert.doesNotMatch(dm, /e\.foodEnd\(\)/);
  assert.match(dm, /e\.foodLightParticle\.destroy/);
  const tick = block('freezeWatchTick');
  assert.ok(!/!focused/.test(tick), 'freeze detection should work for side-by-side unfocused guest window');
  assert.match(tick, /detection focus gate removed||Round 28/);
});
