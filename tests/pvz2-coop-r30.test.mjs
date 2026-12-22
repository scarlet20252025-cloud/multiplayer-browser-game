import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const COOP = fs.readFileSync(new URL('../adapters/pvz2-gardendless/web/coop.js', import.meta.url), 'utf8');
function block(name) {
  const i = COOP.indexOf('function ' + name + '(');
  assert.ok(i >= 0, 'missing ' + name);
  let depth = 0, j = COOP.indexOf('{', i);
  for (let k = j; k < COOP.length; k++) { if (COOP[k] === '{') depth++; else if (COOP[k] === '}') { depth--; if (!depth) return COOP.slice(i, k + 1); } }
  throw new Error('unclosed ' + name);
}
test('mobile select is optimistic across stale snapshots and duplicate taps are ignored', () => {
  const ui = block('installInputPatches');
  assert.match(ui, /w\._guestTapIdx === idx && tapNow - \(w\._guestTapAt \|\| 0\) < 90/);
  assert.match(ui, /co\._guestPendSel = \{ at: Date\.now\(\), want: sendIdx, seq: seqSel \}/);
  const apply = block('applyCardsAndUi');
  assert.match(apply, /co\._guestPendSel/);
  assert.match(apply, /Date\.now\(\) - ps\.at > 1500 \|\| acked/);
  assert.match(apply, /snap\.hostIntentSeq/);
  assert.match(apply, /target === ps\.want/);
  assert.match(apply, /skipUi = true/);
});
test('world map guest drag pans locally and host drag intents broadcast promptly', () => {
  const guard = block('guestApplyWorldMapX');
  assert.match(guard, /guestDragState\.down && guestDragState\.moved/);
  assert.match(guard, /guestDragState\.upAt && Date\.now\(\) - guestDragState\.upAt < 260/);
  const click = block('hostHandleClickIntent');
  assert.match(click, /cw\.velocity = 0; cw\.moveBy\(dx, 0\);/);
  assert.match(click, /m\.dxMap != null/);
  assert.match(click, /\(Number\(m\.dx\) \|\| 0\) \* 1024/);
  assert.doesNotMatch(click, /\* ws;/);
  assert.match(COOP, /\(dxPx \/ rect\.width\) \* 1024/);
  assert.match(COOP, /dxMap: Math\.round\(ndx \* 100\)/);
  assert.match(click, /sendSceneBroadcast\(false\)/);
  assert.match(COOP, /cwG\.moveBy\(localDx, 0\)/);
  assert.match(COOP, /guestDragState\.pendingDx/);
});
test('host selection/cell/sun pushes an immediate snapshot for low input latency', () => {
  const hi = block('handleIntent');
  assert.match(hi, /ROLE === 'host' && \(kind === 'select' \|\| kind === 'cell' \|\| kind === 'collectSun'\)/);
  assert.match(hi, /hostTickSnapshot\(true\)/);
});
test('death animations are emitted and replayed at most once per zombie id; dying snapshots do not respawn a handled zombie', () => {
  const hooks = block('installDeathFxHooks');
  assert.match(hooks, /!this\.__coopSkipDeathAnim && !this\.dead/);
  assert.match(hooks, /this\.__coopDeathRecAt = dieNow/);
  assert.match(hooks, /this\.__coopDeathPlayed = false; this\.__netId = 0/);
  assert.match(hooks, /if \(!this\.__coopDeathRecAt \|\| dieNow - this\.__coopDeathRecAt > 3000\)/);
  assert.match(hooks, /__coopDeathResetHook/);
  const apply = block('applySnapshot');
  assert.match(apply, /co\._deathHandledIds/);
  assert.match(apply, /Date\.now\(\) - dPrev < 2500/);
  assert.match(apply, /const dh = co\._deathHandledIds && co\._deathHandledIds\.get\(dz\.id\)/);
  assert.match(apply, /if \(dh && Date\.now\(\) - dh < 8000\) continue;/);
  assert.match(apply, /if \(z\.__coopDeathPlayed \|\| z\.__coopDeathPending\) continue;/);
  assert.match(apply, /forEach\(\(dt, did\) => \{ if \(Date\.now\(\) - dt > 8000\)/);
});


test('touch bridge defers synthesized mousedown one frame so Cocos updates the hovered cell first; stale active is cleared', () => {
  const bridge = block('installTouchBridge');
  assert.match(bridge, /setTimeout\(fireTouchDown, 32\)/);
  assert.match(bridge, /a\.downFired = true/);
  assert.match(bridge, /a\.ended/);
  assert.match(bridge, /window\.addEventListener\('blur'/);
  assert.match(bridge, /visibilitychange/);
  assert.match(bridge, /stillDown/);
});

test('powerup active snapshots are rate-limited and Death is locked after it has played once', () => {
  assert.match(COOP, /now - powerSync\.lastForceSnapAt >= 66/);
  const anim = block('applyAnimEx');
  assert.match(anim, /e\.__coopHostDead && e\.__coopDeathPlayed && \/\^Death\/i/);
});
