#!/usr/bin/env node
// Package local/private-games/pvz2-gardendless into a release zip whose root
// entry is `pvz2-gardendless/...` (extract on the server with tar.exe -xf).
// Validates build-manifest.json (fileCount, bytes, coop.sha256, non-stub
// coop.js) before zipping. The zip itself is intentionally NOT built here by
// default during platform prep; run it after the final provision:
//   node local/pvz2-gardendless/dev/build-package-zip.mjs
//   node local/pvz2-gardendless/dev/build-package-zip.mjs --check-only
// Options: --package <dir> --output <zip> --allow-stub --check-only
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile, readdir, rm, stat} from 'node:fs/promises';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..', '..');
const argv = process.argv.slice(2);
const flag = name => argv.includes(name);
const opt = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback; };
const packageDir = path.resolve(REPO, opt('--package', 'local/private-games/pvz2-gardendless'));
const outputZip = path.resolve(REPO, opt('--output', 'local/pvz-deploy/pvz2-gardendless-package.zip'));
const allowStub = flag('--allow-stub');
const checkOnly = flag('--check-only');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = message => { throw Error('PVZ2_PACKAGE_FAILED: ' + message); };
async function walk(dir, base) {
  const out = [];
  for (const entry of (await readdir(dir, {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await walk(full, base));
    else if (entry.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

const pkgInfo = await stat(packageDir).catch(() => null);
if (!pkgInfo?.isDirectory()) fail('package directory missing: ' + packageDir);
const manifestPath = path.join(packageDir, 'build-manifest.json');
let manifest;
try { manifest = JSON.parse(await readFile(manifestPath, 'utf8')); }
catch { fail('build-manifest.json missing or invalid: ' + manifestPath); }
const files = await walk(packageDir, packageDir);
const payload = files.filter(rel => rel !== 'build-manifest.json');
let bytes = 0;
for (const rel of files) bytes += (await stat(path.join(packageDir, rel))).size;
const payloadBytes = bytes - (await stat(manifestPath)).size;
if (payload.length !== manifest.fileCount)
  fail('fileCount mismatch: actual=' + payload.length + ' manifest=' + manifest.fileCount);
if (payloadBytes !== manifest.bytes)
  fail('bytes mismatch: actual=' + payloadBytes + ' manifest=' + manifest.bytes + ' (total files incl. manifest=' + bytes + ')');
const coopPath = path.join(packageDir, 'coop.js');
const coopBytes = await readFile(coopPath).catch(() => null);
if (!coopBytes) fail('coop.js missing in package');
const coopSha = sha256(coopBytes);
if (manifest.coop?.sha256 !== coopSha)
  fail('coop.js sha256 mismatch: actual=' + coopSha + ' manifest=' + manifest.coop?.sha256 + ' (re-run scripts/provision-pvz2-gardendless.mjs)');
if (manifest.coopStub === true && !allowStub)
  fail('package contains the stub coop.js (run scripts/provision-pvz2-gardendless.mjs with the real adapter, or pass --allow-stub)');
const indexText = await readFile(path.join(packageDir, 'index.html'), 'utf8');
if (!/<script[^>]+src=["']\.\/coop\.js["']/.test(indexText)) fail('index.html does not include ./coop.js');
const summary = {
  package: path.relative(REPO, packageDir).split(path.sep).join('/'),
  version: manifest.version ?? null,
  cocosEngine: manifest.upstream?.cocosEngine ?? null,
  fileCount: payload.length, bytes: payloadBytes,
  coopSha256: coopSha, coopStub: manifest.coopStub === true,
  upstream: manifest.upstream ?? null,
};
if (checkOnly) {
  console.log(JSON.stringify({ok: true, checkOnly: true, ...summary}, null, 2));
} else {
  const parent = path.dirname(packageDir);
  const dirName = path.basename(packageDir);
  await rm(outputZip, {force: true});
  const tar = spawnSync('tar.exe', ['-a', '-cf', outputZip, '-C', parent, dirName], {encoding: 'utf8'});
  if (tar.status !== 0) fail('zip failed: ' + (tar.stderr || '').slice(0, 300));
  const info = await stat(outputZip);
  const list = spawnSync('tar.exe', ['-tf', outputZip], {encoding: 'utf8'});
  const entries = (list.stdout || '').split(/\r?\n/).filter(line => line && !line.endsWith('/'));
  if (entries.length !== payload.length + 1)
    fail('zip entry count mismatch: zip=' + entries.length + ' expected=' + (payload.length + 1));
  if (!entries.some(line => line === dirName + '/coop.js')) fail('zip does not contain ' + dirName + '/coop.js');
  console.log(JSON.stringify({ok: true, zip: path.relative(REPO, outputZip).split(path.sep).join('/'), zipBytes: info.size, entries: entries.length, ...summary}, null, 2));
}
