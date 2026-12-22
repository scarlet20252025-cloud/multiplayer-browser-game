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

test('Round 33 generic plant slot state: host serializes armature slot display indexes, guest applies them for every plant (no per-plant code)', () => {
  const snap = block('buildSnapshot');
  assert.match(snap, /slots: hostSlotState\(p\)/);
  const host = block('hostSlotState');
  assert.match(host, /e\.anmControl && e\.anmControl\.db/);
  assert.match(host, /sl\._displayIndex != null \? sl\._displayIndex : sl\.displayIndex/);
  const guest = block('guestApplySlotState');
  assert.match(guest, /!ss \|\| ss\.length !== arr\.length/);
  assert.match(guest, /sl\._setDisplayIndex\(want\)/);
  const up = block('updatePlantMirror');
  assert.match(up, /applyAnimEx\(ent, p\.anim, p\.animT\); guestApplySlotState\(ent, p\.slots\)/);
  assert.match(up, /if \(p\.headCount != null/);
  assert.match(up, /if \(p\.upgraded != null/);
  assert.match(up, /if \(p\.inMouth != null/);
  assert.match(up, /switchCostume\(Number\(p\.cos\)\)/);
});

test('Round 33 generic plant material/color + extra visual state: hurt/plantern/glitter/cdScale/holo/highRed/evolve/fooded/chidden/resting/showType/LifeCD and host body color', () => {
  const snap = block('buildSnapshot');
  for (const re of [/hurt: round2\(p\.hurting/, /plantern: round2\(p\.PlanternHidden/, /glitter: round2\(p\.countDownInvincibleGlitter/, /addColor: \(\(\) => \{ try \{ const c = p\.addColor/, /cdScale: round2\(Number\(p\._cdScaleByPlantCD\)/, /holo: round2\(Number\(p\.extraHolo\)/, /highRedCD: round2/, /evolve: round2\(p\.evolvableCD/, /fooded: !!p\.fooded/, /chidden: !!p\.chidden/, /resting: !!p\.resting/, /showType:/, /lifeCD: round2\(p\.LifeCD/, /baseCol:/]) assert.match(snap, re);
  const up = block('updatePlantMirror');
  assert.match(up, /\['hurting', p\.hurt\]/);
  assert.match(up, /\['PlanternHidden', p\.plantern\]/);
  assert.match(up, /\['countDownInvincibleGlitter', p\.glitter\]/);
  assert.match(up, /typeof ent\.shouldMaterial === 'function'\) \{ ent\.shouldMaterial\(\)/);
  assert.match(up, /Array\.isArray\(p\.partCols\)/);
  assert.match(up, /part\.color = new ccx\.Color/);
});

test('Round 33 generic zombie buffs: backing fields for poison/perfume/potion (no setters side effects), chilibean green, exact host body color, ice/stuck/bloom fields', () => {
  const snap = block('buildSnapshot');
  assert.match(snap, /perfume: !!\(Number\(z\.perfume\) > 0\), dark: !!\(Number\(z\.darkmatter\) > 0\), poisoned: !!z\.poisoned/);
  assert.match(snap, /warn: round2\(z\.warningCD \|\| 0\), oldest: round2\(z\.oldestCD \|\| 0\)/);
  assert.match(snap, /pSpeed: round2\(Number\(z\.potionSpeedLevel\) \|\| 0\)/);
  assert.match(snap, /glitter: round2\(Number\(z\.glittering\) \|\| 0\)/);
  assert.match(snap, /ice: !!z\.iceblock, iceBloom: !!z\.icebloom_block, stuck: !!z\.displayedStuck/);
  assert.match(snap, /col: \(\(\) => \{ try \{ const ccx = getCC\(\); const c = z\.body && z\.body\.db && z\.body\.db\.color/);
  const up = block('updateZombieMirror');
  assert.match(up, /\['_perfume', z\.perfume \? 1 : 0\]/);
  assert.match(up, /\['_potionSpeedLevel', z\.pSpeed\]/);
  assert.match(up, /\['_potionToughnessLevel', z\.pTough\]/);
  assert.match(up, /ent\._poison_stacked = z\.poisoned \? \[\{ isValid: \(\) => true \}\] : \[\]/);
  assert.match(up, /if \(z\.ice != null\) \{/);
  assert.match(up, /ent\.iceblock = tomb/);
  assert.match(up, /ent\.iceblock = null/);
  assert.match(up, /ent\.butterFace\.node\.active = ent\.butterStun > 0/);
  assert.match(up, /if \(Array\.isArray\(z\.col\) && z\.col\.length >= 3\)/);
  assert.match(up, /db\.color = new cc\.Color\(Number\(z\.col\[0\]\)/);
});

test('Round 33 armor sync: no duplicate StartingArmors on guest; armor hurting/stage/display refresh; host throwArmor events -> guest native throwArmor drop', () => {
  const spawnZ = block('spawnZombieMirror');
  assert.match(spawnZ, /Round 33: SpawnZombieByZombieType may already build StartingArmors/);
  assert.match(spawnZ, /if \(a && a\.id != null && have\.includes\(String\(a\.id\)\)\) continue;/);
  const death = block('installDeathFxHooks');
  assert.match(death, /ZP\.__coopThrowArmorHook/);
  assert.match(death, /state\.hostArmorDrops/);
  assert.match(death, /armorId: aid/);
  const snap = block('buildSnapshot');
  assert.match(snap, /let armorDrops = \[\]; try \{ armorDrops = \(state\.hostArmorDrops/);
  assert.match(snap, /deathAnims, deathStarts, armorDrops, produceFx/);
  assert.match(snap, /toughness: Math\.round\(a && a\.toughness/);
  assert.match(snap, /hurt: round2\(a && a\.hurting/);
  const up = block('updateZombieMirror');
  assert.match(up, /if \(ar\.setDisplay\) ar\.setDisplay\(\)/);
  assert.match(up, /if \(ar\.shouldMaterial\) ar\.shouldMaterial\(\)/);
  const apply = block('applySnapshot');
  assert.match(apply, /snap\.armorDrops/);
  assert.match(apply, /typeof z\.throwArmor === 'function'\) z\.throwArmor\(arm/);
  assert.match(apply, /guest armor drop id=/);
});

test('Round 33 exact death timing: host records real BodyGrouper/judgeDeath death-start with fade and speed 1; guest waits (pending), then plays same clip; silent playDie removes immediately', () => {
  const hook = block('installDeathFxHooks');
  assert.match(hook, /BG\.playAnimation = function \(name, times, fadeIn, progress\)/);
  assert.match(hook, /this === z\.body && String\(name\) === String\(this\.DeathAnm \|\| 'Death'\)/);
  assert.match(hook, /hostRecordDeathStart\(z, name, fadeIn, 1\)/);
  assert.match(hook, /ZP\.__coopJudgeDeathHook/);
  assert.match(hook, /hostRecordDeathStart\(this, this\.body\.DeathAnm \|\| 'Death', arguments\.length > 0 \? fade : this\.deathAnmFadeInTime, 1\)/);
  assert.match(hook, /silent: \(!!arguments\[0\] \|\| !!this\.blew\)/);
  assert.match(COOP, /'BodyGrouper', 'NodePools'\]/);
  assert.match(COOP, /M\.BodyGrouper = ns\.BodyGrouper\?\.BodyGrouper \|\| null/);
  const snap = block('buildSnapshot');
  assert.match(snap, /let deathStarts = \[\]; try \{ deathStarts = \(state\.hostDeathStarts/);
  assert.match(snap, /deathAnims, deathStarts, armorDrops/);
  const apply = block('applySnapshot');
  assert.match(apply, /z\.__coopDeathPending = true/);
  assert.match(apply, /z\.__coopHoldUntil = Date\.now\(\) \+ 4500/);
  assert.match(apply, /if \(fx\.silent\) \{/);
  assert.match(apply, /guest silent death remove id=/);
  assert.match(apply, /snap\.deathStarts/);
  assert.match(apply, /sz\.body\.playAnimation\(san, 1, Math\.max\(0, Number\(fx\.fade\) \|\| 0\)\)/);
  assert.match(apply, /guest death start id=/);
  assert.match(block('updateZombieMirror'), /!ent\.__coopZombieDying && !ent\.__coopDeathPending/);
  assert.match(block('hostDyingZombies'), /head: !!z\.haveHead, arm: !!z\.haveArm, slots: hostSlotState\(z\)/);
});

test('Round 33 Almanac completeness + Store/WorldMap panels: costume/medals in scene key, costume applied after switchPlantID retry, Store scroll, WorldMap unlock/keyShower', () => {
  assert.match(COOP, /info\.almanac \? \[info\.almanac\.win, info\.almanac\.plant, info\.almanac\.zombie, info\.almanac\.costume \?\? '', info\.almanac\.medals \? 1 : 0/);
  const host = block('almanacHostSnapshot');
  assert.match(host, /out\.costume = ctrl && ctrl\.currentCos/);
  const guest = block('guestApplyAlmanac');
  assert.match(guest, /switchPlantID loads the plant display asynchronously and calls readCostume/);
  assert.match(guest, /guestApplyAlmanac\(info\)/);
  assert.match(guest, /al\.MedalsWindow\.node\.active = !!a\.medals/);
  assert.match(guest, /ctrl\.switchCostume\(Number\(a\.costume\)\)/);
  assert.match(COOP, /guestApplyStoreScroll/);
  const scroll = block('guestApplyStoreScroll');
  assert.match(scroll, /sv\.scrollToOffset\(new \(getCC\(\)\.Vec2\)\(-Number\(s\.x\) \|\| 0, -Number\(s\.y\) \|\| 0\), 0\.1\)/);
  const scene = block('computeHostSceneInfo');
  assert.match(scene, /info\.storeScroll = o \? \{ x: Math\.round/);
  assert.match(scene, /unlock: !!\(wm && wm\.unlockWindow/);
  assert.match(block('guestApplyWorldMapPanels'), /info\.wmPanel\.unlock/);
});

test('Round 33 grid tile entities: host snapshots LnC.tilesInSquare per lane/cell; guest reconciles through native SpawnTile(type, {}, false) and destroys stale tiles', () => {
  const snap = block('buildSnapshot');
  assert.match(snap, /let tiles = \[\]; try \{ tiles = hostTilesSnapshot\(\)/);
  assert.match(snap, /conveyor, drops, graves, tiles,/);
  const host = block('hostTilesSnapshot');
  assert.match(host, /lnc && lnc\.tilesInSquare/);
  assert.match(host, /const type = String\(t\.Tile_Type \|\| ''\)/);
  assert.match(host, /out\.push\(\{ l, c, type \}\)/);
  const guest = block('guestApplyTiles');
  assert.match(guest, /wantSig = want\.join\('\|'\)/);
  assert.match(guest, /await p\.lnc\.SpawnTile\(tp, \{\}, false\)/);
  assert.match(guest, /t\.inLnC = null/);
  assert.match(guest, /guest tiles applied n=/);
  assert.match(COOP, /if \(Array\.isArray\(snap\.tiles\)\) guestApplyTiles\(snap\.tiles\)/);
});
