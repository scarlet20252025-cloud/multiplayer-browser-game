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

test('Round 36 sunflower animation: RandN/IdleN/Flying are native loops, Produce is a one-shot, and neither applyAnimEx nor maintainMirrorAnim restarts Produce', () => {
  const apply = block('applyAnimEx');
  assert.match(apply, /const oneShotHere = \/\^\([^/]*\|Produce\[A-Za-z0-9_\]\*\)/);
  assert.match(apply, /const loopClip = \/\^\(Walk\(\?:_\[A-Za-z0-9_\]\+\)\?\|Idle\[A-Za-z0-9_\]\*\|Random\[A-Za-z0-9_\]\*\|Rand\[A-Za-z0-9_\]\*\|Eat/);
  assert.match(apply, /\|Fly\|Flying\|Swim\|Move\|Run\)\\b\/i\.test\(animName\)/);
  const maintain = block('maintainMirrorAnim');
  assert.match(maintain, /const oneShotClip = \/\^\([^/]*\|Produce\[A-Za-z0-9_\]\*\)/);
  assert.match(apply, /playAnimation\(animName, loopClip \? -1 : 1\)/);
});

test('Round 36 produceFx no longer restarts an already-playing Produce or holds Idle for 520ms', () => {
  const apply = block('applySnapshot');
  assert.ok(!/ent\.__coopHoldAnimUntil = Date\.now\(\) \+ 520;/.test(apply), 'old 520ms produce hold must be removed');
  assert.match(apply, /const sameProduce = ent\.__coopAnim === 'Produce' && actualP === 'Produce';/);
  assert.match(apply, /if \(!sameProduce\) \{/);
  assert.match(apply, /guest produce already playing id=/);
  assert.match(apply, /ent\.__coopHoldAnimUntil = 0;\s*\n\s*ent\.__coopHostAnimActive = false;/);
  assert.match(apply, /const foodNow = !!ent\.__coopFooding/);
});

test('Round 36 moving plants (Potato Mine PF Flying children) use snapshot velocity + 60Hz predicted interpolation instead of 12Hz teleport', () => {
  const up = block('updatePlantMirror');
  assert.match(up, /ent\.__coopSmooth = true; captureMirrorSnapVel\(ent, p\.x, p\.y, false\); updateCharacterPosSmooth\(ent, p\.x, p\.y, null, 520\);/);
  const smooth = block('smoothProjectileMirrors');
  assert.match(smooth, /for \(const e of mirror\.plants\.values\(\)\) \{/);
  assert.match(smooth, /if \(ent\.__coopSmooth === true && ptx != null && pty != null\) \{\s*\n\s*if \(!predictedPositionStep\(ent, ptx, pty, ptz, frameDt, 10, 'plant'\)\) step\(ent, 0\.34, false\);/);
  assert.match(smooth, /maintainMirrorAnim\(ent\);/);
});

test('Round 36 sun reuse: spawnSunMirror clears pooled instance flags and restores stubbed prototype collect methods; snapshots carry absorber state', () => {
  const spawn = block('spawnSunMirror');
  assert.match(spawn, /ent\.collected = false; ent\.__coopLocalFly = false; ent\.__coopFly = false; ent\.__coopIntentSent = false; ent\.__coopIntentAt = 0;/);
  assert.match(spawn, /delete ent\.specialGoToUI; delete ent\.specialUICall;/);
  const snap = block('buildSnapshot');
  assert.match(snap, /fly: false, absorbing: !!\(s && s\.absorber\)/);
  assert.match(snap, /fly: !!s\.collected, absorbing: !!s\.absorber/);
  assert.match(block('updateSunMirror'), /ent\.__coopAbsorbing = !!s\.absorbing;/);
});

test('Round 36 part drops: prefab cached from guest zombie references before async load, host alpha is mirrored, and removed drops fade 420ms instead of popping', () => {
  const snap = block('hostPartDropsSnapshot');
  assert.match(snap, /a: hostDropAlpha\(n\)/);
  const alpha = block('hostDropAlpha');
  assert.match(COOP, /function walkDropComponents\(n, fn\)/);
  assert.match(alpha, /walkDropComponents\(n, \(c\) => \{/);
  assert.match(alpha, /const col = c && c\.color;/);
  const reset = block('guestApplyPartDrops');
  assert.match(reset, /const da = d\.a != null \? Math\.max\(0, Math\.min\(1, Number\(d\.a\)\)\) : 1;/);
  assert.match(reset, /ent\.removingAt = now; ent\.removeDur = 420; ent\.removeFrom = ent\.alpha != null \? ent\.alpha : 1;/);
  const smooth = block('smoothPartDropMirrors');
  assert.match(smooth, /if \(ent\.removingAt\) \{\s*\n\s*const rk = Math\.max\(0, Math\.min\(1, \(now - ent\.removingAt\) \/ \(ent\.removeDur \|\| 420\)\)\);/);
  assert.match(smooth, /smp\.a = \(ent\.removeFrom != null \? ent\.removeFrom : 1\) \* \(1 - rk\);/);
  const create = block('guestCreatePartDropNode');
  assert.match(create, /pf = \(co\._partDropPrefabs && ent\.uuid && co\._partDropPrefabs\[ent\.uuid\]\) \|\| null;/);
  assert.match(block('guestDropZombieHead'), /rememberPartDropPrefab\(ent\.zombieHead\)/);
  assert.match(block('guestDropZombieArm'), /rememberPartDropPrefab\(ent\.zombieArm\)/);
  assert.match(block('spawnZombieMirror'), /rememberPartDropPrefab\(ent\.zombieHead\); rememberPartDropPrefab\(ent\.zombieArm\);/);
  assert.match(block('installDeathFxHooks'), /state\.hostPartSpawns = state\.hostPartSpawns \|\| \[\];/);
  assert.match(block('buildSnapshot'), /partDrops, partSpawns, conveyor, drops/);
  assert.match(COOP, /function guestApplyPartSpawns\(list\)/);
  assert.match(block('guestApplyPartSpawns'), /co\._partSpawnSeen\.has\(sk\)/);
  assert.match(block('applySnapshot'), /if \(Array\.isArray\(snap\.partSpawns\)\) guestApplyPartSpawns\(snap\.partSpawns\);/);
});
