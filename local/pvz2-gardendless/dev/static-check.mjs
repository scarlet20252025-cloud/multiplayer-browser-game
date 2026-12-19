#!/usr/bin/env node
// Quick HTTP contract check for the PvZ2 Gardendless static hosting branch in
// scripts/html5-research-host.mjs (MIME, cache headers, ETag 304, gzip, Range,
// HEAD, path safety). Starts the multi-game host on a random loopback port and
// uses the provisioned package in local/private-games/pvz2-gardendless.
import http from 'node:http';
import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {loadGameManifests} from '../../../server/game-adapter.mjs';
import {loadGameCatalog} from '../../../server/game-catalog.mjs';
import {startHtml5ResearchHost} from '../../../scripts/html5-research-host.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..', '..');
const privateRoot = path.join(REPO, 'local', 'private-games');
const manifests = await loadGameManifests({dir: path.join(REPO, 'config', 'games')});
const catalog = await loadGameCatalog({root: privateRoot, manifests, extraRoots: {'pvz2-gardendless': privateRoot}});
const game = catalog.find(item => item.id === 'pvz2-gardendless');
assert.ok(game, 'pvz2-gardendless catalog entry missing');
const app = await startHtml5ResearchHost({root: privateRoot, games: [game], port: 0, lobbyWsUrl: 'ws://127.0.0.1:1234/lobby'});

function request(pathname, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const origin = new URL(app.url);
    const req = http.request({hostname: origin.hostname, port: origin.port, path: pathname, method, headers}, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks)}));
    });
    req.on('error', reject);
    req.end();
  });
}
const checks = {};
try {
  // 1. entry html: no-cache + gzip (small text)
  const index = await request('/pvz2-gardendless/index.html', {'accept-encoding': 'gzip'});
  assert.equal(index.status, 200);
  assert.equal(index.headers['cache-control'], 'no-cache');
  assert.equal(index.headers['content-encoding'], 'gzip');
  assert.equal(index.body[0], 0x1f); assert.equal(index.body[1], 0x8b);
  checks.index = {status: index.status, cache: index.headers['cache-control'], encoding: index.headers['content-encoding'], bytes: index.body.length};
  const indexPlain = await request('/pvz2-gardendless/index.html');
  assert.equal(indexPlain.status, 200);
  assert.equal(indexPlain.headers['content-encoding'], undefined);
  assert.ok(indexPlain.body.includes(Buffer.from('./coop.js')));
  assert.ok(indexPlain.body.includes(Buffer.from('<base href="./">')));


  // 2. shell/bundle entry: no-cache + gzip for large JS
  const mainIndex = await request('/pvz2-gardendless/assets/main/index.js', {'accept-encoding': 'gzip'});
  assert.equal(mainIndex.status, 200);
  assert.equal(mainIndex.headers['cache-control'], 'no-cache');
  assert.equal(mainIndex.headers['content-encoding'], 'gzip');
  assert.ok(mainIndex.body.length < 2000000, 'main/index.js should be gzip-compressed, got ' + mainIndex.body.length);
  checks.mainIndex = {bytes: mainIndex.body.length, encoding: mainIndex.headers['content-encoding']};
  const bundleConfig = await request('/pvz2-gardendless/assets/resources/config.json');
  assert.equal(bundleConfig.status, 200);
  assert.equal(bundleConfig.headers['cache-control'], 'no-cache');
  assert.equal(bundleConfig.headers['content-type'], 'application/json; charset=utf-8');
  assert.ok(bundleConfig.headers.etag, 'bundle config should carry a weak ETag');
  const config304 = await request('/pvz2-gardendless/assets/resources/config.json', {'if-none-match': bundleConfig.headers.etag});
  assert.equal(config304.status, 304);
  assert.equal(config304.body.length, 0);
  const configGzip = await request('/pvz2-gardendless/assets/resources/config.json', {'accept-encoding': 'gzip'});
  assert.equal(configGzip.headers.etag, bundleConfig.headers.etag, 'etag must be stable across gzip/plain');
  checks.bundleConfig = {cache: bundleConfig.headers['cache-control'], type: bundleConfig.headers['content-type'], etag304: config304.status};

  // 3. uuid-named bundle payload: immutable + gzip
  const manifest = JSON.parse(await readFile(path.join(privateRoot, 'pvz2-gardendless', 'build-manifest.json'), 'utf8'));
  const importFile = Object.keys(manifest.files).find(file => /^assets\/resources\/import\/[0-9a-f]{2}\/.+\.json$/.test(file));
  assert.ok(importFile, 'no resources import file in build-manifest');
  const importAsset = await request('/pvz2-gardendless/' + importFile, {'accept-encoding': 'gzip'});
  assert.equal(importAsset.status, 200);
  assert.equal(importAsset.headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.equal(importAsset.headers['content-encoding'], 'gzip');
  assert.equal(importAsset.headers.vary, 'Accept-Encoding');
  checks.importAsset = {file: importFile, cache: importAsset.headers['cache-control'], encoding: importAsset.headers['content-encoding']};

  // 4. audio Range (mp3) -> 206, immutable, accept-ranges
  const mp3 = Object.keys(manifest.files).find(file => /^audio\/.+\.mp3$/.test(file));
  assert.ok(mp3, 'no mp3 in build-manifest');
  const audioHead = await request('/pvz2-gardendless/' + mp3, {}, 'HEAD');
  assert.equal(audioHead.status, 200);
  assert.equal(audioHead.headers['accept-ranges'], 'bytes');
  assert.equal(audioHead.headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.equal(audioHead.body.length, 0);
  assert.equal(Number(audioHead.headers['content-length']), manifest.files[mp3].bytes);
  const audioRange = await request('/pvz2-gardendless/' + mp3, {range: 'bytes=0-1023'});
  assert.equal(audioRange.status, 206);
  assert.equal(audioRange.headers['content-range'], 'bytes 0-1023/' + manifest.files[mp3].bytes);
  assert.equal(audioRange.headers['content-length'], '1024');
  assert.equal(audioRange.body.length, 1024);
  assert.equal(audioRange.headers['content-type'], 'audio/mpeg');
  const audioSuffix = await request('/pvz2-gardendless/' + mp3, {range: 'bytes=-128'});
  assert.equal(audioSuffix.status, 206);
  assert.equal(audioSuffix.body.length, 128);
  const audioBad = await request('/pvz2-gardendless/' + mp3, {range: 'bytes=999999999999-'});
  assert.equal(audioBad.status, 416);
  checks.audio = {file: mp3, range: audioRange.status, bytes: audioRange.body.length, suffix: audioSuffix.body.length, badRange: audioBad.status};

  // 5. other MIME types
  for (const [pattern, expected] of [
    [/^cocos-js\/.+\.js$/, 'text/javascript; charset=utf-8'],
    [/^cocos-js\/assets\/.+\.wasm$/, 'application/wasm'],
    [/^assets\/resources\/native\/[0-9a-f]{2}\/.+\.avif$/, 'image/avif'],
    [/^assets\/resources\/native\/[0-9a-f]{2}\/.+\.webp$/, 'image/webp'],
    [/^assets\/resources\/import\/[0-9a-f]{2}\/.+\.cconb$/, 'application/octet-stream'],
    [/^audio\/manifest\.json$/, 'application/json; charset=utf-8'],
  ]) {
    const file = Object.keys(manifest.files).find(name => pattern.test(name));
    if (!file) continue;
    const res = await request('/pvz2-gardendless/' + file);
    assert.equal(res.status, 200, file);
    assert.equal(res.headers['content-type'], expected, file);
    checks['mime:' + path.extname(file)] = {file, type: res.headers['content-type'], status: res.status};
  }

  // 5b. levels-catalog.json (provision-generated world/day catalog, 13 worlds / 499 days)
  const catalogRes = await request('/pvz2-gardendless/levels-catalog.json');
  assert.equal(catalogRes.status, 200);
  assert.equal(catalogRes.headers['cache-control'], 'no-cache');
  assert.equal(catalogRes.headers['content-type'], 'application/json; charset=utf-8');
  const catalogBody = JSON.parse(catalogRes.body.toString('utf8'));
  assert.equal(catalogBody.worlds.length, 13);
  assert.equal(catalogBody.worlds.reduce((sum, world) => sum + world.days.length, 0), 499);
  checks.levelsCatalog = {worlds: catalogBody.worlds.length, levels: catalogBody.worlds.reduce((sum, world) => sum + world.days.length, 0)};
  const levelsRes = await request('/pvz2-gardendless/levels.json');
  assert.equal(levelsRes.status, 200);
  assert.equal(levelsRes.headers['cache-control'], 'no-cache');
  assert.equal(JSON.parse(levelsRes.body.toString('utf8')).levels.length, 15);
  checks.levelsJson = {levels: 15};

  // 6. shell modules and coop.js are no-cache; src/chunks bundle is immutable
  const coop = await request('/pvz2-gardendless/coop.js', {'accept-encoding': 'gzip'});
  assert.equal(coop.status, 200);
  assert.equal(coop.headers['cache-control'], 'no-cache');
  assert.match(coop.headers['content-type'], /^text\/javascript/);
  const chunks = await request('/pvz2-gardendless/src/chunks/bundle.js', {'accept-encoding': 'gzip'});
  assert.equal(chunks.status, 200);
  assert.equal(chunks.headers['cache-control'], 'public, max-age=31536000, immutable');
  const settings = await request('/pvz2-gardendless/src/settings.json');
  assert.equal(settings.headers['cache-control'], 'no-cache');

  // 7. path safety / unknown extension
  for (const [pathname, status] of [
    ['/pvz2-gardendless/%2e%2e/%2e%2e/server/room-lobby.mjs', 403],
    ['/pvz2-gardendless/..%2f..%2fserver/room-lobby.mjs', 403],
    ['/pvz2-gardendless/.secret', 403],
    ['/pvz2-gardendless/missing-file.json', 404],
    ['/pvz2-gardendless/file.unknownext', 404],
  ]) {
    const res = await request(pathname);
    assert.equal(res.status, status, pathname + ' -> ' + res.status);
  }
  checks.pathSafety = 'ok';
  console.log(JSON.stringify({ok: true, checks}, null, 2));
} finally {
  await app.close();
}
