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
  let i = m.index + m[0].length, depth = 1, inStr = null, esc = false, line = false, blk = false, prev = '';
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

test('Round 32 snapshot fields: plant armor/food state and zombie head/arm/PlantFood/green state are sent by host', () => {
  const snap = block('buildSnapshot');
  assert.match(snap, /armorStage: \(p\.armorStage != null \? Number\(p\.armorStage\) : null\)/);
  assert.match(snap, /armorHealth: \(p\.armorHealth != null \? Math\.round\(p\.armorHealth\) : null\)/);
  assert.match(snap, /hurtStage: \(p\.hurtStage != null \? Number\(p\.hurtStage\) : null\)/);
  assert.match(snap, /grown: \(p\.grown != null \? !!p\.grown : null\)/);
  assert.match(snap, /activated: \(p\.activated != null \? !!p\.activated : null\)/);
  assert.match(snap, /head: !!z\.haveHead, arm: !!z\.haveArm, pf: !!z\.havePlantfood, sun: !!\(Number\(z\.haveSun\) > 0\), green: !!z\.chilibeanPoisoning/);
  assert.match(snap, /plantDeaths, plantDeathDone, headDrops, armDrops/);
});

test('Round 32 host hooks: Plant.die/playDeathParticle record exact death clip+speed and done event; playDie records head hide; dropHead/breakArm are recorded', () => {
  const fx = block('installPlantFxHooks');
  assert.match(fx, /PP\.__coopPlantDeathHook/);
  assert.match(fx, /state\.hostPlantDeaths/);
  assert.match(fx, /anim: anim\.slice\(0, 32\), speed: Math\.round\(speed \* 1000\) \/ 1000/);
  assert.match(fx, /state\.hostPlantDeathDone/);
  assert.match(fx, /PP\.__coopPlantDeathDoneHook/);
  const death = block('installDeathFxHooks');
  assert.match(death, /anim = String\(\(this\.body && this\.body\.DeathAnm\) \|\| 'Death'\)/);
  assert.match(death, /head: !!dropHeadArg, dir: Number\(arguments\[1\]\) \|\| 0/);
  assert.match(death, /ZP\.__coopHeadDropHook/);
  assert.match(death, /state\.hostHeadDrops/);
  assert.match(death, /ZP\.__coopArmDropHook/);
  assert.match(death, /state\.hostArmDrops/);
});

test('Round 32 guest plant food: pure visual start/end (no native food/foodEnd side effects), armor stage sync guarded per field, Wall-nut upgrade state mirrored', () => {
  const start = block('guestPlantFoodVisualStart');
  assert.match(start, /Particle\.foodLight/);
  assert.match(start, /ent\.body\.setParent\(layer, true\)/);
  assert.match(start, /ent\.fooding = true/);
  const end = block('guestPlantFoodVisualEnd');
  assert.match(end, /ent\.body\.setParent\(ent\.node, true\)/);
  const up = block('updatePlantMirror');
  assert.match(up, /guestPlantFoodVisualStart\(ent\)/);
  assert.match(up, /guestPlantFoodVisualEnd\(ent\)/);
  assert.doesNotMatch(up, /ent\.food\(true\)/);
  assert.doesNotMatch(up, /ent\.foodEnd\(\)/);
  assert.doesNotMatch(up, /ent\.armorToughness\s*=/);
  assert.match(up, /ent\.armorHealth = Number\(p\.armorHealth\)/);
  assert.match(up, /ent\.armorStage = wantStage;\s*\n\s*ent\.setArmor\(wantStage\)/);
  assert.match(block('destroyMirror'), /if \(e\.__coopFooding\) \{ try \{ guestPlantFoodVisualEnd\(e\);/);
});

test('Round 32 plant death sequence: guest plays exact host death clip at host speed, holds mirror, and destroys on host death-done event (no arbitrary 650ms delete)', () => {
  const play = block('guestPlayPlantDeathAnim');
  assert.match(play, /ent\.__coopPlantDying = true/);
  assert.match(play, /ctrl\.playAnimation\(an, 1, 0, speed\)/);
  assert.match(play, /ent\.__coopHoldAnimUntil = ent\.__coopHoldUntil/);
  const apply = block('applySnapshot');
  assert.match(apply, /snap\.plantDeaths/);
  assert.match(apply, /snap\.plantDeathDone/);
  assert.match(apply, /guest plant death done id=/);
  assert.match(apply, /typeof ent\.playDeathParticle === 'function'\) ent\.playDeathParticle\(\)/);
  assert.match(apply, /destroyMirror\(ent\)/);
  const anim = block('applyAnimEx');
  assert.match(anim, /if \(e\.__coopPlantDying\) return;/);
  assert.match(block('maintainMirrorAnim'), /if \(ent\.__coopPlantDying\) return;/);
  assert.match(block('guestPlayExplosionFx'), /if \(!ent\.__coopPlantDying\)/);
  assert.match(block('installExplosionFxHooks'), /plantAnim/);
});

test('Round 32 zombie head/arm and Plant Food state: mirror applies head hide, dropHead/breakArm events, havePlantfood + chilibean green + plantFoodPar', () => {
  const upd = block('updateZombieMirror');
  assert.match(upd, /ent\.havePlantfood = !!z\.pf/);
  assert.match(upd, /ent\.chilibeanPoisoning = !!z\.green/);
  assert.match(upd, /ent\.body\.showHead\(!!z\.head\)/);
  assert.match(upd, /ent\.body\.showArm\(!!z\.arm\)/);
  assert.match(upd, /ent\.plantFoodPar\(dtP\)/);
  assert.match(upd, /else if \(ent\.chilibeanPoisoning\) db\.color = new cc\.Color\(140, 235, 140, 255\)/);
  const apply = block('applySnapshot');
  assert.match(apply, /snap\.headDrops/);
  assert.match(apply, /snap\.armDrops/);
  assert.match(apply, /guestDropZombieHead\(z, Number\(fx\.dir\) \|\| 0\)/);
  assert.match(apply, /guestDropZombieArm\(z, Number\(fx\.dir\) \|\| 0\)/);
  assert.match(apply, /if \(fx\.head !== false && z\.body && z\.body\.showHead\) z\.body\.showHead\(false\)/);
  const head = block('guestDropZombieHead');
  assert.match(head, /ent\.haveHead && !? .*zombieHead|if \(!ent\.haveHead \|\| !ent\.zombieHead\) return false/);
  assert.match(head, /ent\.throwAllArmors = function \(\) \{ \}/);
});

test('Round 32 hold protection: integrity/stale resync and clearMirrors do not remove mirrors with active death holds', () => {
  const integ = block('guestCheckMirrorIntegrity');
  assert.match(integ, /e\.entity\.__coopHoldUntil && Date\.now\(\) < e\.entity\.__coopHoldUntil/);
  assert.match(integ, /e\.entity\.__coopHoldAnimUntil && Date\.now\(\) < e\.entity\.__coopHoldAnimUntil/);
  assert.match(integ, /e\.entity\.__coopHostDead/);
  assert.match(block('clearMirrors'), /if \(keepHolds && ent && \(\(ent\.__coopHoldUntil/);
  assert.match(block('guestApplyResync'), /clearMirrors\(true\)/);
});

test('Round 32 Almanac sync: module load, host window/plant/zombie/scroll snapshot, guest apply (with negated scroll offset), guest click direct hit-test', () => {
  assert.match(COOP, /'Almanac', 'BodyGrouper', 'NodePools'\]/);
  assert.match(COOP, /M\.Almanac = ns\.Almanac\?\.Almanac/);
  const scene = block('computeHostSceneInfo');
  assert.match(scene, /info\.almanac = almanacHostSnapshot\(\)/);
  assert.match(COOP, /info\.almanac \? \[info\.almanac\.win, info\.almanac\.plant, info\.almanac\.zombie/);
  const host = block('almanacHostSnapshot');
  assert.match(host, /currentPlantCF \? al\.almanacPlant\.currentPlantCF\.ID/);
  assert.match(host, /currentZombieCF \? al\.almanacZombie\.currentZombieCF\.ID/);
  const guest = block('guestApplyAlmanac');
  assert.match(guest, /al\.switchToPlants\(\)/);
  assert.match(guest, /page\.switchPlantID\(cf\.ID\)/);
  assert.match(guest, /page\.switchZombieID\(cf\.ID\)/);
  assert.match(guest, /new ccx\.Vec2\(-\(Number\(a\.scroll\.x\) \|\| 0\), -\(Number\(a\.scroll\.y\) \|\| 0\)\), 0\.1\)/);
  assert.match(block('hostAlmanacClick'), /host click zombie card ->|host click plant card ->/);
  assert.match(block('hostHandleClickIntent'), /if \(sceneName\(\) === 'almanacScene'\)/);
});

test('Round 32 world-map drag speed: both ends zero velocity before moveBy, host mapVelocity mirrors to guest, dxMap uses exact map-space delta', () => {
  const click = block('hostHandleClickIntent');
  assert.match(click, /if \(dx\) \{ cw\.velocity = 0; cw\.moveBy\(dx, 0\); \}/);
  assert.match(click, /const dx = \(m\.dxMap != null\) \? \(Number\(m\.dxMap\) \|\| 0\) : \(\(Number\(m\.dx\) \|\| 0\) \* 1024\)/);
  assert.match(COOP, /try \{ cwG\.velocity = 0; \}/);
  assert.match(COOP, /info\.mapVelocity = cw \? \(Number\(cw\.velocity\) \|\| 0\) : 0/);
  const apply = block('guestApplyWorldMapX');
  assert.match(apply, /const v = Number\(info\.mapVelocity\) \|\| 0/);
  assert.match(apply, /cur\.velocity = v/);
});
