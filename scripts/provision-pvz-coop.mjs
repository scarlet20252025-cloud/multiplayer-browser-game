#!/usr/bin/env node
// Assemble the private pvz-coop package: the PvZ-Portable (PvZ 95 Co-op) WASM
// build, its shell page, the GOTY main.pak + properties assets and levels.json.
// Game assets are copyrighted and never committed; the WASM build is produced
// from adapters/pvz-coop/wasm source patches (see README).
// Usage:
//   node scripts/provision-pvz-coop.mjs \
//     --build E:/pvz1-wasm-src/build-wasm \
//     --assets local/pvz-research/pvz1-assets/goty/Plants Vs Zombies \
//     --output local/private-games/pvz-coop
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {cp, mkdir, readFile, writeFile, rm, rename, stat, readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const {values} = parseArgs({options: {
  build: {type: 'string'}, assets: {type: 'string'}, output: {type: 'string'}, font: {type: 'string'},
}});
const build = path.resolve(REPO_ROOT, values.build ?? process.env.PVZ_WASM_BUILD ?? 'local/pvz1-wasm-build');
const assets = path.resolve(REPO_ROOT, values.assets ?? 'local/pvz-research/pvz1-assets/goty/Plants Vs Zombies');
const output = path.resolve(REPO_ROOT, values.output ?? 'local/private-games/pvz-coop');
const levelsJson = path.join(REPO_ROOT, 'adapters/pvz-coop/web/levels.json');
const font = path.resolve(REPO_ROOT, values.font ?? 'local/pvz-research/pvz1-assets/fonts/fzse_gbk.ttf');
const PROPERTY_FILES = ['default.xml', 'Layout.xml', 'partner.xml', 'partner_logo.jpg'];
const fail = message => { throw Error('PVZ_PROVISION_FAILED: ' + message); };
const exists = async file => stat(file).then(() => true, () => false);

for (const name of ['pvz95-coop.html', 'pvz95-coop.js', 'pvz95-coop.wasm'])
  if (!(await exists(path.join(build, name)))) fail('WASM build output missing: ' + path.join(build, name));
if (!(await exists(path.join(assets, 'main.pak')))) fail('GOTY main.pak missing in ' + assets);
for (const name of PROPERTY_FILES)
  if (!(await exists(path.join(assets, 'properties', name)))) fail('GOTY properties/' + name + ' missing in ' + assets);
if (!(await exists(levelsJson))) fail('levels.json missing: ' + levelsJson);
if (output === build || output === assets || build.startsWith(output + path.sep) || assets.startsWith(output + path.sep))
  fail('output must not overlap the build or asset directories');

const tmp = output + '.tmp-' + process.pid;
await rm(tmp, {recursive: true, force: true});
await mkdir(tmp, {recursive: true});
try {
  await cp(path.join(build, 'pvz95-coop.html'), path.join(tmp, 'index.html'));
  await cp(path.join(build, 'pvz95-coop.js'), path.join(tmp, 'pvz95-coop.js'));
  await cp(path.join(build, 'pvz95-coop.wasm'), path.join(tmp, 'pvz95-coop.wasm'));
  await cp(levelsJson, path.join(tmp, 'levels.json'));
  const cover = path.join(REPO_ROOT, 'public/lobby/art/covers/pvz-coop.webp');
  if (!(await exists(cover))) fail('lobby cover missing: ' + cover);
  await cp(cover, path.join(tmp, 'cover.webp'));
  // GB2312 subset of a CJK font: TrueTypeFontFallback reads /fonts/fzse_gbk.ttf
  // so lobby nicknames with Chinese characters render inside the game.
  if (!(await exists(font))) fail('CJK fallback font missing: ' + font);
  await mkdir(path.join(tmp, 'assets/fonts'), {recursive: true});
  await cp(font, path.join(tmp, 'assets/fonts/fzse_gbk.ttf'));
  await mkdir(path.join(tmp, 'assets/properties'), {recursive: true});
  // Split main.pak into four part files: the shell downloads them in parallel
  // (and the server gzips each part), instead of one slow 43 MB stream.
  const pak = await readFile(path.join(assets, 'main.pak'));
  const pakPartCount = 4;
  const pakChunk = Math.ceil(pak.length / pakPartCount);
  const pakParts = [];
  const sizes = {};
  for (let i = 0; i < pakPartCount && i * pakChunk < pak.length; i++) {
    const name = 'main.pak.part' + i;
    const size = Math.min((i + 1) * pakChunk, pak.length) - i * pakChunk;
    await writeFile(path.join(tmp, 'assets', name), pak.subarray(i * pakChunk, i * pakChunk + size));
    pakParts.push(name);
    sizes[name] = size;
  }
  const manifestFiles = [...pakParts];
  for (const name of PROPERTY_FILES) {
    await cp(path.join(assets, 'properties', name), path.join(tmp, 'assets/properties', name));
    manifestFiles.push('properties/' + name);
    sizes['properties/' + name] = (await readFile(path.join(assets, 'properties', name))).length;
  }
  manifestFiles.push('fonts/fzse_gbk.ttf');
  sizes['fonts/fzse_gbk.ttf'] = (await readFile(font)).length;
  await writeFile(path.join(tmp, 'assets/manifest.json'),
    JSON.stringify({files: manifestFiles, parts: {'main.pak': pakParts}, sizes}, null, 2) + '\n');
  await writeFile(path.join(tmp, 'LICENSE-NOTE.txt'), [
    'Plants vs. Zombies: Game of the Year Edition assets (main.pak, properties/) are',
    'copyright PopCap Games / Electronic Arts. They are included here only because the',
    'project owner confirmed authorization for this private mini-game site deployment.',
    '',
    'The WebAssembly runtime is built from PvZ-Portable (LGPL-3.0-or-later) plus the',
    'PvZ 95 Co-op host-authoritative multiplayer layer. Source modifications and build',
    'notes are published in adapters/pvz-coop/ of the project repository.',
    '',
  ].join('\n'));

  async function walk(dir, base) {
    const out = [];
    for (const entry of (await readdir(dir, {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...await walk(full, base));
      else if (entry.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
    }
    return out;
  }
  const files = {};
  let bytes = 0;
  for (const rel of await walk(tmp, tmp)) {
    if (rel === 'build-manifest.json') continue;
    const data = await readFile(path.join(tmp, rel));
    files[rel] = {sha256: createHash('sha256').update(data).digest('hex'), bytes: data.length};
    bytes += data.length;
  }
  const manifest = {schemaVersion: 1, game: 'pvz-coop', packageKind: 'wasm-pvz-portable-pvz95-coop',
    ruleset: 'original', builtAt: new Date().toISOString(),
    wasmBuild: {html: 'pvz95-coop.html', js: 'pvz95-coop.js', wasm: 'pvz95-coop.wasm'},
    fileCount: Object.keys(files).length, bytes, files};
  await writeFile(path.join(tmp, 'build-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

  await rm(output, {recursive: true, force: true});
  await mkdir(path.dirname(output), {recursive: true});
  await rename(tmp, output);
  console.log(JSON.stringify({ok: true, game: 'pvz-coop', output, fileCount: manifest.fileCount, bytes}));
} catch (error) {
  await rm(tmp, {recursive: true, force: true}).catch(() => {});
  throw error;
}
