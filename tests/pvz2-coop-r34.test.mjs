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

test('Round 34 generic FX layer: NodePools hook builds particleRes map lazily, records visual prefab spawns with parent descriptors, snapshots fx/fxEnds, guest replays via same particle field and polls end lifecycle', () => {
  assert.match(COOP, /'BodyGrouper', 'NodePools'\]/);
  assert.match(COOP, /M\.NodePools = ns\.NodePools\?\.NodePools \|\| null/);
  const install = block('installFxHooks');
  assert.match(install, /Particles\.onLoad assigns particleRes later/);
  assert.match(install, /const ensureMap = \(\) =>/);
  assert.match(install, /const mp = ensureMap\(\); const hit = mp && mp\.get\(prefab\)/);
  assert.match(install, /FX_SKIP_FIELDS\.has\(hit\.f\)/);
  assert.match(COOP, /const FX_SKIP_FIELDS = new Set\(\[[^\]]*'deadPlant'[^\]]*'foodLight'[^\]]*'zombieIceTrap'[^\]]*'PFLightning'[^\]]*'mintEffect'[^\]]*'icebloom_block'[^\]]*'spudow'/);
  const flush = block('flushHostFxPending');
  assert.match(flush, /state\.hostFxLive\.set\(id, \{ node, id \}\)/);
  assert.match(flush, /parent: hostFxParentDesc\(node\.parent\)/);
  const prune = block('hostPruneFx');
  assert.match(prune, /n\.activeInHierarchy/);
  assert.match(prune, /state\.hostFxEnds\.push/);
  const snap = block('buildSnapshot');
  assert.match(snap, /fx = \(state\.hostFx \|\| \[\]\)\.filter/);
  assert.match(snap, /graves, tiles, fx, fxEnds/);
  const guest = block('guestApplyFxEvents');
  assert.match(guest, /const pr = M\.Particle && M\.Particle\.particleRes/);
  assert.match(guest, /co\._fxSeen\.add\(ev\.id\)/);
  assert.match(guest, /co\._fxNodes\.set\(ev\.id, node\)/);
  assert.match(guest, /guest fx spawn id=/);
  assert.match(guest, /guest fx end id=/);
  const parent = block('guestResolveFxParent');
  assert.match(parent, /desc\.k === 'lane'/);
  assert.match(parent, /desc\.k === 'ent'/);
  assert.match(parent, /desc\.k === 'path'/);
});

test('Round 34 child armature sync: host snapshots childArmature animation/slots/time per top-level slot; guest applies slots+animation and logs guest child anim', () => {
  const host = block('hostChildState');
  assert.match(host, /ca = sl && sl\.childArmature/);
  assert.match(host, /rec\.a = String\(st\.name \|\| ''\)/);
  assert.match(host, /rec\.ts = Math\.round/);
  const guest = block('guestApplyChildState');
  assert.match(guest, /const wantA = rec\.a \? String\(rec\.a\) : ''/);
  assert.match(guest, /if \(curA !== wantA\)/);
  assert.match(guest, /an\.play\(wantA, 1 \/ 0\)/);
  assert.match(guest, /st\.currentTime = wantT/);
  assert.match(guest, /guest child anim slot=/);
  const snap = block('buildSnapshot');
  assert.match(snap, /children: hostChildState\(p\)/);
  assert.match(snap, /children: hostChildState\(z\)/);
  const up = block('updatePlantMirror');
  assert.match(up, /guestApplySlotState\(ent, p\.slots\); guestApplyChildState\(ent, p\.children\)/);
  const uz = block('updateZombieMirror');
  assert.match(uz, /guestApplySlotState\(ent, z\.slots\); } guestApplyChildState\(ent, z\.children\)/);
  assert.match(block('hostDyingZombies'), /children: hostChildState\(z\)/);
});

test('Round 34 persistent state: mint/shield/icebloom helpers create native guest visuals and cleanup on destroy; icebloom component is not overwritten by generic field loop; freeze replays onChill/onFrozen/_onStunned and guards icebloom', () => {
  assert.match(block('buildSnapshot'), /mint: !!p\._MintBoosted, shield: !!\(p\.mirror_shield_psd && Number\(p\.mirror_shield_cd\) > 0\)/);
  const mint = block('guestSyncPlantMint');
  assert.match(mint, /M\.Particle\.mintEffect/);
  assert.match(mint, /ad\.playAnimation\('Spawn', 1\)/);
  assert.match(mint, /ad\.playAnimation\('Die', 1\)/);
  assert.match(COOP, /function coopArmatureComp\(node\)/);
  const shield = block('guestSyncPlantShield');
  assert.match(shield, /const prefab = ent\.shieldPFB \|\| null/);
  assert.match(shield, /ad\.playAnimation\('Spawn', 1 \/ 0\)/);
  const ice = block('guestSyncZombieIceBloom');
  assert.match(ice, /typeof ent\.icebloom === 'function'/);
  assert.match(ice, /comp\.setZombie\(ent\)/);
  assert.match(ice, /if \(typeof b\.die === 'function'\) b\.die\(\)/);
  const uz = block('updateZombieMirror');
  assert.ok(!/\[['"]icebloom_block['"], z\.iceBloom\]/.test(uz), 'generic loop must not overwrite icebloom component with boolean');
  assert.match(uz, /if \(z\.iceBloom != null\) \{ try \{ guestSyncZombieIceBloom\(ent, z\.iceBloom\)/);
  assert.match(uz, /const prevF = Number\(ent\.freeze\) \|\| 0, prevC = Number\(ent\.chill\) \|\| 0/);
  assert.match(uz, /ent\.onChill\(wantC \|\| wantF\)/);
  assert.match(uz, /ent\.onFrozen\(wantF\)/);
  assert.match(uz, /ent\._onStunned\(wantF\)/);
  assert.match(uz, /wantF > 0 && !ent\.icebloom_block && !ent\.icetrapDB && typeof ent\.dealFreeze === 'function'/);
  const dm = block('destroyMirror');
  assert.match(dm, /e\.__coopMintNode/);
  assert.match(dm, /e\.__coopShieldNode/);
  assert.match(dm, /ib\.node/);
  const snap = block('buildSnapshot');
  assert.match(snap, /iceId: \(\(\) => \{ try \{ if \(z\.iceblock\) \{ if \(z\.iceblock\.__netId == null\) z\.iceblock\.__netId = \+\+netSeq; return z\.iceblock\.__netId; \}/);
  assert.match(snap, /iceHp: \(\(\) => \{ try \{ if \(z\.iceblock && z\.iceblock\.health != null\) return Math\.round\(z\.iceblock\.health\)/);
  const uz2 = block('updateZombieMirror');
  assert.match(uz, /const te = mirror\.tombs\.get\(z\.iceId\)/);
  assert.match(uz, /if \(ent\._iceblock !== tomb\) \{ try \{ ent\.iceblock = tomb;/);
  assert.match(uz, /ent\.iceblock = null;/);
  assert.match(uz, /ent\.icebloom_block\.characterUpdate\(0\)/);
});

test('Round 34 menu fixes: hostAlmanacClick forwards MedalsWindow cc.Button clickEvents first; WorldMap scene key includes unlock/keyShower', () => {
  const click = block('hostAlmanacClick');
  assert.match(click, /if \(al\.MedalsWindow && al\.MedalsWindow\.node && al\.MedalsWindow\.node\.activeInHierarchy\)/);
  assert.match(click, /root\.getComponentsInChildren\(cc\.Button\)/);
  assert.match(click, /typeof al\.MedalsWindow\[h\] === 'function'/);
  assert.match(click, /host click medals /);
  assert.match(click, /if \(inBox\(root\)\) return true;/);
  const key = block('hostSceneKeyOf');
  assert.match(key, /info\.wmPanel\.unlock \? 1 : 0, info\.wmPanel\.keyShower \? 1 : 0/);
});

test('Round 34 Gum independent entity: host gumOn hook remembers prefab/base/mult; guest recreates native Gum from prefab uuid, follows health stages and removes on die', () => {
  const hook = block('installGumHook');
  assert.match(hook, /state\.hostGumPrefabUuid = String\(prefab\.uuid \|\| prefab\._uuid \|\| ''\)/);
  assert.match(hook, /state\.hostGumBase = Number\(baseHp\) \|\| 1000; state\.hostGumMult = Number\(mult\) \|\| 1/);
  const snap = block('buildSnapshot');
  assert.match(snap, /gumUuid: \(z\._gum \? String\(state\.hostGumPrefabUuid \|\| ''\) : ''\)/);
  assert.match(snap, /gumHp: \(z\._gum && z\._gum\.health != null/);
  const uz = block('updateZombieMirror');
  assert.match(uz, /if \(!g && typeof ent\.gumOn === 'function'\)/);
  assert.match(uz, /getCC\(\)\.assetManager\.assets\.get\(uuid\)/);
  assert.match(uz, /ent\.gumOn\(prefab, Number\(z\.gumBase\) \|\| 1000, Number\(z\.gumMult\) \|\| 1\)/);
  assert.match(uz, /g\.health = Number\(z\.gumHp\)/);
  assert.match(uz, /g\.characterUpdate\(0\)/);
  assert.match(uz, /guest gum remove id=/);
});
