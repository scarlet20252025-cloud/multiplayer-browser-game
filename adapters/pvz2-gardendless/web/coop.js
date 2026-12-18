// PvZ2 Gardendless co-op prototype adapter (ES module, no build step).
//
// Host (seat 0) runs the authoritative simulation. Guest (seat 1) freezes its own
// simulation right after the match starts, mirrors host snapshots (~12.5 Hz) and
// forwards its inputs as intents. See local/pvz2-gardendless/REPORT-COOP.md.
//
// URL params:
//   seat=0|1       0 = host, 1 = guest
//   room=<name>    relay room key (dev relay pairing)
//   level=0|egypt1 LEVEL_MAP key -> level id (default 0 -> egypt1)
//   names=A|B      display names for seat 0 / seat 1
//   coopws=ws://...  dev relay URL (seat/room appended automatically);
//                    otherwise `${ws|wss}://${location.host}/pvz2-gardendless?token=<#token>`
//   token=<t>      also accepted from the URL hash (#token=...) for the platform relay
//
// Frame protocol (text JSON):
//   host -> guest : {t:'start', levelId, cards[], lawn, sun, pf, hostName, ts, resync?}
//                   {t:'snapshot', seq, gt, wave, waves, started, won, lost, over, sun, pf, ui,
//                    plants[], zombies[], suns[], projectiles[], mowers[], cards[], lawn}
//   guest -> host : {t:'hello'|'guest-ready'|'status', ...}
//                   {t:'intent', seq, kind:'select'|'cell'|'collectSun'|'mower', ...}
//   relay control : {type:'peer-joined'|'peer-left'|'session-closed', ...} (no `t`, ignored for data)

const VERSION = 'coop-1';
const params = new URLSearchParams(location.search);
const hashParams = new URLSearchParams((location.hash || '').replace(/^#/, ''));
const SEAT = String(params.get('seat')) === '1' ? 1 : 0;
const ROLE = SEAT === 0 ? 'host' : 'guest';
const ROOM = params.get('room') || 'dev';
// Numeric level ids come from adapters/pvz2-gardendless/web/levels.json (platform lobby).
const LEVEL_MAP = { '0': 'egypt1', '1': 'egypt2', '2': 'egypt3', egypt1: 'egypt1', egypt2: 'egypt2', egypt3: 'egypt3' };
const LEVEL_PARAM = params.get('level') || '0';
const LEVEL_ID = LEVEL_MAP[LEVEL_PARAM] || LEVEL_PARAM || 'egypt1';
// Current level id; may be resolved asynchronously from ./levels.json (numeric level) or
// changed at runtime by the free level-select flow.
let CURRENT_LEVEL = LEVEL_ID;
const WORLD_NAMES = {
  egypt: '神秘埃及', pirate: '海盗港湾', cowboy: '狂野西部', kongfu: '功夫世界', future: '未来世界',
  dark: '黑暗时代', beach: '巨浪沙滩', iceage: '冰河世界', lostcity: '失落之城', sky: '天空之城',
  dino: '恐龙危机', modern: '摩登世界', eighties: '摇滚年代',
};
const FALLBACK_CATALOG = { worlds: [
  { id: 'egypt', name: '神秘埃及', days: [1, 2, 3] },
  { id: 'pirate', name: '海盗港湾', days: [1] },
  { id: 'lostcity', name: '失落之城', days: [1, 2, 3, 4, 5] },
] };
const NAMES = (params.get('names') || 'A|B').split('|').map(s => s.trim());
const NAME = NAMES[SEAT] || (ROLE === 'host' ? 'Host' : 'Guest');
const TOKEN = hashParams.get('token') || params.get('token') || '';
const SNAPSHOT_MS = 83; // ~12 Hz

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function round1(n) { return Math.round((Number(n) || 0) * 10) / 10; }
function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

// ---------------------------------------------------------------------------
// State + public window API
// ---------------------------------------------------------------------------
const state = {
  version: VERSION, role: ROLE, seat: SEAT, room: ROOM, levelId: LEVEL_ID, name: NAME, names: NAMES,
  phase: 'boot', wsState: 'init', paired: false, error: null, warnings: [],
  frozen: false, ready: false, startInfo: null, startCards: [],
  seq: 0, snapshots: 0, snapAt: 0, intentsSent: 0, intentsApplied: 0,
  hostStarted: false, guestGameStarted: false,
  ended: null, hostEnded: null, hostEndedSentAt: 0, hostStartTs: null, adoptedEpoch: 0,
  resyncError: null, peerLeftAt: 0, peerLeftCount: 0, introSkipped: false, mowerRespawn: {},
  currentLevelId: LEVEL_ID, pendingLevelId: null, awaitingNewLc: false, langChanges: 0,
  restartCount: 0, switchCount: 0,
};
const cursor = {
  remote: { x: 0, y: 0, vis: false, name: '', seat: 1 - SEAT, updatedAt: 0, movedAt: 0 },
  local: { x: 0, y: 0, vis: false },
  lastSentAt: 0, timer: null, pending: null, inited: false,
};
let levelCatalog = null;
let catalogPromise = null;
let currentWorld = 'egypt';
const logs = [];
function pushLog(tag, msg) {
  const line = `${new Date().toISOString().slice(11, 23)} ${tag} ${msg}`;
  logs.push(line); if (logs.length > 200) logs.shift();
  try { console.log('[coop]', tag, msg); } catch { /* ignore */ }
}
function pushWarn(msg) {
  state.warnings.push(String(msg)); if (state.warnings.length > 40) state.warnings.shift();
  pushLog('WARN', msg);
}
function setError(msg) {
  state.error = String(msg); pushLog('ERR', msg); updateHud();
}
function setPhase(p) { state.phase = p; pushLog('phase', p); updateHud(); }
function setFrozen(v) {
  state.frozen = !!v;
  if (window.__coop) window.__coop.frozen = !!v;
  updateHud();
}

const mirror = { plants: new Map(), zombies: new Map(), suns: new Map(), projectiles: new Map() };
let ccRef = null;
const M = {}; // resolved module exports
let hostStartInfo = null;
let pendingStart = null;
let pendingSnapshot = null;
let hostSnapshotTimer = null;
let intentSeq = 0;
let snapSeq = 0;

const co = {
  version: VERSION, role: ROLE, seat: SEAT, room: ROOM, levelId: LEVEL_ID, levelParam: LEVEL_PARAM, names: NAMES, name: NAME,
  ready: false, frozen: false, snapshot: null, lastSnapshot: null,
  intents: [], logs, modules: M,
  sendIntent: (...a) => sendIntent(...a),
  send: (o) => sendFrame(o),
  state: () => dumpState(),
  mirrorInfo: () => mirrorInfo(),
  mirrorEntities: (kind) => [...(mirror[kind] || new Map()).values()].map(e => e.entity).filter(Boolean),
  toggleDebug: () => toggleDebug(),
  dismissDialogs: () => dismissDialogs(),
  returnToLobby: () => returnToLobby(),
  remoteCursor: () => remoteCursorInfo(),
  switchLevel: (id) => { if (ROLE === 'host') hostSwitchLevel(String(id), 'api'); else sendIntent('switchLevel', { levelId: String(id) }); },
  restartLevel: () => { if (ROLE === 'host') hostRestart('api'); else sendIntent('restart', {}); },
  _applyingUi: false,
  _patches: {},
};
window.__coop = co;
try {
  Object.defineProperty(co, 'gameStarted', { get: () => { try { return !!lc()?.gameStarted; } catch { return false; } } });
  Object.defineProperty(co, 'scene', { get: () => sceneName() });
} catch { /* ignore */ }

function dumpState() {
  const scene = sceneName();
  const c = lc();
  const sunC = sunComp();
  return {
    version: VERSION, role: ROLE, seat: SEAT, room: ROOM, levelId: LEVEL_ID, name: NAME, names: NAMES,
    phase: state.phase, wsState: state.wsState, paired: state.paired, error: state.error,
    warnings: state.warnings.slice(-10), scene,
    gameStarted: !!c?.gameStarted, won: !!c?.gameWon, lost: !!c?.gameLost, over: !!c?.gameOver,
    gamedTime: c ? round2(c.gamedTime) : null, wave: c?.currentWave ?? null,
    sun: ROLE === 'host' ? (sunC ? sunC.CurrentValue : null) : (state.snapshotDetail?.sun ?? state.snapshot?.sun ?? null),
    uiIndex: uiComp()?.index ?? null,
    frozen: state.frozen, ready: state.ready, ended: state.ended, hostEnded: state.hostEnded,
    introSkipped: !!state.introSkipped, resyncError: state.resyncError, adoptedEpoch: state.adoptedEpoch,
    peerLeftCount: state.peerLeftCount || 0,
    startTs: state.startInfo?.ts ?? state.hostStartTs ?? null, hostName: state.startInfo?.hostName ?? null,
    seq: state.seq, snapshots: state.snapshots, snapAgeMs: state.snapAt ? Date.now() - state.snapAt : null,
    intentsSent: state.intentsSent, intentsApplied: state.intentsApplied,
    startCards: state.startCards, pendingStart: !!pendingStart,
    currentLevelId: CURRENT_LEVEL, awaitingNewLc: !!state.awaitingNewLc,
    restartCount: state.restartCount || 0, switchCount: state.switchCount || 0,
    transitionError: state.transitionError || null,
    lang: (() => { try { return M.MultiLanguage ? M.MultiLanguage.currentLanguage : null; } catch { return null; } })(),
    cursor: { x: round2(cursor.remote.x * 1000) / 1000, y: round2(cursor.remote.y * 1000) / 1000, vis: !!cursor.remote.vis, name: cursor.remote.name || '', seat: cursor.remote.seat },
    mirror: mirrorInfo(),
  };
}
function remoteCursorInfo() {
  const c = cursor.remote;
  let rect = null;
  try { const el = document.getElementById('coop-remote-cursor'); const r = el && el.getBoundingClientRect(); if (r) rect = { left: r.left, top: r.top, width: r.width, height: r.height, display: el.style.display }; } catch { /* ignore */ }
  return { x: c.x, y: c.y, vis: !!c.vis, name: c.name || '', seat: c.seat, color: c.seat === 0 ? '#4caf50' : '#ff9800', updatedAt: c.updatedAt, screenX: c.x * window.innerWidth, screenY: c.y * window.innerHeight, rect };
}
function mirrorInfo() {
  const view = (map) => {
    const out = [];
    for (const [id, e] of map) {
      out.push({ id, type: e.data?.type ?? e.type ?? null, has: !!e.entity, pending: !!e.pending, failed: !!e.failed,
        l: e.data?.l ?? null, c: e.data?.c ?? null, x: e.data?.x != null ? Math.round(e.data.x) : null,
        y: e.data?.y != null ? Math.round(e.data.y) : null });
    }
    return out;
  };
  return { plants: view(mirror.plants), zombies: view(mirror.zombies), suns: view(mirror.suns), projectiles: view(mirror.projectiles) };
}

// ---------------------------------------------------------------------------
// HUD (pointer-events none so it never blocks game clicks; toggle button is the
// only pointer-events:auto element, bottom-right corner, and debug starts hidden)
// ---------------------------------------------------------------------------
let hudEl = null, hudLineEl = null, debugEl = null, debugOpen = false;
function hudInit() {
  if (hudEl || !document.body) return;
  hudEl = document.createElement('div');
  hudEl.id = 'coop-hud';
  hudEl.style.cssText = 'position:fixed;top:54px;left:6px;z-index:99990;pointer-events:none;font:12px/1.35 system-ui,Segoe UI,sans-serif;color:#fff;text-shadow:0 1px 2px #000;background:rgba(0,0,0,.45);padding:4px 8px;border-radius:6px;max-width:48vw;white-space:pre-wrap;word-break:break-word;';
  hudLineEl = document.createElement('div');
  hudEl.appendChild(hudLineEl);
  debugEl = document.createElement('pre');
  debugEl.id = 'coop-debug';
  debugEl.style.cssText = 'position:fixed;left:6px;bottom:6px;z-index:99990;pointer-events:none;display:none;font:11px/1.3 ui-monospace,Consolas,monospace;color:#d8ffd8;background:rgba(0,0,0,.6);padding:6px 8px;border-radius:6px;max-width:60vw;max-height:46vh;overflow:hidden;white-space:pre-wrap;margin:0;';
  const btn = document.createElement('button');
  btn.id = 'coop-debug-btn';
  btn.type = 'button';
  btn.textContent = 'COOP';
  btn.style.cssText = 'position:fixed;right:6px;bottom:6px;z-index:99991;pointer-events:auto;font:11px system-ui,sans-serif;padding:2px 7px;border-radius:5px;border:1px solid #6cf;background:rgba(0,0,0,.55);color:#6cf;cursor:pointer;opacity:.75;';
  btn.addEventListener('click', (e) => { e.stopPropagation(); toggleDebug(); });
  btn.addEventListener('mousedown', (e) => e.stopPropagation());
  // Platform lobby contract: #pvz2-return-lobby -> back to /?room=<room> (root lobby page).
  const back = document.createElement('button');
  back.id = 'pvz2-return-lobby';
  back.type = 'button';
  back.textContent = '← 房间';
  back.style.cssText = 'position:fixed;right:6px;bottom:30px;z-index:99991;pointer-events:auto;font:11px system-ui,sans-serif;padding:2px 7px;border-radius:5px;border:1px solid #9c9;background:rgba(0,0,0,.55);color:#cfc;cursor:pointer;opacity:.75;';
  back.addEventListener('click', (e) => { e.stopPropagation(); returnToLobby(); });
  back.addEventListener('mousedown', (e) => e.stopPropagation());
  // "重新进入" button: shown on guest when the host is gone for a while or a new-host resync fails.
  const reenter = document.createElement('button');
  reenter.id = 'pvz2-reenter';
  reenter.type = 'button';
  reenter.textContent = '重新进入';
  reenter.style.cssText = 'position:fixed;right:6px;bottom:54px;z-index:99991;pointer-events:auto;font:11px system-ui,sans-serif;padding:2px 7px;border-radius:5px;border:1px solid #fc6;background:rgba(0,0,0,.55);color:#fc6;cursor:pointer;opacity:.85;display:none;';
  reenter.addEventListener('click', (e) => { e.stopPropagation(); try { location.reload(); } catch { /* ignore */ } });
  reenter.addEventListener('mousedown', (e) => e.stopPropagation());
  // Co-op HUD buttons: restart current level / open free level selector (host acts, guest sends intent).
  const mkBtn = (id, text, bottom, border, color, onClick) => {
    const b = document.createElement('button');
    b.id = id; b.type = 'button'; b.textContent = text;
    b.style.cssText = `position:fixed;right:6px;bottom:${bottom}px;z-index:99991;pointer-events:auto;font:11px system-ui,sans-serif;padding:2px 7px;border-radius:5px;border:1px solid ${border};background:rgba(0,0,0,.55);color:${color};cursor:pointer;opacity:.85;`;
    b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
    b.addEventListener('mousedown', (e) => e.stopPropagation());
    return b;
  };
  const restartBtn = mkBtn('coop-restart-btn', '重启本关', 78, '#f99', '#fcc', () => requestRestart('hud'));
  const levelBtn = mkBtn('coop-level-btn', '选关', 102, '#9cf', '#cdf', () => toggleLevelPanel());
  document.body.appendChild(hudEl);
  document.body.appendChild(debugEl);
  document.body.appendChild(btn);
  document.body.appendChild(back);
  document.body.appendChild(reenter);
  document.body.appendChild(restartBtn);
  document.body.appendChild(levelBtn);
  buildLevelPanel();
  buildCursorLayer();
  // Backquote toggles the debug panel without touching game hotkeys.
  window.addEventListener('keydown', (e) => { if (e.code === 'Backquote') toggleDebug(); }, true);
  updateHud();
}
function toggleDebug() {
  debugOpen = !debugOpen;
  if (debugEl) debugEl.style.display = debugOpen ? 'block' : 'none';
  updateHud();
}
function returnToLobby() {
  try { wsClosedByPage = true; if (ws) ws.close(); } catch { /* ignore */ }
  const target = `/?room=${encodeURIComponent(ROOM)}&game=pvz2-gardendless`;
  try { location.href = target; } catch { /* ignore */ }
}
function showReenterButton() {
  try { const b = document.getElementById('pvz2-reenter'); if (b) b.style.display = 'inline-block'; } catch { /* ignore */ }
}
function hideReenterButton() {
  try { const b = document.getElementById('pvz2-reenter'); if (b) b.style.display = 'none'; } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------
// Default language (Chinese), level catalog & free level select, cursor sync
// ---------------------------------------------------------------------------
function forceChinese(save) {
  try {
    const ML = M.MultiLanguage;
    if (!ML) return false;
    if (ML.currentLanguage !== 1) {
      ML.currentLanguage = 1;
      state.langChanges++;
      pushLog('lang', 'MultiLanguage.currentLanguage -> 1 (ZH)');
    }
    if (save && M.Setting && typeof M.Setting.saveSettings === 'function') {
      try { M.Setting.saveSettings(); } catch { /* ignore */ }
    }
    return ML.currentLanguage === 1;
  } catch { return false; }
}
function normalizeLevelsJson(j) {
  const arr = Array.isArray(j) ? j : (j && Array.isArray(j.levels) ? j.levels : []);
  return arr;
}
async function resolveLevelId() {
  const raw = String(LEVEL_PARAM == null ? '0' : LEVEL_PARAM).trim();
  if (!/^\d+$/.test(raw)) return raw || 'egypt1';
  try {
    const r = await fetch('./levels.json', { cache: 'no-store' });
    if (r.ok) {
      const arr = normalizeLevelsJson(await r.json());
      const byId = arr.find(x => x && String(x.id) === raw);
      const hit = byId || arr[Number(raw)];
      if (hit && hit.name) return String(hit.name);
    }
  } catch { /* fall through */ }
  return LEVEL_MAP[raw] || 'egypt1';
}
function loadCatalog() {
  if (catalogPromise) return catalogPromise;
  catalogPromise = (async () => {
    try {
      const r = await fetch('./levels-catalog.json', { cache: 'no-store' });
      if (r.ok) {
        const j = await r.json();
        if (j && Array.isArray(j.worlds) && j.worlds.length) {
          levelCatalog = { worlds: j.worlds.map(w => ({
            id: String(w.id), name: String(w.name || WORLD_NAMES[w.id] || w.id),
            days: Array.isArray(w.days) ? w.days.map(Number).filter(n => Number.isFinite(n)) : [],
          })).filter(w => w.id && w.days.length) };
          pushLog('catalog', 'loaded levels-catalog.json worlds=' + levelCatalog.worlds.length);
        }
      }
    } catch (e) { pushWarn('levels-catalog.json fetch failed: ' + (e.message || e) + ' (builtin fallback)'); }
    if (!levelCatalog) levelCatalog = { worlds: FALLBACK_CATALOG.worlds.map(w => ({ ...w, days: w.days.slice() })) };
    renderLevelPanel();
    return levelCatalog;
  })();
  return catalogPromise;
}
function isValidLevelId(levelId) {
  const s = String(levelId || '');
  if (!/^[a-z][a-z0-9]*\d+$/.test(s)) return false;
  const m = s.match(/^([a-z]+)(\d+)$/); if (!m) return false;
  const world = m[1];
  const cat = levelCatalog && levelCatalog.worlds ? levelCatalog.worlds : null;
  if (cat && cat.length) {
    const w = cat.find(x => x.id === world);
    if (w) {
      const d = Number(m[2]);
      return !w.days || !w.days.length || w.days.includes(d);
    }
  }
  return Object.prototype.hasOwnProperty.call(WORLD_NAMES, world);
}
function buildLevelPanel() {
  if (document.getElementById('coop-level-panel')) return;
  const p = document.createElement('div');
  p.id = 'coop-level-panel';
  p.style.cssText = 'position:fixed;inset:0;z-index:99996;display:none;align-items:center;justify-content:center;background:rgba(0,0,0,.58);pointer-events:auto;font-family:system-ui,Segoe UI,sans-serif;';
  const box = document.createElement('div');
  box.style.cssText = 'width:min(820px,88vw);max-height:82vh;overflow:auto;background:#17222e;border:1px solid #6cf;border-radius:12px;padding:14px 16px;color:#e8f4ff;box-shadow:0 12px 40px rgba(0,0,0,.6);';
  const head = document.createElement('div');
  head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;';
  const title = document.createElement('div');
  title.id = 'coop-level-title';
  title.style.cssText = 'font-size:16px;font-weight:700;';
  title.textContent = '合作选关（房主选择后双方切换）';
  const close = document.createElement('button');
  close.id = 'coop-level-close'; close.type = 'button'; close.textContent = '关闭';
  close.style.cssText = 'pointer-events:auto;font:12px system-ui;padding:4px 12px;border-radius:6px;border:1px solid #9cf;background:#243447;color:#cdf;cursor:pointer;';
  close.addEventListener('click', (e) => { e.stopPropagation(); closeLevelPanel(); });
  close.addEventListener('mousedown', (e) => e.stopPropagation());
  head.appendChild(title); head.appendChild(close);
  const note = document.createElement('div');
  note.id = 'coop-level-note';
  note.style.cssText = 'font-size:11px;opacity:.75;margin-bottom:10px;';
  note.textContent = ROLE === 'host' ? '你是房主：点击关卡立即切换，客机会自动跟随。' : '你是客机：点击关卡会发送给房主，由房主切换后你自动跟随。';
  const list = document.createElement('div');
  list.id = 'coop-level-worlds';
  box.appendChild(head); box.appendChild(note); box.appendChild(list);
  p.appendChild(box);
  p.addEventListener('mousedown', (e) => e.stopPropagation());
  p.addEventListener('click', (e) => { if (e.target === p) closeLevelPanel(); });
  document.body.appendChild(p);
  renderLevelPanel();
}
function renderLevelPanel() {
  const list = document.getElementById('coop-level-worlds');
  if (!list) return;
  const worlds = (levelCatalog && levelCatalog.worlds) || FALLBACK_CATALOG.worlds;
  list.textContent = '';
  for (const w of worlds) {
    const section = document.createElement('div');
    section.style.cssText = 'margin:8px 0 10px;';
    const h = document.createElement('div');
    h.textContent = `${w.name}（${w.id}）`;
    h.style.cssText = 'font-size:13px;font-weight:600;color:#ffe66d;margin-bottom:4px;';
    section.appendChild(h);
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;';
    for (const d of (w.days || [])) {
      const id = `${w.id}${d}`;
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'coop-level-day'; b.dataset.level = id; b.textContent = String(d);
      const cur = id === CURRENT_LEVEL;
      b.style.cssText = `pointer-events:auto;min-width:30px;font:12px system-ui;padding:3px 7px;border-radius:5px;border:1px solid ${cur ? '#ffe66d' : '#456'};background:${cur ? '#4a4320' : '#223244'};color:${cur ? '#ffe66d' : '#cde'};cursor:pointer;`;
      b.addEventListener('click', (e) => { e.stopPropagation(); requestSwitchLevel(id); });
      b.addEventListener('mousedown', (e) => e.stopPropagation());
      row.appendChild(b);
    }
    section.appendChild(row);
    list.appendChild(section);
  }
}
function toggleLevelPanel() {
  const p = document.getElementById('coop-level-panel'); if (!p) return;
  if (p.style.display === 'flex') { closeLevelPanel(); return; }
  loadCatalog().then(renderLevelPanel).catch(() => {});
  p.style.display = 'flex';
}
function closeLevelPanel() {
  const p = document.getElementById('coop-level-panel'); if (p) p.style.display = 'none';
}
function requestSwitchLevel(levelId) {
  const id = String(levelId || '');
  if (!id) return;
  closeLevelPanel();
  pushLog('level', 'request switch -> ' + id + ' (' + ROLE + ')');
  if (ROLE === 'host') hostSwitchLevel(id, 'hud');
  else sendIntent('switchLevel', { levelId: id });
}
function requestRestart(reason) {
  pushLog('restart', 'request (' + (reason || 'hud') + ', ' + ROLE + ')');
  if (ROLE === 'host') hostRestart(reason || 'hud');
  else sendIntent('restart', {});
}

function buildCursorLayer() {
  if (document.getElementById('coop-cursor-layer')) return;
  const layer = document.createElement('div');
  layer.id = 'coop-cursor-layer';
  layer.style.cssText = 'position:fixed;inset:0;z-index:99992;pointer-events:none;overflow:hidden;';
  const el = document.createElement('div');
  el.id = 'coop-remote-cursor';
  el.style.cssText = 'position:fixed;left:0;top:0;display:none;pointer-events:none;will-change:left,top;';
  el.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24" style="display:block;filter:drop-shadow(0 1px 2px rgba(0,0,0,.8))"><path id="coop-remote-cursor-arrow" d="M3 2 L21 11 L12 13 L8 21 Z" fill="#ff9800" stroke="#ffffff" stroke-width="1.3" stroke-linejoin="round"/></svg>'
    + '<span id="coop-remote-cursor-label" style="position:absolute;left:17px;top:15px;padding:1px 6px;border-radius:4px;font:11px/1.5 system-ui,Segoe UI,sans-serif;color:#fff;background:#ff9800;white-space:nowrap;box-shadow:0 1px 3px rgba(0,0,0,.6);"></span>';
  layer.appendChild(el);
  document.body.appendChild(layer);
}
function cursorInit() {
  if (cursor.inited) return; cursor.inited = true;
  try {
    window.addEventListener('pointermove', onLocalPointerMove, { capture: true, passive: true });
    window.addEventListener('mousemove', onLocalPointerMove, { capture: true, passive: true });
    const hide = () => { try { if (cursor.local.vis) { cursor.local.vis = false; cursor.pending = null; sendCursorFrame(false); } } catch { /* ignore */ } };
    document.addEventListener('mouseleave', hide, true);
    window.addEventListener('blur', hide);
    window.addEventListener('mouseout', (ev) => { if (!ev.relatedTarget) hide(); }, true);
    window.addEventListener('resize', () => { renderRemoteCursor(); });
  } catch (e) { pushWarn('cursorInit: ' + (e.message || e)); }
}
function onLocalPointerMove(ev) {
  try {
    const canvas = document.querySelector('canvas');
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) return;
    const inside = ev.clientX >= rect.left && ev.clientX <= rect.right && ev.clientY >= rect.top && ev.clientY <= rect.bottom;
    if (!inside) {
      if (cursor.local.vis) { cursor.local.vis = false; cursor.pending = null; sendCursorFrame(false); }
      return;
    }
    let x = (ev.clientX - rect.left) / rect.width, y = (ev.clientY - rect.top) / rect.height;
    x = Math.max(0, Math.min(1, x)); y = Math.max(0, Math.min(1, y));
    cursor.local.x = x; cursor.local.y = y; cursor.local.vis = true;
    cursor.pending = { x, y, vis: true };
    scheduleCursorFlush();
  } catch { /* ignore */ }
}
function scheduleCursorFlush() {
  if (cursor.timer) return;
  const wait = Math.max(0, 33 - (Date.now() - cursor.lastSentAt));
  cursor.timer = setTimeout(() => {
    cursor.timer = null;
    const p = cursor.pending; if (!p) return;
    cursor.pending = null; cursor.lastSentAt = Date.now();
    sendCursorFrame(true, p.x, p.y);
    if (cursor.pending) scheduleCursorFlush();
  }, wait);
}
function sendCursorFrame(vis, x, y) {
  try {
    const msg = { t: 'cursor', vis: !!vis, x: x != null ? round2(x * 1000) / 1000 : round2(cursor.local.x * 1000) / 1000, y: y != null ? round2(y * 1000) / 1000 : round2(cursor.local.y * 1000) / 1000, name: NAME };
    sendFrame(msg);
  } catch { /* ignore */ }
}
function onRemoteCursor(m) {
  try {
    if (!m || typeof m !== 'object') return;
    const x = Number(m.x), y = Number(m.y);
    cursor.remote.x = Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0;
    cursor.remote.y = Number.isFinite(y) ? Math.max(0, Math.min(1, y)) : 0;
    cursor.remote.vis = !!m.vis && Number.isFinite(x) && Number.isFinite(y);
    cursor.remote.name = String(m.name || NAMES[1 - SEAT] || ('P' + (1 - SEAT))).slice(0, 24);
    cursor.remote.seat = 1 - SEAT;
    cursor.remote.updatedAt = Date.now();
    renderRemoteCursor();
  } catch { /* ignore */ }
}
function renderRemoteCursor() {
  const el = document.getElementById('coop-remote-cursor'); if (!el) return;
  const c = cursor.remote;
  if (!c.vis) { el.style.display = 'none'; return; }
  const color = c.seat === 0 ? '#4caf50' : '#ff9800';
  el.style.display = 'block';
  el.style.left = Math.round(c.x * window.innerWidth) + 'px';
  el.style.top = Math.round(c.y * window.innerHeight) + 'px';
  const arrow = document.getElementById('coop-remote-cursor-arrow'); if (arrow) arrow.setAttribute('fill', color);
  const label = document.getElementById('coop-remote-cursor-label');
  if (label) { label.textContent = c.name || ('P' + c.seat); label.style.background = color; }
}
let endOverlayEl = null;
function showEndOverlay(result) {
  try {
    if (!endOverlayEl) {
      endOverlayEl = document.createElement('div');
      endOverlayEl.id = 'pvz2-ended-overlay';
      endOverlayEl.style.cssText = 'position:fixed;inset:0;z-index:99995;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:rgba(0,0,0,.55);pointer-events:auto;font-family:system-ui,Segoe UI,sans-serif;color:#fff;text-shadow:0 2px 6px #000;';
      const title = document.createElement('div');
      title.id = 'pvz2-ended-title';
      title.style.cssText = 'font-size:64px;font-weight:800;letter-spacing:6px;';
      const sub = document.createElement('div');
      sub.id = 'pvz2-ended-sub';
      sub.style.cssText = 'font-size:18px;opacity:.9;';
      endOverlayEl.appendChild(title);
      endOverlayEl.appendChild(sub);
      document.body.appendChild(endOverlayEl);
    }
    const title = endOverlayEl.querySelector('#pvz2-ended-title');
    const sub = endOverlayEl.querySelector('#pvz2-ended-sub');
    if (result === 'win') {
      title.textContent = '胜利'; title.style.color = '#ffe66d';
      sub.textContent = '合作关卡完成 —— 客机已停止镜像；点击下方按钮返回房间';
    } else {
      title.textContent = '失败'; title.style.color = '#ff6b6b';
      sub.textContent = '关卡失败 —— 客机已停止镜像；点击下方按钮返回房间';
    }
    endOverlayEl.style.display = 'flex';
    // Move the existing #pvz2-return-lobby button into the overlay (keeps a single id,
    // and the overlay therefore contains #pvz2-return-lobby as the platform contract expects).
    const back = document.getElementById('pvz2-return-lobby');
    if (back) {
      back.style.position = 'static'; back.style.opacity = '1'; back.style.fontSize = '18px'; back.style.padding = '10px 26px';
      back.style.zIndex = '1';
      endOverlayEl.appendChild(back);
    }
    endOverlayEl.style.pointerEvents = 'auto';
  } catch (e) { pushWarn('showEndOverlay: ' + (e.message || e)); }
}
function hideEndOverlay() {
  try {
    if (endOverlayEl) endOverlayEl.style.display = 'none';
    const back = document.getElementById('pvz2-return-lobby');
    if (back && endOverlayEl && endOverlayEl.contains(back)) {
      document.body.appendChild(back);
      back.style.position = 'fixed'; back.style.right = '6px'; back.style.bottom = '30px';
      back.style.opacity = '0.75'; back.style.fontSize = '11px'; back.style.padding = '2px 7px';
    }
  } catch { /* ignore */ }
}
function finishGuestGame(result, snap) {
  if (ROLE !== 'guest' || state.ended) return;
  const res = result === 'lose' ? 'lose' : 'win';
  state.ended = res; co.ended = res;
  pushLog('guest', 'level ended: ' + res + (snap && snap.gt != null ? ' gt=' + snap.gt : ''));
  // Mode freezes mirroring & intents; the last mirrored frame stays on screen under the overlay.
  setFrozen(true);
  showEndOverlay(res);
  try { sendFrame({ t: 'guest-ended', seat: 1, room: ROOM, result: res }); } catch { /* ignore */ }
  updateHud();
}
function resetGuestEnded() {
  if (!state.ended) return;
  state.ended = null; co.ended = null;
  hideEndOverlay();
  pushLog('guest', 'end overlay cleared (adopting new host session)');
}
function updateHud() {
  if (!hudLineEl) return;
  try {
    const snapSun = state.snapshot?.sun;
    const line1 = `COOP ${ROLE.toUpperCase()} · room ${ROOM} · ${NAME} · ws:${state.wsState}${state.paired ? ' · paired' : ''}`;
    const line2 = `phase:${state.phase} · seq:${state.seq} · frozen:${state.frozen ? 'yes' : 'no'} · ${ROLE === 'host' ? '' : 'mirror '}${ROLE === 'host' ? '' : `p${mirror.plants.size}/z${mirror.zombies.size}/s${mirror.suns.size}/j${mirror.projectiles.size}`} · sun:${ROLE === 'host' ? (sunComp()?.CurrentValue ?? '-') : (snapSun ?? '-')}` + (state.ended ? ` · ENDED:${state.ended}` : '');
    let extra = '';
    if (state.error) extra += '\nERR: ' + state.error;
    if (state.resyncError) extra += '\nRESYNC: ' + state.resyncError;
    if (ROLE === 'guest' && !state.paired && state.peerLeftAt && !state.ended) extra += '\n等待主机重连…';
    hudLineEl.textContent = line1 + '\n' + line2 + extra;
    if (debugEl && debugOpen) {
      const st = dumpState();
      debugEl.textContent = JSON.stringify(st, null, 1).slice(0, 2500);
    }
  } catch { /* ignore */ }
}
setInterval(updateHud, 250);

// ---------------------------------------------------------------------------
// WebSocket transport + reconnect
// ---------------------------------------------------------------------------
let ws = null, wsReconnectTimer = null, wsReconnectDelay = 800, wsClosedByPage = false;
function wsUrl() {
  const coopws = params.get('coopws');
  if (coopws) {
    const u = new URL(coopws, location.href);
    if (!u.searchParams.has('seat')) u.searchParams.set('seat', String(SEAT));
    if (!u.searchParams.has('room')) u.searchParams.set('room', ROOM);
    return u.toString();
  }
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const q = new URLSearchParams();
  if (TOKEN) q.set('token', TOKEN);
  q.set('seat', String(SEAT));
  q.set('room', ROOM);
  return `${proto}//${location.host}/pvz2-gardendless?${q.toString()}`;
}
function wsOpen() { return ws && ws.readyState === 1; }
function sendFrame(obj) {
  if (!wsOpen()) return false;
  try { ws.send(JSON.stringify(obj)); return true; } catch (e) { pushWarn('ws send: ' + e.message); return false; }
}
function sendIntent(kind, payload) {
  if (ROLE !== 'guest' || co._guestTransitioning) return 0;
  // After a win/loss only session-level control intents (restart / switchLevel) are allowed.
  if (state.ended && kind !== 'restart' && kind !== 'switchLevel') return 0;
  const msg = Object.assign({ t: 'intent', seq: ++intentSeq, kind: String(kind) }, payload || {});
  state.intentsSent++;
  const rec = Object.assign({ at: Date.now() }, msg);
  co.intents.push(rec); if (co.intents.length > 120) co.intents.shift();
  return sendFrame(msg) ? msg.seq : 0;
}
function scheduleReconnect() {
  if (wsClosedByPage || wsReconnectTimer) return;
  wsReconnectTimer = setTimeout(() => { wsReconnectTimer = null; connectWS(); }, wsReconnectDelay);
  wsReconnectDelay = Math.min(4000, Math.round(wsReconnectDelay * 1.5));
}
function connectWS() {
  wsClosedByPage = false;
  let url;
  try { url = wsUrl(); } catch (e) { pushWarn('bad coopws url: ' + e.message); return; }
  state.wsState = 'connecting'; updateHud();
  let sock;
  try { sock = new WebSocket(url); } catch (e) { state.wsState = 'error'; pushWarn('ws create: ' + e.message); scheduleReconnect(); return; }
  ws = sock;
  sock.addEventListener('open', () => {
    if (ws !== sock) return;
    state.wsState = 'open'; wsReconnectDelay = 800; updateHud();
    pushLog('ws', 'open ' + url);
    sendFrame({ t: 'hello', seat: SEAT, role: ROLE, room: ROOM, name: NAME, levelId: LEVEL_ID, phase: state.phase, frozen: state.frozen });
    if (ROLE === 'host' && hostStartInfo && state.hostStarted) sendHostStart(true);
  });
  sock.addEventListener('message', (ev) => {
    if (ws !== sock) return;
    if (typeof ev.data !== 'string') return;
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t) onDataMessage(m); else onControlMessage(m);
  });
  sock.addEventListener('close', (ev) => {
    if (ws !== sock) return;
    state.wsState = 'closed'; state.paired = false; updateHud();
    pushLog('ws', `closed code=${ev.code} reason=${ev.reason || ''}`);
    scheduleReconnect();
  });
  sock.addEventListener('error', () => { if (ws === sock) state.wsState = 'error'; });
}
function onControlMessage(m) {
  if (m.type === 'peer-joined') {
    const paired = m.paired !== false;
    state.paired = paired; updateHud();
    pushLog('ws', 'peer-joined seat=' + m.seat + ' paired=' + paired);
    if (ROLE === 'guest' && paired) {
      state.peerLeftAt = 0; hideReenterButton();
    }
    if (ROLE === 'host' && paired) {
      hostIntentState.lastSeq = 0; // a (re)joining guest restarts its intent sequence
      if (hostStartInfo && state.hostStarted) sendHostStart(true);
    }
  } else if (m.type === 'peer-left') {
    state.paired = false; updateHud();
    pushLog('ws', 'peer-left seat=' + m.seat);
    if (ROLE === 'guest') {
      state.peerLeftCount = (state.peerLeftCount || 0) + 1;
      // Host (seat 0) page is gone (refresh/crash). Keep the frozen frame, wait for a new
      // host session; if none appears in ~7s offer the manual "重新进入" (reload) button.
      state.peerLeftAt = Date.now();
      setTimeout(() => {
        if (ROLE === 'guest' && !state.paired && !state.ended) showReenterButton();
      }, 7000);
    }
  } else if (m.type === 'session-closed') {
    pushLog('ws', 'session-closed ' + (m.reason || ''));
    state.wsState = 'closed'; state.paired = false; updateHud();
  }
}

// ---------------------------------------------------------------------------
// Game module loading + helpers
// ---------------------------------------------------------------------------
async function imp(name) {
  return await System.import('chunks:///_virtual/' + name + '.ts');
}
async function loadModules() {
  const names = ['KeyListener', 'levelController', 'Square', 'LnC', 'Lane', 'Character', 'CharacterManager', 'Plant', 'Zombie', 'Zombies',
    'UI', 'Cards', 'SunCount', 'PlantFoodCount', 'FrontYard', 'Droppings', 'dropping', 'sun', 'Sunflower', 'LawnMower', 'CardUIUpper', 'Mouse',
    'ProjectileManager', 'Projectiles', 'NPC_Controller', 'commonShot', 'PauseScreen', 'SettingWindow', 'MultiLanguage', 'Levels'];
  const ns = {};
  for (const n of names) {
    try { ns[n] = await imp(n); } catch (e) { pushWarn('import ' + n + ': ' + (e.message || e)); }
  }
  M.KeyListener = ns.KeyListener?.KeyListener;
  M.LevelPlay = ns.levelController?.LevelPlay;
  M.levelController = ns.levelController?.levelController;
  M.Square = ns.Square?.Square;
  M.LnC = ns.LnC?.LnC;
  M.LnCSpawnZombieStyleEnum = ns.LnC?.LnCSpawnZombieStyleEnum;
  M.Lane = ns.Lane?.Lane;
  M.Character = ns.Character?.Character;
  M.Plant = ns.Plant?.Plant;
  M.Zombie = ns.Zombie?.Zombie;
  M.Zombies = ns.Zombies?.Zombies; M.zombies = ns.Zombies?.zombies;
  M.UI = ns.UI?.UIInGame;
  M.Cards = ns.Cards?.Cards;
  M.SunCount = ns.SunCount?.SunCount;
  M.PlantFoodCount = ns.PlantFoodCount?.PlantFoodCount;
  M.FrontYard = ns.FrontYard?.FrontYard;
  M.DroppingsClass = ns.Droppings?.Droppings; M.droppings = ns.Droppings?.droppings;
  M.dropping = ns.dropping?.dropping;
  M.sun = ns.sun?.sun;
  M.SunflowerPlant = ns.Sunflower?.SunflowerPlant || ns.Sunflower?.Sunflower;
  M.sunflower = ns.Sunflower?.sunflower;
  M.LawnMower = ns.LawnMower?.LawnMower;
  M.CardUIUpper = ns.CardUIUpper?.CardUIUpper;
  M.Mouse = ns.Mouse?.Mouse;
  M.CharacterManager = ns.CharacterManager?.CharacterManager;
  M.ProjectileManager = ns.ProjectileManager?.ProjectileManager;
  M.Projectiles = ns.Projectiles;
  M.PrjFunctions = ns.Projectiles?.PrjFunctions;
  M.projectileRes = ns.Projectiles?.projectileRes;
  M.projectileEnum = ns.Projectiles?.ProjectileEnum;
  M.projectileHelper = ns.Projectiles?.projectile;
  M.commonShot = ns.commonShot?.commonShot || null;
  M.NPCNs = ns.NPC_Controller || null;
  M.PauseScreen = ns.PauseScreen?.PauseScreen || null;
  M.Setting = ns.SettingWindow?.Setting || null;
  M.MultiLanguage = ns.MultiLanguage?.MultiLanguage || null;
  M.LanguageEnum = ns.MultiLanguage?.LanguageEnum || null;
  M.LevelJsonAssets = ns.Levels?.LevelJsonAssets || null;
  const missing = Object.entries(M).filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) pushWarn('unresolved modules: ' + missing.join(','));
  if (!M.CharacterManager) { try { M.CharacterManager = ccRef.js.getClassByName('CharacterManager'); } catch { /* ignore */ } }
}
function getCC() { return window.cc || ccRef; }
function sceneName() { try { const cc = getCC(); return cc?.director?.getScene?.()?.name || ''; } catch { return ''; } }
function lc() { return M.LevelPlay?.component || null; }
function uiComp() { return M.UI?.component || null; }
function cardsComp() { return M.Cards?.component || null; }
function sunComp() { return M.SunCount?.component || null; }
function pfComp() { return M.PlantFoodCount?.component || null; }
function getCm() { try { return getCC().find('CharacterManager')?.getComponent(M.CharacterManager) || null; } catch { return null; } }
function getDroppingsController() { return M.DroppingsClass?.controller || M.droppings?.controller || null; }

async function waitUntil(fn, timeoutMs, label, interval = 200) {
  const t0 = Date.now(); let lastErr = null;
  for (;;) {
    try { const v = await fn(); if (v) return v; } catch (e) { lastErr = e; }
    if (Date.now() - t0 >= timeoutMs) throw new Error('timeout: ' + label + (lastErr ? ' (' + (lastErr.message || lastErr) + ')' : ''));
    await sleep(interval);
  }
}
function dismissDialogs() {
  try {
    window.electronAPI?.closeUpdateWindow?.();
    for (const d of document.querySelectorAll('dialog[open]')) {
      const btn = d.querySelector('.game-dialog-close');
      if (btn) btn.click(); else if (d.close) d.close();
    }
  } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------
// Guards + input interception
// ---------------------------------------------------------------------------
function installGuards() {
  const C = M.Character;
  if (C && C.prototype && !C.prototype.__coopGuard) {
    const orig = C.prototype.update;
    C.prototype.update = function (dt) {
      const w = window.__coop;
      if (w && w.frozen) {
        // Mirror suns keep running dropping.update so hover/collect still works on guest.
        if (!(this.__coopMirror && this.DroppingType === 'sun')) return;
      }
      return orig.call(this, dt);
    };
    C.prototype.__coopGuard = true;
    pushLog('patch', 'Character.prototype.update guard installed');
  }
  const LCp = M.levelController && M.levelController.prototype;
  if (LCp && !LCp.__coopGuard) {
    const orig = LCp.update;
    LCp.update = function (dt) {
      const w = window.__coop;
      if (w && w.frozen) return;
      return orig.call(this, dt);
    };
    LCp.__coopGuard = true;
    pushLog('patch', 'levelController.prototype.update guard installed');
  }
}
function installInputPatches() {
  const uiProto = M.UI && M.UI.prototype;
  if (uiProto && !uiProto.__coopPatch) {
    const orig = uiProto.tryChangingIndex;
    uiProto.tryChangingIndex = function (i, t) {
      const w = window.__coop;
      if (w && w.role === 'guest' && w.frozen && !w._applyingUi) {
        w.sendIntent('select', { index: Number(i) | 0 });
        return;
      }
      return orig.call(this, i, t);
    };
    uiProto.__coopPatch = true;
  }
  const lncProto = M.LnC && M.LnC.prototype;
  if (lncProto && !lncProto.__coopPatch) {
    const orig = lncProto.onMouseDown;
    lncProto.onMouseDown = function (e, flag) {
      const w = window.__coop;
      if (w && w.role === 'guest' && w.frozen) {
        let btn = -1;
        try { btn = e && e.getButton ? e.getButton() : -1; } catch { btn = -1; }
        if (btn === 0 && typeof this.isInLawn === 'function' && this.isInLawn()) {
          try { e.preventSwallow = true; } catch { /* ignore */ }
          w.sendIntent('cell', { l: this.lIndex, c: this.cIndex });
        }
        return;
      }
      return orig.call(this, e, flag);
    };
    lncProto.__coopPatch = true;
  }
  const dropProto = M.dropping && M.dropping.prototype;
  if (dropProto && !dropProto.__coopPatch) {
    const orig = dropProto.collect;
    dropProto.collect = function () {
      const w = window.__coop;
      if (w && w.role === 'guest' && w.frozen) {
        if (this.__netId != null && !this.__coopIntentSent) {
          this.__coopIntentSent = true;
          this.__coopIntentAt = Date.now();
          w.sendIntent('collectSun', { id: this.__netId });
        }
        return;
      }
      return orig.call(this);
    };
    dropProto.__coopPatch = true;
  }
  pushLog('patch', 'input patches installed');
}

// Guest PauseScreen restart: never restart locally; forward {kind:'restart'} to the host.
// `restart` opens the in-game confirm window when LevelPlay.gaming is true (which then calls
// restartSure) or calls restartSure directly; the confirm button handler resolves
// `pauseScreen.restartSure` on the component instance, so patching the prototype covers both.
// (The host keeps the original implementation; host restarts restart the whole session.)
function installPauseRestartPatch() {
  const P = M.PauseScreen;
  if (!P || !P.prototype || P.prototype.__coopRestartPatch) return;
  const origSure = P.prototype.restartSure;
  P.prototype.restartSure = function () {
    const w = window.__coop;
    if (w && w.role === 'guest' && (w.frozen || co._guestTransitioning || state.guestGameStarted)) {
      try { if (this.RestartWindow) this.RestartWindow.active = false; } catch { /* ignore */ }
      pushLog('guest', 'PauseScreen.restartSure intercepted -> intent restart');
      w.sendIntent('restart', {});
      return;
    }
    return origSure.apply(this, arguments);
  };
  P.prototype.__coopRestartPatch = true;
  pushLog('patch', 'PauseScreen.restartSure guest intercept installed');
}

// Tag every projectile created through projectileRes.getProjectile with its type id
// (and mint flag) so host snapshots can tell the guest exactly what to spawn.
// Installed on both sides before the level starts; all PrjFunctions.* go through it.
function installProjectileTagging() {
  const pr = M.projectileRes;
  if (!pr || pr.__coopTagged || typeof pr.getProjectile !== 'function') return;
  const orig = pr.getProjectile;
  pr.getProjectile = async function (type, parent, mint) {
    const c = await orig.apply(this, arguments);
    if (c) { try { c.__coopPrjType = type; c.__coopPrjMint = !!mint; } catch { /* ignore */ } }
    return c;
  };
  pr.__coopTagged = true;
  pushLog('patch', 'projectileRes.getProjectile tagging installed');
}
// Harmless stand-in returned to frozen-guest logic that locally calls PrjFunctions.shootOnePea
// (dragonBones "Shoot" frame events on mirror plants, etc.). Chainable no-op methods, empty
// arrays for the common splash fields, and no `then` so it never looks like a promise.
function coopDummyShot() {
  const target = { damage: 0, dead: true, __coopDummyShot: true, splashDamages: [], SplashDamages: [], splashRange: { width: 0, height: 0 }, node: null, db: null };
  const proxy = new Proxy(target, {
    get(t, prop) {
      if (prop === 'then') return undefined;
      if (prop in t) return t[prop];
      return () => proxy;
    },
    set(t, prop, v) { t[prop] = v; return true; },
  });
  return proxy;
}
function installMiscHooks() {
  if (!window.__coopSmoothTimer) window.__coopSmoothTimer = setInterval(smoothProjectileMirrors, 16);
  // Guest frozen: block any *local* shootOnePea calls (e.g. dragonBones "Shoot" frame events
  // still firing on mirrored plants whose animation is replayed). Only the mirror spawner is allowed.
  const PF = M.PrjFunctions;
  if (PF && !PF.__coopShootGuard && typeof PF.shootOnePea === 'function') {
    const orig = PF.shootOnePea;
    PF.shootOnePea = function (type, pos, height, parent, vel, enemy, mint) {
      const w = window.__coop;
      if (w && w.role === 'guest' && w.frozen && !w._allowMirrorPrj) return Promise.resolve(coopDummyShot());
      return orig.apply(this, arguments);
    };
    PF.__coopShootGuard = true;
    pushLog('patch', 'PrjFunctions.shootOnePea guest guard installed');
  }
}

// Finish the level's intro narrative (Dave dialog) immediately: force NPC_Controller.RunFlow
// into its end-of-flow branch (step = flow.length), which hides NPC bubbles, sets
// LevelPlay.isIntroNarrating=false, clears tips and schedules judgeMoveCamera().
async function skipIntroNarrative(maxMs = 15000) {
  const t0 = Date.now();
  let skipped = false, waited = 0;
  while (Date.now() - t0 < maxMs) {
    const c = lc(); const nc = M.NPCNs && M.NPCNs.npc_controller;
    if (c && nc) {
      try {
        const hasFlow = typeof nc.HasFlow === 'function' ? nc.HasFlow() : !!(nc.CurrentFlow && nc.CurrentFlow.length);
        if (hasFlow) {
          const len = (nc.CurrentFlow || []).length;
          nc.CurrentFlowStep = len; // next RunFlow() sees e=flow[len]=undefined -> else branch
          nc.RunFlow();
          skipped = true;
          state.introSkipped = true;
          pushLog('intro', 'skipped narrative flow (steps=' + len + ', isIntroNarrating=' + c.isIntroNarrating + ')');
          break;
        }
      } catch (e) { pushWarn('skipIntroNarrative: ' + (e.message || e)); }
      if (!c.isIntroNarrating && waited > 1200) break; // this level has no intro narrative
    }
    waited += 120;
    await sleep(120);
  }
  // Whatever the path, make sure no NPC node/bubble is left on screen.
  try {
    const nc = M.NPCNs && M.NPCNs.npc_controller;
    if (nc) {
      for (const npc of (nc.npcs || [])) {
        try { npc.HideLineBubble && npc.HideLineBubble(); npc.WillNextStep = false; npc.node.active = false; } catch { /* ignore */ }
      }
    }
    const c = lc();
    if (c && c.isIntroNarrating) {
      c.isIntroNarrating = false;
      try { c.judgeMoveCamera(); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  return skipped;
}

// Hide the level name / "Player's Trip…" description subtitles and any leftover objective
// panel so both pages enter gameplay with a clean screen (guest's levelController.update is
// frozen, so the normal 5s description countdown would never run there).
function clearGameplayOverlays() {
  try {
    const c = lc();
    if (c) {
      try { if (c.levelObjectiveShower && c.levelObjectiveShower.node) c.levelObjectiveShower.node.active = false; } catch { /* ignore */ }
      try { if (c.levelDescriptionLabel && c.levelDescriptionLabel.node) c.levelDescriptionLabel.node.active = false; } catch { /* ignore */ }
      try { if (c.levelNameLabel && c.levelNameLabel.node) c.levelNameLabel.node.active = false; } catch { /* ignore */ }
      try { c.levelDescriptionCD = 0; } catch { /* ignore */ }
      try { if (c.isIntroNarrating) c.isIntroNarrating = false; } catch { /* ignore */ }
    }
    const nc = M.NPCNs && M.NPCNs.npc_controller;
    if (nc) for (const npc of (nc.npcs || [])) { try { npc.HideLineBubble && npc.HideLineBubble(); npc.node.active = false; } catch { /* ignore */ } }
    try { M.KeyListener && M.KeyListener.clearGameTips && M.KeyListener.clearGameTips(); } catch { /* ignore */ }
  } catch (e) { pushWarn('clearGameplayOverlays: ' + (e.message || e)); }
}

// ---------------------------------------------------------------------------
// Auto enter level (same recipe for host and guest; verified in probe_runtime5/6)
// ---------------------------------------------------------------------------
async function enterLevel() {
  setPhase('wait-scene');
  await waitUntil(() => !!getCC() && window.System && window.System.has && window.System.has('chunks:///_virtual/KeyListener.ts'), 120000, 'game modules registered', 300);
  ccRef = getCC();
  await waitUntil(() => sceneName() === 'mainScene', 90000, 'mainScene', 250);
  dismissDialogs();
  await sleep(500);
  const K = M.KeyListener;
  if (!K) throw new Error('KeyListener module missing');
  if (sceneName() !== 'worldMapScene') {
    await K.GoToWorldmap();
    await waitUntil(() => sceneName() === 'worldMapScene', 30000, 'worldMapScene', 200);
  }
  // goToLevel needs LevelJsonAssets.cp ready (initialized while worldMapScene loads);
  // wait for it instead of a fixed 3.5s sleep, then give the scene a short settle time.
  // NOTE: imp() appends ".ts" itself, and only import the module when it is registered
  // (System.import of an unregistered specifier is treated as a URL and logs CORS errors).
  try {
    if (window.System && window.System.has && window.System.has('chunks:///_virtual/Levels.ts')) {
      const LV = await imp('Levels');
      if (LV && LV.LevelJsonAssets) {
        await waitUntil(() => !!(LV.LevelJsonAssets && LV.LevelJsonAssets.cp), 5000, 'LevelJsonAssets.cp ready', 120).catch(() => {});
      }
    }
  } catch (e) { pushWarn('LevelJsonAssets wait: ' + (e.message || e)); }
  await sleep(1100);
  await K.goToLevel([CURRENT_LEVEL], [], false, false);
  await waitUntil(() => sceneName() === 'inGameScene', 30000, 'inGameScene', 200);
  const c0 = lc();
  setPhase('level');
  await sleep(1800);
  await waitChooserReady();
  if (ROLE === 'guest') guestLastLc = lc(); // baseline for the scene watcher
  void c0;
}

// Wait for the in-game seed chooser / ready-to-start state of whatever level is currently
// loading: skip Dave's intro narrative, dismiss the objective screen, then wait for
// Cards.maxSlotCount>0 && laid===true and the objective panel to fade out.
async function waitChooserReady() {
  await skipIntroNarrative(15000);
  await sleep(200);
  let first = true;
  // Some levels have no seed chooser (chooseCardMode=false: preset plants / conveyor / special
  // levels such as lostcity5): the game auto-starts after the intro & objective screen.
  const chooserMode = () => !!(M.LevelPlay && M.LevelPlay.chooseCardMode);
  await waitUntil(async () => {
    const c = lc(); const cd = cardsComp();
    if (!c || !cd) return false;
    try {
      const obj = c.levelObjectiveShower;
      if (obj && obj.node && obj.node.active && !obj.faded) obj.continue();
    } catch { /* ignore */ }
    const nc = M.NPCNs && M.NPCNs.npc_controller;
    const narrating = !!c.isIntroNarrating || !!(nc && nc.HasFlow && nc.HasFlow());
    const objActive = !!(c.levelObjectiveShower && c.levelObjectiveShower.node && c.levelObjectiveShower.node.active);
    if (first && !narrating && !objActive && !c.levelDescriptionLabel?.string) {
      first = false;
      try { c.judgeMoveCamera(); } catch (e) { pushWarn('judgeMoveCamera: ' + (e.message || e)); }
    }
    if (!chooserMode()) {
      // no seed chooser: ready as soon as the objective panel is gone (judgeReadySetPlant runs on its own)
      return !narrating && !objActive && !(c.levelDescriptionLabel?.string && !first);
    }
    return cd.maxSlotCount > 0 && cd.laid === true;
  }, 45000, 'seed chooser ready (maxSlotCount>0 && laid)', 250);
  // Wait (briefly) for the objective screen fade tween to finish so its mouseBlocker is gone.
  try {
    await waitUntil(() => { const c = lc(); return !c || !c.levelObjectiveShower || !c.levelObjectiveShower.node || !c.levelObjectiveShower.node.active; }, 6000, 'objective screen faded', 120);
  } catch (e) { pushWarn('objective screen still active: ' + (e.message || e)); }
  setPhase('chooser');
}

// ---------------------------------------------------------------------------
// Host side
// ---------------------------------------------------------------------------
let netSeq = 0;
const hostIntentState = { lastSeq: 0, windowStart: 0, count: 0, warned: false };
function sendHostStart(resync) {
  if (ROLE !== 'host' || !hostStartInfo) return false;
  const msg = Object.assign({}, hostStartInfo, resync ? { resync: true } : {});
  return sendFrame(msg);
}
function hostOnPeerReady() {
  // Called when relay reports the guest joined and host is already running.
  if (ROLE !== 'host') return;
  hostIntentState.lastSeq = 0;
  if (hostStartInfo) {
    sendHostStart(true);
    hostTickSnapshot(true);
  }
}
function startHostSession() {
  const c = lc(); const cards = cardsComp();
  if (!c || !cards) throw new Error('host: level/cards not ready');
  let types = (cards.seedChooser?.CFs || []).map(cf => cf.Type).filter(Boolean);
  if (!types.length) types = cards.CFs.map(cf => cf.Type);
  const chooserMode = !!(M.LevelPlay && M.LevelPlay.chooseCardMode);
  if (!chooserMode) types = [];
  hostStartInfo = {
    t: 'start', levelId: CURRENT_LEVEL, cards: types, noChooser: !chooserMode,
    lawn: M.FrontYard?.CurrentLawnID ?? null,
    sun: sunComp()?.CurrentValue ?? 0, pf: pfComp()?.plantFoodNum ?? 0,
    hostName: NAMES[0] || 'Host', ts: Date.now(),
  };
  state.startInfo = hostStartInfo; state.startCards = types; state.hostStartTs = hostStartInfo.ts;
  pushLog('start', 'send start level=' + CURRENT_LEVEL + ' cards=' + JSON.stringify(types) + ' chooserMode=' + chooserMode);
  sendHostStart(false); sendHostStart(false); sendHostStart(false);
  if (chooserMode) {
    // Host picks every seed chooser card (egypt1 has exactly 4 for the 4 slots).
    const chooser = [...(cards.seedChooser?.CFs || [])];
    for (const cf of chooser) {
      if (cards.CFs.length >= cards.maxSlotCount) break;
      try { cards.addCardByPlantTypeFromSeedbank(cf.Type); } catch (e) { pushWarn('host addCard ' + cf.Type + ': ' + (e.message || e)); }
    }
    state.startCards = cards.CFs.map(cf => cf.Type);
    pushLog('start', 'host cards=' + JSON.stringify(state.startCards));
    c.letsRock();
  } else {
    pushLog('start', 'host no-chooser level: cards preset by game, waiting for auto gameStart');
    try { if (!c.rocked) c.letsRock(); } catch { /* ignore */ }
  }
}
function animNameOf(e) {
  try {
    const db = e && e.db;
    if (!db) return null;
    const arm = typeof db.armature === 'function' ? db.armature() : null;
    const anim = arm && arm.animation;
    const name = (anim && (anim.lastAnimationName || (anim.lastAnimation && anim.lastAnimation.name))) || null;
    return name ? String(name).slice(0, 32) : null;
  } catch { return null; }
}
function buildSnapshot() {
  const c = lc();
  if (!c) return null;
  const ui = uiComp(), sunC = sunComp(), pfC = pfComp(), cards = cardsComp(), cm = getCm();
  const plants = [];
  const seenP = new Set();
  for (const p of (cm?.plantPool || [])) {
    if (!p || p.dead || seenP.has(p)) continue;
    seenP.add(p);
    if (!p.__netId) p.__netId = ++netSeq;
    plants.push({ id: p.__netId, type: p.Plant_Type, l: p.lIndex, c: p.cIndex, hp: Math.round(p.health), dead: !!p.dead,
      x: round1(p.worldPositionX), y: round1(p.worldPositionY), anim: animNameOf(p) });
  }
  const zombies = [];
  const seenZ = new Set();
  const zPool = [...(cm?.zombiePool || []), ...(cm?.hypnoZombiePool || [])];
  for (const z of zPool) {
    if (!z || z.dead || seenZ.has(z)) continue;
    seenZ.add(z);
    if (!z.__netId) z.__netId = ++netSeq;
    let l = z.lIndex;
    if (!(l >= 0 && l <= 4)) { l = z.inLane?.LaneIndex ?? z.spawnLane?.LaneIndex ?? 0; }
    if (!(l >= 0 && l <= 4)) l = 0;
    const armors = Array.isArray(z.armors) ? z.armors.map(a => Math.round(a && a.health != null ? a.health : 0)) : [];
    zombies.push({ id: z.__netId, type: z.Zombie_Type, l, c: z.cIndex, x: round1(z.worldPositionX), y: round1(z.worldPositionY),
      ht: round1(z.height || 0), hp: Math.round(z.health), armor: armors, dead: !!z.dead, rev: !!z.reversed, hyp: !!z.hypnotized,
      anim: animNameOf(z) });
  }
  const suns = [];
  for (const s of (getDroppingsController()?.sunPool || [])) {
    if (!s || s.collected) continue;
    if (!s.__netId) s.__netId = ++netSeq;
    suns.push({ id: s.__netId, v: s.value, x: round1(s.worldPositionX), y: round1(s.worldPositionY), h: round1(s.height || 0), mode: s.mode || 'Normal' });
  }
  // Projectiles: type id is tagged in projectileRes.getProjectile (installProjectileTagging).
  let projectiles = [];
  try {
    // ProjectileManager is not a direct scene child; reach it through the static helper
    // `projectile.manager` (set in ProjectileManager.onLoad) with find/getComponent fallback.
    let pmc = M.projectileHelper?.manager || null;
    if (!pmc) pmc = getCC().find('ProjectileManager')?.getComponent(M.ProjectileManager) || null;
    if (!pmc) pmc = getCC().director.getScene()?.getComponentInChildren?.(M.ProjectileManager) || null;
    const pool = pmc?.prjPool || [];
    for (const p of pool) {
      if (!p || p.dead || !p.node) continue;
      if (!p.__netId) p.__netId = ++netSeq;
      let pl = p.lIndex;
      if (!(pl >= 0 && pl <= 4)) pl = p.inLane?.LaneIndex ?? 0;
      if (!(pl >= 0 && pl <= 4)) pl = 0;
      let rot = 0; try { rot = p.node.angle || 0; } catch { rot = 0; }
      projectiles.push({
        id: p.__netId, type: p.__coopPrjType || null, l: pl,
        x: round1(p.worldPositionX ?? p.node.worldPosition.x), y: round1(p.worldPositionY ?? p.node.worldPosition.y),
        ht: round1(p.height || 0), enemy: p.enemyType != null ? p.enemyType : null, mint: !!p.__coopPrjMint,
        rot: round1(rot), anim: animNameOf(p),
      });
      if (projectiles.length >= 60) break;
    }
  } catch { /* ignore */ }
  const mowers = [];
  for (let l = 0; l < 5; l++) {
    let mw = null; try { mw = M.Square?.getLane(l)?.mower || null; } catch { mw = null; }
    mowers.push({ l, has: !!mw, x: mw ? round1(mw.worldPositionX) : null, st: mw ? (mw.switching ? 'launch' : 'idle') : 'gone' });
  }
  let cardList = [];
  try {
    cardList = (cards?.CFs || []).map((cf, i) => {
      const cu = cards.cardsUIUpper?.[i];
      return { type: cf.isImitater ? 'imitater' : cf.Type, cost: cf.SUNCOST,
        cd: round2(cu && typeof cu.CD === 'number' ? cu.CD : 0),
        aff: !!(cf.ca && cf.ca.affordable), sel: !!(cf.ca && cf.ca.getSelectable && cf.ca.getSelectable()) };
    });
  } catch { /* ignore */ }
  return {
    t: 'snapshot', seq: ++snapSeq,
    gt: round2(c.gamedTime), wave: c.currentWave, waves: c.waveManagerProps?.Waves?.length ?? 0,
    started: !!c.gameStarted, won: !!c.gameWon, lost: !!c.gameLost, over: !!c.gameOver,
    sun: sunC?.CurrentValue ?? 0, pf: pfC?.plantFoodNum ?? 0, ui: ui?.index ?? -1,
    plants, zombies, suns, projectiles, mowers, cards: cardList,
    lawn: M.FrontYard?.CurrentLawnID ?? null,
  };
}
function hostTickSnapshot(force) {
  if (ROLE !== 'host') return;
  if (!wsOpen() || !state.paired) return;
  if (state.awaitingNewLc || !state.hostStarted) return; // level is reloading/switching
  try {
    const cNow = lc();
    if (!cNow || sceneName() !== 'inGameScene') return;
    if (cNow !== hostLastLc && hostLastLc) return; // old levelController while new scene loads
    // Win/lose: emit {t:'ended'} on the first observation (and repeat ~700ms while paired
    // so a guest that missed the first frame still sees it). Snapshots also carry won/lost/over.
    const c0 = lc();
    if (c0 && (c0.gameWon || c0.gameLost)) {
      const res = c0.gameWon ? 'win' : 'lose';
      if (!state.hostEnded) {
        state.hostEnded = res;
        pushLog('host', 'level ended: ' + res + ' (won=' + !!c0.gameWon + ' lost=' + !!c0.gameLost + ' gt=' + round2(c0.gamedTime) + ')');
      }
      if (!state.hostEndedSentAt || Date.now() - state.hostEndedSentAt > 700) {
        state.hostEndedSentAt = Date.now();
        sendFrame({ t: 'ended', result: res, gt: round2(c0.gamedTime), ts: Date.now() });
      }
    }
    const snap = buildSnapshot();
    if (!snap) return;
    if (state.snapAt && !force && snap.over && state.snapshotDetail?.over) { /* still send state changes */ }
    sendFrame(snap);
    state.snapshots++; state.seq = snap.seq; state.snapAt = Date.now();
    state.snapshotDetail = snap; co.lastSnapshot = snap;
  } catch (e) { pushWarn('snapshot: ' + (e.message || e)); }
}
function startHostSnapshots() {
  if (hostSnapshotTimer) return;
  hostSnapshotTimer = setInterval(hostTickSnapshot, SNAPSHOT_MS);
  pushLog('host', 'snapshot timer started @' + SNAPSHOT_MS + 'ms');
}
function onHostData(m) {
  if (m.t === 'intent') { handleIntent(m); return; }
  if (m.t === 'hello' || m.t === 'status') {
    pushLog('host', m.t + ' from guest ' + JSON.stringify(m).slice(0, 160));
    if (state.hostStarted && hostStartInfo) sendHostStart(true);
    if (state.hostEnded) sendFrame({ t: 'ended', result: state.hostEnded, gt: round2(lc()?.gamedTime ?? 0), ts: Date.now() });
    return;
  }
  if (m.t === 'guest-ready') {
    pushLog('host', 'guest-ready');
    if (state.hostStarted && hostStartInfo) { sendHostStart(true); hostTickSnapshot(true); }
    return;
  }
}
function handleIntent(m) {
  const seq = Number(m.seq) || 0;
  if (seq <= hostIntentState.lastSeq) return; // ordered + dedupe
  hostIntentState.lastSeq = seq;
  const now = Date.now();
  if (now - hostIntentState.windowStart > 1000) { hostIntentState.windowStart = now; hostIntentState.count = 0; }
  hostIntentState.count++;
  const kind = String(m.kind || '');
  const rec = { at: now, seq, kind, ok: false };
  co.intents.push(rec); if (co.intents.length > 120) co.intents.shift();
  if (hostIntentState.count > 30) { rec.err = 'rate-limit'; pushWarn('intent rate limited'); return; }
  try {
    if (kind === 'restart') {
      // Session-level control intents are allowed whenever the host is in a level, even if the
      // previous match already ended (guest overlay stays until the host restarts).
      rec.ok = hostRestart('guest intent');
      if (rec.ok) state.intentsApplied++; else rec.err = 'restart rejected';
      pushLog('intent', JSON.stringify(rec));
      return;
    }
    if (kind === 'switchLevel') {
      const lv = String(m.levelId || '');
      rec.levelId = lv;
      if (!isValidLevelId(lv)) rec.err = 'bad levelId';
      else { rec.ok = hostSwitchLevel(lv, 'guest intent'); if (rec.ok) state.intentsApplied++; else rec.err = 'switch rejected'; }
      pushLog('intent', JSON.stringify(rec));
      return;
    }
    {
      const c = lc();
      if (!c || !c.gameStarted) { rec.err = 'not started'; pushLog('intent', JSON.stringify(rec)); return; }
    }
    if (kind === 'select') {
      const idx = Number(m.index) | 0;
      if (idx < -5 || idx > 9) { rec.err = 'bad index'; return; }
      uiComp().tryChangingIndex(idx);
      rec.ok = true; state.intentsApplied++;
    } else if (kind === 'cell') {
      const l = Number(m.l) | 0, col = Number(m.c) | 0;
      if (l < 0 || l > 4 || col < 0 || col > 8) { rec.err = 'bad cell'; return; }
      rec.l = l; rec.c = col;
      const lnc = M.Square.getLnC(l, col);
      if (!lnc) { rec.err = 'no lnc'; return; }
      const idx = uiComp()?.index ?? -1;
      rec.index = idx;
      if (idx >= 0 && idx <= 9) { lnc.PlaceUIPlant(); rec.ok = true; }
      else if (idx === -2) { lnc.removePlant(); rec.ok = true; }
      else if (idx === -3) { lnc.plantfood(); rec.ok = true; }
      else { rec.err = 'no tool selected'; }
      if (rec.ok) state.intentsApplied++;
    } else if (kind === 'collectSun') {
      const id = Number(m.id);
      rec.id = id;
      const pool = getDroppingsController()?.sunPool || [];
      const s = pool.find(x => x && x.__netId === id);
      if (s && s.collectable && s.collectable()) { s.collect(); rec.ok = true; state.intentsApplied++; }
      else { rec.err = 'sun not found'; }
    } else if (kind === 'mower') {
      const l = Number(m.l) | 0; rec.l = l;
      const mw = M.Square.getLane(l)?.mower;
      if (mw && mw.launch) { mw.launch(); rec.ok = true; state.intentsApplied++; } else rec.err = 'no mower';
    } else {
      rec.err = 'unknown kind';
    }
  } catch (e) {
    rec.err = String(e && e.message || e);
    pushWarn('intent ' + kind + ': ' + rec.err);
  }
  if (!rec.ok) pushLog('intent', JSON.stringify(rec));
  else if (kind === 'select') pushLog('intent', JSON.stringify({ seq, kind, ok: true, hostUiIndex: uiComp()?.index }));
}

// Track level instances so restarts / level switches (new inGameScene + new LevelPlay) are noticed.
let hostLastLc = null, guestLastLc = null, watcherTimer = null, watcherBusy = false;
let hostCycleRunning = false;

// Start a host session for the freshly loaded level instance: wait peer (first time only),
// resolve the level id, send start, pick cards, letsRock, wait gameStarted, clean overlays,
// resume snapshots. Used both for the initial level and after restart / level switch.
async function hostStartCycle(isFirst, waitPeer) {
  if (hostCycleRunning) return;
  hostCycleRunning = true;
  try {
    const c0 = lc();
    if (!c0) throw new Error('hostStartCycle: no LevelPlay');
    hostLastLc = c0;
    state.hostStarted = false; state.ready = false; co.ready = false;
    state.hostEnded = null; state.hostEndedSentAt = 0;
    state.phase = 'chooser';
    if (waitPeer) {
      try {
        await waitUntil(() => state.paired, 45000, 'host wait peer-joined', 150);
      } catch (e) {
        pushWarn('host: guest not paired after 45s; starting solo (guest may join later)');
        setError('guest not connected yet (will resync on join)');
      }
    }
    // Resolve which level this instance is (pending selection or keep current).
    if (state.pendingLevelId) { CURRENT_LEVEL = state.pendingLevelId; state.pendingLevelId = null; }
    co.levelId = CURRENT_LEVEL; state.levelId = CURRENT_LEVEL; state.currentLevelId = CURRENT_LEVEL;
    forceChinese(true);
    startHostSession();
    await waitUntil(() => lc()?.gameStarted === true, 30000, 'host gameStarted', 100);
    state.hostStarted = true;
    state.awaitingNewLc = false;
    hostLastLc = lc();
    clearGameplayOverlays();
    setPhase('started');
    pushLog('host', 'gameStarted level=' + CURRENT_LEVEL + ' ts=' + (hostStartInfo && hostStartInfo.ts) + '; snapshots live');
    if (state.error && state.error.startsWith('guest not connected')) { state.error = null; }
    startHostSnapshots();
    if (state.paired) sendHostStart(true);
    state.ready = true; co.ready = true;
    state.restartCount = (state.restartCount || 0) + 0; // counters bumped at trigger time
  } finally {
    hostCycleRunning = false;
  }
}
async function hostRun() {
  await enterLevel();
  hostLastLc = lc();
  await hostStartCycle(true, true);
  startSceneWatcher();
}

function hostNewLcWatchdog(oldLc, targetLevel) {
  setTimeout(() => {
    if (!state.awaitingNewLc) return;
    if (lc() === oldLc && sceneName() === 'inGameScene') {
      pushWarn('host level transition produced no new levelController; fallback direct goToLevel(' + targetLevel + ')');
      try {
        if (M.KeyListener && M.KeyListener.restartRelease) M.KeyListener.restartRelease();
        if (M.KeyListener) Promise.resolve(M.KeyListener.goToLevel([targetLevel], [], false, false)).catch(() => {});
      } catch { /* ignore */ }
    }
  }, 6000);
  setTimeout(() => {
    if (state.awaitingNewLc && !hostCycleRunning) {
      state.awaitingNewLc = false; state.hostStarted = false; state.ready = false; co.ready = false;
      state.transitionError = 'host level transition timed out';
      setError(state.transitionError);
      pushWarn(state.transitionError);
    }
  }, 40000);
}
function hostRestart(reason) {
  if (ROLE !== 'host') return false;
  if (state.awaitingNewLc || hostCycleRunning) { pushWarn('host restart ignored: transition already running'); return false; }
  const c = lc(); const ui = uiComp();
  if (!c || !ui || sceneName() !== 'inGameScene') { pushWarn('host restart ignored: not in level'); return false; }
  const oldLc = c;
  state.pendingLevelId = CURRENT_LEVEL;
  state.awaitingNewLc = true; state.hostStarted = false; state.ready = false; co.ready = false;
  state.hostEnded = null; state.hostEndedSentAt = 0; state.ended = null;
  state.restartCount = (state.restartCount || 0) + 1;
  pushLog('host', 'restart requested (' + (reason || '') + ') level=' + CURRENT_LEVEL + ' -> native restartNextTick');
  try { ui.restartNextTick = true; }
  catch (e) {
    pushWarn('host restartNextTick failed: ' + (e.message || e) + '; fallback gotoNextLevel');
    try { Promise.resolve(ui.gotoNextLevel(CURRENT_LEVEL)).catch(() => {}); } catch { /* ignore */ }
  }
  hostNewLcWatchdog(oldLc, CURRENT_LEVEL);
  return true;
}
function hostSwitchLevel(levelId, reason) {
  if (ROLE !== 'host') return false;
  const id = String(levelId || '');
  if (!isValidLevelId(id)) { pushWarn('host switch rejected: invalid levelId ' + id); return false; }
  if (state.awaitingNewLc || hostCycleRunning) { pushWarn('host switch ignored: transition already running'); return false; }
  const c = lc(); const ui = uiComp();
  if (!c || sceneName() !== 'inGameScene') { pushWarn('host switch ignored: not in level'); return false; }
  const oldLc = c;
  state.pendingLevelId = id;
  state.awaitingNewLc = true; state.hostStarted = false; state.ready = false; co.ready = false;
  state.hostEnded = null; state.hostEndedSentAt = 0; state.ended = null;
  state.switchCount = (state.switchCount || 0) + 1;
  pushLog('host', 'switch level ' + CURRENT_LEVEL + ' -> ' + id + ' (' + (reason || '') + ') -> native gotoNextLevel');
  const fallback = () => {
    try {
      if (M.KeyListener && M.KeyListener.restartRelease) M.KeyListener.restartRelease();
      if (M.KeyListener) return Promise.resolve(M.KeyListener.goToLevel([id], [], false, false));
    } catch (e) { pushWarn('host switch fallback failed: ' + (e.message || e)); }
    return Promise.resolve();
  };
  try {
    if (ui && typeof ui.gotoNextLevel === 'function') {
      Promise.resolve(ui.gotoNextLevel(id)).catch((e) => { pushWarn('host gotoNextLevel failed: ' + (e.message || e) + '; fallback'); fallback(); });
    } else fallback();
  } catch (e) { pushWarn('host gotoNextLevel threw: ' + (e.message || e) + '; fallback'); fallback(); }
  hostNewLcWatchdog(oldLc, id);
  return true;
}

// Watcher: detects a new inGameScene level instance on either side and (re)runs the level
// start / chooser flow. Also keeps the Chinese language enforced once per tick.
async function sceneWatcherTick() {
  if (watcherBusy) return;
  try {
    if (M.MultiLanguage && M.MultiLanguage.currentLanguage !== 1) forceChinese(true);
    const sc = sceneName();
    if (sc !== 'inGameScene') return;
    const c = lc(); if (!c) return;
    if (ROLE === 'host') {
      if (hostCycleRunning || state.awaitingNewLc && hostLastLc && c === hostLastLc) return;
      if (c !== hostLastLc && !hostCycleRunning) {
        watcherBusy = true;
        try {
          pushLog('scene', 'new inGameScene levelController detected on host -> new host cycle');
          hostLastLc = c;
          setPhase('transition');
          state.guestGameStarted = state.guestGameStarted;
          await sleep(400);
          await waitChooserReady();
          await hostStartCycle(false, false);
        } catch (e) {
          pushWarn('host new-level cycle: ' + (e.message || e));
          state.awaitingNewLc = false;
          setPhase('error');
        } finally { watcherBusy = false; }
      }
    } else {
      if (c !== guestLastLc && !watcherBusy) {
        watcherBusy = true;
        try {
          pushLog('scene', 'new inGameScene levelController detected on guest -> guest new-level flow');
          await guestOnNewLevelInstance(c);
        } catch (e) {
          pushWarn('guest new-level flow: ' + (e.message || e));
          setPhase('error');
        } finally { watcherBusy = false; }
      }
    }
  } catch (e) { /* ignore */ }
}
function startSceneWatcher() {
  if (watcherTimer) return;
  watcherTimer = setInterval(sceneWatcherTick, 250);
  pushLog('scene', 'watcher started');
}

// ---------------------------------------------------------------------------
// Guest side: mirror entities + apply snapshots
// ---------------------------------------------------------------------------
function updateCharacterPos(e, x, y, ht) {
  try {
    if (Math.abs((e.worldPositionX ?? 0) - x) > 0.11) e.worldPositionX = x;
    if (Math.abs((e.worldPositionY ?? 0) - y) > 0.11) e.worldPositionY = y;
    if (ht != null && Math.abs((e.height ?? 0) - ht) > 0.11) e.height = ht;
  } catch { /* ignore */ }
  try { if (e.judgeInLnC) e.judgeInLnC(); } catch { /* ignore */ }
}
function applyAnim(e, animName) {
  if (!animName || !e || !e.db) return;
  if (e.__coopAnim === animName) return;
  e.__coopAnim = animName;
  try { e.db.playAnimation(animName, 1 / 0); } catch { /* ignore */ }
}
function destroyMirror(e) {
  if (!e) return;
  try { if (e.__coopMirrorKind === 'sun' || (M.droppings && e.DroppingType === 'sun')) M.droppings.deleteSun(e); } catch { /* ignore */ }
  try { if (e.__coopMirrorKind === 'projectile' && M.projectileHelper) M.projectileHelper.deleteProjectile?.(e); } catch { /* ignore */ }
  try { e.__coopMirror = true; e.__coopDead = true; if (e.node && e.node.isValid) e.node.destroy(); } catch { /* ignore */ }
}

async function spawnPlantMirror(p) {
  const lnc = M.Square.getLnC(p.l, p.c);
  if (!lnc) throw new Error('no LnC ' + p.l + ',' + p.c);
  const ent = await lnc.SpawnPlantByType(p.type, false, false, false, true, false, true);
  if (!ent) throw new Error('SpawnPlantByType returned null for ' + p.type);
  ent.__coopMirror = true; ent.__coopMirrorKind = 'plant'; ent.__netId = p.id;
  try { ent.unscheduleAllCallbacks?.(); } catch { /* ignore */ }
  updatePlantMirror(ent, p);
  return ent;
}
function updatePlantMirror(ent, p) {
  updateCharacterPos(ent, p.x, p.y, null);
  try { if (p.hp != null && ent.health !== p.hp) ent.health = p.hp; } catch { /* ignore */ }
  // Only replay idle-like animations on plant mirrors: "Shoot"/"Food" animations fire
  // dragonBones FRAME_EVENT handlers that would run plant logic locally on the frozen guest
  // (e.g. Peashooter._shootAnmEvent -> shootOnePea). Shooters stay in their idle pose.
  if (p.anim && /^idle/i.test(String(p.anim))) applyAnim(ent, p.anim);
}
async function spawnZombieMirror(z) {
  let type = z.type || 'basic';
  const l = Math.max(0, Math.min(4, z.l | 0));
  const col = Math.max(0, Math.min(8, Number.isFinite(z.c) ? z.c : 8));
  const lnc = M.Square.getLnC(l, col) || M.Square.getLnC(l, 8);
  if (!lnc) throw new Error('no LnC for lane ' + l);
  let arr;
  try {
    arr = await lnc.SpawnZombieByZombieType(type, undefined, false, 0.5);
  } catch (e) {
    pushWarn('zombie spawn ' + type + ' failed (' + (e.message || e) + '); fallback basic');
    type = 'basic';
    arr = await lnc.SpawnZombieByZombieType('basic', undefined, false, 0.5);
  }
  const ent = Array.isArray(arr) ? arr[0] : arr;
  if (!ent) throw new Error('SpawnZombieByZombieType returned none for ' + type);
  ent.__coopMirror = true; ent.__coopMirrorKind = 'zombie'; ent.__netId = z.id; ent.__coopType = type;
  try { ent.unscheduleAllCallbacks?.(); } catch { /* ignore */ }
  updateZombieMirror(ent, z);
  return ent;
}
function updateZombieMirror(ent, z) {
  updateCharacterPos(ent, z.x, z.y, z.ht != null ? z.ht : 0);
  try { if (z.hp != null && ent.health !== z.hp) ent.health = z.hp; } catch { /* ignore */ }
  try {
    if (ent.reversed !== !!z.rev) ent.reversed = !!z.rev;
  } catch { /* ignore */ }
  try {
    if (z.hyp && ent.hypnotized !== true) ent.hypnotized = true;
    else if (!z.hyp && ent.hypnotized === true) ent.hypnotized = false;
  } catch { /* ignore */ }
  try {
    if (Array.isArray(z.armor) && Array.isArray(ent.armors)) {
      for (let i = 0; i < z.armor.length && i < ent.armors.length; i++) {
        if (ent.armors[i] && ent.armors[i].health !== z.armor[i]) ent.armors[i].health = z.armor[i];
      }
    }
  } catch { /* ignore */ }
  try { if (ent.correctDepth) ent.correctDepth(1000); } catch { /* ignore */ }
  // Zombie.characterOnEnable sets hiddenWhenTooFar=true and the game hides far zombies
  // (x>1200 / x<-200) by alpha 0. The frozen guest never runs the update that restores the
  // alpha once the zombie enters the lawn, so re-apply a plain colour every snapshot.
  // shouldMaterial() is also per-frame on the host only: without it the pooled highLight
  // material keeps a stale uniform state and the zombie renders bright green (observed;
  // calling shouldMaterial() restores the normal look).
  try { if (ent.shouldMaterial) ent.shouldMaterial(); } catch { /* ignore */ }
  try {
    const db = ent.body && ent.body.db;
    if (db && typeof db.color !== 'undefined') {
      const cc = getCC();
      const x = ent.worldPositionX ?? z.x;
      const hidden = !ent.displayed && ent.hiddenWhenTooFar && (x > 1200 || x < -200);
      if (hidden) db.color = new cc.Color(255, 255, 255, 0);
      else if (ent.coloredWhenHypnotized && ent.hypnotized) db.color = new cc.Color(150, 255, 150, 255);
      else db.color = new cc.Color(255, 255, 255, 255);
    }
  } catch { /* ignore */ }
  applyAnim(ent, z.anim);
}

function spawnSunMirror(s) {
  const cc = getCC();
  const pos = new cc.Vec2(s.x, s.y);
  const helper = M.sunflower || M.SunflowerPlant;
  if (!helper || typeof helper.produceSun !== 'function') throw new Error('Sunflower.produceSun unavailable');
  const arr = helper.produceSun(s.v, pos, 0, false);
  const ent = arr && arr[0];
  if (!ent) throw new Error('produceSun returned none');
  for (let i = 1; i < arr.length; i++) { try { arr[i].node.destroy(); } catch { /* ignore */ } }
  ent.__coopMirror = true; ent.__coopMirrorKind = 'sun'; ent.__netId = s.id;
  try {
    ent.value = s.v;
    ent.mode = s.mode || 'Normal';
    ent.linearVelocity = new cc.Vec2(0, 0);
    ent.bodyLinearVelocity = 0; ent.gravity = 0;
    ent.existTime = 1e9; ent.willFade = false; ent.fadingStarted = false;
    ent.worldPositionX = s.x; ent.worldPositionY = s.y; ent.height = s.h || 0;
    try { ent.db?.playAnimation(ent.mode === 'Red' ? 'N-R' : ent.mode === 'Blue' ? 'N-B' : 'Normal', 1 / 0); } catch { /* ignore */ }
  } catch { /* ignore */ }
  ent.__coopMode = s.mode || 'Normal';
  return ent;
}
function updateSunMirror(ent, s) {
  try {
    if (Math.abs((ent.worldPositionX ?? 0) - s.x) > 0.11) ent.worldPositionX = s.x;
    if (Math.abs((ent.worldPositionY ?? 0) - s.y) > 0.11) ent.worldPositionY = s.y;
    if (Math.abs((ent.height ?? 0) - (s.h || 0)) > 0.11) ent.height = s.h || 0;
    if (ent.value !== s.v) ent.value = s.v;
    if (ent.mode !== (s.mode || 'Normal')) {
      ent.mode = s.mode || 'Normal'; ent.__coopMode = ent.mode;
      try { ent.db?.playAnimation(ent.mode === 'Red' ? 'N-R' : ent.mode === 'Blue' ? 'N-B' : 'Normal', 1 / 0); } catch { /* ignore */ }
    }
    // allow a re-click if the host did not collect it in a while
    if (ent.__coopIntentSent && Date.now() - (ent.__coopIntentAt || 0) > 600) ent.__coopIntentSent = false;
  } catch { /* ignore */ }
}

// --- Projectile mirrors (pea shooters / straight shooters via PrjFunctions.shootOnePea) ---
async function spawnProjectileMirror(p) {
  const cc = getCC();
  const l = Math.max(0, Math.min(4, Number(p.l) || 0));
  let lane = null; try { lane = M.Square.getLane(l); } catch { lane = null; }
  const layer = (lane && lane.prjLayer) || cc.find('Canvas/LawnCommon');
  const type = p.type || 'RTID(pea@ProjectileTypes)';
  const PF = M.PrjFunctions;
  if (!PF || typeof PF.shootOnePea !== 'function') throw new Error('PrjFunctions.shootOnePea missing');
  const enemy = p.enemy != null ? p.enemy : (M.projectileEnum && M.projectileEnum.zombie != null ? M.projectileEnum.zombie : 1);
  co._allowMirrorPrj = true;
  let ent = null;
  try { ent = await PF.shootOnePea(type, new cc.Vec2(p.x, p.y), p.ht || 0, layer, new cc.Vec2(0, 0), enemy, !!p.mint); }
  finally { co._allowMirrorPrj = false; }
  if (!ent) throw new Error('shootOnePea returned none for ' + type);
  ent.__coopMirror = true; ent.__coopMirrorKind = 'projectile'; ent.__netId = p.id;
  try { ent.unscheduleAllCallbacks?.(); } catch { /* ignore */ }
  ent.__coopTx = p.x; ent.__coopTy = p.y; ent.__coopTz = p.ht || 0;
  updateProjectileMirror(ent, p);
  return ent;
}
function updateProjectileMirror(ent, p) {
  ent.__coopTx = p.x; ent.__coopTy = p.y; ent.__coopTz = p.ht || 0;
  try {
    if (ent.node && typeof p.rot === 'number' && Math.abs((ent.node.angle || 0) - p.rot) > 0.5) ent.node.angle = p.rot;
  } catch { /* ignore */ }
  applyAnim(ent, p.anim);
  // Teleport/snap for big gaps (first frame, host lag); small deltas are smoothed in smoothProjectileMirrors().
  const dx = Math.abs((ent.worldPositionX ?? 0) - p.x), dy = Math.abs((ent.worldPositionY ?? 0) - p.y);
  if (dx > 120 || dy > 120) {
    try { ent.worldPositionX = p.x; ent.worldPositionY = p.y; ent.height = p.ht || 0; } catch { /* ignore */ }
  }
}
// 60Hz-ish smoothing between 12.5Hz snapshots so mirror peas glide instead of stepping ~25px.
function smoothProjectileMirrors() {
  if (ROLE !== 'guest' || !state.frozen || state.ended) return;
  for (const e of mirror.projectiles.values()) {
    const ent = e.entity; if (!ent || e.removed) continue;
    const tx = ent.__coopTx, ty = ent.__coopTy, tz = ent.__coopTz || 0;
    if (tx == null || ty == null) continue;
    try {
      const x = ent.worldPositionX ?? tx, y = ent.worldPositionY ?? ty, h = ent.height ?? tz;
      if (Math.abs(tx - x) > 0.05) ent.worldPositionX = x + (tx - x) * 0.45;
      if (Math.abs(ty - y) > 0.05) ent.worldPositionY = y + (ty - y) * 0.45;
      if (Math.abs(tz - h) > 0.05) ent.height = h + (tz - h) * 0.45;
    } catch { /* ignore */ }
  }
}

function reconcileList(map, list, spawn, update) {
  const seen = new Set();
  for (const item of (list || [])) {
    if (!item || item.dead) continue;
    seen.add(item.id);
    let e = map.get(item.id);
    if (!e) {
      e = { id: item.id, type: item.type, data: item, entity: null, pending: true };
      map.set(item.id, e);
      Promise.resolve().then(() => spawn(item)).then((ent) => {
        e.pending = false;
        if (!ent) { e.failed = true; return; }
        if (e.removed) { destroyMirror(ent); return; }
        e.entity = ent;
        try { update(ent, e.data || item); } catch { /* ignore */ }
      }).catch((err) => {
        e.pending = false; e.failed = true;
        pushWarn('mirror spawn ' + (item.type || ('#' + item.id)) + ' failed: ' + (err && err.message || err));
      });
    } else {
      e.data = item;
      if (e.entity) { try { update(e.entity, item); } catch { /* ignore */ } }
    }
  }
  for (const [id, e] of [...map]) {
    if (!seen.has(id)) {
      e.removed = true; map.delete(id);
      if (e.entity) destroyMirror(e.entity);
    }
  }
}
function reconcileMowers(list) {
  if (!Array.isArray(list)) return;
  for (const m of list) {
    let lane = null, mw = null;
    try { lane = M.Square.getLane(m.l); mw = lane?.mower || null; } catch { lane = null; mw = null; }
    if (!m.has) {
      if (mw && mw.node) { try { mw.inLane && (mw.inLane.mower = null); mw.node.destroy(); } catch { /* ignore */ } }
    } else if (mw && m.x != null) {
      try { if (Math.abs((mw.worldPositionX ?? 0) - m.x) > 0.5) mw.worldPositionX = m.x; } catch { /* ignore */ }
    } else if (!mw && lane && state.adoptedEpoch > 0 && lane.spawnMower && !state.mowerRespawn[m.l]) {
      // After adopting a NEW host session (host refresh), the guest's own mower may already be
      // gone while the fresh host still has one on this lane: respawn it once.
      state.mowerRespawn[m.l] = true;
      const lcC = lc();
      const type = lcC?.mowerProps?.[0]?.MowerType;
      Promise.resolve(lane.spawnMower(type)).then((nw) => {
        if (nw && m.x != null) { try { nw.worldPositionX = m.x; } catch { /* ignore */ } }
      }).catch(() => { /* ignore */ }).finally(() => {
        setTimeout(() => { state.mowerRespawn[m.l] = false; }, 2500);
      });
    }
  }
}
function applyCardsAndUi(snap) {
  const cards = cardsComp(); const ui = uiComp();
  if (cards) {
    const list = snap.cards || [];
    for (let i = 0; i < list.length && i < (cards.CFs?.length || 0); i++) {
      const cf = cards.CFs[i], c = list[i] || {};
      try {
        if (cf && cf.ca) {
          cf.ca.affordable = !!c.aff;
          cf.ca.cooling = (c.cd || 0) > 0;
        }
      } catch { /* ignore */ }
      const cu = cards.cardsUIUpper?.[i];
      if (cu && typeof c.cd === 'number') {
        if (Math.abs((cu.CD ?? 0) - c.cd) > 0.05) cu.CD = c.cd;
        if (cu.Cooldown < c.cd) cu.Cooldown = Math.max(c.cd, 1);
      }
    }
  }
  if (ui && typeof snap.ui === 'number') {
    const target = snap.ui | 0;
    if (ui.index !== target) {
      co._applyingUi = true;
      try { M.UI.prototype.tryChangingIndex.call(ui, target); } catch { /* ignore */ }
      if (ui.index !== target) { try { ui.index = target; } catch { /* ignore */ } }
      co._applyingUi = false;
    }
  }
}
function applySnapshot(snap) {
  if (ROLE !== 'guest') return;
  state.seq = snap.seq; state.snapshots++; state.snapAt = Date.now();
  state.snapshot = snap; co.snapshot = snap; co.lastSnapshot = snap;
  try {
    const sunC = sunComp(); if (sunC && typeof snap.sun === 'number' && sunC.CurrentValue !== snap.sun) sunC.setSunCount(snap.sun);
    const pfC = pfComp(); if (pfC && typeof snap.pf === 'number' && pfC.plantFoodNum !== snap.pf && pfC.setPlantFoodNum) pfC.setPlantFoodNum(snap.pf);
  } catch (e) { pushWarn('apply sun/pf: ' + (e.message || e)); }
  applyCardsAndUi(snap);
  reconcileList(mirror.suns, snap.suns, spawnSunMirror, updateSunMirror);
  reconcileList(mirror.plants, snap.plants, spawnPlantMirror, updatePlantMirror);
  reconcileList(mirror.zombies, snap.zombies, spawnZombieMirror, updateZombieMirror);
  reconcileList(mirror.projectiles, snap.projectiles, spawnProjectileMirror, updateProjectileMirror);
  reconcileMowers(snap.mowers);
  state.snapshotDetail = snap;
  if (!state.ended && (snap.won || snap.lost)) {
    finishGuestGame(snap.won ? 'win' : 'lose', snap);
  }
}

function onGuestData(m) {
  if (m.t === 'snapshot') {
    if (state.ended) return; // settled: keep final frozen frame
    if (state.frozen && state.guestGameStarted) applySnapshot(m);
    else pendingSnapshot = m;
    return;
  }
  if (m.t === 'ended') {
    if (!state.ended) {
      if (state.frozen && state.guestGameStarted) finishGuestGame(m.result === 'lose' ? 'lose' : 'win', m);
      else { pendingEnded = m.result === 'lose' ? 'lose' : 'win'; }
    }
    return;
  }
  if (m.t === 'start') {
    const mTs = m.ts != null ? m.ts : null;
    if (state.guestGameStarted || co._guestTransitioning || state.phase === 'transition' || state.phase === 'error') {
      if (mTs == null || state.hostStartTs == null) { pendingStart = m; return; }
      if (mTs === state.hostStartTs) { pendingStart = m; return; } // resync of the same host session
      // New host ts: host restart, host level switch, or a refreshed host page. The guest must
      // enter a fresh level instance (same level for restart, target levelId for a switch) and
      // then follow the new start in the chooser.
      pendingStart = m;
      void guestBeginTransition(m);
      return;
    }
    pendingStart = m;
    if (mTs != null) state.hostStartTs = mTs;
    pushLog('guest', 'start received level=' + (m.levelId || '') + ' cards=' + JSON.stringify(m.cards || []) + ' resync=' + !!m.resync + ' ts=' + m.ts);
    if (state.phase === 'chooser' || state.phase === 'starting') void tryGuestStart();
    return;
  }
  if (m.t === 'hello' || m.t === 'guest-ready' || m.t === 'status' || m.t === 'guest-ended') return;
}
let pendingEnded = null;
let guestStartBusy = false;
async function tryGuestStart() {
  if (ROLE !== 'guest' || guestStartBusy) return;
  const m = pendingStart;
  if (!m) return;
  if (state.guestGameStarted) return;
  if (state.phase !== 'chooser') return;
  guestStartBusy = true;
  try {
    setPhase('starting');
    setFrozen(false); // new level instance is unfrozen until gameStarted
    if (m.levelId) { CURRENT_LEVEL = String(m.levelId); co.levelId = CURRENT_LEVEL; state.currentLevelId = CURRENT_LEVEL; }
    state.startInfo = { levelId: CURRENT_LEVEL, cards: m.cards || [], lawn: m.lawn ?? null, hostName: m.hostName || null, ts: m.ts ?? null };
    state.hostStartTs = m.ts ?? null;
    // Fresh mirror tables for this level instance / session.
    clearMirrors(); resetGuestEnded(); hideEndOverlay(); pendingSnapshot = null;
    const cards = cardsComp(); const c = lc();
    if (!cards || !c) throw new Error('guest: cards/levelController missing');
    const chooserMode = !!(M.LevelPlay && M.LevelPlay.chooseCardMode) && !m.noChooser;
    if (chooserMode) {
      const want = Array.isArray(m.cards) ? m.cards.slice() : [];
      for (const type of want) {
        if (cards.CFs.length >= cards.maxSlotCount) break;
        try { cards.addCardByPlantTypeFromSeedbank(type); }
        catch (e) { pushWarn('guest addCard ' + type + ': ' + (e.message || e)); }
      }
      if (cards.CFs.length < cards.maxSlotCount) {
        for (const cf of [...(cards.seedChooser?.CFs || [])]) {
          if (cards.CFs.length >= cards.maxSlotCount) break;
          if (cards.CFs.some(x => x.Type === cf.Type)) continue;
          try { cards.addCardByPlantTypeFromSeedbank(cf.Type); } catch { /* ignore */ }
        }
      }
      state.startCards = cards.CFs.map(cf => cf.Type);
      pushLog('guest', 'cards chosen=' + JSON.stringify(state.startCards));
    } else {
      state.startCards = []; pushLog('guest', 'no-chooser level: cards preset by game');
    }
    if (typeof m.sun === 'number' && sunComp()) { try { sunComp().setSunCount(m.sun); } catch { /* ignore */ } }
    // Guest clicks are ignored from here on (no local logic); but stay unfrozen until
    // gameStarted so letsRock's own internal calls and camera tween run normally.
    co._guestLetsRock = true;
    if (chooserMode) c.letsRock();
    else { try { if (!c.rocked) c.letsRock(); } catch { /* ignore */ } }
    await waitUntil(() => lc()?.gameStarted === true, 30000, 'guest gameStarted', 60);
    // Freeze guest simulation immediately after gameStarted: no waves/timers/animation logic.
    setFrozen(true);
    state.guestGameStarted = true;
    clearGameplayOverlays();
    guestLastLc = lc();
    setPhase('frozen');
    sendFrame({ t: 'guest-ready', seat: 1, room: ROOM, levelId: CURRENT_LEVEL, frozen: true });
    if (pendingSnapshot) { const s = pendingSnapshot; pendingSnapshot = null; applySnapshot(s); }
    if (pendingEnded) { const pe = pendingEnded; pendingEnded = null; finishGuestGame(pe); }
    await waitUntil(() => state.snapshots > 0, 20000, 'guest first snapshot', 100).catch((e) => {
      pushWarn('guest: no snapshot yet (' + e.message + ')');
    });
    state.ready = state.snapshots > 0; co.ready = state.ready;
    pushLog('guest', 'frozen & ready, snapshots=' + state.snapshots);
  } catch (e) {
    setError('guest start failed: ' + (e && e.message || e));
  } finally {
    guestStartBusy = false;
  }
}

// Guest runtime transition after receiving a new host session start (host restart / host level
// switch / host page refresh): keep the frozen frame, ask the game's native level loader to
// enter `m.levelId` (same level for restart), then let the scene watcher reset the guest for
// the new level instance and run tryGuestStart against the new start.
async function guestBeginTransition(m) {
  if (ROLE !== 'guest') return;
  const target = String(m.levelId || CURRENT_LEVEL || 'egypt1');
  const mTs = m.ts != null ? m.ts : Date.now();
  if (co._guestTransitioning) { pendingStart = m; return; }
  const wasInLevel = state.guestGameStarted;
  co._guestTransitioning = true;
  pendingStart = m;
  state.hostStartTs = mTs;
  if (wasInLevel) state.adoptedEpoch++; // new host session epoch adopted (host restart/switch/refresh)
  state.hostEnded = null; pendingEnded = null; pendingSnapshot = null;
  resetGuestEnded(); hideEndOverlay(); hideReenterButton();
  state.guestGameStarted = false; state.ready = false; co.ready = false;
  state.resyncError = null;
  state.startInfo = { levelId: target, cards: m.cards || [], lawn: m.lawn ?? null, hostName: m.hostName || null, ts: mTs };
  state.startCards = Array.isArray(m.cards) ? m.cards.slice() : [];
  CURRENT_LEVEL = target; co.levelId = target; state.currentLevelId = target;
  state.phase = 'transition';
  updateHud(); renderLevelPanel();
  pushLog('guest', 'NEW SESSION start ts=' + mTs + ' level=' + target + ' -> native gotoNextLevel (from ' + sceneName() + ')');
  const ui = uiComp();
  const fallback = async () => {
    try { if (M.KeyListener && M.KeyListener.restartRelease) M.KeyListener.restartRelease(); } catch { /* ignore */ }
    if (M.KeyListener) await M.KeyListener.goToLevel([target], [], false, false);
  };
  try {
    if (ui && typeof ui.gotoNextLevel === 'function') {
      Promise.resolve(ui.gotoNextLevel(target)).catch((e) => {
        pushWarn('guest gotoNextLevel failed: ' + (e.message || e) + '; fallback direct goToLevel');
        fallback().catch((e2) => pushWarn('guest fallback failed: ' + (e2.message || e2)));
      });
    } else await fallback();
  } catch (e) {
    pushWarn('guest gotoNextLevel threw: ' + (e.message || e) + '; fallback direct goToLevel');
    try { await fallback(); } catch (e2) { pushWarn('guest fallback failed: ' + (e2.message || e2)); }
  }
  setTimeout(() => {
    if (co._guestTransitioning && !state.guestGameStarted) {
      state.resyncError = 'guest level transition timeout';
      pushWarn(state.resyncError); showReenterButton();
    }
  }, 30000);
}

// Scene watcher callback on the guest: a fresh LevelPlay instance exists (initial load is
// handled by guestRun; this covers restart / level switch). Reset per-instance state, wait
// for the seed chooser, then start immediately if a start frame for this level is queued.
async function guestOnNewLevelInstance(c) {
  guestLastLc = c;
  pushLog('guest', 'new level instance detected: level=' + CURRENT_LEVEL + ' -> reset & wait chooser');
  setFrozen(false);
  state.guestGameStarted = false; state.ready = false; co.ready = false;
  state.snapshots = 0; state.snapAt = 0; state.seq = 0; state.snapshot = null; co.snapshot = null; co.lastSnapshot = null;
  pendingSnapshot = null; pendingEnded = null; state.hostEnded = null;
  resetGuestEnded(); hideEndOverlay();
  clearMirrors();
  state.phase = 'level';
  await sleep(400);
  await waitChooserReady();
  co._guestTransitioning = false;
  setPhase('chooser');
  renderLevelPanel();
  sendFrame({ t: 'status', seat: 1, phase: 'chooser', levelId: CURRENT_LEVEL });
  pushLog('guest', 'chooser ready level=' + CURRENT_LEVEL + ' pendingStart=' + !!pendingStart + ' ts=' + (pendingStart && pendingStart.ts));
  guard_guest_pending: {
    if (!pendingStart) break guard_guest_pending;
    if (pendingStart.levelId && String(pendingStart.levelId) !== CURRENT_LEVEL) {
      const m = pendingStart; pendingStart = null; void guestBeginTransition(m); break guard_guest_pending;
    }
    void tryGuestStart();
  }
}

// Destroy every mirrored entity and reset the guest's mirror tables. Used when a NEW host
// session (host page refresh) takes over: the old host's __netId namespace is void.
function clearMirrors() {
  for (const map of [mirror.plants, mirror.zombies, mirror.suns, mirror.projectiles]) {
    for (const [id, e] of [...map]) {
      e.removed = true;
      if (e.entity) destroyMirror(e.entity);
    }
    map.clear();
  }
  state.snapshots = 0; state.snapAt = 0;
}

// Guest is already frozen in the level; a new host start (different ts) arrived after the
// host page was refreshed. Drop old mirrors, reset synced UI/SunCount to the new host's
// start values and let incoming snapshots rebuild everything by __netId.
async function guestAdoptNewHost(m) {
  if (ROLE !== 'guest' || !state.guestGameStarted) return;
  if (state.adopting) return;
  state.adopting = true;
  try {
    pushLog('guest', 'NEW HOST start ts=' + m.ts + ' (old ts=' + state.hostStartTs + '); clearing mirrors & adopting');
    pendingStart = m;
    resetGuestEnded();
    hideReenterButton();
    clearMirrors();
    state.hostStartTs = m.ts ?? null;
    state.startInfo = { levelId: m.levelId || LEVEL_ID, cards: m.cards || [], lawn: m.lawn ?? null, hostName: m.hostName || null, ts: m.ts ?? null };
    state.startCards = Array.isArray(m.cards) ? m.cards.slice() : [];
    state.ready = false; co.ready = false;
    state.resyncError = null;
    if (typeof m.sun === 'number' && sunComp()) { try { sunComp().setSunCount(m.sun); } catch { /* ignore */ } }
    if (pfComp() && typeof m.pf === 'number' && pfComp().setPlantFoodNum) { try { pfComp().setPlantFoodNum(m.pf); } catch { /* ignore */ } }
    co._applyingUi = true;
    try { M.UI.prototype.tryChangingIndex.call(uiComp(), -1); } catch { /* ignore */ }
    if (uiComp() && uiComp().index !== -1) { try { uiComp().index = -1; } catch { /* ignore */ } }
    co._applyingUi = false;
    state.adoptedEpoch++;
    // Wait for at least one snapshot from the new host; snapshots reconcile the rest.
    const epochSnapshots = state.snapshots;
    await waitUntil(() => state.snapshots > epochSnapshots && state.snapAt > Date.now() - 2000, 15000, 'snapshot from new host session', 100);
    state.ready = true; co.ready = true;
    state.frozen = true; co.frozen = true;
    pushLog('guest', 'adopted new host session; snapshots=' + state.snapshots + ' epoch=' + state.adoptedEpoch);
  } catch (e) {
    state.resyncError = 'new host resync failed: ' + (e && e.message || e);
    pushWarn(state.resyncError);
    // Offer the manual fallback: reload the page and re-enter as a fresh guest.
    showReenterButton();
  } finally {
    state.adopting = false;
    updateHud();
  }
}
async function guestRun() {
  await enterLevel();
  state.phase = 'chooser';
  sendFrame({ t: 'status', seat: 1, phase: 'chooser', levelId: LEVEL_ID });
  if (pendingStart) await tryGuestStart();
  // Keep waiting for a start message; host may send it late if its peer wait timed out.
  await waitUntil(() => !!pendingStart || state.guestGameStarted, 90000, 'guest wait start from host', 200).catch((e) => {
    pushWarn('guest: still waiting for host start (' + e.message + ')');
  });
  if (pendingStart) await tryGuestStart();
  startSceneWatcher();
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
function onDataMessage(m) {
  if (m.t === 'cursor') { onRemoteCursor(m); return; }
  if (m.t === 'guest-ended' || m.t === 'hello' || m.t === 'status') { /* logged on host only */ }
  if (ROLE === 'host') onHostData(m); else onGuestData(m);
}

async function main() {
  hudInit();
  cursorInit();
  loadCatalog().catch(() => {});
  pushLog('boot', `role=${ROLE} seat=${SEAT} room=${ROOM} level=${LEVEL_PARAM}(${LEVEL_ID}) names=${NAMES.join('|')}`);
  connectWS();
  // Close the "About This Update" dialog whenever it shows up; it would block real mouse clicks.
  setInterval(() => { if (sceneName() === 'mainScene' || sceneName() === 'splashScene') dismissDialogs(); }, 400);
  // Wait for the game bundle, then load + patch modules while the scenes are still loading.
  try {
    await waitUntil(() => !!window.cc && window.cc.director && window.System && window.System.has && window.System.has('chunks:///_virtual/KeyListener.ts'), 120000, 'game modules registered (pre-boot)', 250);
    // Set Chinese as early as possible (MultiLanguage module is registered in the same bundle),
    // then persist it so splashScene/settings keep reading ZH on later reloads.
    try { if (window.System.has('chunks:///_virtual/MultiLanguage.ts')) { const ml = await imp('MultiLanguage'); if (ml.MultiLanguage) { M.MultiLanguage = ml.MultiLanguage; M.LanguageEnum = ml.LanguageEnum; forceChinese(false); } } } catch { /* ignore */ }
    ccRef = window.cc;
    setPhase('modules');
    await loadModules();
    installGuards();
    installInputPatches();
    installPauseRestartPatch();
    installProjectileTagging();
    installMiscHooks();
    forceChinese(true);
    CURRENT_LEVEL = await resolveLevelId();
    co.levelId = CURRENT_LEVEL; state.levelId = CURRENT_LEVEL; state.currentLevelId = CURRENT_LEVEL;
    pushLog('boot', 'resolved level=' + CURRENT_LEVEL + ' lang=' + (M.MultiLanguage ? M.MultiLanguage.currentLanguage : 'n/a'));
    if (ROLE === 'host') await hostRun(); else await guestRun();
    startSceneWatcher();
  } catch (e) {
    setError('boot failed: ' + (e && e.message || e) + (e && e.stack ? ' | ' + String(e.stack).split('\n').slice(0, 3).join(' ') : ''));
    state.phase = 'error';
    pushLog('ERR', state.error);
  }
}

main().catch((e) => {
  setError('main crash: ' + (e && e.message || e));
});
