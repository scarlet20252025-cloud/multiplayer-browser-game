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

test('Round 29 freeze root: Zombie.soundEventListener null-inLnC guard and ArmatureDisplay.dispatchDBEvent try/catch', () => {
  assert.match(COOP, /__coopZombieSoundGuard/);
  assert.match(COOP, /ZP0\.soundEventListener = function \(t\)/);
  assert.match(COOP, /!this\.inLnC \|\| \(this\.inLnC\.node && !this\.inLnC\.node\.isValid\)\) return/);
  assert.match(COOP, /__coopSafeDispatch/);
  assert.match(COOP, /DragonBones event ignored \(main loop protected\)/);
  const tick = block('freezeWatchTick');
  assert.match(tick, /const focused = \(\(\) =>/);
});

test('Round 29 host chooser race: guest ready latches full deck, partial guestDeck ignored, host closes seed chooser after start', () => {
  assert.match(block('handleGuestDeck'), /host ignored partial guestDeck/);
  assert.match(COOP, /!c0\.gameStarted && !deckState\.guestReady && !co\._guestTransitioning && !state\.guestStarting/);
  const watcher = block('sceneWatcherTick');
  assert.match(watcher, /_chooserCloseAt/);
  assert.match(watcher, /cardsUi\.pullSeedBank\(true\)/);
  assert.match(watcher, /scNode\.active = false/);
});

test('Round 29 Snow/Toss exact segment, sun confirmation, projectile pop splat', () => {
  const hp = block('hostProcessTossLine');
  assert.match(hp, /\(\(Number\(pf\.index\) \| 0\) !== 2 && \(Number\(pf\.index\) \| 0\) !== 1\)/);
  assert.match(hp, /if \(\(Number\(pf\.index\) \| 0\) === 2/);
  assert.match(hp, /tombPool/);
  assert.match(COOP, /sendFrame\(\{ t: 'intentResult', seq, kind: 'collectSun'/);
  assert.match(COOP, /if \(m\.kind === 'collectSun'\) \{/);
  assert.match(COOP, /intentResult', seq, kind: 'collectSun'/);
  assert.match(COOP, /sun not ready/);
  const dm = block('destroyMirror');
  assert.match(dm, /projectile pop id=/);
  assert.match(dm, /e\.playParticle\(\)/);
});

test('Round 29 missing animations: deathAnims hold, produceFx, explosion plant body hold, plant reconcile order', () => {
  const hook = block('installDeathFxHooks');
  assert.match(hook, /hostDeathAnims/);
  assert.match(hook, /__coopSkipDeathAnim/);
  assert.match(COOP, /function installPlantFxHooks/);
  assert.match(COOP, /hostProduceFx/);
  const apply = block('applySnapshot');
  assert.match(apply, /guest death queued id=/);
  assert.match(apply, /guest death start id=/);
  assert.match(apply, /guest produce animation id=/);
  assert.match(apply, /__coopHoldAnimUntil/);
  assert.match(apply, /plant reconcile must run AFTER explosion\/death FX marking/);
  assert.match(COOP, /guest plant death anim id=/);
  assert.match(block('installPlantFxHooks'), /hostPlantDeaths/);
  assert.match(block('applySnapshot'), /plantDeathDone/);
  assert.match(block('reconcileList'), /deadEnt\.__coopHoldUntil/);
});

test('Round 29b: guest mirror zombies sanitize groan arrays and CharacterManager.playZombieGroan is guarded so audio nulls cannot stop the main loop', () => {
  assert.match(COOP, /if \(!Array\.isArray\(ent\.groanSound\)\) ent\.groanSound = \[\];/);
  assert.match(COOP, /if \(!Array\.isArray\(ent\.groanAudioNames\)\) ent\.groanAudioNames = \[\];/);
  const guard = block('installGuards');
  assert.match(guard, /CharacterManager && M\.CharacterManager\.prototype/);
  assert.match(guard, /__coopGroanGuard/);
  assert.match(guard, /if \(ROLE === 'guest' && state\.frozen\) return;/);
});
