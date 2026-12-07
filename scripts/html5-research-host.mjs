#!/usr/bin/env node
/**
 * Authored loopback-only HTML5 research harness, not an original-package baseline.
 * The original game and assets stay in the explicitly supplied private root.
 * Only the served game script exposes its existing Game instance; no file is patched.
 * Multi-game mode adds an authored lobby and per-game instrumented entries.
 */
import http from 'node:http';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat, open, realpath} from 'node:fs/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {LOCKSTEP_RUNTIME} from '../public/lockstep/protocol.mjs';
import {ARENA_RUNTIME} from '../public/tank-arena/rules.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODULE_NAMES = new Set(['pause-bridge.mjs', 'state-snapshot.mjs', 'jump-observer.mjs', 'jump-analysis.mjs', 'authority-input.mjs', 'spectator-projection.mjs', 'spectator-client.mjs']);
const MODULE_PREFIX = 'adapters/fireboy-html5/';
const LOBBY_FILES = new Set(['index.html','lobby.mjs','lobby.css','game-chat.mjs']);
const LOCKSTEP_FILES = new Set(['client.mjs','protocol.mjs']);
const INSTANCE_ANCHOR = '(o = new h.Game(m)),';
const INSTANCE_EXPOSURE = '(o = window.__game = new h.Game(m)),';
const VIEWPORT_WIDTH_READ = 'window.innerWidth || $(window).width()';
const VIEWPORT_HEIGHT_READ = 'window.innerHeight || $(window).height()';
const VIEWPORT_WIDTH_INSTRUMENTED = '(window.__gameViewportSize ? window.__gameViewportSize().width : (window.innerWidth || $(window).width()))';
const VIEWPORT_HEIGHT_INSTRUMENTED = '(window.__gameViewportSize ? window.__gameViewportSize().height : (window.innerHeight || $(window).height()))';
const REQUIRE_SCRIPT = 'bower_components/requirejs/require.js';
const TYPES = {
  '.js':'text/javascript; charset=utf-8', '.json':'application/json; charset=utf-8',
  '.css':'text/css; charset=utf-8', '.wasm':'application/wasm',
  '.swf':'application/x-shockwave-flash',
  '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.gif':'image/gif',
  '.webp':'image/webp', '.svg':'image/svg+xml', '.mp3':'audio/mpeg', '.ogg':'audio/ogg',
  '.wav':'audio/wav', '.m4a':'audio/mp4', '.aac':'audio/aac', '.fnt':'application/xml; charset=utf-8',
  '.xml':'application/xml; charset=utf-8', '.ttf':'font/ttf', '.woff':'font/woff', '.woff2':'font/woff2',
};
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
function failure(code, message, status = 400) {
  const error = new Error(message); error.code = code; error.status = status; return error;
}

function relativePath(value) {
  if (typeof value !== 'string' || !value || value.includes('\\') || value.includes('\0') ||
      value.includes(':') || value.includes('?') || value.includes('#') || value.includes('%') ||
      path.isAbsolute(value) || value.split('/').some(part => !part || part.startsWith('.'))) {
    throw failure('HTML5_UNSAFE_PATH', 'Expected a non-hidden relative path without parent traversal.', 403);
  }
  return value;
}

// The private packs removed per-game copies of files identical across games
// and redirect them to shared-assets/ via a service worker. The research host
// does not register that worker, so resolve the same canonical files here.
function sharedAssetRelative(relative) {
  const match = /^[A-Za-z0-9_.-]+\/(assets\/.+)$/.exec(relative);
  return match ? `shared-assets/${match[1]}` : null;
}

/** Refuse symlinks in every requested component, including the selected root. */
async function readContainedFile(root, relative) {
  relativePath(relative);
  const rootInfo = await lstat(root);
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    throw failure('HTML5_UNSAFE_ROOT', 'The selected root must be a real directory.', 403);
  }
  const canonicalRoot = await realpath(root);
  let target = root;
  const parts = relative.split('/');
  for (let index = 0; index < parts.length; index++) {
    target = path.join(target, parts[index]);
    const info = await lstat(target);
    if (info.isSymbolicLink()) throw failure('HTML5_SYMLINK_REFUSED', 'Symlink resources are not served.', 403);
    if (index < parts.length - 1 && !info.isDirectory()) throw failure('HTML5_NOT_FOUND', 'Resource not found.', 404);
    if (index === parts.length - 1 && !info.isFile()) throw failure('HTML5_NOT_FOUND', 'Resource not found.', 404);
  }
  const canonicalTarget = await realpath(target);
  const rel = path.relative(canonicalRoot, canonicalTarget);
  if (!rel || rel.startsWith(`..${path.sep}`) || rel === '..' || path.isAbsolute(rel)) {
    throw failure('HTML5_PATH_ESCAPE', 'Resource lies outside the selected root.', 403);
  }
  const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    if (!(await handle.stat()).isFile()) throw failure('HTML5_NOT_FOUND', 'Resource not found.', 404);
    return await handle.readFile();
  } finally { await handle.close(); }
}

const jsonScript = value => JSON.stringify(value)
  .replace(/</g,'\\u003c').replace(/&/g,'\\u0026');

const GAME_SHELL_CSS = `
html,body{margin:0;overflow:hidden;height:100%}
:root{--game-navy:#2c3e50;--game-green:#2ecc71;--game-left-w:248px;--game-right-w:310px}
/* The authored shell owns the middle viewport. The original Phaser bundle is
   instrumented (HTTP response only) to read this element's client box as its
   "window" size, so the canvas tracks the real free area instead of the page. */
#game-center{position:fixed;inset:0;overflow:hidden;background:#000;display:flex;align-items:center;justify-content:center}
body.game-has-sidebars #game-center{left:var(--game-left-w);right:var(--game-right-w)}
#root{position:absolute;inset:0;overflow:hidden}
#container{position:absolute;inset:0;overflow:hidden}
#container canvas{display:block}
#hammer,#debug-fps{position:absolute;left:0;top:0;z-index:1}
#game-left{position:fixed;left:0;top:0;bottom:0;width:var(--game-left-w);box-sizing:border-box;z-index:40;background:linear-gradient(180deg,#3b5268,#2c3e50 65%,#263645);color:#fff;padding:18px 15px;display:flex;flex-direction:column;gap:11px;overflow:auto;box-shadow:8px 0 26px rgba(0,0,0,.22);font:13px/1.55 "Segoe UI","Microsoft YaHei",sans-serif}
#game-left h2{margin:2px 0 0;font-size:19px;letter-spacing:-.3px}
.game-side-kicker{font-size:9px;letter-spacing:1.4px;color:#9fd5b6;font-weight:800;text-transform:uppercase}
.game-side-section{background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.1);border-radius:10px;padding:10px 11px}
.game-side-label{font-size:9px;color:#9fb4c8;text-transform:uppercase;letter-spacing:.8px;font-weight:800;margin-bottom:5px}
#research-player-room,#shanyi-room{color:#ffd27a;font-size:11px;word-break:break-all;margin-top:4px}
#research-player-status,#shanyi-status{font-size:12px;color:#e8f4ee;margin-top:3px}
#shanyi-peer{font-size:10px;color:#9fb4c8;margin-top:2px}
.game-side-hint{font-size:11px;color:#c6d5e3;line-height:1.65}
.game-side-actions{display:flex;flex-direction:column;gap:7px}
.game-side-actions button,.game-side-actions a{width:100%;text-align:left;background:#3f5973;border:1px solid #4c6882;color:#fff;border-radius:7px;padding:7px 9px;font:12px/1.3 inherit;cursor:pointer;text-decoration:none;box-sizing:border-box}
.game-side-actions button:hover:not(:disabled),.game-side-actions a:hover{background:#48647d}
.game-side-actions button:disabled{opacity:.42;cursor:not-allowed}
.game-side-actions .primary{background:#2ecc71;border-color:#27ae60;text-align:center;font-weight:800}
.game-side-foot{margin-top:auto;border-top:1px solid rgba(255,255,255,.1);padding-top:10px;color:#8fa6b8;font-size:9px;line-height:1.6}
#game-right{position:fixed;right:0;top:0;bottom:0;width:var(--game-right-w);z-index:40;background:#2c3e50;color:#fff;display:flex;flex-direction:column;box-shadow:-8px 0 26px rgba(0,0,0,.22);font:13px/1.55 "Segoe UI","Microsoft YaHei",sans-serif}
.game-chat-head{display:flex;align-items:center;justify-content:space-between;padding:16px 15px 12px;border-bottom:1px solid rgba(255,255,255,.1)}
.game-chat-head b{font-size:14px}.game-chat-head span{display:block;color:#9fb4c8;font-size:10px;margin-top:2px}
.game-chat-dot{width:9px;height:9px;border-radius:50%;background:#2ecc71;box-shadow:0 0 8px #2ecc71}
.game-chat-log{flex:1;overflow:auto;padding:13px 11px;display:flex;flex-direction:column;gap:11px}
.game-chat-empty{margin:auto;color:#8fa3b5;font-size:11px;text-align:center;line-height:1.7}
.game-chat-msg{display:flex;gap:7px;align-items:flex-start;max-width:94%}
.game-chat-msg.mine{align-self:flex-end;flex-direction:row-reverse}
.game-chat-avatar{width:26px;height:26px;border-radius:50%;flex:0 0 26px;display:grid;place-items:center;font-size:13px;background:var(--bubble-avatar,#3498db);border:2px solid rgba(255,255,255,.18)}
.game-chat-meta{display:flex;gap:6px;align-items:baseline;font-size:10px;color:#9fb4c8;margin-bottom:2px}
.game-chat-meta b{color:#dce9f3;font-size:10px}.game-chat-msg.mine .game-chat-meta{justify-content:flex-end}
.game-chat-bubble{background:#3a5167;border-radius:4px 12px 12px 12px;padding:7px 9px;font-size:12px;line-height:1.5;color:#f1f6fb;overflow-wrap:anywhere;white-space:pre-wrap}
.game-chat-msg.mine .game-chat-bubble{background:#2ecc71;color:#0d3b24;border-radius:12px 4px 12px 12px}
.game-chat-form{display:flex;gap:6px;padding:10px;background:rgba(0,0,0,.12)}
.game-chat-form input{flex:1;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.16);color:#fff;border-radius:7px;padding:8px 9px;font:12px inherit;outline:none}
.game-chat-form input::placeholder{color:#8fa3b5}
.game-chat-form button{background:#2ecc71;border:0;border-radius:7px;color:#fff;padding:8px 12px;font:12px inherit;font-weight:800;cursor:pointer}
.vote-mask{position:fixed;inset:0;z-index:100;background:rgba(17,28,38,.7);display:flex;align-items:center;justify-content:center;padding:20px}
.vote-mask[hidden]{display:none!important}
.vote-dialog{min-width:300px;max-width:430px;background:#fff;color:#2c3e50;border:1px solid #dfe8e3;border-radius:14px;padding:20px;box-shadow:0 24px 70px rgba(0,0,0,.4);font:14px/1.55 "Segoe UI","Microsoft YaHei",sans-serif}
.vote-dialog h3{margin:0 0 7px;font-size:19px}.vote-dialog p{color:#6c7f76;line-height:1.65}
.vote-actions{display:flex;gap:9px;justify-content:flex-end;margin-top:16px}
.vote-actions button{border:1px solid #cfded7;background:#eef4f1;border-radius:8px;padding:8px 13px;font:13px inherit;cursor:pointer}
.vote-actions .primary{background:#2ecc71;border-color:#27ae60;color:#fff;font-weight:800}
@media(max-width:1100px){:root{--game-left-w:210px;--game-right-w:270px}}
@media(max-width:760px){:root{--game-left-w:172px;--game-right-w:230px}#game-left{padding:12px 9px}.game-side-hint{font-size:10px}}
`;
function playerUi(playerConfig) {
  const chatScript=playerConfig?.chatWsUrl?`<script>window.__GAME_CHAT__=${jsonScript({wsUrl:playerConfig.chatWsUrl})};</script>`:'';
  const gameTitle=String(playerConfig?.title??'森林冰火人').replace(/[<>&]/g,'');
  return `
<aside id="game-left" class="game-left">
  <div><div class="game-side-kicker">联机 · 非公开发行</div><h2>${gameTitle}</h2><div id="research-player-room"></div>
    <div id="research-player-seats" style="display:flex;flex-wrap:wrap;gap:4px;margin-top:5px"></div></div>
  <section class="game-side-section"><div class="game-side-label">当前状态</div><div id="research-player-status" aria-live="polite">正在初始化原生关卡…</div></section>
  <section class="game-side-section"><div class="game-side-label">操作</div><div class="game-side-actions">
    <button id="research-player-restart" disabled type="button">自动重开 (R)</button>
    <button id="research-player-next" disabled type="button">下一关投票 (N)</button>
    <button id="research-player-return" disabled type="button">返回选关（投票）</button>
    <a id="research-player-lobby" href="/">返回大厅</a>
  </div></section>
  <section class="game-side-section"><div class="game-side-label">按键提示</div><div class="game-side-hint">A/D 或 ←/→ 移动 · W/↑/Space 跳跃<br>P 暂停 · 死亡自动重开 · N 下一关</div></section>
  <div class="game-side-foot">权威浏览器运行 · 每个标签页观看同一关卡<br>本机 / 局域网 / FRP</div>
</aside>
<aside id="game-right" class="game-chat-side">
  <div class="game-chat-head"><div><b>房间聊天</b><span id="game-chat-status">连接中…</span></div><span class="game-chat-dot"></span></div>
  <div class="game-chat-log" id="game-chat-log"></div>
  <form class="game-chat-form" id="game-chat-form"><input id="game-chat-input" maxlength="500" autocomplete="off" placeholder="发送消息…"><button type="submit">发送</button></form>
</aside>
<div id="research-vote" class="vote-mask" hidden>
  <div class="vote-dialog"><div id="research-vote-title" style="font-size:17px;font-weight:bold;margin-bottom:8px">关卡结束</div>
    <div id="research-vote-text" style="color:#6c7f76;line-height:1.6">等待所有玩家确认</div>
    <div class="vote-actions"><button id="research-vote-cancel" type="button">取消</button><button id="research-vote-confirm" class="primary" type="button">确定</button></div></div>
</div>
<div id="research-return-vote" class="vote-mask" hidden>
  <div class="vote-dialog"><div id="research-return-title" style="font-size:17px;font-weight:bold;margin-bottom:8px">返回选关</div>
    <div id="research-return-text" style="color:#6c7f76;line-height:1.6">所有玩家确认后一起回到选关界面</div>
    <div class="vote-actions"><button id="research-return-cancel" type="button">继续游戏</button><button id="research-return-confirm" class="primary" type="button">确定返回</button></div></div>
</div>
${chatScript}
<script type="application/json" id="research-player-config">${jsonScript(playerConfig)}</script>
<script type="module" src="/__research__/local-player.mjs"></script>
${chatScript?'<script type="module" src="/__lobby__/game-chat.mjs"></script>':''}`;
}

function authoredPage(script, requireScript, playerConfig=null, {storagePrefix=null}={}) {
  const scriptUrl = script.split('/').map(encodeURIComponent).join('/');
  const unlock = storagePrefix ? `<script>try{localStorage.setItem(${jsonScript(storagePrefix+':unlock')},'1');localStorage.removeItem(${jsonScript(storagePrefix+':invulnerable')});}catch(e){}</script>` : '';
  const ui = playerConfig ? playerUi(playerConfig) : '';
  const pageTitle = playerConfig?.title
    ? String(playerConfig.title).replace(/[<>&]/g,'')+' · 联机'
    : 'HTML5 instrumented research harness';
  return `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${pageTitle}</title>
<style>${GAME_SHELL_CSS}#research-notice{position:fixed;z-index:2147483645;bottom:4px;left:50%;transform:translateX(-50%);padding:3px 8px;background:#111c;color:#fff;font:11px sans-serif;pointer-events:none;border-radius:4px}</style>
</head><body${playerConfig?' class="game-has-sidebars"':''}>
${unlock}
<div id="game-center"><div id="root"><div id="container"></div><div id="hammer"></div><div id="debug-fps"></div></div></div>
<div id="research-notice">Instrumented research harness · 非原包基准</div>
<script>window.h5api=window.h5api||{progress:function(){}};</script>
<script>/* The served game script reads this instead of window.innerWidth/innerHeight. */
window.__gameViewportSize=function(){var node=document.getElementById('container')||document.getElementById('game-center');
var width=node&&node.clientWidth,height=node&&node.clientHeight;
return {width:Math.max(1,width||window.innerWidth||1),height:Math.max(1,height||window.innerHeight||1)};};</script>
<script data-main="/${scriptUrl}" src="/${requireScript}"></script>
${ui}
</body></html>\n`;
}

function flashPage({wrapperUrl,coreUrl,title,chatWsUrl=null}) {
  const config = jsonScript({wrapperUrl,coreUrl});
  const chatScript = chatWsUrl ? `<script>window.__GAME_CHAT__=${jsonScript({wsUrl:chatWsUrl})};</script>` : '';
  return `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${String(title??'Flash').replace(/[<>&]/g,'')} · 实验性输入镜像联机</title>
<style>${GAME_SHELL_CSS}
html,body{height:100%}
#game-center{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;padding:0 310px 0 248px}
#stage{position:relative;width:min(calc(100vw - 558px),calc(100vh * 4 / 3));height:min(calc(100vh),calc((100vw - 558px) * 3 / 4));background:#000;box-shadow:0 8px 32px #000a;line-height:0;overflow:hidden}
#player,#player>ruffle-player{display:block;width:100%!important;height:100%!important}
#shanyi-gate{position:absolute;inset:0;background:#05080ce8;display:flex;align-items:center;justify-content:center;z-index:5;pointer-events:auto;text-align:center;line-height:1.7;padding:24px}
#shanyi-gate[hidden]{display:none}#shanyi-gate b{display:block;font-size:18px;color:#ffd27a;margin-bottom:8px}#shanyi-gate p{margin:0;color:#cfe0ef}
#shanyi-back{width:100%}
@media(max-width:1100px){#game-center{padding:0 270px 0 210px}#stage{width:min(calc(100vw - 480px),calc(100vh * 4 / 3));height:min(100vh,calc((100vw - 480px) * 3 / 4))}}
</style></head>
<body>
<div id="game-center"><div id="stage"><div id="player"></div>
  <div id="shanyi-gate"><div><b>等待玩家就位</b><p id="shanyi-gate-text">正在加载游戏…</p></div></div>
</div></div>
<aside id="game-left" class="game-left">
  <div><div class="game-side-kicker">实验性输入镜像 · 非公开发行</div><h2>闪翼双星</h2><div id="shanyi-room"></div></div>
  <section class="game-side-section"><div class="game-side-label">当前状态</div><div id="shanyi-status" aria-live="polite">正在加载 Ruffle 运行时…</div><div id="shanyi-peer"></div></section>
  <section class="game-side-section"><div class="game-side-label">操作</div><div class="game-side-actions"><button id="shanyi-back" type="button">返回选关大厅</button></div></section>
  <section class="game-side-section"><div class="game-side-label">按键提示</div><div class="game-side-hint">火男 W/A/S/D · 水女 ↑←↓→<br>每位玩家各跑一份本地游戏；没有画面/状态权威</div></section>
  <div class="game-side-foot">实验性输入镜像 · 本机 / 局域网 / FRP<br>长时间同步和复杂机关仍需验证</div>
</aside>
<aside id="game-right" class="game-chat-side">
  <div class="game-chat-head"><div><b>房间聊天</b><span id="game-chat-status">连接中…</span></div><span class="game-chat-dot"></span></div>
  <div class="game-chat-log" id="game-chat-log"></div>
  <form class="game-chat-form" id="game-chat-form"><input id="game-chat-input" maxlength="500" autocomplete="off" placeholder="发送消息…"><button type="submit">发送</button></form>
</aside>
${chatScript}
<script src="/__ruffle__/ruffle.js"></script>
<script>window.__SHANYI_CONFIG__=${config};</script>
<script type="module" src="/__research__/shanyi-client.mjs"></script>
${chatScript?'<script type="module" src="/__lobby__/game-chat.mjs"></script>':''}
</body></html>\n`;
}

function lobbyPage(lobbyWsUrl, viewerOrigin, override=null) {
  const config = jsonScript(override ?? {wsUrl:lobbyWsUrl,viewerOrigin});
  return `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>肥鱼乐园 · 联机</title>
<link rel="stylesheet" href="/__lobby__/lobby.css">
</head><body>
<div id="app"><div class="boot">正在载入房间大厅…</div></div>
<script>window.__LOBBY_CONFIG__=${config};</script>
<script type="module" src="/__lobby__/lobby.mjs"></script>
</body></html>\n`;
}

function lockstepPage({title, bridgeUrl}, lobbyWsUrl) {
  const safeTitle = title.replace(/[<>&]/g, '');
  return `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${safeTitle} · 联机对战</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;background:#0d1420;color:#f5f7fa;font:16px system-ui,sans-serif}
main{width:min(1100px,100%);margin:auto;padding:clamp(16px,4vw,40px)}
header{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
h1{margin:0;font-size:clamp(22px,4vw,32px)}button{color:inherit;background:#25364e;border:1px solid #61738b;padding:10px 16px;border-radius:8px;font:inherit;cursor:pointer}
#match-status{min-height:1.5em;color:#bbd9ff}#match-stage{display:grid;place-items:center;min-height:220px;background:#070b12;border:1px solid #27364b;border-radius:12px;overflow:hidden}
#match-stage canvas,#match-stage ruffle-player{display:block;max-width:100%}footer{color:#b7c4d5;margin-top:16px}
</style></head>
<body><main>
<header><h1>${safeTitle}</h1><button id="match-return" type="button">返回房间</button></header>
<p id="match-status" role="status">正在连接对战房间…</p>
<div id="match-stage" aria-label="对战画面"></div>
<footer>W A S D · J K L U I O</footer>
</main>
<script>window.__LOCKSTEP_CONFIG__=${jsonScript({bridgeUrl,lobbyWsUrl})};</script>
<script type="module" src="/__lockstep__/client.mjs"></script>
</body></html>`;
}

/**
 * @param {{root:string,script?:string,port?:number,games?:Array, lobbyWsUrl?:string}} options
 */
export async function startHtml5ResearchHost({root, script, port = 0, publicPort = null, requireScript = REQUIRE_SCRIPT, entryPath = '/', autoJoinWsUrl=null, autoJoinLevelId=1, games=null, lobbyWsUrl=null, ruffleDir=null, host='127.0.0.1', publicHost=null} = {}) {
  if (typeof root !== 'string' || !root.trim()) throw failure('HTML5_ROOT_REQUIRED', 'Provide the private first-game directory with --root.');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw failure('HTML5_INVALID_PORT', 'port must be an integer from 0 to 65535.');
  if (publicPort !== null && (!Number.isInteger(publicPort) || publicPort < 1 || publicPort > 65535))
    throw failure('HTML5_INVALID_PUBLIC_PORT', 'publicPort must be a TCP port when provided.');
  const multi = Array.isArray(games) && games.length > 0;
  const displayHost = typeof publicHost === 'string' && publicHost.trim() ? publicHost.trim() : host;
  if (multi) {
    if (typeof lobbyWsUrl !== 'string' || !/^ws:\/\/[^\s/]+:\d+\/lobby$/.test(lobbyWsUrl))
      throw failure('HTML5_INVALID_LOBBY', 'lobbyWsUrl must be a /lobby WebSocket URL');
    if (autoJoinWsUrl !== null) throw failure('HTML5_INVALID_MODE', 'Multi-game mode owns its own matching');
  } else {
    if (typeof script !== 'string' || !script.trim()) throw failure('HTML5_INVALID_SCRIPT', 'script is required');
    script = relativePath(script);
    requireScript = relativePath(requireScript);
    if (path.extname(requireScript) !== '.js') throw failure('HTML5_INVALID_REQUIRE', 'requireScript must be a local JS file');
    if (typeof entryPath !== 'string' || !entryPath.startsWith('/') || entryPath.startsWith('//')) throw failure('HTML5_INVALID_ENTRY', 'entryPath must be a URL path');
    if (entryPath !== '/') relativePath(entryPath.slice(1));
    if (path.extname(script) !== '.js') throw failure('HTML5_INVALID_SCRIPT', 'script must identify a .js file inside the selected root.');
    if (autoJoinWsUrl !== null) {
      if (typeof autoJoinWsUrl !== 'string' || !/^ws:\/\/127\.0\.0\.1:\d+\/ws$/.test(autoJoinWsUrl) ||
         !Number.isSafeInteger(autoJoinLevelId) || autoJoinLevelId < 1)
        throw failure('HTML5_INVALID_AUTO_JOIN', 'Only a local loopback WebSocket and positive level ID may auto join');
    }
  }
  const gameRoot = path.resolve(root);
  const servedGames = new Map();
  const entryPages = new Map();
  const ensureGame = async game => {
    if (!game || typeof game.id !== 'string' || typeof game.script !== 'string' ||
        typeof game.entryPath !== 'string' || typeof game.requireScript !== 'string')
      throw failure('HTML5_INVALID_GAME', 'Game catalog entry is invalid');
    const scriptRel = relativePath(game.script);
    const requireRel = relativePath(game.requireScript);
    if (path.extname(scriptRel) !== '.js' || path.extname(requireRel) !== '.js')
      throw failure('HTML5_INVALID_GAME', 'Game scripts must be local JS files');
    if (!game.entryPath.startsWith('/') || game.entryPath.startsWith('//'))
      throw failure('HTML5_INVALID_GAME', 'Game entry path is invalid');
    if (game.entryPath !== '/') relativePath(game.entryPath.slice(1));
    const source = await readContainedFile(gameRoot, scriptRel).catch(error => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
        throw failure('HTML5_SOURCE_NOT_FOUND', `Original HTML5 source is missing: ${scriptRel}. Supply the private game package.`);
      }
      throw error;
    });
    await readContainedFile(gameRoot, requireRel).catch(error => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
        throw failure('HTML5_REQUIREJS_NOT_FOUND', `Required local loader is missing: ${requireRel}.`);
      }
      throw error;
    });
    const text = source.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(source)) throw failure('HTML5_SOURCE_ENCODING', 'The source must be valid UTF-8; no encoding conversion is performed.');
    const occurrences = text.split(INSTANCE_ANCHOR).length - 1;
    if (occurrences !== 1) throw failure('HTML5_INSTANCE_ANCHOR_COUNT', `Expected exactly one Game instance anchor; found ${occurrences}. No source was changed.`);
    // The original bundle sizes Phaser from window.innerWidth/innerHeight. In
    // this authored shell the game lives in a middle column, so both the boot
    // config and the native _resize() must read the column's client box
    // instead. Every match is the same "available screen area" read; when the
    // helper is absent the original expression is evaluated unchanged.
    const widthReads = text.split(VIEWPORT_WIDTH_READ).length - 1;
    const heightReads = text.split(VIEWPORT_HEIGHT_READ).length - 1;
    if (widthReads !== heightReads)
      throw failure('HTML5_VIEWPORT_ANCHOR_COUNT', `Expected matching viewport reads; found ${widthReads} width and ${heightReads} height. No source was changed.`);
    const instrumented = text.split(VIEWPORT_WIDTH_READ).join(VIEWPORT_WIDTH_INSTRUMENTED)
      .split(VIEWPORT_HEIGHT_READ).join(VIEWPORT_HEIGHT_INSTRUMENTED);
    const served = Buffer.from(instrumented.split(INSTANCE_ANCHOR).join(INSTANCE_EXPOSURE), 'utf8');
    const info = {
      id: game.id, title: game.title ?? game.id, templeId: game.templeId ?? game.id,
      adapter: game.adapter ?? 'fireboy-html5',
      storagePrefix: game.storagePrefix ?? 'fb-forest',
      script: scriptRel, requireScript: requireRel, entryPath: game.entryPath,
      sourceSha256: sha256(source), servedSha256: sha256(served),
      sourceBytes: source.length, viewportReads: widthReads, served,
    };
    servedGames.set(scriptRel, info);
    servedGames.set('/' + scriptRel, info);
    const entryNoSlash = game.entryPath.replace(/^\//, '');
    const dir = path.posix.dirname(entryNoSlash);
    entryPages.set(game.entryPath, info);
    entryPages.set('/' + entryNoSlash, info);
    if (dir && dir !== '.' && !entryPages.has('/' + dir + '/'))
      entryPages.set('/' + dir + '/', info);
    return info;
  };

  // html5-external：自带权威服务的第三方 HTML5 构建（如 TankTrouble 的 Colyseus
  // 房间）。这里只做静态托管，不注入侧栏/聊天，页面与大厅同源，资源保持相对路径。
  const externalGames = new Map();
  const externalEntries = new Map();
  const externalPrefixes = new Map();
  const ensureExternalGame = async game => {
    if (!game || typeof game.id !== 'string' || typeof game.dir !== 'string' ||
        typeof game.serveRoot !== 'string' || !path.isAbsolute(game.serveRoot))
      throw failure('HTML5_INVALID_GAME', 'External game catalog entry is invalid');
    const dirRel = relativePath(game.dir);
    const entryFile = typeof game.entryPath === 'string' && game.entryPath.startsWith('/')
      ? game.entryPath : '/' + dirRel + '/index.html';
    const entryRel = relativePath(entryFile.slice(1));
    const lockstep = game.runtime === LOCKSTEP_RUNTIME;
    const bridgeRel = lockstep ? dirRel + '/' + relativePath(game.bridgeFile) : null;
    const index = await readContainedFile(game.serveRoot, bridgeRel ?? entryRel).catch(error => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
        throw failure('HTML5_SOURCE_NOT_FOUND',
          `Game build is missing: ${bridgeRel ?? entryRel}.`);
      }
      throw error;
    });
    const info = {
      id: game.id, title: game.title ?? game.id, runtime: game.runtime,
      adapter: game.adapter ?? null, external: !lockstep, dir: dirRel,
      serveRoot: game.serveRoot, entryPath: entryFile,
      entryRel, indexBytes: index.length, script: null, requireScript: null,
      ...(lockstep ? {bridgeUrl: '/' + bridgeRel} : {}),
    };
    externalGames.set(game.id, info);
    externalEntries.set(entryFile, info);
    externalEntries.set('/' + dirRel + '/', info);
    externalPrefixes.set('/' + dirRel + '/', info);
    return info;
  };

  const flashGames = new Map();
  const flashEntries = new Map();
  const ruffleRoot = ruffleDir ? path.resolve(ruffleDir) : path.join(REPO_ROOT, 'local', 'tmp', 'ruffle-nightly');
  const ensureFlashGame = async game => {
    if (!game || typeof game.id !== 'string' || typeof game.dir !== 'string' ||
        typeof game.serveRoot !== 'string' || !path.isAbsolute(game.serveRoot) ||
        typeof game.wrapperFile !== 'string' || typeof game.gameFile !== 'string')
      throw failure('HTML5_INVALID_GAME', 'Flash game catalog entry is invalid');
    const dirRel = relativePath(game.dir);
    const wrapperRel = relativePath(game.wrapperFile);
    const coreRel = relativePath(game.gameFile);
    await readContainedFile(game.serveRoot, dirRel + '/' + wrapperRel);
    await readContainedFile(game.serveRoot, dirRel + '/' + coreRel);
    const entry = typeof game.entryPath === 'string' && game.entryPath.startsWith('/')
      ? game.entryPath : '/' + dirRel + '/index.html';
    const info = {
      id: game.id, title: game.title ?? game.id, runtime: 'flash-ruffle',
      adapter: game.adapter ?? 'flash-mirror', flash: true, dir: dirRel,
      serveRoot: game.serveRoot,
      wrapperUrl: '/game/' + game.id + '/' + wrapperRel,
      coreUrl: '/game/' + game.id + '/' + coreRel,
      entryPath: entry,
    };
    flashGames.set(game.id, info);
    flashEntries.set(entry, info);
    flashEntries.set('/' + dirRel + '/', info);
    return info;
  };

  let primary = null;
  if (multi) {
    for (const game of games) {
      const info = game.runtime === 'flash-ruffle' ? await ensureFlashGame(game)
        : ['html5-external', LOCKSTEP_RUNTIME, ARENA_RUNTIME].includes(game.runtime) ? await ensureExternalGame(game)
        : await ensureGame(game);
      primary ??= info;
    }
  } else {
    primary = await ensureGame({
      id: 'forest', title: 'Forest', templeId: 'forest', storagePrefix: 'fb-forest',
      script, requireScript, entryPath,
    });
  }
  const sourceSha256 = primary.sourceSha256 ?? null;
  const servedSha256 = primary.servedSha256 ?? null;
  const sourceBytes = primary.sourceBytes ?? null;

  const manifestGames = [...new Map([
    ...servedGames.values(), ...flashGames.values(), ...externalGames.values(),
  ].map(info => [info.id, info])).values()]
    .map(({served, serveRoot, ...info}) => info);
  const manifest = Buffer.from(JSON.stringify({schema:1, kind:'instrumented-research-harness', originalPackageBaseline:false,
    script: primary.script, requireScript: primary.requireScript, entryPath: primary.entryPath,
    sourceSha256, servedSha256, sourceBytes, multiGame: multi,
    games: manifestGames,
    viewportInstrumentation:'Phaser viewport reads are redirected to #container clientWidth/clientHeight in the HTTP response only; originals unchanged.',
    transformation:'Expose the existing Game instance as window.__game and remap Phaser viewport reads to the authored #container in the HTTP response only; original files unchanged.'}) + '\n');
  let actualPort;
  let displayPort = publicPort;
  // Derive the browser-facing lobby address from the request itself. This
  // keeps loopback, LAN and FRP hostnames working without baking one public
  // address into the HTML; the lobby WS is the next port in every deployment.
  const requestClientConfig = req => {
    const requestHost = String(req.headers.host ?? '').trim();
    const hostName = requestHost.replace(/:\d+$/, '');
    const requestPort = Number((requestHost.match(/:(\d+)$/) || [])[1]) || displayPort || actualPort;
    const lobbyPort = Number(requestPort) + 1;
    return {wsUrl:`ws://${hostName}:${lobbyPort}/lobby`, viewerOrigin:`http://${hostName}:${requestPort}`};
  };
  const server = http.createServer(async (req, res) => {
    const reply = (status, type, body) => {
      const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
      res.writeHead(status, {'content-type':type, 'content-length':bytes.length, 'cache-control':'no-store',
        'x-content-type-options':'nosniff', 'referrer-policy':'no-referrer'});
      res.end(req.method === 'HEAD' ? undefined : bytes);
    };
    try {
      if (!['GET','HEAD'].includes(req.method)) return reply(405, 'text/plain; charset=utf-8', 'Method Not Allowed');
      const requestHost = String(req.headers.host ?? '');
      const hostName = requestHost.replace(/:\d+$/, '');
      // Accept loopback, LAN and FRP hostnames on any port: a reverse proxy or
      // FRP tunnel may publish this server on a port we cannot predict, and the
      // per-request client config already derives the matching lobby port.
      const portOk = /:\d{1,5}$/.test(requestHost);
      if (!/^[A-Za-z0-9._-]+$/.test(hostName) || !portOk) {
        return reply(403, 'text/plain; charset=utf-8', 'Host not allowed');
      }
      const rawPath = (req.url ?? '').split('?')[0];
      if (!rawPath.startsWith('/') || rawPath.startsWith('//') || /%2f|%5c/i.test(rawPath)) {
        throw failure('HTML5_UNSAFE_PATH', 'Invalid request path.', 403);
      }
      let pathname;
      try { pathname = decodeURIComponent(rawPath); }
      catch { throw failure('HTML5_INVALID_ENCODING', 'Invalid URL encoding.'); }
      if (multi) {
        if (pathname === '/' || pathname === '/index.html')
          return reply(200, 'text/html; charset=utf-8', lobbyPage(lobbyWsUrl, `http://${displayHost}:${displayPort}`, requestClientConfig(req)));
        if (pathname.startsWith('/__lobby__/')) {
          const name = pathname.slice('/__lobby__/'.length);
          if (!LOBBY_FILES.has(name)) return reply(404, 'text/plain; charset=utf-8', 'Not Found');
          const type = name.endsWith('.css') ? 'text/css; charset=utf-8'
            : name.endsWith('.mjs') ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8';
          return reply(200, type, await readContainedFile(REPO_ROOT, 'public/lobby/' + name));
        }
        if(pathname.startsWith('/__lockstep__/')){
          const name=pathname.slice('/__lockstep__/'.length);
          if(!LOCKSTEP_FILES.has(name))return reply(404,'text/plain; charset=utf-8','Not Found');
          return reply(200,'text/javascript; charset=utf-8',
            await readContainedFile(REPO_ROOT,'public/lockstep/'+name));
        }
      } else if (pathname === entryPath || (entryPath === '/' && pathname === '/index.html')) {
        return reply(200, 'text/html; charset=utf-8', authoredPage(primary.script, primary.requireScript,
          autoJoinWsUrl ? {wsUrl:autoJoinWsUrl,levelId:autoJoinLevelId,gameId:primary.id,
            templeId:primary.templeId,storagePrefix:primary.storagePrefix,servedSha256:primary.servedSha256,
            smooth:true} : null, {storagePrefix:primary.storagePrefix}));
      }
      if (pathname === '/__research__/manifest') return reply(200, 'application/json; charset=utf-8', manifest);
      if (pathname === '/__research__/local-player.mjs' && (multi || autoJoinWsUrl))
        return reply(200, 'text/javascript; charset=utf-8',
          await readContainedFile(REPO_ROOT, 'scripts/html5-local-player.mjs'));
      // html5-external：整目录静态托管。页面用相对路径引用 ./assets/*，因此
      // 只做原样转发，不改写 HTML、不注入侧栏；入口目录本身返回 index.html。
      const externalEntry = externalEntries.get(pathname);
      if (externalEntry?.runtime === LOCKSTEP_RUNTIME)
        return reply(200, 'text/html; charset=utf-8', lockstepPage(externalEntry,lobbyWsUrl));
      if (externalEntry) {
        return reply(200, 'text/html; charset=utf-8',
          await readContainedFile(externalEntry.serveRoot, externalEntry.entryRel));
      }
      for (const [prefix, externalInfo] of externalPrefixes) {
        if (!pathname.startsWith(prefix)) continue;
        const rest = pathname.slice(prefix.length);
        const file = rest ? relativePath(rest) : 'index.html';
        const ext = path.extname(file).toLowerCase();
        const esModule = ext === '.mjs' && [LOCKSTEP_RUNTIME, ARENA_RUNTIME].includes(externalInfo.runtime);
        const type = esModule ? TYPES['.js'] : TYPES[ext];
        if (!type) return reply(404, 'text/plain; charset=utf-8', 'Not Found');
        return reply(200, type,
          await readContainedFile(externalInfo.serveRoot, externalInfo.dir + '/' + file));
      }
      const flashEntry = flashEntries.get(pathname);
      if (flashEntry)
        return reply(200, 'text/html; charset=utf-8', flashPage({
          wrapperUrl: flashEntry.wrapperUrl, coreUrl: flashEntry.coreUrl,
          title: flashEntry.title, chatWsUrl: requestClientConfig(req).wsUrl,
        }));
      if (flashGames.size && pathname === '/__research__/shanyi-client.mjs')
        return reply(200, 'text/javascript; charset=utf-8',
          await readContainedFile(REPO_ROOT, 'scripts/shanyi-mirror-client.mjs'));
      if (flashGames.size && pathname.startsWith('/__ruffle__/')) {
        const name = pathname.slice('/__ruffle__/'.length);
        if (!/^(ruffle\.js(\.map)?|ruffle_web[a-zA-Z0-9_.-]*\.wasm|LICENSE_[A-Z]+|README\.md|package\.json)$/.test(name))
          return reply(404, 'text/plain; charset=utf-8', 'Not Found');
        const type = name.endsWith('.wasm') ? 'application/wasm'
          : name.endsWith('.js') ? 'text/javascript; charset=utf-8'
          : 'application/octet-stream';
        return reply(200, type, await readContainedFile(ruffleRoot, name));
      }
      if (flashGames.size && pathname.startsWith('/game/')) {
        const parts = pathname.slice('/game/'.length).split('/');
        let flashInfo = flashGames.get(parts[0]);
        let fileParts = parts.slice(1);
        if (!flashInfo && flashGames.size === 1) {
          flashInfo = [...flashGames.values()][0];
          fileParts = parts;
        }
        if (!flashInfo || !fileParts.length || fileParts.some(part => !part))
          return reply(404, 'text/plain; charset=utf-8', 'Not Found');
        const file = relativePath(fileParts.join('/'));
        const type = TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
        return reply(200, type, await readContainedFile(flashInfo.serveRoot, flashInfo.dir + '/' + file));
      }
      const entry = entryPages.get(pathname);
      if (entry && multi) {
        return reply(200, 'text/html; charset=utf-8', authoredPage(entry.script, entry.requireScript,
          {gameId:entry.id,templeId:entry.templeId,storagePrefix:entry.storagePrefix,
            servedSha256:entry.servedSha256,title:entry.title,smooth:true,chatWsUrl:requestClientConfig(req).wsUrl},
          {storagePrefix:entry.storagePrefix}));
      }
      const relative = relativePath(pathname.slice(1));
      if (relative.startsWith(MODULE_PREFIX)) {
        const name = relative.slice(MODULE_PREFIX.length);
        if (!MODULE_NAMES.has(name)) return reply(403, 'text/plain; charset=utf-8', 'Adapter module is not allowlisted');
        return reply(200, 'text/javascript; charset=utf-8', await readContainedFile(REPO_ROOT, MODULE_PREFIX + name));
      }
      if (relative.startsWith('adapters/')) return reply(403, 'text/plain; charset=utf-8', 'Adapter module is not allowlisted');
      const type = TYPES[path.extname(relative).toLowerCase()];
      if (!type) return reply(404, 'text/plain; charset=utf-8', 'Not Found');
      const servedGame = servedGames.get(relative);
      if (servedGame) return reply(200, type, servedGame.served);
      try {
        return reply(200, type, await readContainedFile(gameRoot, relative));
      } catch (error) {
        const shared = sharedAssetRelative(relative);
        if (shared && (error.code === 'HTML5_NOT_FOUND' || error.code === 'ENOENT'))
          return reply(200, type, await readContainedFile(gameRoot, shared));
        throw error;
      }
    } catch (error) {
      const status = ['ENOENT','ENOTDIR'].includes(error.code) ? 404 : error.code === 'ELOOP' ? 403 : (error.status ?? 500);
      if (!res.headersSent) reply(status, 'application/json; charset=utf-8',
        JSON.stringify({error:status === 500 ? 'HTML5_RESOURCE_READ_FAILED' : (error.code ?? 'HTML5_REQUEST_REJECTED')}));
      else res.end();
    }
  });
  await new Promise((resolve, reject) => {
    const onError = error => reject(error);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError); actualPort = server.address().port; displayPort = publicPort ?? actualPort; resolve();
    });
  });
  let closing;
  return {
    url:`http://${displayHost}:${displayPort}`, entryUrl:`http://${displayHost}:${displayPort}${multi?'/':entryPath}`,
    sourceSha256, servedSha256, sourceBytes, games: manifestGames,
    close() {
      if (!closing) {
        closing = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        server.closeAllConnections();
      }
      return closing;
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const {values} = parseArgs({options:{root:{type:'string'},script:{type:'string'},port:{type:'string'},'require-script':{type:'string'},'entry-path':{type:'string'},help:{type:'boolean'}}});
    if (values.help) console.log('Usage: node scripts/html5-research-host.mjs --root <private first-game directory> --script <relative game.js> [--port 8802]\nInstrumented research harness only; original package is never modified.');
    else {
      const app = await startHtml5ResearchHost({root:values.root, script:values.script, port:values.port === undefined ? 0 : Number(values.port), requireScript:values['require-script'] ?? REQUIRE_SCRIPT, entryPath:values['entry-path'] ?? '/'});
      console.log(JSON.stringify({kind:'instrumented-research-harness',originalPackageBaseline:false,url:app.url,
        sourceSha256:app.sourceSha256,servedSha256:app.servedSha256,sourceBytes:app.sourceBytes}));
      for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => { void app.close().then(() => process.exit(0)); });
    }
  } catch (error) {
    console.error(`${error.code ?? 'HTML5_HOST_ERROR'}: ${error.message}`); process.exitCode = 1;
  }
}
