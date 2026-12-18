#!/usr/bin/env node
// Assemble the private PvZ2 Gardendless package: the local static mirror
// (local/pvz2-gardendless/site, 0.16.31 Cocos web build) plus the in-page
// co-op adapter (adapters/pvz2-gardendless/web/coop.js) and levels.json.
// The entry index.html gets <script type="module" src="./coop.js"></script>
// right before </body>; <base href="./"> and the offline shim stay untouched
// (plus a data: favicon and the WebSocket static constants patch).
// Usage:
//   node scripts/provision-pvz2-gardendless.mjs              # full copy + rename (atomic, ~24s)
//   node scripts/provision-pvz2-gardendless.mjs --sync       # incremental in-place sync (copies only changed files, removes extras)
//   node scripts/provision-pvz2-gardendless.mjs --sync --coop local/pvz2-gardendless/dev/stub-coop.js
//   --site <dir> --output <dir> --out <dir> --coop <file> --levels <file> --cover <file> --keep-extra
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {cp, mkdir, readFile, writeFile, rm, rename, stat, lstat, readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const {values} = parseArgs({options: {
  site: {type: 'string'}, output: {type: 'string'}, out: {type: 'string'},
  coop: {type: 'string'}, levels: {type: 'string'}, cover: {type: 'string'},
  'keep-extra': {type: 'boolean'}, sync: {type: 'boolean'},
}});
const siteRoot = path.resolve(REPO_ROOT, values.site ?? 'local/pvz2-gardendless/site');
const output = path.resolve(REPO_ROOT, values.output ?? values.out ?? 'local/private-games/pvz2-gardendless');
const coop = path.resolve(REPO_ROOT, values.coop ?? 'adapters/pvz2-gardendless/web/coop.js');
const levelsJson = path.resolve(REPO_ROOT, values.levels ?? 'adapters/pvz2-gardendless/web/levels.json');
const cover = path.resolve(REPO_ROOT, values.cover ?? 'public/lobby/art/covers/pvz2-gardendless.webp');
const keepExtra = values['keep-extra'] === true;
const syncMode = values.sync === true;
// Byte-identical redundant copies left in the mirror root by parallel analysis
// (see local/pvz2-gardendless/REPORT-MIRROR.md §7); no page references them.
const EXCLUDED = new Set(['cc.js', 'engine.js', 'settings.json', 'system.bundle.js']);
const SCRIPT_TAG = '<script type="module" src="./coop.js"></script>';
const fail = message => { throw Error('PVZ2_PROVISION_FAILED: ' + message); };
const exists = async file => stat(file).then(info => info.isFile(), () => false);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
async function fileInfo(file) {
  try { return await lstat(file); } catch { return null; }
}
async function walk(dir, base) {
  const out = [];
  for (const entry of (await readdir(dir, {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await walk(full, base));
    else if (entry.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

// ---- validate inputs -------------------------------------------------------
const siteInfo = await fileInfo(siteRoot);
if (!siteInfo || siteInfo.isSymbolicLink() || !siteInfo.isDirectory())
  fail('site mirror directory missing (must be a real directory, not a symlink): ' + siteRoot);
if (!(await exists(path.join(siteRoot, 'index.html')))) fail('site mirror has no index.html: ' + siteRoot);
if (!(await exists(coop))) {
  fail('coop script missing: ' + coop + '\n' +
    '  The in-page co-op adapter (adapters/pvz2-gardendless/web/coop.js) is produced by the coop-core task.\n' +
    '  Pass --coop local/pvz2-gardendless/dev/stub-coop.js to assemble a smoke-test package before it lands.');
}
if (!(await exists(levelsJson))) fail('levels.json missing: ' + levelsJson);
let levels;
try { levels = JSON.parse(await readFile(levelsJson, 'utf8')); }
catch { fail('levels.json is not valid JSON: ' + levelsJson); }
if (!Array.isArray(levels?.levels) || !levels.levels.length ||
    levels.levels.some(level => !Number.isInteger(level?.id) || level.id < 0))
  fail('levels.json must contain a non-empty levels[] with integer ids: ' + levelsJson);
if (!(await exists(cover))) fail('lobby cover missing: ' + cover);
const overlaps = (a, b) => a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep);
if (overlaps(output, siteRoot)) fail('output must not overlap the site mirror: ' + output);

// ---- generated package files ----------------------------------------------
const siteIndexText = await readFile(path.join(siteRoot, 'index.html'), 'utf8');
const siteShimPath = path.join(siteRoot, 'offline-shim.js');
const siteShimText = (await exists(siteShimPath)) ? await readFile(siteShimPath, 'utf8') : null;
const coopBytes = await readFile(coop);
const levelsBytes = await readFile(levelsJson);
const coverBytes = await readFile(cover);
const appInfo = JSON.parse(await readFile(path.join(siteRoot, 'app-info.json'), 'utf8').catch(() => '{}'));
const settings = JSON.parse(await readFile(path.join(siteRoot, 'src', 'settings.json'), 'utf8').catch(() => '{}'));

// ---- levels-catalog.json: full world/day catalog for the in-page level picker ----
// Scanned from the resources bundle config.paths (paths like "levels/egypt1");
// only pure numeric days count (cowboy22_1, lod_*, dangerroom etc. are skipped).
// Not the lobby list (that stays adapters/pvz2-gardendless/web/levels.json).
const LEVEL_WORLDS = [
  ['egypt', '神秘埃及'], ['pirate', '海盗港湾'], ['cowboy', '狂野西部'], ['kongfu', '功夫世界'],
  ['future', '未来世界'], ['dark', '黑暗时代'], ['beach', '巨浪沙滩'], ['iceage', '冰河世界'],
  ['lostcity', '失落之城'], ['sky', '天空之城'], ['dino', '恐龙危机'], ['modern', '摩登世界'],
  ['eighties', '摇滚年代'],
];
function buildLevelsCatalog(config) {
  const days = new Map(LEVEL_WORLDS.map(([id]) => [id, new Set()]));
  for (const value of Object.values(config?.paths ?? {})) {
    const levelPath = Array.isArray(value) ? value[0] : null;
    if (typeof levelPath !== 'string') continue;
    const match = /^levels\/([a-z]+)(\d+)$/.exec(levelPath);
    if (!match || !days.has(match[1])) continue;
    days.get(match[1]).add(Number(match[2]));
  }
  const worlds = [];
  for (const [id, name] of LEVEL_WORLDS) {
    const list = [...days.get(id)].sort((a, b) => a - b);
    if (list.length) worlds.push({id, name, days: list});
  }
  return {worlds};
}
const resourcesConfig = JSON.parse(await readFile(path.join(siteRoot, 'assets', 'resources', 'config.json'), 'utf8').catch(() => '{}'));
const levelsCatalog = buildLevelsCatalog(resourcesConfig);
if (!levelsCatalog.worlds.length)
  fail('levels-catalog: no levels/<world><day> paths found in assets/resources/config.json');
const levelsCatalogBytes = Buffer.from(JSON.stringify(levelsCatalog, null, 2) + '\n', 'utf8');
const levelsCatalogStats = {
  worlds: levelsCatalog.worlds.length,
  levels: levelsCatalog.worlds.reduce((sum, world) => sum + world.days.length, 0),
  perWorld: Object.fromEntries(levelsCatalog.worlds.map(world => [world.id, world.days.length])),
};
const version = appInfo?.Version ?? null;
const cocosEngine = settings?.CocosEngine ?? null;
const coopStub = /stand-in for adapters\/pvz2-gardendless\/web\/coop\.js/i.test(coopBytes.toString('utf8'));
const coopSha256 = sha256(coopBytes);
const coopSource = path.relative(REPO_ROOT, coop).split(path.sep).join('/');

function prepareIndex(html) {
  let out = html;
  if (!/<script[^>]+src=["']\.\/coop\.js["']/.test(out)) {
    if (!/<\/body>/i.test(out)) fail('index.html has no </body> to inject coop.js before');
    out = out.replace(/<\/body>/i, `  ${SCRIPT_TAG}\n</body>`);
  }
  let baseInjected = false;
  if (!/<base\s/i.test(out)) {
    if (!/<head[^>]*>/i.test(out)) fail('index.html has neither <base> nor <head>');
    out = out.replace(/<head[^>]*>/i, tag => tag + '\n  <base href="./">');
    baseInjected = true;
  }
  // The upstream site has no favicon; an empty data: icon avoids a pointless
  // /favicon.ico 404 in the lobby host every time the game page loads.
  let faviconInjected = false;
  if (!/<link[^>]+rel=["']?icon/i.test(out)) {
    if (!/<\/head>/i.test(out)) fail('index.html has no </head>');
    out = out.replace(/<\/head>/i, '  <link rel="icon" href="data:,">\n</head>');
    faviconInjected = true;
  }
  return {html: out, baseInjected, faviconInjected};
}
function prepareShim(text) {
  if (!text) return text;
  let out = text;
  // Same-host WebSockets are how coop.js reaches the lobby relay. The mirror's
  // shim compared URL.origin (ws:// vs http://), which blocked the relay when
  // the site was served from a non-local host name (public LAN origin).
  const oldWs = "if (OS) window.WebSocket = function (url, protocols) { if (!isLocal(url)) { blocked(url); throw new Error('Offline mirror: external WebSocket blocked: ' + url); } return protocols === undefined ? new OS(url) : new OS(url, protocols); };";
  const newWs = "if (OS) window.WebSocket = function (url, protocols) { var sameHost=false; try { sameHost = isLocal(url) || new URL(url, location.href).hostname === location.hostname; } catch (e) {} if (!sameHost) { blocked(url); throw new Error('Offline mirror: external WebSocket blocked: ' + url); } return protocols === undefined ? new OS(url) : new OS(url, protocols); };";
  if (out.includes(oldWs)) out = out.replace(oldWs, newWs);
  // The mirror's offline-shim replaces window.WebSocket with a wrapper function
  // but does not copy the static CONNECTING/OPEN/CLOSING/CLOSED constants, so
  // `ws.readyState === WebSocket.OPEN` would compare against undefined in the
  // co-op adapter. Add the constants again (idempotent, wrapper kept as-is).
  if (!out.includes('window.WebSocket[k] = OS[k]') &&
      out.includes('window.WebSocket.prototype = OS && OS.prototype;')) {
    out = out.replace('window.WebSocket.prototype = OS && OS.prototype;',
      'window.WebSocket.prototype = OS && OS.prototype;\n  if (OS) { try { [\'CONNECTING\',\'OPEN\',\'CLOSING\',\'CLOSED\'].forEach(function (k) { if (OS[k] !== undefined) window.WebSocket[k] = OS[k]; }); } catch (e) {} }');
  }
  return out;
}
const preparedIndex = prepareIndex(siteIndexText);
const preparedShim = prepareShim(siteShimText);
const LICENSE_NOTE = [
  'PvZ2 Gardendless 0.16.31 static web build (Cocos Creator 3.8.4) assets are',
  'copyright PopCap Games / Electronic Arts and the Gardendless project authors.',
  'They are included here only because this private mini-game site is not public.',
  'The in-page co-op adapter lives in adapters/pvz2-gardendless/web/ of the project repository.',
  'Source mirror: play.pvzge.com release c7d373c6251e64283281b7f23548cedf3597badf (local mirror, offline).',
  '',
].join('\n');
const generated = new Map([
  ['index.html', Buffer.from(preparedIndex.html, 'utf8')],
  ['coop.js', coopBytes],
  ['levels.json', levelsBytes],
  ['cover.webp', coverBytes],
  ['levels-catalog.json', levelsCatalogBytes],
  ['LICENSE-NOTE.txt', Buffer.from(LICENSE_NOTE, 'utf8')],
  ...(preparedShim !== null ? [['offline-shim.js', Buffer.from(preparedShim, 'utf8')]] : []),
]);
const allSiteFiles = (await walk(siteRoot, siteRoot)).filter(rel => keepExtra || !EXCLUDED.has(rel));
const copyRels = allSiteFiles.filter(rel => !generated.has(rel));
const expectedSet = new Set([...copyRels, ...generated.keys(), 'build-manifest.json']);
const excludedList = keepExtra ? [] : [...EXCLUDED];
const meta = {
  version, cocosEngine, coopSha256, coopSource, coopStub, levelsCatalogStats,
  coopScriptPresent: /<script[^>]+src=["']\.\/coop\.js["']/.test(preparedIndex.html),
  baseInjected: preparedIndex.baseInjected,
  faviconInjected: preparedIndex.faviconInjected,
  offlineShimPatched: preparedShim !== null && preparedShim.includes('window.WebSocket[k] = OS[k]'),
};

async function buildManifest(root) {
  const files = {};
  let bytes = 0;
  for (const rel of await walk(root, root)) {
    if (rel === 'build-manifest.json') continue;
    const data = await readFile(path.join(root, rel));
    files[rel] = {sha256: sha256(data), bytes: data.length};
    bytes += data.length;
  }
  return {
    schemaVersion: 1,
    game: 'pvz2-gardendless',
    packageKind: 'cocos-web-pvz2-gardendless',
    version,
    upstream: {
      site: 'play.pvzge.com',
      release: 'c7d373c6251e64283281b7f23548cedf3597badf',
      version,
      cocosEngine,
      mirror: 'local/pvz2-gardendless/site',
    },
    builtAt: new Date().toISOString(),
    entry: 'index.html',
    coopScript: 'coop.js',
    coop: {file: 'coop.js', sha256: files['coop.js']?.sha256 ?? coopSha256, bytes: files['coop.js']?.bytes ?? coopBytes.length,
      source: coopSource, stub: coopStub},
    coopStub,
    levelsCatalog: {
      file: 'levels-catalog.json',
      worlds: levelsCatalogStats.worlds,
      levels: levelsCatalogStats.levels,
      perWorld: levelsCatalogStats.perWorld,
      sha256: files['levels-catalog.json']?.sha256 ?? null,
      bytes: files['levels-catalog.json']?.bytes ?? null,
    },
    coopInjected: meta.coopScriptPresent,
    baseInjected: meta.baseInjected,
    faviconInjected: meta.faviconInjected,
    offlineShimPatched: meta.offlineShimPatched,
    excluded: excludedList,
    levels: levels.levels.map(level => ({id: level.id, name: level.name ?? null, title: level.title ?? null})),
    fileCount: Object.keys(files).length,
    bytes,
    files,
  };
}
const manifestText = manifest => JSON.stringify(manifest, null, 2) + '\n';

async function provisionFull() {
  const started = Date.now();
  const tmp = output + '.tmp-' + process.pid;
  await rm(tmp, {recursive: true, force: true});
  try {
    await cp(siteRoot, tmp, {
      recursive: true,
      filter: source => {
        if (keepExtra) return true;
        const rel = path.relative(siteRoot, source).split(path.sep).join('/');
        return !EXCLUDED.has(rel);
      },
    });
    await mkdir(tmp, {recursive: true});
    for (const [rel, content] of generated) {
      const dst = path.join(tmp, rel);
      await mkdir(path.dirname(dst), {recursive: true});
      await writeFile(dst, content);
    }
    const manifest = await buildManifest(tmp);
    await writeFile(path.join(tmp, 'build-manifest.json'), manifestText(manifest));
    await rm(output, {recursive: true, force: true});
    await mkdir(path.dirname(output), {recursive: true});
    await rename(tmp, output);
    return {mode: 'full', fileCount: manifest.fileCount, bytes: manifest.bytes, hashSeconds: (Date.now() - started) / 1000};
  } catch (error) {
    await rm(tmp, {recursive: true, force: true}).catch(() => {});
    throw error;
  }
}

async function provisionSync() {
  const started = Date.now();
  const outInfo = await fileInfo(output);
  if (!outInfo || outInfo.isSymbolicLink() || !outInfo.isDirectory()) {
    // First run (or a non-directory/garbage target): do a full atomic provision.
    const full = await provisionFull();
    return {...full, mode: full.mode + ' (sync fell back to full)'};
  }
  // 1) remove files that are no longer part of the package
  let removed = 0;
  for (const rel of await walk(output, output)) {
    if (!expectedSet.has(rel)) { await rm(path.join(output, rel), {force: true}); removed++; }
  }
  // 2) copy only changed site files (size + mtime match skips; same size with a
  //    different mtime compares bytes before copying)
  let copied = 0, skipped = 0;
  for (const rel of copyRels) {
    const src = path.join(siteRoot, rel), dst = path.join(output, rel);
    const srcInfo = await stat(src);
    const dstInfo = await fileInfo(dst);
    let same = false;
    if (dstInfo && dstInfo.isFile() && dstInfo.size === srcInfo.size) {
      if (Math.abs(dstInfo.mtimeMs - srcInfo.mtimeMs) < 2000) same = true;
      else same = (await readFile(src)).equals(await readFile(dst));
    }
    if (same) { skipped++; continue; }
    await mkdir(path.dirname(dst), {recursive: true});
    await cp(src, dst);
    copied++;
  }
  // 3) rewrite generated files only when their bytes changed (coop.js/levels.json/
  //    cover.webp/index.html/offline-shim.js/LICENSE-NOTE.txt)
  let written = 0;
  for (const [rel, content] of generated) {
    const dst = path.join(output, rel);
    const old = await readFile(dst).catch(() => null);
    if (old && old.equals(content)) continue;
    await mkdir(path.dirname(dst), {recursive: true});
    await writeFile(dst, content);
    written++;
  }
  const manifest = await buildManifest(output);
  await writeFile(path.join(output, 'build-manifest.json'), manifestText(manifest));
  return {mode: 'sync', copied, skipped, removed, written, fileCount: manifest.fileCount, bytes: manifest.bytes, hashSeconds: (Date.now() - started) / 1000};
}

const summary = syncMode ? await provisionSync() : await provisionFull();
console.log(JSON.stringify({ok: true, game: 'pvz2-gardendless', output, version, cocosEngine, coop: coopSource,
  coopSha256, coopStub, levelsCatalog: levelsCatalogStats, ...summary}));
