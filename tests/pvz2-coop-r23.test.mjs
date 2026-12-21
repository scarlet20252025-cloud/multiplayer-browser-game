import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const COOP = fs.readFileSync(new URL('../adapters/pvz2-gardendless/web/coop.js', import.meta.url), 'utf8');

test('PowerUps (金手指) host-authoritative sync: guest inputs forwarded, host runs native buttons/pointer, guest replays state and FX', () => {
  assert.match(COOP, /'PowerupFingers'/);
  assert.match(COOP, /M\.PowerupIndex = \{/);
  assert.match(COOP, /function hostPowerIntent\(act, m, rec\)/);
  assert.match(COOP, /function guestPowerTick\(\)/);
  assert.match(COOP, /function applyGuestPowerState\(m\)/);
  assert.match(COOP, /function hostPowerBroadcastTick\(force\)/);
  assert.match(COOP, /sendIntent\('powerup', \{ action: 'select', index: want \}\)/);
  assert.match(COOP, /t: 'powerupState'/);
  assert.match(COOP, /function installPowerupPatches\(\)/);
  assert.match(COOP, /powerUpFlame/);
  assert.match(COOP, /powerUpSnow/);
  assert.match(COOP, /powerUpToss/);
  assert.match(COOP, /powerUpZap/);
  assert.match(COOP, /powerUpCherry/);
  assert.match(COOP, /function setMousePowerState\(m\)/);
  assert.match(COOP, /if \(m\.by === 'host'\) setMousePowerState\(m\)/);
  assert.match(COOP, /M\.Rectangle = ns\.CharacterManager\?\.Rectangle/);
  assert.match(COOP, /createRectangleUITransform/);
  assert.match(COOP, /if \(m\.t === 'powerupState'\) \{ applyGuestPowerState\(m\); return; \}/);
});

test('guest powerup routing is not cleared by stale gsel snapshots; Cherry explodes host 3x3 and broadcasts visual with dedupe', () => {
  assert.match(COOP, /gsel: \(\(\) => \{ try \{ const p = powerupComp\(\); if \(p && \(\(Number\(p\.index\) \| 0\) >= 0 \|\| \(Number\(p\.countDown\) \|\| 0\) > 0\)\) return -5;/);
  assert.match(COOP, /if \(!rec\.err && \(Number\(pf\.index\) \| 0\) === 4 && \(Number\(pf\.countDown\) \|\| 0\) > 0\)/);
  assert.match(COOP, /explodeCherry3x3\(1800, false\)/);
  assert.match(COOP, /sendFrame\(\{ t: 'powerupFx', kind: 'cherry', by: 'guest'/);
  assert.match(COOP, /const ckey = String\(powerSync\.sid\)/);
  assert.match(COOP, /function playGuestPowerFx\(m\)/);
  assert.match(COOP, /explodeCherry3x3\(0, false\)/);
  assert.match(COOP, /if \(m\.t === 'powerupFx'\) \{ playGuestPowerFx\(m\); return; \}/);
});

test('Snow powerup visuals: all projectile types captured, freeze/chill mirrored with ice trap and colour', () => {
  assert.match(COOP, /PFN\.__coopGetPrjType/);
  assert.match(COOP, /ent\.__coopPrjType = type/);
  assert.match(COOP, /freeze: round2\(z\.freeze \|\| 0\), chill: round2\(z\.chill \|\| 0\)/);
  assert.match(COOP, /ent\.freeze = wantF; ent\.chill = wantC/);
  assert.match(COOP, /ent\.dealFreeze\(0\)/);
  assert.match(COOP, /if \(ent\.shouldColor\) ent\.shouldColor\(\)/);
});

test('victory recovery: offscreen prize moved to visible lawn, auto/button collect retries, both enter award', () => {
  assert.match(COOP, /function hostVictoryPrizesAll\(\)/);
  assert.match(COOP, /function hostEnsureVictoryPrizes\(\)/);
  assert.match(COOP, /function hostCollectVictoryPrizes\(reason\)/);
  assert.match(COOP, /function hostVictoryTick\(\)/);
  assert.match(COOP, /pvz2-host-victory-btn/);
  assert.match(COOP, /now - \(hostVictoryState\.lastAutoAt \|\| 0\) > 1500/);
  assert.match(COOP, /ui\.exitNextTick = true; ui\.nextLevel = true/);
});

test('remote held-item ghost: held descriptor + sanitized cursor payload + native plantDIS ghost (Round 27 removed the custom DOM tile)', () => {
  assert.match(COOP, /function heldDescriptor\(\)/);
  assert.match(COOP, /function sanitizeHeld\(h\)/);
  assert.match(COOP, /function broadcastCursorHeld\(\)/);
  assert.match(COOP, /function updateRemotePlantGhost\(c\)/);
  assert.match(COOP, /loadPlantsInCard\(en\.id, false, spf\.RES\)/);
  assert.match(COOP, /updateRemotePlantGhost\(c\);/);
  assert.ok(!COOP.includes('coop-remote-ghost"'), 'custom DOM ghost tile must be gone');
  assert.match(COOP, /held: vis \? held : null/);
  assert.match(COOP, /cursor\.remote\.held = sanitizeHeld\(m\.held\)/);
});

test('freeze watchdog never auto-reloads guest and resumes focus-paused engine in place', () => {
  assert.match(COOP, /window\.addEventListener\('focus', \(\) => \{/);
  assert.match(COOP, /window focus: ensured engine resumed/);
  // Round 28: focus guard removed for visible side-by-side windows.
  assert.match(COOP, /wall-clock|freeze detection focus gate removed|__coopHostAnimActive/);
  const tick = COOP.match(/function freezeWatchTick\(\)[\s\S]*?\n\}/);
  assert.ok(tick);
  assert.doesNotMatch(tick[0], /location\.reload/);
  assert.match(COOP, /'继续等待'/);
  assert.match(COOP, /cooldownUntil = Date\.now\(\) \+ 20000/);
});
