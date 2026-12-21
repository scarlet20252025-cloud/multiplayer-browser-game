import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const COOP = fs.readFileSync(new URL('../adapters/pvz2-gardendless/web/coop.js', import.meta.url), 'utf8');
function block(name) {
  const i = COOP.indexOf('function ' + name + '(');
  assert.ok(i >= 0, name + ' not found');
  // good enough for these top-level functions: take up to the next 1-space-indented "}\nfunction "
  const rest = COOP.slice(i);
  const end = rest.search(/\n}\n(?:async )?function /);
  return end > 0 ? rest.slice(0, end + 2) : rest.slice(0, 4000);
}

test('Round 24 perf: local pointermove reuses the cached canvas rect and never reads layout per event', () => {
  const fn = block('onLocalPointerMove');
  assert.match(fn, /let rect = cursor\._rect;/);
  assert.match(fn, /cursor\._rectAt/);
  assert.match(fn, /cursor\._canvas/);
  // the only getBoundingClientRect must sit behind the cache-miss branch
  const cacheGuard = fn.indexOf('if (!(rect && rect.width > 0');
  const gbr = fn.indexOf('getBoundingClientRect()');
  assert.ok(cacheGuard > 0 && gbr > cacheGuard);
});

test('Round 24 perf: held-item descriptor is cached and does not walk native sprites for unused texture URLs', () => {
  const fn = block('heldDescriptor');
  assert.match(fn, /co\._heldDesc/);
  assert.match(fn, /co\._heldSig/);
  assert.ok(!/sfsToUrl\(/.test(fn), 'heldDescriptor must not traverse sfsToUrl');
  assert.ok(!/cardIconFor\(/.test(fn), 'heldDescriptor must not call cardIconFor');
  assert.match(COOP, /held: vis \? held : null/);
});

test('Round 24 perf: mirror animation maintenance is throttled and skips one-shot clips', () => {
  const fn = block('maintainMirrorAnim');
  assert.match(fn, /const oneShotClip = \/\^\(Shoot\|Plant\|AbsorbStart\|Death\|Die\|Grow\|Activate\|Charging\|Explode\|Spawn/i);
  assert.match(fn, /if \(oneShotClip\) return;/);
  assert.match(fn, /__coopAnimCheckAt/);
  assert.match(fn, /< 80\) return/);
});

test('Round 24 perf: snapshots omit unused animT, dedupe with seq/gt/hash neutralised, and heartbeat every 500ms', () => {
  const build = block('buildSnapshot');
  assert.match(build, /animT: animTimeOf\(p\)/);
  assert.match(build, /animT: animTimeOf\(z\)/);
  assert.match(build, /anim: animNameOf\(p\)/);
  assert.match(build, /anim: animNameOf\(z\)/);
  assert.match(COOP, /function sendJsonRaw\(json\)/);
  assert.match(COOP, /let hostSnapLastSig = ''/);
  assert.match(COOP, /snap\.seq = 0; snap\.gt = 0; snap\.hash = '';/);
  assert.match(COOP, /snapSig === hostSnapLastSig && nowSnap - \(hostSnapLastSentAt \|\| 0\) < 500/);
  assert.match(COOP, /if \(!sendJsonRaw\(snapJson\)\) return;/);
});

test('Round 24 perf: HUD text updates are diffed (no repeated DOM writes when unchanged)', () => {
  const fn = block('updateHud');
  assert.match(fn, /hudStatusEl\.__txt !== text/);
  assert.match(fn, /pzLevelEl\.__txt !== lvTxt/);
  assert.match(fn, /pzRoomEl\.__txt !== roomTxt/);
  assert.match(fn, /pzConnEl\.__txt !== ctext/);
  assert.match(fn, /pzBottomEl\.__txt !== botTxt/);
  assert.match(fn, /hudLoadDone/);
});

test('Round 24 sync fix: PowerUps guest session ownership is cleared on disconnect/pause/end/level change', () => {
  assert.match(COOP, /function guestResetPowerLocal\(reason\)/);
  assert.match(COOP, /function abortHostGuestPower\(reason\)/);
  assert.match(COOP, /if \(nv\) \{ try \{ abortHostGuestPower\('host-paused'/);
  assert.match(COOP, /guestResetPowerLocal\('level-ended'\)/);
  assert.match(COOP, /guestResetPowerLocal\('host-paused'\)/);
  assert.match(COOP, /guestResetPowerLocal\('new-level'\)/);
  assert.match(COOP, /abortHostGuestPower\('peer-left'\)/);
  assert.match(COOP, /!c0\.gameWon && !c0\.gameLost && !c0\.gameOver/);
  // periodic move keepalive is slower; moving events still stream at 12ms
  assert.match(COOP, /now - \(co\._powerMoveAt \|\| 0\) < 120/);
  assert.match(COOP, /now - powerSync\.lastSentAt < 100/);
});

test('Round 24 stuck fix: victory collect has a 5s overdue safety net that forces the native exit', () => {
  assert.match(COOP, /collectAt: 0, forceExitAt: 0/);
  assert.match(COOP, /if \(!hostVictoryState\.collectAt\) hostVictoryState\.collectAt = Date\.now\(\)/);
  assert.match(COOP, /now - hostVictoryState\.collectAt > 5000 && !hostVictoryState\.forceExitAt/);
  assert.match(COOP, /collect tween overdue >5s -> forcing native exitNextTick/);
  assert.match(COOP, /uiV\.exitNextTick = true; uiV\.nextLevel = true;/);
});

test('Round 24 lock fix: host pointer lock only lasts during a guest press, never for select/idle; move keepalive requires press', () => {
  const intent = block('hostPowerIntent');
  assert.match(intent, /Selecting a powerup must NOT latch/);
  assert.match(intent, /co\._hostGuestPowerActive = false;/);
  assert.match(COOP, /if \(powerSync\.guestActive\) \{ setMousePowerState\(m\); try \{ hostProcessTossLine\(pf\); \}/);
  assert.match(intent, /All native PowerUp update paths are gated by mousePushed/);
  const tick = block('guestPowerTick');
  assert.match(tick, /if \(!w\._powerPushed\) return;/);
  const smooth = block('smoothProjectileMirrors');
  assert.match(smooth, /if \(document\.hidden\) \{/);
  assert.match(smooth, /ent\.worldPositionX = tx; ent\.worldPositionY = ty; ent\.height = tz;/);
  assert.match(COOP, /snap\.phase === 'choosing'/);
});

test('Round 24 sync fix: guest PowerUps drags also stream from DOM pointer events (Toss/Flamethrower not lost when native Mouse hook misses)', () => {
  const fn = block('guestPowerDomMove');
  assert.match(fn, /w\._powerBy !== 'guest' \|\| !w\._powerPushed/);
  assert.match(fn, /l0wx: round2\(prev\.x\)/);
  assert.match(fn, /l1wx: round2\(wx\)/);
  assert.match(COOP, /guestPowerDomMove\(x, y\);/);
  assert.match(COOP, /co\._guestPowerLastW = \{ x: Number\(st\.wx\) \|\| 0, y: Number\(st\.wy\) \|\| 0 \}/);
});

test('Round 24 stability fix: every guest mirror entity silences native DragonBones frame events (no soundEventListener null inLnC page errors)', () => {
  const helper = block('silenceMirrorDb');
  assert.match(helper, /db\.dispatchDBEvent = function \(\) \{/);
  assert.match(helper, /ent\.animationListener = function \(\) \{ \};/);
  for (const fn of ['spawnPlantMirror', 'spawnZombieMirror', 'spawnSunMirror', 'spawnDropMirror', 'spawnProjectileMirror']) {
    const b = block(fn);
    assert.match(b, /silenceMirrorDb\(ent\);/, fn + ' must silence mirror DragonBones events');
  }
});

test('Round 24 sync/stuck fix: guest PowerUps idle reset clears countDown/waiting before native tryChangingIndex(-1)', () => {
  const fn = block('applyGuestPowerState');
  assert.match(fn, /Host idle\/cancel: clear the local countdown first/);
  assert.match(fn, /pf\.countDown = 0; pf\.waiting = false;/);
  assert.match(fn, /try \{ pf\.tryChangingIndex\(-1, null, false\); \}/);
  assert.match(fn, /pf\.index = -1; pf\.mousePushed = false;/);
});
