import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {validateGameManifest, RUNTIME_POLICY} from '../server/game-adapter.mjs';
import {loadGameCatalog, publicCatalog} from '../server/game-catalog.mjs';
import {PVZ2_RUNTIME, PVZ2_SOCKET, PVZ2_SEATS} from '../adapters/pvz2-gardendless/protocol.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = path.join(REPO, 'config', 'games', 'pvz2-gardendless.json');
const levelsPath = path.join(REPO, 'adapters', 'pvz2-gardendless', 'web', 'levels.json');
const rawManifest = async () => JSON.parse(await readFile(manifestPath, 'utf8'));

test('pvz2-gardendless manifest validates and declares the cooperative runtime', async () => {
  const manifest = validateGameManifest(await rawManifest(), {file: 'pvz2-gardendless.json'});
  assert.equal(manifest.id, 'pvz2-gardendless');
  assert.equal(manifest.runtime, PVZ2_RUNTIME);
  assert.equal(manifest.adapter, PVZ2_RUNTIME);
  assert.equal(manifest.online, true);
  assert.equal(manifest.listed, true);
  assert.equal(manifest.seats, 2);
  assert.equal(manifest.minSeats, 2);
  assert.equal(manifest.capabilities.authority, true);
  assert.equal(manifest.capabilities.levelVote, true);
  assert.equal(manifest.package.dir, 'pvz2-gardendless');
  assert.equal(manifest.package.levels, 'levels.json');
  assert.ok(RUNTIME_POLICY[PVZ2_RUNTIME]?.requiredCapabilities.includes('authority'));
  assert.equal(PVZ2_SOCKET, '/pvz2-gardendless');
  assert.equal(PVZ2_SEATS, 2);
});

test('pvz2-gardendless rejects mismatched adapter and non-two-seat manifests', async () => {
  const base = await rawManifest();
  assert.throws(() => validateGameManifest({...base, adapter: 'pvz-coop'}), /pvz-coop runtime and adapter must be used together/);
  assert.throws(() => validateGameManifest({...base, adapter: 'fireboy-html5'}), /pvz2-gardendless runtime and adapter must be used together/);
  const pvz2Manifest = await rawManifest();
  assert.throws(() => validateGameManifest({...pvz2Manifest, runtime: 'pvz-coop'}), /pvz-coop runtime and adapter must be used together/);
  assert.throws(() => validateGameManifest({...base, seats: 3, minSeats: 3}), /pvz2-gardendless requires exactly two players/);
  assert.throws(() => validateGameManifest({...base, capabilities: {authority: true}}), /online runtime requires capability levelVote/);
  assert.throws(() => validateGameManifest({...base, capabilities: {authority: true, levelVote: true, spectator: true}}), /unknown capability spectator/);
});

const EXPECTED_LEVELS = [
  [0, '原版冒险 · 游戏内自由选关'],
];

test('pvz2-gardendless levels.json has a single lobby entry (in-game free level select, like pvz-coop)', async () => {
  const levels = JSON.parse(await readFile(levelsPath, 'utf8')).levels;
  assert.equal(levels.length, 1);
  assert.deepEqual(levels.map(level => level.id), [0]);
  assert.equal(levels[0].title, '原版冒险 · 游戏内自由选关');
  assert.equal(levels[0].name, undefined);
  assert.equal(levels[0].type, 'coop');
});

test('pvz2-gardendless loads through the catalog from extraRoots and exposes its levels', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pvz2-catalog-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  await mkdir(path.join(root, 'pvz2-gardendless'), {recursive: true});
  await writeFile(path.join(root, 'pvz2-gardendless', 'levels.json'), await readFile(levelsPath, 'utf8'));
  const manifest = validateGameManifest(await rawManifest(), {file: 'pvz2-gardendless.json'});
  const catalog = await loadGameCatalog({root, manifests: [manifest], extraRoots: {'pvz2-gardendless': root}});
  assert.equal(catalog.length, 1);
  const game = catalog[0];
  assert.equal(game.id, 'pvz2-gardendless');
  assert.equal(game.runtime, PVZ2_RUNTIME);
  assert.equal(game.entryPath, '/pvz2-gardendless/index.html');
  assert.equal(game.serveRoot, root);
  assert.deepEqual(game.levels.map(level => level.id), [0]);
  assert.deepEqual(game.levels.map(level => level.title), ['原版冒险 · 游戏内自由选关']);
  assert.equal(game.levels[0].name, undefined);
  assert.deepEqual(game.levels[0], {id: 0, order: 0, type: 'coop', time: null, title: '原版冒险 · 游戏内自由选关'});
  assert.equal(game.capabilities.authority, true);
  assert.equal(game.capabilities.levelVote, true);
  const listed = publicCatalog(catalog);
  assert.equal(listed[0].runtime, PVZ2_RUNTIME);
  assert.equal(listed[0].levels.length, 1);
  assert.equal(listed[0].levels[0].title, '原版冒险 · 游戏内自由选关');
});

test('catalog keeps flash level titles optional so old levels.json shapes do not change', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pvz2-catalog-flash-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  // pvz-coop manifest + a bare levels.json without title/name: the public level
  // object must stay exactly {id, order, type, time}.
  await mkdir(path.join(root, 'pvz-coop'), {recursive: true});
  await writeFile(path.join(root, 'pvz-coop', 'levels.json'), JSON.stringify({levels: [{id: 0, type: 'coop'}]}));
  const coopManifest = validateGameManifest(JSON.parse(await readFile(path.join(REPO, 'config', 'games', 'pvz-coop.json'), 'utf8')), {file: 'pvz-coop.json'});
  const catalog = await loadGameCatalog({root, manifests: [coopManifest], extraRoots: {'pvz-coop': root}});
  assert.deepEqual(catalog[0].levels, [{id: 0, order: 0, type: 'coop', time: null}]);
  // The real pvz-coop levels.json carries a title; it is now passed through and
  // the lobby still renders 原版冒险 via its pvz-coop rule.
  const realCoopLevels = JSON.parse(await readFile(path.join(REPO, 'adapters', 'pvz-coop', 'web', 'levels.json'), 'utf8'));
  await writeFile(path.join(root, 'pvz-coop', 'levels.json'), JSON.stringify(realCoopLevels));
  const catalog2 = await loadGameCatalog({root, manifests: [coopManifest], extraRoots: {'pvz-coop': root}});
  assert.equal(catalog2[0].levels[0].title, '原版冒险');
  assert.equal(catalog2[0].levels[0].order, 0);
});
