import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const COOP = fs.readFileSync(path.join(HERE, '..', 'adapters', 'pvz2-gardendless', 'web', 'coop.js'), 'utf8');
function block(name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\([^)]*\\)\\s*\\{');
  const m = re.exec(COOP); assert.ok(m, 'missing function ' + name);
  let i = m.index + m[0].length, depth = 1, inStr = null, esc = false, line = false, blk = false;
  for (; i < COOP.length && depth > 0; i++) {
    const c = COOP[i], n = COOP[i + 1];
    if (line) { if (c === '\n') line = false; continue; }
    if (blk) { if (c === '*' && n === '/') { blk = false; i++; } continue; }
    if (inStr) { if (esc) { esc = false; continue; } if (c === '\\') { esc = true; continue; } if (c === inStr) inStr = null; continue; }
    if (c === '/' && n === '/') { line = true; i++; continue; }
    if (c === '/' && n === '*') { blk = true; i++; continue; }
    if (c === "'" || c === '"' || c === '`') { inStr = c; continue; }
    if (c === '{') depth++; else if (c === '}') depth--;
  }
  return COOP.slice(m.index, i);
}

test('Round 35 black-plant regression: plant addColor stays a Color (vec4 uniform), never coerced to a number; host part colors apply to part.color (not part.db.color) after shouldColor', () => {
  const snap = block('buildSnapshot');
  assert.match(snap, /addColor: \(\(\) => \{ try \{ const c = p\.addColor; if \(c && typeof c === 'object' && c\.r != null\) return \[Math\.round\(c\.r\), Math\.round\(c\.g\), Math\.round\(c\.b\), Math\.round\(c\.a\)\]; \} catch \(e\) \{ \/\* ignore \*\/ \} return \[0, 0, 0, 255\]; \}\)\(\)/);
  assert.ok(!/addColor: round2\(Number\(p\.addColor\)/.test(snap), 'old NaN -> 0 scalar serialization must be gone (vec4 addColor uniform corrupted -> black plants)');
  assert.match(snap, /partCols: \(\(\) => \{ try \{ const parts = \(p\.anmControl && p\.anmControl\.bodyPartsDB\) \|\| \[\]; return parts\.map\(part => \{ const c = part && part\.color;/);
  assert.ok(!/part\.db && part\.db\.color/.test(snap), 'bodyPartsDB entries have no .db; never read part.db.color');
  const up = block('updatePlantMirror');
  assert.ok(!/\['addColor', p\.addColor\]/.test(up), 'addColor removed from scalar field loop');
  assert.match(up, /if \(Array\.isArray\(ac\) && ac\.length >= 3\) ent\.addColor = new ccx\.Color\(/);
  assert.match(up, /if \(ac && typeof ac === 'object' && ac\.r != null\) ent\.addColor = new ccx\.Color\(/);
  assert.match(up, /try \{ if \(typeof ent\.shouldMaterial === 'function'\) \{ ent\.shouldMaterial\(\); matOk = true; \} \} catch \(e\) \{ \/\* ignore \*\/ \}/);
  assert.match(up, /try \{ if \(typeof ent\.shouldColor === 'function'\) \{ ent\.shouldColor\(\); \} \} catch \(e\) \{ \/\* ignore \*\/ \}/);
  assert.match(up, /Array\.isArray\(p\.partCols\) && p\.partCols\.length === parts\.length/);
  assert.match(up, /part\.color = new ccx\.Color\(Number\(pc\[0\]\)/);
  assert.ok(!/part\.db\.color\s*=/.test(up) && !/part\.db\.color !== undefined/.test(up), 'never write the nonexistent part.db.color again');
});

test('Round 35 host part drop capture: Zombie.drop hook records head/arm/armor nodes with prefab uuid and live parent; snapshot includes partDrops', () => {
  const hook = block('installDeathFxHooks');
  assert.match(hook, /ZP\.__coopDropPartHook/);
  assert.match(hook, /const origPartDrop = ZP\.drop;/);
  assert.match(hook, /ZP\.drop = function \(prefab, height, pos, dir, parent, dirScale\)/);
  assert.match(hook, /const ret = origPartDrop\.apply\(this, arguments\);/);
  assert.match(hook, /if \(ROLE === 'host' && !this\.__coopMirror && ret && ret\.node && ret\.node\.isValid\)/);
  assert.match(hook, /if \(pf && this\.zombieHead && pf === this\.zombieHead\) kind = 'head';/);
  assert.match(hook, /else if \(pf && this\.zombieArm && pf === this\.zombieArm\) kind = 'arm';/);
  assert.match(hook, /state\.hostDropsLive\.set\(id, \{ node: ret\.node, id, kind, uuid, name: nm, owner, ts: Date\.now\(\), parent: hostFxParentDesc\(ret\.node\.parent\) \}\);/);
  const snap = block('hostPartDropsSnapshot');
  assert.match(snap, /if \(ROLE !== 'host' \|\| !state\.hostDropsLive\) return \[\];/);
  assert.match(snap, /n\.isValid === false \|\| !n\.parent \|\| n\.activeInHierarchy === false/);
  assert.match(snap, /out\.push\(\{ id, k: it\.kind, u: it\.uuid \|\| '', n: String\(it\.name \|\| ''\)\.slice\(0, 48\), x: round1\(wp\.x\), y: round1\(wp\.y\), z: round1\(wp\.z \|\| 0\), rot: round2\(Number\(n\.angle\) \|\| 0\), sx: round2\(Number\(ws\.x\) \|\| 1\), sy: round2\(Number\(ws\.y\) \|\| 1\), parent: hostFxParentDesc\(n\.parent\), a: hostDropAlpha\(n\) \}\);/);
  assert.match(block('buildSnapshot'), /let partDrops = \[\]; try \{ partDrops = hostPartDropsSnapshot\(\); \}/);
  assert.match(block('buildSnapshot'), /headDrops, armDrops, partDrops, partSpawns, conveyor, drops, graves/);
});

test('Round 35 guest part drop mirror: plain prefab nodes (commonShot disabled) follow host transforms, interpolate per frame, reparent live, and are destroyed when absent', () => {
  const apply = block('guestApplyPartDrops');
  assert.match(apply, /if \(ROLE !== 'guest'\) return;/);
  assert.match(apply, /if \(sceneName\(\) !== 'inGameScene'\) \{/);
  assert.match(apply, /ent\.latest = smp; ent\.from = from; ent\.to = smp;/);
  assert.match(apply, /const pKey = JSON\.stringify\(d\.parent \|\| null\);/);
  assert.match(apply, /if \(np && np !== ent\.node\.parent\) ent\.node\.parent = np;/);
  assert.match(apply, /if \(e0 && e0\.removingAt && now - e0\.removingAt >= \(e0\.removeDur \|\| 420\)\) \{[\s\S]*?co\._partDrops\.delete\(id0\);[\s\S]*?\}/);
  assert.match(apply, /ent\.removingAt = now; ent\.removeDur = 420; ent\.removeFrom = ent\.alpha != null \? ent\.alpha : 1;/);
  const create = block('guestCreatePartDropNode');
  assert.match(create, /const ccx = getCC\(\); const node = ccx\.instantiate\(prefab\);/);
  assert.match(create, /const cs = node\.getComponent && node\.getComponent\('commonShot'\); if \(cs\) \{ cs\.enabled = false; \}/);
  assert.match(create, /parent = lane && \(lane\.prjLayer \|\| lane\.zombieLayer\);/);
  assert.match(create, /node\.layer = parent\.layer/);
  assert.match(create, /getCC\(\)\.assetManager\.loadAny\(\{ uuid: ent\.uuid \}/);
  assert.match(block('guestApplyPartDropSample'), /node\.setWorldPosition\(new ccx\.Vec3\(/);
  const smooth = block('smoothPartDropMirrors');
  assert.match(smooth, /const a = ent\.from \|\| ent\.to \|\| ent\.latest; const b = ent\.to \|\| ent\.from \|\| ent\.latest;/);
  assert.match(smooth, /const k = ent\.dur > 0 \? Math\.max\(0, Math\.min\(1, \(now - \(ent\.t0 \|\| 0\)\) \/ ent\.dur\)\) : 1;/);
  assert.match(COOP, /try \{ smoothPartDropMirrors\(\); \} catch \(e\) \{ \/\* ignore \*\/ \}/);
  assert.match(block('applySnapshot'), /if \(Array\.isArray\(snap\.partDrops\)\) guestApplyPartDrops\(snap\.partDrops\);/);
});

test('Round 37 native guest drops: guest dropHead/breakArm/throwArmor let the native node spawn, capture it, and adopt it for host partSpawns instead of instantiating a bare prefab', () => {
  const head = block('guestDropZombieHead');
  assert.ok(!/ent\.drop = function \(\) \{ return null; \}/.test(head), 'must not suppress native ent.drop');
  assert.match(head, /ent\.dropHead\(dir\);/);
  assert.match(head, /guest dropHead id=/);
  const arm = block('guestDropZombieArm');
  assert.ok(!/ent\.drop = function \(\) \{ return null; \}/.test(arm), 'must not suppress native ent.drop');
  assert.match(arm, /ent\.breakArm\(dir\);/);
  assert.match(arm, /guest breakArm id=/);
  const apply = block('applySnapshot');
  assert.ok(!/z\.drop = function \(\) \{ return null; \}/.test(apply), 'armor drop must also keep native drop node');
  assert.match(apply, /if \(typeof z\.throwArmor === 'function'\) z\.throwArmor\(arm/);
  const hook = block('installDeathFxHooks');
  assert.match(hook, /else if \(ROLE === 'guest' && ret && ret\.node && ret\.node\.isValid\)/);
  assert.match(hook, /co\._guestNativeParts\.push\(\{ node: ret\.node, owner: Number\(this\.__netId\) \|\| 0, kind, ts: Date\.now\(\) \}\);/);
  assert.match(hook, /guest native drop captured owner=/);
  const spawns = block('guestApplyPartSpawns');
  assert.match(spawns, /if \(!adoptGuestNativePart\(ent, d\)\) guestCreatePartDropNode\(ent\);/);
  const adopt = block('adoptGuestNativePart');
  assert.match(adopt, /Number\(it\.owner\) !== owner/);
  assert.match(adopt, /ent\.node = node;/);
  assert.match(adopt, /guest adopted native drop id=/);
  assert.match(adopt, /node\.layer = node\.parent\.layer/);
  assert.match(COOP, /function pruneGuestNativeParts\(\)/);
  const drops = block('guestApplyPartDrops');
  assert.match(drops, /pruneGuestNativeParts\(\);/);
  assert.match(drops, /if \(!e0\.node && e0\.loading\) \{ e0\.removingAt = 0; e0\.pendingRemove = true; continue; \}/);
});

test('Round 35 remote plant ghost parity: native plantDIS on the ghost layer at plantPoint (+currentPlantStartingHeight), sibling of ghostPoint (survives native destroyAllChildren), no faint alpha tint, same idle/costume setup', () => {
  const pos = block('positionRemotePlantGhost');
  assert.match(pos, /if \(lnc && lnc\.ghostPoint\) \{/);
  assert.match(pos, /let holder = null; try \{ holder = lnc\.ghostPoint\.parent \|\| null; \} catch \(e0\) \{ holder = null; \}/);
  assert.match(pos, /if \(holder && n\.parent !== holder\) \{ try \{ n\.parent = holder; \}/);
  assert.match(pos, /const gi = lnc\.ghostPoint\.getSiblingIndex\(\); if \(n\.getSiblingIndex\(\) <= gi\) n\.setSiblingIndex\(gi \+ 1\);/);
  assert.match(pos, /wp = \(lnc && lnc\.plantPoint && lnc\.plantPoint\.worldPosition\)/);
  assert.match(pos, /if \(M\.component && M\.component\.currentPlantStartingHeight\) yy \+= Number\(M\.component\.currentPlantStartingHeight\) \|\| 0;/);
  const fn = block('updateRemotePlantGhost');
  assert.match(fn, /const holder = \(lnc0 && lnc0\.ghostPoint && lnc0\.ghostPoint\.parent\) \|\| \(M\.Square && M\.Square\.plantghostLayer\)/);
  assert.match(fn, /ac\.playIdle\(0, 0\);/);
  assert.match(fn, /ac\.timeScale = 0; ac\.selfFixTimeScale = true;/);
  assert.match(fn, /ac\.readCostumeByType\(h\.t\);/);
  assert.ok(!/255, 255, 255, 155/.test(fn), 'faint alpha override removed');
  assert.ok(!/ac\.db\.color = new cc\.Color/.test(fn), 'no color override on remote ghost');
  assert.match(fn, /remotePlantGhost\.node = D;/);
  assert.match(fn, /positionRemotePlantGhost\(\);/);
});
