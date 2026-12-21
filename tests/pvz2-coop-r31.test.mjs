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
test('one-shot animations are never drift-restarted and repeated drift aliases are throttled', () => {
  const anim = block('applyAnimEx');
  assert.match(anim, /const oneShotHere = \/\^\(Shoot\|Plant\|AbsorbStart\|Death\|Die\|Grow\|Activate\|Charging\|Explode\|Spawn/);
  assert.match(anim, /let drifted = !\!\(actualName && actualName !== animName\) && !oneShotHere/);
  assert.match(anim, /e\.__coopDriftPair === pair/);
  assert.match(anim, /nowA - \(e\.__coopDriftAt \|\| 0\) < 900/);
});
test('native main-loop update and animation-listener guards are installed with throttled warnings', () => {
  const guards = block('installGuards');
  assert.match(guards, /for \(const fn of \['update', 'characterManagerUpdate'\]\)/);
  assert.match(guards, /CharacterManager\.' \+ fn \+ ' guarded:/);
  assert.match(guards, /__coopAnimListenerGuard/);
  assert.match(guards, /\.animationListener main-loop guard installed/);
});
test('Mouse prototype hooks catch exceptions instead of letting them kill the Cocos frame', () => {
  const mp = COOP.slice(COOP.indexOf("const MP = M.Mouse && M.Mouse.prototype"), COOP.indexOf('MP.__coopPowerMouseGuard = true'));
  assert.match(mp, /catch \(eM\) \{ try \{ pushWarn\('Mouse\.onMouseMove:/);
  assert.match(mp, /catch \(eL\) \{/);
  assert.match(mp, /catch \(eD\) \{/);
  assert.match(mp, /catch \(eU\) \{/);
});
test('mirror integrity check uses a Set for stale-id lookups (no per-entry linear array scan)', () => {
  const ic = block('guestCheckMirrorIntegrity');
  assert.match(ic, /const arrIds = new Set\(\);/);
  assert.match(ic, /if \(!arrIds\.has\(id\)\)/);
  assert.doesNotMatch(ic, /!arr\.some\(/);
});
