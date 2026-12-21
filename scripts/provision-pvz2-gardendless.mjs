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
const bootMonitorText = await readFile(path.join(REPO_ROOT, 'adapters', 'pvz2-gardendless', 'web', 'boot-monitor.js'), 'utf8');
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

// ---- Round 6: standard game page shell (same style as the PvZ1 page) ---------
// The Cocos build normally fills the whole browser window. The production entry
// is wrapped in the repo-standard mini-game layout: header with room/title and
// actions (copy invite / fullscreen / coop.js-owned return link), left room-
// player panel, a 16:10 stage holding the game canvas, right gameplay/help
// panel and a bottom note. The shell markup lives here so coop.js only fills
// the ids (#pz-players, #pz-actions, #coop-hud-slot, #pz-level-text, ...) and
// places its overlays inside #pz-stage (visible in fullscreen).
const PVZ2_SHELL_CSS = `
#pvz2-shell{position:relative;z-index:1}
#pvz2-shell .pz-main{width:min(1580px,100%);padding:clamp(12px,2vw,26px);margin:auto;box-sizing:border-box}
#pvz2-shell .pz-header{display:flex;align-items:center;justify-content:space-between;gap:12px;background:#fff;border:1px solid #ddd4f2;border-radius:18px;padding:14px 18px}
#pvz2-shell .pz-header h1{margin:0;font-size:27px;line-height:1.2;color:#20215c}
#pvz2-shell .pz-header p{margin:4px 0 0;color:#72678a;font-size:12px}
#pvz2-shell .pz-nav{display:flex;gap:7px;flex-wrap:wrap;align-items:center}
#pvz2-shell .pz-btn,#pvz2-shell .pz-nav a{display:inline-grid;place-items:center;min-height:38px;border:1px solid #dbcef3;border-radius:10px;padding:7px 12px;background:#f7f2ff;color:#542899;text-decoration:none;cursor:pointer;font-size:13px;font-weight:700;font-family:inherit;box-sizing:border-box}
#pvz2-shell .pz-btn:hover,#pvz2-shell .pz-nav a:hover{filter:brightness(.97)}
#pvz2-shell #pvz2-return-lobby{background:#ffdc53;color:#5c3900;border-color:#ffd23b;box-shadow:0 2px 0 #dcb545}
#pvz2-shell .pz-grid{display:grid;grid-template-columns:190px minmax(0,1fr) 190px;gap:14px;margin-top:14px;align-items:start}
#pvz2-shell .pz-panel{background:#fff;border:1px solid #ded4f1;border-radius:16px;padding:15px;min-width:0}
#pvz2-shell .pz-panel h2{font-size:16px;margin:0 0 12px;color:#20215c}
#pvz2-shell .pz-panel p{font-size:13px;color:#635b7c;line-height:1.65;margin:0 0 9px}
#pvz2-shell .pz-meta{border-top:1px solid #eee5fa;padding-top:8px;margin:10px 0 0}
#pvz2-shell .pz-meta div{display:flex;justify-content:space-between;gap:10px;margin:9px 0;font-size:12px}
#pvz2-shell .pz-meta dt{color:#7c6f8c}
#pvz2-shell .pz-meta dd{margin:0;font-weight:700;text-align:right;word-break:break-all}
#pvz2-shell .pz-player{padding:10px;border-radius:11px;background:#f5f0ff;margin-bottom:9px;border-left:4px solid #9662ea}
#pvz2-shell .pz-player[data-seat="1"]{border-color:#40a6ef;background:#edf7ff}
#pvz2-shell .pz-player.offline{opacity:.72;background:#f3f1f7}
#pvz2-shell .pz-player strong{display:block;overflow-wrap:anywhere;font-size:14px}
#pvz2-shell .pz-player small{display:block;font-size:11px;color:#726780;margin:4px 0 0}
#pvz2-shell .pz-player .tag{display:inline-block;margin-left:5px;padding:1px 7px;border-radius:999px;background:#ffdc53;color:#5c3900;font-size:10px;vertical-align:2px}
#pvz2-shell .pz-player .dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:#39b36b;margin-right:5px;vertical-align:1px}
#pvz2-shell .pz-player.offline .dot{background:#b7adc7}
#pvz2-shell .pz-game{min-width:0}
#pvz2-shell .pz-stage{position:relative;margin:auto;max-width:100%;width:min(100%,1024px);aspect-ratio:16/10;border:3px solid #fff;border-radius:15px;background:#171222;overflow:hidden;box-shadow:0 0 0 1px #cbbce8}
#pvz2-shell .pz-stage #GameDiv,#pvz2-shell .pz-stage #Cocos3dGameContainer,#pvz2-shell .pz-stage #GameCanvas{position:absolute!important;inset:0!important;width:100%!important;height:100%!important;margin:0!important;padding:0!important}
#pvz2-shell .pz-banner{position:absolute;left:0;right:0;bottom:0;z-index:40;padding:10px 14px;background:rgba(23,18,34,.88);color:#ffe7a3;font-size:13px;text-align:center;line-height:1.5;border-top:1px solid rgba(255,255,255,.18);pointer-events:none}
#pvz2-shell .pz-banner.top{top:0;bottom:auto;border-top:0;border-bottom:1px solid rgba(255,255,255,.18)}
#pvz2-shell .pz-actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
#pvz2-shell .pz-actions button,#pvz2-shell .pz-panel button{display:inline-grid;place-items:center;min-height:32px;border:1px solid #dbcef3;border-radius:9px;padding:5px 10px;background:#f7f2ff;color:#542899;cursor:pointer;font-size:12px;font-weight:700;font-family:inherit;line-height:1.2}
#pvz2-shell .pz-actions button:hover,#pvz2-shell .pz-panel button:hover{filter:brightness(.97)}
#pvz2-shell .pz-hint{font-size:12px;color:#8a6d3b;background:#fff8e5;border-radius:9px;padding:8px 10px}
#pvz2-shell kbd{padding:2px 4px;border:1px solid #ddd1ed;border-radius:4px;background:#f8f4ff;font-size:11px}
#pvz2-shell .pz-bottom{min-height:18px;font-size:12px;text-align:center;color:#766183;margin-top:8px}
#pvz2-shell #pz-exit-fullscreen{display:none;position:absolute;top:10px;right:10px;z-index:66;pointer-events:auto;min-height:34px;padding:5px 12px;border-radius:9px;border:1px solid #dbcef3;background:rgba(255,255,255,.92);color:#542899;font-weight:700;font-size:12px;cursor:pointer;font-family:"Microsoft YaHei UI",system-ui,sans-serif;box-shadow:0 2px 6px rgba(0,0,0,.35)}
#pz-stage:fullscreen #pz-exit-fullscreen{display:inline-grid;place-items:center}
#pvz2-shell .pz-loading{position:absolute;inset:0;z-index:70;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;background:radial-gradient(ellipse at 50% 35%,#23434a,#0e1a24 78%);color:#fff;transition:opacity .35s;pointer-events:auto}
#pvz2-shell .pz-loading.hide{opacity:0;pointer-events:none}
#pvz2-shell .pz-loading-logo{font-size:34px;font-weight:800;letter-spacing:3px;color:#9be36b;text-shadow:0 3px 0 rgba(0,0,0,.35);text-align:center;padding:0 12px}
#pvz2-shell .pz-loading-sub{font-size:14px;color:#cfe7ff;opacity:.92;text-align:center;padding:0 16px;line-height:1.6}
#pz-stage:fullscreen{width:100vw!important;height:100vh!important;max-width:none!important;aspect-ratio:auto!important;border:0!important;border-radius:0!important;margin:0!important;background:#000!important}
#pz-stage:fullscreen #GameDiv,#pz-stage:fullscreen #Cocos3dGameContainer,#pz-stage:fullscreen #GameCanvas{width:100vw!important;height:100vh!important}
#pvz2-shell [hidden]{display:none!important}
@media(max-width:1120px){#pvz2-shell .pz-grid{grid-template-columns:155px minmax(0,1fr) 155px;gap:9px}#pvz2-shell .pz-panel{padding:11px}#pvz2-shell .pz-main{padding:14px}}
@media(max-width:780px){#pvz2-shell .pz-grid{grid-template-columns:1fr 1fr}#pvz2-shell .pz-game{grid-column:1/-1;grid-row:1}#pvz2-shell .pz-panel{grid-row:2}#pvz2-shell .pz-header{padding:10px 12px}#pvz2-shell .pz-header h1{font-size:22px}}
#pvz2-shell .pz-loading{padding:22px;box-sizing:border-box}
#pvz2-shell .pz-loading-box{width:min(460px,100%);display:flex;flex-direction:column;align-items:center;gap:12px;text-align:center}
#pvz2-shell .pz-load-progress{width:100%;height:16px;border-radius:99px;background:rgba(255,255,255,.16);overflow:hidden;box-shadow:inset 0 1px 3px rgba(0,0,0,.35)}
#pvz2-shell .pz-load-fill{height:100%;width:0%;border-radius:99px;background:linear-gradient(90deg,#68c84a,#9be36b 55%,#eaffb0);box-shadow:0 0 12px rgba(155,227,107,.55);transition:width .35s ease}
#pvz2-shell .pz-loading[data-failed="true"] .pz-load-fill{background:linear-gradient(90deg,#ef7d57,#ffc857);box-shadow:none}
#pvz2-shell .pz-load-percent{font-size:28px;font-weight:800;font-variant-numeric:tabular-nums;color:#eaffd3;line-height:1}
#pvz2-shell .pz-load-detail{font-size:13px;color:#b7d6e8;min-height:20px;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere}
#pvz2-shell .pz-load-elapsed{font-size:11px;color:#83a7bb;min-height:16px}
#pvz2-shell .pz-load-actions{display:none;gap:8px;flex-wrap:wrap;justify-content:center;margin-top:2px}
#pvz2-shell .pz-loading[data-failed="true"] .pz-load-actions{display:flex}
#pvz2-shell .pz-loading .pz-load-actions button{display:inline-grid;place-items:center;min-height:36px;min-width:108px;padding:7px 16px;border-radius:10px;border:1px solid rgba(255,255,255,.35);background:#f7f2ff;color:#3d2468;font:700 13px "Microsoft YaHei UI",system-ui,sans-serif;cursor:pointer;pointer-events:auto}
#pvz2-shell .pz-loading .pz-load-actions button:hover{filter:brightness(1.05)}
#pvz2-shell .pz-loading[data-failed="true"]{background:radial-gradient(ellipse at 50% 35%,#4a2a2a,#1b1218 78%)}
#pvz2-shell .pz-loading[data-failed="true"] .pz-loading-sub{color:#ffd7c2}
#pvz2-shell .pz-loading[data-failed="true"] .pz-load-percent{color:#ffd7a8}
#pvz2-shell .pz-loading[data-failed="true"] .pz-load-detail{color:#ffd7c2}
#pz-stage:fullscreen .pz-loading{min-height:100%}
#pvz2-shell .pz-stage,#pvz2-shell .pz-stage #GameDiv,#pvz2-shell .pz-stage #GameCanvas{touch-action:none;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent}
#pvz2-shell .pz-btn,#pvz2-shell .pz-actions button,#pvz2-shell .pz-panel button,#pvz2-shell .pz-nav a{touch-action:manipulation}
#pvz2-shell .pz-rotate-hint{display:none;margin:6px auto 0;padding:5px 10px;border-radius:9px;background:#fff8e5;color:#8a6d3b;font-size:12px;text-align:center;width:max-content;max-width:100%}
@media (pointer:coarse) and (max-width:1100px),(max-width:780px){
  html,body{overscroll-behavior:none!important;touch-action:manipulation}
  #pvz2-shell .pz-main{padding:5px;width:100%;height:100dvh;display:flex;flex-direction:column;box-sizing:border-box;overflow:hidden}
  #pvz2-shell .pz-header{padding:5px 8px;border-radius:11px;flex:0 0 auto;min-height:38px;gap:6px}
  #pvz2-shell .pz-header h1{font-size:17px}
  #pvz2-shell .pz-header p{display:none}
  #pvz2-shell .pz-nav{gap:4px}
  #pvz2-shell .pz-nav .pz-btn,#pvz2-shell .pz-nav a{min-height:34px;padding:5px 9px;font-size:12px;border-radius:8px}
  #pvz2-shell .pz-grid{display:flex;flex-direction:column;gap:5px;margin-top:5px;flex:1 1 auto;min-height:0}
  #pvz2-shell .pz-game{order:-1;width:100%;flex:1 1 auto;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center}
  #pvz2-shell .pz-panel{display:none}
  #pvz2-shell .pz-bottom{display:none}
  #pvz2-shell .pz-stage{width:min(100%,calc((100dvh - 66px) * 1.6));max-width:none;aspect-ratio:16/10;border-width:2px;border-radius:10px;margin:0 auto}
  #pvz2-shell .pz-banner{font-size:11px;padding:5px 8px}
  #pvz2-shell #coop-remote-ghost{width:58px!important;height:66px!important;left:8px!important;top:28px!important;border-width:1px!important;border-radius:8px!important;background:rgba(18,28,38,.4)!important;box-shadow:none!important}
  #pvz2-shell #coop-remote-ghost-icon{font-size:26px!important;line-height:30px!important}
  #pvz2-shell #coop-remote-ghost-text{font-size:10px!important;padding:0 4px!important}
  #pvz2-shell #coop-remote-ghost-img{max-width:50px!important;max-height:36px!important}
  #pvz2-shell .pz-loading{padding:10px;gap:6px}
  #pvz2-shell .pz-loading-logo{font-size:22px;letter-spacing:1px}
  #pvz2-shell .pz-loading-sub{font-size:12px}
  #pvz2-shell .pz-load-percent{font-size:22px}
  #pvz2-shell .pz-load-progress{height:12px}
  #pvz2-shell #pz-exit-fullscreen{min-height:36px;padding:6px 12px;font-size:13px;top:6px;right:6px}
}
@media (pointer:coarse) and (orientation:portrait) and (max-width:780px){
  #pvz2-shell .pz-game{justify-content:flex-start;padding-top:8px}
  #pvz2-shell .pz-rotate-hint{display:block}
  #pvz2-shell .pz-stage{width:100%;max-width:560px}
}
html,body{height:auto!important;min-height:100%!important}
body{position:static!important;top:auto!important;left:auto!important;width:auto!important;height:auto!important;min-height:100vh!important;padding:0!important;margin:0!important;border:0!important;display:block!important;overflow-x:hidden!important;overflow-y:auto!important;text-align:left!important;cursor:default;color:#20215c!important;background:linear-gradient(145deg,#bfeaff,#e5efff 45%,#f0e6ff) fixed!important;font:15px "Microsoft YaHei UI",system-ui,sans-serif!important}
`;
const PVZ2_SHELL_HEAD = '<div id="pvz2-shell"><main class="pz-main">'
  + '<header class="pz-header"><div><h1>植物大战僵尸 2</h1><p>Gardendless · 网页联机双人合作 <span id="pz-room-label"></span></p></div>'
  + '<nav class="pz-nav" id="pz-nav"><button type="button" class="pz-btn" id="pz-copy-invite">复制邀请</button>'
  + '<button type="button" class="pz-btn" id="pz-fullscreen">全屏</button></nav></header>'
  + '<div class="pz-grid">'
  + '<aside class="pz-panel" id="pz-left"><h2>房间玩家</h2><div id="pz-players"></div><div id="pz-hud-slot"></div>'
  + '<dl class="pz-meta"><div><dt>房间号</dt><dd id="pz-room-code">-</dd></div><div><dt>连接</dt><dd id="coop-conn-text">连接中…</dd></div>'
  + '<div><dt>本局</dt><dd id="pz-level-text">主菜单</dd></div></dl><div id="pz-actions" class="pz-actions"></div></aside>'
  + '<section class="pz-game"><div class="pz-stage" id="pz-stage">';
const PVZ2_SHELL_LOADING = '<button type="button" id="pz-exit-fullscreen">退出全屏</button>'
  + '<div class="pz-loading" id="pz-loading" data-failed="false" data-stalled="false">'
  + '<div class="pz-loading-box">'
  + '<div class="pz-loading-logo">植物大战僵尸 2</div>'
  + '<div class="pz-loading-sub" id="pz-loading-text">正在准备加载游戏…</div>'
  + '<div class="pz-load-percent" id="pz-loading-percent">0%</div>'
  + '<div class="pz-load-progress" id="pz-loading-rail" role="progressbar" aria-label="游戏加载进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><div class="pz-load-fill" id="pz-loading-fill"></div></div>'
  + '<div class="pz-load-detail" id="pz-loading-detail"></div>'
  + '<div class="pz-load-elapsed" id="pz-loading-elapsed"></div>'
  + '<div class="pz-load-actions" id="pz-loading-actions">'
  + '<button type="button" id="pz-loading-retry">重新加载</button>'
  + '<button type="button" id="pz-loading-back">返回房间</button>'
  + '</div></div></div>';
const PVZ2_SHELL_TAIL = '<div class="pz-banner" id="pz-banner" hidden></div></div></section>'
  + '<aside class="pz-panel" id="pz-right"><h2>玩法</h2>'
  + '<p>双人合作同步游玩：以房主画面为准，双方共享战场、关卡进度与房间存档。世界与关卡按正常游戏规则逐步解锁，不会默认全开。</p>'
  + '<p>主菜单、世界地图、选关、花园、图鉴、商店与结算都跟随房主操作；客机点击会转交给房主执行。</p>'
  + '<p>两位玩家各有独立的选卡与放置状态：一方拿起卡片还没放下时，另一方不会替它放下或抢占。</p>'
  + '<h2>操作</h2><p><kbd>鼠标左键 / 手指轻触</kbd> 选卡、种植、收集阳光与掉落；金手指按住拖动</p>'
  + '<p><kbd>全屏</kbd> 右上角按钮可把游戏单独放大到全屏，<kbd>Esc</kbd> 退出全屏</p>'
  + '<p class="pz-hint">保持本页在前台：切到后台标签页时浏览器会降低游戏帧率。掉线时对局会暂停等待重连。</p></aside>'
  + '</div><div class="pz-rotate-hint" id="pz-rotate-hint">建议横屏游玩：画面更大，操作更顺手</div>'
  + '<div class="pz-bottom" id="pz-bottom">正在加载游戏…</div></main></div>';
const PVZ2_SHELL_SCRIPT = `<script>
(function(){
  function ready(fn){ if(document.readyState!=='loading') fn(); else document.addEventListener('DOMContentLoaded', fn); }
  ready(function(){
    var q = new URLSearchParams(location.search);
    var room = q.get('room') || '';
    var code = document.getElementById('pz-room-code');
    if (code) code.textContent = room || '-';
    var label = document.getElementById('pz-room-label');
    if (label) label.textContent = room ? ('· 房间 ' + room) : '';
    var copy = document.getElementById('pz-copy-invite');
    if (copy) copy.addEventListener('click', function(){
      var url = location.href;
      function done(){ copy.textContent = '已复制链接'; setTimeout(function(){ copy.textContent = '复制邀请'; }, 1600); }
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, function(){ try{ prompt('复制房间链接', url); }catch(e){} });
      else { try{ prompt('复制房间链接', url); }catch(e){} }
    });
    var fsBtn = document.getElementById('pz-fullscreen');
    var stage = document.getElementById('pz-stage');
    if (fsBtn && stage) {
      function fsEl(){ return document.fullscreenElement || document.webkitFullscreenElement || null; }
      function update(){ fsBtn.textContent = fsEl() ? '退出全屏' : '全屏'; }
      fsBtn.addEventListener('click', function(){
        try {
          if (fsEl()) { var ex = document.exitFullscreen || document.webkitExitFullscreen; if (ex) ex.call(document); return; }
          var p = stage.requestFullscreen ? stage.requestFullscreen() : (stage.webkitRequestFullscreen ? stage.webkitRequestFullscreen() : null);
          if (p && p.catch) p.catch(function(){});
        } catch(e){}
      });
      var exitFull = document.getElementById('pz-exit-fullscreen');
      if (exitFull) exitFull.addEventListener('click', function(e){ e.stopPropagation(); try { var ex = document.exitFullscreen || document.webkitExitFullscreen; if (ex) ex.call(document); } catch (err) {} });
      // Round 11: the shell CSS forces #GameDiv/#Cocos3dGameContainer to 100%, so on a
      // window resize the engine's SubFrame adapter sees unchanged cached styles and does
      // not emit its own window-resize -> cc.view keeps the OLD scale/visibleSize (e.g.
      // scaleX 0.8016 from the initial frame while the frame is now 644x403), making host
      // mouse clicks land at the wrong place in a resized/small window until maximized
      // again. Force the engine's own adapt step whenever the window/fullscreen size settles.
      function syncCocosView() {
        try {
          var c = window.cc; if (!c || !c.view || typeof c.view._updateAdaptResult !== 'function') return;
          var f = c.view.getFrameSize(); var d = (c.screen && c.screen.devicePixelRatio) || window.devicePixelRatio || 1;
          if (f && f.width > 0 && f.height > 0) c.view._updateAdaptResult(f.width * d, f.height * d);
        } catch (e) {}
      }
      window.addEventListener('resize', function(){ setTimeout(syncCocosView, 0); setTimeout(syncCocosView, 180); });
      window.addEventListener('orientationchange', function(){ setTimeout(syncCocosView, 220); });
      document.addEventListener('fullscreenchange', function(){ update(); setTimeout(syncCocosView, 60); setTimeout(syncCocosView, 300); setTimeout(function(){ try{ window.dispatchEvent(new Event('resize')); }catch(e){} }, 100); });
      document.addEventListener('webkitfullscreenchange', function(){ update(); setTimeout(syncCocosView, 60); setTimeout(syncCocosView, 300); });
      update();
    }
  });
})();
</script>
`;
const PVZ2_STORAGE_SHIM = `<script id="pvz2-seat-storage-shim">
(function(){
  // Two tabs of the same browser profile (host + guest) share localStorage. PvZ2 keeps
  // its player save, settings and coop flags in localStorage, so without isolation the
  // guest tab's game initialization overwrites the host's save and the host's
  // storage-diff save watcher echoes forever. Namespace the game's localStorage by
  // room+seat; server-side room saves stay authoritative, and each tab reads its own copy.
  try {
    if (window.__pvz2SeatStorage) return;
    var q = new URLSearchParams(location.search);
    var seat = q.get('seat');
    if (seat !== '0' && seat !== '1') return;
    var room = q.get('room') || 'default';
    var prefix = 'PvZ2_NS:' + encodeURIComponent(room) + ':' + seat + ':';
    var real = window.localStorage;
    var shim = {
      getItem: function(k){ try { return real.getItem(prefix + String(k)); } catch(e){ return null; } },
      setItem: function(k,v){ try { real.setItem(prefix + String(k), String(v)); } catch(e){} },
      removeItem: function(k){ try { real.removeItem(prefix + String(k)); } catch(e){} },
      clear: function(){ try { for (var i = real.length - 1; i >= 0; i--) { var key = real.key(i); if (key && key.indexOf(prefix) === 0) real.removeItem(key); } } catch(e){} },
      key: function(i){ try { var keys = []; for (var j = 0; j < real.length; j++) { var key = real.key(j); if (key && key.indexOf(prefix) === 0) keys.push(key.slice(prefix.length)); } return keys[i] === undefined ? null : keys[i]; } catch(e){ return null; } }
    };
    Object.defineProperty(shim, 'length', { get: function(){ try { var n = 0; for (var j = 0; j < real.length; j++) { var key = real.key(j); if (key && key.indexOf(prefix) === 0) n++; } return n; } catch(e){ return 0; } } });
    Object.defineProperty(window, 'localStorage', { configurable: true, get: function(){ return shim; } });
    window.__pvz2SeatStorage = { prefix: prefix, room: room, seat: seat };
    // Co-op is played in two side-by-side windows; the game's AutoPause would open a local
    // pause menu whenever a window loses focus (and cannot pause the authoritative host),
    // leaving the guest stuck on a pause screen. Default AutoPause off for co-op rooms.
    try {
      var st0 = JSON.parse(localStorage.getItem('PvZ2_Settings') || '{}') || {};
      if (st0.AutoPause !== false) { st0.AutoPause = false; localStorage.setItem('PvZ2_Settings', JSON.stringify(st0)); }
    } catch (e) { /* ignore */ }

  } catch (e) { /* fall back to the shared localStorage */ }
})();
</script>`;
function prepareIndex(html) {
  let out = html;
  // Round 25: mobile/touch viewport (cover safe areas, no pinch zoom, no 300ms tap delay).
  out = out.replace(/<meta\s+name=["']viewport["'][^>]*>/i, '<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover,minimal-ui" />');
  if (!/pvz2-boot-monitor/.test(out)) {
    if (!/<head[^>]*>/i.test(out)) fail('index.html has no <head> for boot monitor');
    out = out.replace(/<head[^>]*>/i, tag => tag + '\n<script id="pvz2-boot-monitor">\n' + bootMonitorText + '\n</script>');
  }
  if (!/pvz2-seat-storage-shim/.test(out)) {
    if (!/<head[^>]*>/i.test(out)) fail('index.html has no <head> for seat storage shim');
    out = out.replace(/<head[^>]*>/i, tag => tag + '\n' + PVZ2_STORAGE_SHIM);
  }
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
  let shellInjected = false;
  if (!/id=["']pvz2-shell["']/.test(out)) {
    const gameDiv = out.match(/<div id="GameDiv"[^>]*>[\s\S]*?<\/div>\s*<\/div>/);
    if (!gameDiv) fail('index.html GameDiv block not found for shell wrap');
    out = out.replace(gameDiv[0], PVZ2_SHELL_HEAD + gameDiv[0] + PVZ2_SHELL_LOADING + PVZ2_SHELL_TAIL);
    out = out.replace(/<title>[\s\S]*?<\/title>/i, '<title>植物大战僵尸 2 · 网页联机双人合作</title>');
    if (!/<\/head>/i.test(out)) fail('index.html has no </head> for shell css');
    out = out.replace(/<\/head>/i, '<style id="pvz2-shell-style">' + PVZ2_SHELL_CSS + '</style>\n</head>');
    if (!/<\/body>/i.test(out)) fail('index.html has no </body> for shell script');
    out = out.replace(/<\/body>/i, PVZ2_SHELL_SCRIPT + '\n</body>');
    shellInjected = true;
  }
  return { html: out, baseInjected, faviconInjected, shellInjected };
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
// Round 6: the game normally stretches to the whole browser window
// (exactFitScreen=true -> BrowserWindow). The standard shell puts #GameDiv inside
// a 16:10 stage, so switch the engine to SubFrame mode: it then sizes the canvas
// buffer and pointer mapping from #GameDiv/#Cocos3dGameContainer (the stage)
// instead of window.innerWidth/Height, keeping clicks accurate in the layout.
const siteSettingsPath = path.join(siteRoot, 'src', 'settings.json');
let preparedSettingsBytes = null;
try {
  const settingsText = await readFile(siteSettingsPath, 'utf8');
  const settingsJson = JSON.parse(settingsText);
  if (settingsJson && settingsJson.screen && settingsJson.screen.exactFitScreen !== false) {
    settingsJson.screen.exactFitScreen = false;
    preparedSettingsBytes = Buffer.from(JSON.stringify(settingsJson) + '\n', 'utf8');
  }
} catch { /* keep original settings when the mirror shape changes */ }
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
  ...(preparedSettingsBytes !== null ? [['src/settings.json', preparedSettingsBytes]] : []),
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
  shellInjected: preparedIndex.shellInjected,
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
