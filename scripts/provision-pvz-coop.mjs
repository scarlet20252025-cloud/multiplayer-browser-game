#!/usr/bin/env node
// Build the private pvz-coop web package from the local game copy and the
// adapter's self-written pages/scripts. Game art/audio stay under local/ and
// are never committed; this script only copies them into the private root.
// Usage: node scripts/provision-pvz-coop.mjs [--source local/pvz-coop/game] [--output local/private-games/pvz-coop]
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {cp, mkdir, readFile, writeFile, rm, rename, stat, readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const {values} = parseArgs({options: {
  source: {type: 'string'}, output: {type: 'string'},
}});
const source = path.resolve(REPO_ROOT, values.source ?? 'local/pvz-coop/game');
const output = path.resolve(REPO_ROOT, values.output ?? 'local/private-games/pvz-coop');
const web = path.join(REPO_ROOT, 'adapters/pvz-coop/web');
const GAME_ENTRIES = ['UI.css', 'favicon.ico', 'js', 'level', 'images', 'audio', 'assets',
  'LICENSE-CHINESE.md', 'LICENSE-ENGLISH.md', 'README.md'];
const fail = message => { throw Error('PVZ_PROVISION_FAILED: ' + message); };
const exists = async file => stat(file).then(() => true, () => false);

if (!(await exists(path.join(source, 'index.html'))) || !(await exists(path.join(source, 'js/Cfunction.js'))))
  fail('source must be an extracted pvzjs game directory (index.html + js/Cfunction.js): ' + source);
for (const name of ['index.html', 'guest.html', 'levels.json', 'netplay/host.js', 'netplay/guest.js', 'netplay/guest.css'])
  if (!(await exists(path.join(web, name)))) fail('adapter web file missing: ' + name);
if (output === source || source.startsWith(output + path.sep) || output.startsWith(source + path.sep))
  fail('output must not overlap the source directory');

const tmp = output + '.tmp-' + process.pid;
await rm(tmp, {recursive: true, force: true});
await mkdir(tmp, {recursive: true});
try {
  for (const name of GAME_ENTRIES) {
    const from = path.join(source, name);
    if (await exists(from)) await cp(from, path.join(tmp, name), {recursive: true});
  }
  // Host page: game index with the anchor early in the body (LoadLvl reads
  // aLvlLink.href during InitGame) and the bridge injected before </body>.
  let html = await readFile(path.join(source, 'index.html'), 'utf8');
  html = html.replace(/<a id="aLvlLink"[^>]*><\/a>\s*\r?\n?/g, '');
  const headEnd = html.indexOf('</head>');
  const bodyMatch = headEnd >= 0 ? /<body[^>]*>/i.exec(html.slice(headEnd)) : null;
  if (!bodyMatch) fail('index.html has no <body> after </head>');
  const at = headEnd + bodyMatch.index + bodyMatch[0].length;
  html = html.slice(0, at) + '\n<a id="aLvlLink" style="display:none" href="#"></a>\n' + html.slice(at);
  if (html.includes('netplay/host.js')) fail('source already injects netplay/host.js');
  if (!/<\/body>/i.test(html)) fail('index.html has no </body>');
  html = html.replace(/<\/body>/i, '<script src="netplay/host.js"></script>\n</body>');
  await writeFile(path.join(tmp, 'host.html'), html, 'utf8');

  for (const name of ['index.html', 'guest.html', 'levels.json'])
    await cp(path.join(web, name), path.join(tmp, name));
  await cp(path.join(web, 'netplay'), path.join(tmp, 'netplay'), {recursive: true});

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
  const manifest = {schemaVersion: 1, game: 'pvz-coop', builtAt: new Date().toISOString(),
    note: 'Private package. Game art/audio are not covered by the repository license; do not publish without rights.',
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
