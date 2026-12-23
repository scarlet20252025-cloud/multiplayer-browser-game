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
// Round 7: the lobby always passes ?level=..; a real room should not make players click
// through main menu -> world map -> level -> chooser -> Let's Rock before playing.
// Dev harness pages without a level param keep the menu flow; coopmenu=1 forces it too.
const AUTO_START = params.has('level') && params.get('coopmenu') !== '1';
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
// Round 4: room save, heartbeat, scene sync timings
const SAVE_MAX_BYTES = 200 * 1024;
const SAVE_DEBOUNCE_MS = 300;
const PING_MS = 1000;
const PEER_UNSTABLE_MS = 2200;
const PEER_OFFLINE_MS = 4500;
const SCENE_BROADCAST_MS = 700;
const MAX_WS_FRAME = 400 * 1024;
const SAVE_KEY = 'PvZ2_PlayerProperties';
const SETTINGS_KEY = 'PvZ2_Settings';
// Round 5: per-player manual language preference (default remains Chinese until the player changes it)
const LANG_MANUAL_KEY = 'PvZ2_Coop_LangManual';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
// Round 7: two tabs of one browser are the common way to play co-op. A hidden tab's
// requestAnimationFrame is paused and its timers are throttled to ~1 Hz, which froze the
// host simulation/snapshots (guest saw no plants) and stuttered the visible tab's mirror.
// When hidden, drive rAF from a Web Worker's unthrottled ticker; run our own periodic
// work (snapshots, watcher, HUD, ping) from that rAF loop instead of setInterval.
function rAFEvery(ms, fn) {
  let last = performance.now();
  const step = () => {
    const now = performance.now();
    if (now - last >= ms) { last = now; try { fn(); } catch (e) { /* ignore */ } }
    window.requestAnimationFrame(step);
  };
  window.requestAnimationFrame(step);
}
function installBackgroundLoop() {
  if (window.__coopBgLoop) return;
  try {
    const nativeRaf = window.requestAnimationFrame.bind(window);
    const nativeCancel = window.cancelAnimationFrame.bind(window);
    const pending = new Map(); let nextId = 1; let worker = null;
    try {
      const src = 'var t=null;function s(){if(!t)t=setInterval(function(){postMessage(1)},16)}onmessage=function(e){if(e.data===1)s();else if(e.data===0){if(t){clearInterval(t);t=null}}};s();';
      worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    } catch (e) { worker = null; }
    const keepGameAlive = () => {
      // Cocos pauses the game on visibilitychange(hidden); while hidden we keep simulating
      // cooperatively (worker-driven rAF), so immediately resume the engine.
      try { if (document.hidden && window.cc && window.cc.game && window.cc.game.isPaused && window.cc.game.isPaused()) window.cc.game.resume(); } catch (e) { /* ignore */ }
    };
    const flushPending = () => {
      keepGameAlive();
      if (!pending.size) return;
      const now = performance.now();
      const cbs = [...pending.values()]; pending.clear();
      for (const cb of cbs) { try { cb(now); } catch (e) { setTimeout(() => { throw e; }, 0); } }
    };
    if (worker) worker.onmessage = flushPending;
    window.requestAnimationFrame = function (cb) {
      if (!document.hidden || !worker) return nativeRaf(cb);
      const id = nextId++; pending.set(id, cb); return id;
    };
    window.cancelAnimationFrame = function (id) {
      if (pending.delete(id)) return;
      try { nativeCancel(id); } catch (e) { /* ignore */ }
    };
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && pending.size) {
        const cbs = [...pending.values()]; pending.clear();
        for (const cb of cbs) { try { nativeRaf(cb); } catch (e) { /* ignore */ } }
      }
      keepGameAlive();
    });
    window.__coopBgLoop = { worker: !!worker };
  } catch (e) { /* ignore */ }
}
installBackgroundLoop();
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
  // Round 4
  hostChoosing: false, guestStarting: false, chosenCards: [], chooser: null,
  hostStartRequested: false, hostAward: null, guestReadyAck: null,
  // Round 5
  manualLang: false, langForced: true,
};
// Round-4 runtime state (kept outside `state` to minimise churn; merged into state()/dumpState)
const saveState = {
  rev: 0, ackRev: 0, appliedRev: 0, pending: false, dirty: false, lastSentAt: 0, lastAckAt: 0,
  error: null, bytes: 0, revisions: 0, applying: false, lastSavedAt: 0, retries: 0, lastPP: '',
  lastSentAt2: 0, timer: null, flushAt: 0, bootPhase: true,
};
const connState = {
  status: 'init', rttMs: null, lastPeerAt: 0, lastPingAt: 0, pings: 0, pongs: 0, offlineSince: 0,
  hostPaused: false, ignorePeerPause: false, peerName: '', overlayKind: null, lastPongTs: 0,
};
const sceneState = {
  seq: 0, hostInfo: null, guestInfo: null, applying: false, lastApplyAt: 0, lastAckSeq: 0,
  guestLevelEpoch: 0, hostLevelEpoch: 0, lastBroadcastAt: 0, lastBroadcastKey: '',
  lastFollowAt: 0, failCount: 0, lastError: null,
};
const resyncState = { hostEpoch: 0, guestEpoch: 0, hostCount: 0, guestCount: 0, lastReqAt: 0, lastResyncAt: 0, lastReason: null, reqCount: 0 };
const roomSaveBoot = { received: false, data: null, rev: 0, startedAt: Date.now(), waiters: [] };
let hostLevelEpoch = 0;
let hostSceneKey = '';
let lastEnteredScene = '';
let mainMenuReady = false;
const cursor = {
  remote: { x: 0, y: 0, vis: false, name: '', seat: 1 - SEAT, updatedAt: 0, movedAt: 0 },
  local: { x: 0, y: 0, vis: false },
  lastSentAt: 0, timer: null, pending: null, inited: false, held: null,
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
// Round-5 mirror diagnostics: logged + exposed in state().mirrorErrors, kept out of the
// documented state().warnings whitelist (teardown guards + boot save-race notice).
function noteMirrorError(msg) {
  try { state.mirrorErrors = state.mirrorErrors || []; state.mirrorErrors.push(String(msg)); if (state.mirrorErrors.length > 25) state.mirrorErrors.shift(); pushLog('mirror', String(msg)); } catch { /* ignore */ }
}
function setError(msg) {
  state.error = String(msg); pushLog('ERR', msg);
  try { if (window.__pvz2Boot && typeof window.__pvz2Boot.fail === 'function' && !window.__pvz2Boot.isReady) window.__pvz2Boot.fail(String(msg)); } catch (e) { /* ignore */ }
  updateHud();
}
// Round 21: report boot milestones to the page-shell loading progress monitor
// (adapters/pvz2-gardendless/web/boot-monitor.js, inlined into index.html).
function bootReport(stage, pct, detail) {
  try { if (window.__pvz2Boot && typeof window.__pvz2Boot.report === 'function' && !window.__pvz2Boot.isReady) window.__pvz2Boot.report(stage, pct, detail || ''); } catch (e) { /* ignore */ }
}
function bootReadySignal() {
  try { if (window.__pvz2Boot && typeof window.__pvz2Boot.ready === 'function' && !window.__pvz2Boot.isReady) window.__pvz2Boot.ready(); } catch (e) { /* ignore */ }
}
function setPhase(p) { state.phase = p; pushLog('phase', p); updateHud(); }
function setFrozen(v) {
  state.frozen = !!v;
  if (window.__coop) window.__coop.frozen = !!v;
  updateHud();
}

const mirror = { plants: new Map(), zombies: new Map(), suns: new Map(), projectiles: new Map(), drops: new Map(), tombs: new Map() };
// Round 6: the guest player's own stored card/tool selection on the host. Kept
// separate from the host UIInGame selection so neither player can steal, cancel
// or place the other's held card.
const hostGuestSel = { index: -1, conveyorType: null };
// Round 10: independent seed decks per player. The guest picks its own cards in its native
// chooser and reports the deck + card metadata to the host; the host mirrors the guest's
// card cooldowns/affordability back in snapshots (gcards) and spawns the guest's cards by
// type from the guest deck. Host keeps using its own native Cards seed bank.
const deckState = { guestDeck: [], guestSig: '', guestCooldownUntil: [], guestReady: false, sentSig: '' };
function guestCardsView() {
  const now = Date.now(); const sun = Number(sunComp()?.CurrentValue) || 0;
  return (deckState.guestDeck || []).map((d, i) => {
    const cd = Math.max(0, ((deckState.guestCooldownUntil[i] || 0) - now) / 1000);
    const cooling = cd > 0.001;
    const aff = sun >= (Number(d.suncost) || 0);
    return { type: d.type, suncost: Number(d.suncost) || 0, cd: round2(cd), cooling, aff, sel: !cooling && aff };
  });
}
function guestDeckListFromCards(cards) {
  return (cards && cards.CFs || []).map(cf => ({ type: cf.isImitater ? 'imitater' : cf.Type, suncost: Number(cf.SUNCOST) || 0, cooldown: Number(cf.Cooldown) || 0 }));
}
function handleGuestDeck(m) {
  try {
    const list = Array.isArray(m.cards) ? m.cards.filter(x => x && typeof x.type === 'string').slice(0, 12).map(x => ({ type: x.type, suncost: Number(x.suncost) || 0, cooldown: Number(x.cooldown) || 0 })) : [];
    let maxNow = 0; try { maxNow = Number(cardsComp()?.maxSlotCount) || 0; } catch (e) { maxNow = 0; }
    // Round 29: once the guest confirmed a full deck, a partial guestDeck frame (e.g. cards.CFs
    // being pulled/cleared during its own start transition) must never reset guestReady on the
    // host: doing so left the host stuck on the chooser ("收到卡组 5/5 未准备") while the guest
    // was already fighting. Keep the confirmed full deck/ready latch until a new chooser session.
    if (state.paired && maxNow > 0 && deckState.guestReady === true && list.length < maxNow && (list.length < (deckState.guestDeck || []).length)) {
      pushLog('deck', 'host ignored partial guestDeck ' + list.length + '/' + maxNow + ' after guest ready');
      return;
    }
    const oldSig = (deckState.guestDeck || []).map(x => x.type).join('|');
    const newSig = list.map(x => x.type).join('|');
    deckState.guestDeck = list;
    deckState.guestSig = newSig;
    if (oldSig !== newSig) { deckState.guestCooldownUntil = []; pushLog('deck', 'host got guest deck [' + newSig + ']'); }
    try {
      const max = Number(cardsComp()?.maxSlotCount) || 0;
      if (state.paired && max > 0 && list.length < max) {
        // Only notify when the guest had actually confirmed and then removed cards. While the
        // guest is still picking cards (no ready claim yet), stay silent — sending a reject on
        // every partial deck made the guest see false "主机只收到你的卡组 2/4" toasts mid-pick.
        if (deckState.guestReady === true) {
          deckState.guestReady = false;
          sendFrame({ t: 'guestReadyState', ok: false, got: list.length, need: max, guestReady: false, reason: 'deck-incomplete' });
        }
      } else if (!state.paired) {
        sendFrame({ t: 'guestReadyState', ok: true, got: list.length, need: max, guestReady: !!deckState.guestReady, reason: 'unpaired' });
      } else if (deckState.guestReady === true && max > 0 && list.length >= max) {
        sendFrame({ t: 'guestReadyState', ok: true, got: list.length, need: max, guestReady: true, reason: 'deck' });
      }
      // deck just became full but guest has not pressed Let's Rock yet: stay silent (no false reject).
    } catch (e) { /* ignore */ }
    try { hostMaybeStartRequestedAuto(); } catch (e) { /* ignore */ }
  } catch (e) { /* ignore */ }
}
function hostGuestDescribe() {
  const ui = uiComp();
  return { hostIndex: ui ? ui.index : null, guestIndex: hostGuestSel.index, guestConveyor: hostGuestSel.conveyorType || null };
}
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
  remotePlantGhostInfo: () => remotePlantGhostInfo(),
  switchLevel: (id) => { if (ROLE === 'host') hostSwitchLevel(String(id), 'api'); else sendIntent('switchLevel', { levelId: String(id) }); },
  restartLevel: () => { if (ROLE === 'host') hostRestart('api'); else sendIntent('restart', {}); },
  setLanguage: (code, opts) => setLanguage(code, opts),
  _applyingUi: false,
  _applyingConveyor: false,
  _guestHoldSim: false,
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
    sunLive: sunC ? sunC.CurrentValue : null,
    uiIndex: uiComp()?.index ?? null,
    hostGuestSel: ROLE === 'host' ? { index: hostGuestSel.index, conveyor: hostGuestSel.conveyorType || null } : null,
    hostStartRequested: !!state.hostStartRequested,
  guestReadyAck: state.guestReadyAck || null, hostAward: state.hostAward || null,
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
    // ---- Round 4 ----
    choosing: !!state.hostChoosing, chosenCards: (state.chosenCards || []).slice(), chooser: state.chooser || null,
    conn: {
      status: connState.status, rttMs: connState.rttMs, lastPeerAgeMs: connState.lastPeerAt ? Date.now() - connState.lastPeerAt : null,
      peerName: connState.peerName || NAMES[1 - SEAT] || '', hostPaused: !!connState.hostPaused, ignorePeerPause: !!connState.ignorePeerPause,
      overlay: connState.overlayKind || null, pings: connState.pings, pongs: connState.pongs,
    },
    hostPaused: !!connState.hostPaused,
    save: {
      rev: saveState.rev, ackRev: saveState.ackRev, appliedRev: saveState.appliedRev, pending: !!saveState.pending, dirty: !!saveState.dirty,
      error: saveState.error, bytes: saveState.bytes, revisions: saveState.revisions, lastSavedAt: saveState.lastSavedAt, lastAckAt: saveState.lastAckAt,
    },
    sceneSync: {
      hostSeq: sceneState.hostInfo ? sceneState.hostInfo.seq : 0, appliedSeq: sceneState.lastAckSeq,
      hostScene: sceneState.hostInfo ? sceneState.hostInfo.scene : null, hostLevelId: sceneState.hostInfo ? sceneState.hostInfo.levelId || null : null,
      hostWorldWM: sceneState.hostInfo ? (sceneState.hostInfo.currentWM ?? sceneState.hostInfo.worldWM ?? null) : null, hostLevelEpoch: sceneState.hostInfo ? sceneState.hostInfo.levelEpoch ?? 0 : 0,
      guestLevelEpoch: sceneState.guestLevelEpoch, applying: !!sceneState.applying, failCount: sceneState.failCount, lastError: sceneState.lastError || null,
    },
    resync: { count: resyncState.hostCount || resyncState.guestCount, hostCount: resyncState.hostCount, guestCount: resyncState.guestCount, reqCount: resyncState.reqCount, epoch: resyncState.hostEpoch || resyncState.guestEpoch, lastReason: resyncState.lastReason || null },
    hash: state.lastHash || null,
    // Round 10: independent decks / guest card state (test + HUD diagnostics)
    guestDeck: (deckState.guestDeck || []).map(d => d.type),
    guestDeckCosts: (deckState.guestDeck || []).map(d => ({ type: d.type, suncost: d.suncost, cooldown: d.cooldown })), guestReady: !!deckState.guestReady,
    guestCards: ROLE === 'host' ? guestCardsView() : undefined,
    guestChooserReady: !!state.guestChooserReady,
    guestReadyAt: sceneState.lastAckSeq, hostLevelEpoch: sceneState.hostLevelEpoch, peerLeftAt: state.peerLeftAt || 0,
    // ---- Round 5 (fidelity) ----
    guestHoldSim: !!co._guestHoldSim,
    freeze: { guestHoldSim: !!co._guestHoldSim, frozen: !!state.frozen, hostPaused: !!connState.hostPaused },
    manualLang: !!state.manualLang, langForced: !!state.langForced && !state.manualLang,
    mirrorErrors: (state.mirrorErrors || []).slice(-10), guardEvents: state.guardEvents || 0,
    conveyor: conveyorStateView(),
    drops: dropsStateView(),
    gravestones: gravesStateView(),
    dyingZombies: dyingZombiesStateView(),
    projectiles: projectilesStateView(),
    // ---- Round 6 ----
    selection: hostGuestDescribe(),
    cursorScreen: canvasPointFromFrac(cursor.remote.x, cursor.remote.y),
    scene: sceneName(),
  };
}
function canvasViewRect() {
  try {
    const cv = document.getElementById('GameCanvas') || document.querySelector('#pz-stage canvas') || document.querySelector('canvas');
    if (!cv) return null;
    const r = cv.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return null;
    return { left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
  } catch { return null; }
}
// Round 6: map a normalized canvas fraction to viewport pixels using the live
// canvas rect. The old code multiplied by window.innerWidth/Height, which is
// wrong as soon as the game canvas is not the whole window (standard shell,
// different browser window sizes, fullscreen).
function canvasPointFromFrac(x, y) {
  const r = canvasViewRect();
  if (r) return { x: r.left + Math.max(0, Math.min(1, x)) * r.width, y: r.top + Math.max(0, Math.min(1, y)) * r.height, rect: r };
  return { x: x * window.innerWidth, y: y * window.innerHeight, rect: null };
}
function remoteCursorInfo() {
  const c = cursor.remote;
  let rect = null;
  try { const el = document.getElementById('coop-remote-cursor'); const r = el && el.getBoundingClientRect(); if (r) rect = { left: r.left, top: r.top, width: r.width, height: r.height, display: el.style.display }; } catch { /* ignore */ }
  const p = canvasPointFromFrac(c.x, c.y);
  const cr = canvasViewRect();
  return { x: c.x, y: c.y, vis: !!c.vis, name: c.name || '', seat: c.seat, color: c.seat === 0 ? '#4caf50' : '#ff9800', updatedAt: c.updatedAt,
    screenX: p.x, screenY: p.y, rect, canvasRect: cr ? { left: cr.left, top: cr.top, width: cr.width, height: cr.height } : null };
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
  return { plants: view(mirror.plants), zombies: view(mirror.zombies), suns: view(mirror.suns), projectiles: view(mirror.projectiles), drops: view(mirror.drops), tombs: view(mirror.tombs) };
}

// ---------------------------------------------------------------------------
// HUD (pointer-events none so it never blocks game clicks; toggle button is the
// only pointer-events:auto element, bottom-right corner, and debug starts hidden)
// ---------------------------------------------------------------------------
let hudEl = null, hudLineEl = null, hudStatusEl = null, debugEl = null, debugOpen = false;
let hudLastScene = '';
let shellMode = false, pzPlayersEl = null, pzLevelEl = null, pzConnEl = null, pzRoomEl = null, pzBottomEl = null, pzActionsEl = null, pzNavEl = null, pzStageEl = null, pzHudSlotEl = null;
let playersCardsSig = '';
let hudLoadDone = false;
function escHtml(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function sceneLabelForHud() {
  const sc = sceneName();
  const lvl = CURRENT_LEVEL || state.currentLevelId || 'egypt1';
  if (sc === 'mainScene') return '主菜单';
  if (sc === 'worldMapScene') return '世界地图';
  if (sc === 'inGameScene') {
    let started = false; try { started = !!(lc() && lc().gameStarted); } catch { /* ignore */ }
    if (!started) {
      const choosing = !!(state.hostChoosing || co.hostChoosing || state.hostChoosingStage === 'choosing' || state.phase === 'choosing');
      return (choosing ? '选卡中 · ' : '准备中 · ') + lvl;
    }
    return '对战中 · ' + lvl;
  }
  if (sc === 'storeScene') return '商店';
  if (sc === 'awardScene') return '结算';
  if (sc === 'almanacScene') return '图鉴';
  if (sc === 'zenGardenScene') return '花园';
  if (sc === 'arcadePlantDecoding') return '解码小游戏';
  return sc || '—';
}
function shellStyleButton(b) {
  try {
    b.style.cssText = 'display:inline-grid;place-items:center;min-height:32px;border:1px solid #dbcef3;border-radius:9px;padding:5px 10px;background:#f7f2ff;color:#542899;cursor:pointer;font-size:12px;font-weight:700;font-family:inherit;line-height:1.2;pointer-events:auto;';
  } catch { /* ignore */ }
  return b;
}
function appendStageChild(node) {
  try {
    const stage = shellMode ? document.getElementById('pz-stage') : null;
    (stage || document.body).appendChild(node);
  } catch { try { document.body.appendChild(node); } catch { /* ignore */ } }
  return node;
}
function hudInit() {
  if (hudEl || !document.body) return;
  shellMode = !!document.getElementById('pvz2-shell');
  const mk = (tag, id, text) => { const el = document.createElement(tag); if (id) el.id = id; if (text != null) el.textContent = text; return el; };
  hudEl = mk('div', 'coop-hud');
  hudStatusEl = mk('div', 'coop-status', '联机状态：连接中…');
  hudLineEl = mk('div');
  hudEl.appendChild(hudStatusEl);
  hudEl.appendChild(hudLineEl);
  debugEl = mk('pre', 'coop-debug');
  const btn = mk('button', 'coop-debug-btn', '调试');
  btn.type = 'button';
  btn.addEventListener('click', (e) => { e.stopPropagation(); toggleDebug(); });
  btn.addEventListener('mousedown', (e) => e.stopPropagation());
  // Platform lobby contract: #pvz2-return-lobby -> back to /?room=<room> (root lobby page).
  const back = mk('button', 'pvz2-return-lobby', '返回房间');
  back.type = 'button';
  back.addEventListener('click', (e) => { e.stopPropagation(); returnToLobby(); });
  back.addEventListener('mousedown', (e) => e.stopPropagation());
  // "重新进入" button: shown on guest when the host is gone for a while or a new-host resync fails.
  const reenter = mk('button', 'pvz2-reenter', '重新进入');
  reenter.type = 'button';
  reenter.style.display = 'none';
  reenter.addEventListener('click', (e) => { e.stopPropagation(); try { location.reload(); } catch { /* ignore */ } });
  reenter.addEventListener('mousedown', (e) => e.stopPropagation());
  // Co-op buttons: restart current level / open level selector (host acts, guest sends intent).
  const restartBtn = mk('button', 'coop-restart-btn', '重启本关');
  restartBtn.type = 'button';
  restartBtn.addEventListener('click', (e) => { e.stopPropagation(); requestRestart('hud'); });
  restartBtn.addEventListener('mousedown', (e) => e.stopPropagation());
  const levelBtn = mk('button', 'coop-level-btn', '选关');
  levelBtn.type = 'button';
  levelBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleLevelPanel(); });
  levelBtn.addEventListener('mousedown', (e) => e.stopPropagation());
  if (shellMode) {
    // Round 6: standard page shell (same layout/style as the PvZ1 page). HUD
    // fields are rendered into the shell panels; buttons are regular styled
    // buttons (no fixed bottom-right neon cluster, no debug text by default).
    pzPlayersEl = document.getElementById('pz-players');
    pzLevelEl = document.getElementById('pz-level-text');
    pzConnEl = document.getElementById('coop-conn-text');
    pzRoomEl = document.getElementById('pz-room-code');
    pzBottomEl = document.getElementById('pz-bottom');
    pzActionsEl = document.getElementById('pz-actions');
    pzNavEl = document.getElementById('pz-nav');
    pzStageEl = document.getElementById('pz-stage');
    pzHudSlotEl = document.getElementById('pz-hud-slot');
    hudEl.style.cssText = 'pointer-events:none;font-size:13px;line-height:1.5;color:#5c4a7a;margin:9px 0 4px;';
    hudStatusEl.style.cssText = 'font-weight:700;margin-bottom:2px;';
    hudLineEl.style.cssText = 'font-size:12px;color:#7a6b96;';
    (pzHudSlotEl || document.getElementById('pz-left') || document.body).appendChild(hudEl);
    debugEl.style.cssText = 'display:none;position:static;pointer-events:none;font:11px/1.35 ui-monospace,Consolas,monospace;color:#4a3a66;background:#f4efff;border:1px solid #e3d8fa;border-radius:9px;padding:6px 8px;margin:6px 0 0;white-space:pre-wrap;max-height:36vh;overflow:auto;';
    (pzHudSlotEl || document.getElementById('pz-left') || document.body).appendChild(debugEl);
    shellStyleButton(restartBtn); shellStyleButton(levelBtn); shellStyleButton(btn);
    (pzActionsEl || document.getElementById('pz-left') || document.body).appendChild(restartBtn);
    (pzActionsEl || document.getElementById('pz-left') || document.body).appendChild(levelBtn);
    (pzActionsEl || document.getElementById('pz-left') || document.body).appendChild(btn);
    (pzNavEl || document.body).appendChild(back);
    appendStageChild(reenter);
    try { reenter.style.cssText = 'display:none;position:absolute;right:10px;bottom:10px;z-index:60;pointer-events:auto;font:12px "Microsoft YaHei UI",system-ui,sans-serif;padding:6px 10px;border-radius:9px;border:1px solid #dbcef3;background:#fff;color:#542899;cursor:pointer;font-weight:700;box-shadow:0 2px 6px rgba(0,0,0,.25);'; } catch { /* ignore */ }
  } else {
    hudEl.style.cssText = 'position:fixed;top:54px;left:6px;z-index:99990;pointer-events:none;font:12px/1.35 system-ui,Segoe UI,sans-serif;color:#fff;text-shadow:0 1px 2px #000;background:rgba(0,0,0,.45);padding:4px 8px;border-radius:6px;max-width:48vw;white-space:pre-wrap;word-break:break-word;';
    hudStatusEl.style.cssText = 'font-weight:700;margin-bottom:2px;';
    debugEl.style.cssText = 'position:fixed;left:6px;bottom:6px;z-index:99990;pointer-events:none;display:none;font:11px/1.3 ui-monospace,Consolas,monospace;color:#d8ffd8;background:rgba(0,0,0,.6);padding:6px 8px;border-radius:6px;max-width:60vw;max-height:46vh;overflow:hidden;white-space:pre-wrap;margin:0;';
    btn.style.cssText = 'position:fixed;right:6px;bottom:6px;z-index:99991;pointer-events:auto;font:11px system-ui,sans-serif;padding:2px 7px;border-radius:5px;border:1px solid #6cf;background:rgba(0,0,0,.55);color:#6cf;cursor:pointer;opacity:.75;';
    back.style.cssText = 'position:fixed;right:6px;bottom:30px;z-index:99991;pointer-events:auto;font:11px system-ui,sans-serif;padding:2px 7px;border-radius:5px;border:1px solid #9c9;background:rgba(0,0,0,.55);color:#cfc;cursor:pointer;opacity:.75;';
    reenter.style.cssText = 'position:fixed;right:6px;bottom:54px;z-index:99991;pointer-events:auto;font:11px system-ui,sans-serif;padding:2px 7px;border-radius:5px;border:1px solid #fc6;background:rgba(0,0,0,.55);color:#fc6;cursor:pointer;opacity:.85;display:none;';
    const fallbackBtnStyle = (b, bottom, border, color) => { b.style.cssText = `position:fixed;right:6px;bottom:${bottom}px;z-index:99991;pointer-events:auto;font:11px system-ui,sans-serif;padding:2px 7px;border-radius:5px;border:1px solid ${border};background:rgba(0,0,0,.55);color:${color};cursor:pointer;opacity:.85;`; };
    fallbackBtnStyle(restartBtn, 78, '#f99', '#fcc');
    fallbackBtnStyle(levelBtn, 102, '#9cf', '#cdf');
    document.body.appendChild(hudEl);
    document.body.appendChild(debugEl);
    document.body.appendChild(btn);
    document.body.appendChild(back);
    document.body.appendChild(reenter);
    document.body.appendChild(restartBtn);
    document.body.appendChild(levelBtn);
  }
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
  p.style.cssText = 'position:' + (shellMode ? 'absolute' : 'fixed') + ';inset:0;z-index:99996;display:none;align-items:center;justify-content:center;background:rgba(15,10,30,.55);pointer-events:auto;font-family:"Microsoft YaHei UI",system-ui,sans-serif;';
  const box = document.createElement('div');
  box.style.cssText = 'width:min(820px,92%);max-height:86%;overflow:auto;background:#fff;border:1px solid #ddd4f2;border-radius:16px;padding:16px 18px;color:#20215c;box-shadow:0 14px 44px rgba(30,20,60,.35);';
  const head = document.createElement('div');
  head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;';
  const title = document.createElement('div');
  title.id = 'coop-level-title';
  title.style.cssText = 'font-size:16px;font-weight:700;color:#20215c;';
  title.textContent = '合作选关（房主选择后双方切换；未解锁关卡需正常通关解锁）';
  const close = document.createElement('button');
  close.id = 'coop-level-close'; close.type = 'button'; close.textContent = '关闭';
  close.style.cssText = 'pointer-events:auto;font:12px "Microsoft YaHei UI",system-ui,sans-serif;padding:5px 12px;border-radius:9px;border:1px solid #dbcef3;background:#f7f2ff;color:#542899;cursor:pointer;font-weight:700;';
  close.addEventListener('click', (e) => { e.stopPropagation(); closeLevelPanel(); });
  close.addEventListener('mousedown', (e) => e.stopPropagation());
  head.appendChild(title); head.appendChild(close);
  const note = document.createElement('div');
  note.id = 'coop-level-note';
  note.style.cssText = 'font-size:12px;color:#7a6b96;margin-bottom:10px;';
  note.textContent = ROLE === 'host' ? '你是房主：点击关卡立即切换，客机会自动跟随。' : '你是客机：点击关卡会发送给房主，由房主切换后你自动跟随。';
  const list = document.createElement('div');
  list.id = 'coop-level-worlds';
  box.appendChild(head); box.appendChild(note); box.appendChild(list);
  p.appendChild(box);
  p.addEventListener('mousedown', (e) => e.stopPropagation());
  p.addEventListener('click', (e) => { if (e.target === p) closeLevelPanel(); });
  appendStageChild(p);
  renderLevelPanel();
}
function livePlayerPP() {
  try { return (M.AllPlayerProperties && M.AllPlayerProperties.currentPlayer) || (localPPArr()[0] || null); } catch { return null; }
}
// Round 6: the in-game selector respects the normal save progression. A day is
// selectable only when the game's own levelProps[id].progress >= 1 (unlocked);
// locked days/worlds stay visible but disabled until normal play unlocks them.
function isLevelUnlocked(id) {
  try {
    const pp = livePlayerPP(); if (!pp) return true;
    const lp = pp.levelProps ? pp.levelProps[id] : null;
    if (lp) return Number(lp.progress || 0) >= 1;
    return Number(pp.levelProps ? pp.levelProps[id]?.progress || 0 : 0) >= 1;
  } catch { return true; }
}
function renderLevelPanel() {
  const list = document.getElementById('coop-level-worlds');
  if (!list) return;
  const worlds = (levelCatalog && levelCatalog.worlds) || FALLBACK_CATALOG.worlds;
  list.textContent = '';
  for (const w of worlds) {
    const section = document.createElement('div');
    section.style.cssText = 'margin:8px 0 12px;';
    const days = w.days || [];
    const anyUnlocked = days.some(d => isLevelUnlocked(w.id + d));
    const h = document.createElement('div');
    h.textContent = `${w.name}（${w.id}）` + (anyUnlocked ? '' : ' · 未解锁');
    h.style.cssText = 'font-size:13px;font-weight:700;color:' + (anyUnlocked ? '#20215c' : '#9b8db3') + ';margin-bottom:5px;';
    section.appendChild(h);
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;flex-wrap:wrap;gap:5px;';
    for (const d of days) {
      const id = `${w.id}${d}`;
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'coop-level-day'; b.dataset.level = id; b.textContent = String(d);
      const cur = id === CURRENT_LEVEL;
      const ok = isLevelUnlocked(id);
      b.disabled = !ok;
      b.title = ok ? '切换到 ' + w.name + ' 第 ' + d + ' 天' : '未解锁：请按正常流程通关前置关卡';
      b.style.cssText = 'pointer-events:' + (ok ? 'auto' : 'none') + ';min-width:32px;font:12px "Microsoft YaHei UI",system-ui,sans-serif;padding:4px 8px;border-radius:8px;border:1px solid ' + (cur ? '#9662ea' : (ok ? '#dbcef3' : '#efe8f8')) + ';background:' + (cur ? '#f3e9ff' : (ok ? '#fbf8ff' : '#f8f5fc')) + ';color:' + (cur ? '#542899' : (ok ? '#3c2a63' : '#b7adc7')) + ';cursor:' + (ok ? 'pointer' : 'not-allowed') + ';font-weight:' + (cur || ok ? '600' : '400') + ';';
      if (ok) {
        b.addEventListener('click', (e) => { e.stopPropagation(); requestSwitchLevel(id); });
        b.addEventListener('mousedown', (e) => e.stopPropagation());
      }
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
  el.innerHTML = ''
    + '<svg width="24" height="24" viewBox="0 0 24 24" style="display:block;filter:drop-shadow(0 1px 2px rgba(0,0,0,.8))"><path id="coop-remote-cursor-arrow" d="M0 0 L18 9 L9 11 L5 19 Z" fill="#ff9800" stroke="#ffffff" stroke-width="1.3" stroke-linejoin="round"/></svg>'
    + '<span id="coop-remote-cursor-label" style="position:absolute;left:17px;top:15px;padding:1px 6px;border-radius:4px;font:11px/1.5 system-ui,Segoe UI,sans-serif;color:#fff;background:#ff9800;white-space:nowrap;box-shadow:0 1px 3px rgba(0,0,0,.6);"></span>';
  layer.appendChild(el);
  // In the standard page shell the cursor layer must live inside the fullscreen
  // element (#pz-stage), otherwise it disappears when the stage is fullscreen.
  const stage = document.getElementById('pz-stage');
  (stage || document.body).appendChild(layer);
}
const heldIconCache = new Map();
const HELD_PLANT_NAMES = { sunflower: '向日葵', peashooter: '豌豆射手', wallnut: '坚果墙', potatomine: '土豆地雷', snowpea: '寒冰射手', repeater: '双发射手', cherrybomb: '樱桃炸弹', chomper: '大嘴花', jalapeno: '火爆辣椒', spikeweed: '地刺', torchwood: '火炬树桩', twinSunflower: '双子向日葵', squash: '窝瓜', threepeater: '三线射手', fumeShroom: '大喷菇', bloomerang: '回旋镖射手', icebergLettuce: '冰冻生菜', springbean: '弹簧豆', coconutcannon: '椰子加农炮', bonkchoy: '菜问', snapdragon: '火龙草', powerLily: '能量百合' };
function heldPlantKey(type) {
  try { const s = String(type || ''); const m = s.match(/RTID\(([^@]+)@/); return (m ? m[1] : s).replace(/[^a-zA-Z0-9_]/g, '') || 'plant'; } catch (e) { return 'plant'; }
}
function sfsToUrl(n) {
  try {
    let best = null, bestArea = 0;
    const walk = (root) => {
      if (!root) return;
      let sp = null;
      try { sp = root.getComponent && root.getComponent(cc.Sprite); } catch (e) { sp = null; }
      if (sp && sp.spriteFrame) {
        try {
          const sf = sp.spriteFrame; const tex = sf.texture || sf._texture;
          let img = tex && (tex.image || tex._image || tex._nativeAsset);
          let url = '';
          if (img) {
            const nat = img._nativeAsset || img.nativeAsset || img;
            if (nat && typeof nat.src === 'string') url = nat.src;
            else if (nat && typeof nat._src === 'string') url = nat._src;
            else if (typeof img.src === 'string') url = img.src;
            else if (typeof img.url === 'string') url = img.url;
          }
          if (!url && sf.name && /^(https?:|blob:|data:|\/)/.test(sf.name)) url = sf.name;
          if (url) {
            const sz = sf.originalSize || sf.rect || {};
            const area = (Number(sz.width || sz.w) || 1) * (Number(sz.height || sz.h) || 1);
            const largeEnough = area > bestArea;
            if (largeEnough) { bestArea = area; best = url; }
          }
        } catch (e) { /* ignore */ }
      }
      try { for (const ch of (root.children || [])) walk(ch); } catch (e) { /* ignore */ }
    };
    walk(n);
    return best;
  } catch (e) { return null; }
}
function cardIconFor(cf, type) {
  const key = String(type || '');
  if (heldIconCache.has(key)) return heldIconCache.get(key);
  let url = null;
  try { if (cf && cf.node) url = sfsToUrl(cf.node); } catch (e) { /* ignore */ }
  if (!url) { try { const seed = cardsComp() && cardsComp().seedChooser && cardsComp().seedChooser.CFs; const arr = Array.isArray(seed) ? seed : []; const x = arr.find(c => c && String(c.Type).toLowerCase() === key.toLowerCase()); if (x && x.node) url = sfsToUrl(x.node); } catch (e) { /* ignore */ } }
  if (url && String(url).length > 400) url = null;
  heldIconCache.set(key, url);
  return url;
}
function heldDescriptor() {
  try {
    if (sceneName() !== 'inGameScene' || !state.ready) return null;
    const ui = uiComp(); if (!ui) return null;
    const idx = Number(ui.index);
    if (idx === -1 || !Number.isFinite(idx)) return null;
    const pf = idx === -5 ? powerupComp() : null;
    let cf = null;
    if (idx >= 0) {
      try { if (ui.currentCF) cf = ui.currentCF; else if (idx === 8 && ui.currentFreeCF) cf = ui.currentFreeCF; else if (ui.cards && ui.cards.CFs) cf = ui.cards.CFs[idx]; } catch (e) { cf = null; }
      if (!cf && idx === 8) { try { cf = ui.currentFreeCF || null; } catch (e) { /* ignore */ } }
    }
    // Perf (Round 24): sent up to ~30 times/s while the cursor moves, and previously walked the
    // native DragonBones/Sprite tree for a texture URL that the ghost tile never uses (the tile
    // renders a glyph + name). Cache by the small selection signature instead.
    const pfIdx = pf ? (Number(pf.index) | 0) : -1;
    const cfType = cf ? String(cf.Type || '') : '';
    const sig = idx + '|' + pfIdx + '|' + cfType + '|' + NAME;
    const nowH = Date.now();
    if (co._heldDesc && co._heldSig === sig && nowH - (co._heldAt || 0) < 1200) return co._heldDesc;
    let h = null;
    if (idx === -5 && pf) {
      const pi = pfIdx; if (pi < 0 || pi > 4) return null;
      h = { k: 'powerup', i: pi, n: ['火焰金手指', '寒冰金手指', '弹飞金手指', '电击金手指', '樱桃金手指'][pi] || '金手指' };
    } else if (idx === -2) h = { k: 'tool', i: 'shovel', n: '铲子' };
    else if (idx === -3) h = { k: 'tool', i: 'plantfood', n: '能量豆' };
    else if (idx === -4) h = { k: 'tool', i: 'sniper', n: '瞄准' };
    else if (idx >= 0) {
      if (!cf || !cf.Type) return null;
      const pk = heldPlantKey(cf.Type);
      h = { k: 'card', t: cfType.slice(0, 64), n: HELD_PLANT_NAMES[pk] || pk };
    }
    co._heldDesc = h; co._heldSig = sig; co._heldAt = nowH;
    return h;
  } catch (e) { return null; }
}
function sanitizeHeld(h) {
  try {
    if (!h || typeof h !== 'object') return null;
    const k = String(h.k || ''); if (!['card', 'tool', 'powerup'].includes(k)) return null;
    const out = { k };
    if (h.t != null) out.t = String(h.t).slice(0, 64);
    if (h.n != null) out.n = String(h.n).slice(0, 40);
    if (h.i != null && (typeof h.i === 'number' || typeof h.i === 'string')) out.i = typeof h.i === 'number' ? (h.i | 0) : String(h.i).slice(0, 24);
    if (h.u != null && typeof h.u === 'string' && h.u.length <= 400 && /^(https?:|blob:|data:|\/)/.test(h.u)) out.u = h.u;
    return out;
  } catch (e) { return null; }
}
function broadcastCursorHeld() {
  try {
    if (!cursor.local.vis) return;
    const now = Date.now();
    if (now - (co._heldSentAt || 0) < 40) {
      if (!co._heldTimer) co._heldTimer = setTimeout(() => { co._heldTimer = null; try { broadcastCursorHeld(); } catch (e) { /* ignore */ } }, 45);
      return;
    }
    co._heldSentAt = now; co._heldTimer = null;
    sendCursorFrame(true, cursor.local.x, cursor.local.y);
  } catch (e) { /* ignore */ }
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
    window.addEventListener('resize', () => { try { refreshRemoteCursorRect(true); renderRemoteCursor(); } catch { /* ignore */ } });
    window.addEventListener('scroll', () => { try { refreshRemoteCursorRect(true); renderRemoteCursor(); } catch { /* ignore */ } }, true);
    document.addEventListener('fullscreenchange', () => { setTimeout(() => { try { refreshRemoteCursorRect(true); renderRemoteCursor(); } catch { /* ignore */ } }, 120); });
    document.addEventListener('webkitfullscreenchange', () => { setTimeout(() => { try { refreshRemoteCursorRect(true); renderRemoteCursor(); } catch { /* ignore */ } }, 120); });
    // The stage/canvas can change size without a window resize (fullscreen /
    // layout changes); keep the remote cursor aligned via ResizeObserver.
    try {
      const cv = document.getElementById('GameCanvas');
      if (cv && typeof ResizeObserver === 'function') new ResizeObserver(() => { try { refreshRemoteCursorRect(true); renderRemoteCursor(); } catch { /* ignore */ } }).observe(cv);
    } catch { /* ignore */ }
  } catch (e) { pushWarn('cursorInit: ' + (e.message || e)); }
}
// ---------------------------------------------------------------------------
// Round 25: mobile touch support. Cocos' native UI/mouse components listen to DOM
// mouse events on the canvas; touch devices do not reliably produce real mousedown/
// mousemove/mouseup pairs (and drags produce none until touchend). Translate touches on
// the GameCanvas into synthetic mouse events at the same client coordinates, suppress
// the raw touch stream (no double clicks, no page scroll/zoom/double-tap zoom), and let
// the existing native + co-op input paths handle taps, drags (PowerUps), planting and UI.
// ---------------------------------------------------------------------------
function installTouchBridge() {
  if (window.__coopTouchBridge) return;
  window.__coopTouchBridge = true;
  const findCanvas = () => document.getElementById('GameCanvas') || document.querySelector('#pz-stage canvas') || document.querySelector('canvas');
  let active = null, lastX = 0, lastY = 0, lastMoveAt = 0, moveTimer = 0, pendingMove = null, downTimer = 0;
  const synth = (type, x, y, buttons) => {
    try {
      const cv = findCanvas(); if (!cv) return;
      const ev = new MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, screenX: x, screenY: y, button: 0, buttons: buttons || 0 });
      cv.dispatchEvent(ev);
    } catch (e) { /* ignore */ }
  };
  const flushMove = () => {
    moveTimer = 0;
    const p = pendingMove; pendingMove = null;
    if (p && active) synth('mousemove', p.x, p.y, active.downFired ? 1 : 0);
  };
  const touchOnCanvas = (ev) => {
    try { const cv = findCanvas(); return !!(cv && ev && ev.target === cv); } catch (e) { return false; }
  };
  const fireTouchDown = () => {
    downTimer = 0;
    const a = active; if (!a || a.downFired) return;
    a.downFired = true;
    // Round 30: do NOT dispatch mousedown in the same task as the first mousemove. Cocos only
    // refreshes Mouse.mouseInL/C/LnC in Square.update() on the next frame; dispatching both in one
    // task made the tap hit the PREVIOUS cell (or nothing), so mobile planting/first tap was lost
    // until a second tap. 32ms lets one Cocos frame process the move before the down.
    synth('mousedown', lastX, lastY, 1);
    if (a.ended) {
      a.upTimer = setTimeout(() => {
        a.upTimer = 0;
        if (active === a) { synth('mousemove', a.endX == null ? lastX : a.endX, a.endY == null ? lastY : a.endY, 1); synth('mouseup', a.endX == null ? lastX : a.endX, a.endY == null ? lastY : a.endY, 0); active = null; }
      }, 30);
    }
  };
  const onStart = (ev) => {
    try {
      if (!touchOnCanvas(ev)) return;
      const t = ev.changedTouches && ev.changedTouches[0];
      if (!t) return;
      if (active) {
        let stillDown = false;
        try { for (const c of (ev.touches || [])) if (c.identifier === active.id) stillDown = true; } catch (e) { /* ignore */ }
        if (stillDown) { ev.preventDefault(); ev.stopImmediatePropagation(); return; }
        try { if (downTimer) clearTimeout(downTimer); if (moveTimer) clearTimeout(moveTimer); if (active.upTimer) clearTimeout(active.upTimer); } catch (e2) { /* ignore */ }
        downTimer = 0; moveTimer = 0; active = null;
      }
      ev.preventDefault(); ev.stopImmediatePropagation();
      active = { id: t.identifier, downFired: false, ended: false, upTimer: 0 };
      lastX = t.clientX; lastY = t.clientY; lastMoveAt = 0;
      synth('mousemove', lastX, lastY, 0);
      downTimer = setTimeout(fireTouchDown, 32);
    } catch (e) { /* ignore */ }
  };
  const onMove = (ev) => {
    try {
      if (!active) return;
      if (!touchOnCanvas(ev)) return;
      ev.preventDefault(); ev.stopImmediatePropagation();
      let t = null; for (const c of (ev.changedTouches || [])) if (c.identifier === active.id) t = c;
      if (!t) return;
      lastX = t.clientX; lastY = t.clientY;
      const now = performance.now();
      if (now - lastMoveAt >= 16) { lastMoveAt = now; synth('mousemove', lastX, lastY, active.downFired ? 1 : 0); }
      else { pendingMove = { x: lastX, y: lastY }; if (!moveTimer) moveTimer = setTimeout(flushMove, 16); }
    } catch (e) { /* ignore */ }
  };
  const onEnd = (ev) => {
    try {
      if (!active) return;
      let hit = false; for (const c of (ev.changedTouches || [])) if (c.identifier === active.id) { hit = true; lastX = c.clientX; lastY = c.clientY; }
      if (!hit) return;
      if (moveTimer) { clearTimeout(moveTimer); moveTimer = 0; }
      pendingMove = null;
      if (active.downFired) {
        if (touchOnCanvas(ev)) { ev.preventDefault(); ev.stopImmediatePropagation(); }
        if (active.upTimer) { clearTimeout(active.upTimer); active.upTimer = 0; }
        synth('mousemove', lastX, lastY, 1);
        synth('mouseup', lastX, lastY, 0);
        active = null;
      } else {
        if (touchOnCanvas(ev)) { ev.preventDefault(); ev.stopImmediatePropagation(); }
        active.ended = true; active.endX = lastX; active.endY = lastY;
      }
    } catch (e) { /* ignore */ }
  };
  window.addEventListener('blur', () => { try { if (downTimer) clearTimeout(downTimer); if (moveTimer) clearTimeout(moveTimer); if (active && active.upTimer) clearTimeout(active.upTimer); } catch (e) {} downTimer = 0; moveTimer = 0; active = null; });
  document.addEventListener('visibilitychange', () => { try { if (document.hidden && active) { if (downTimer) clearTimeout(downTimer); if (moveTimer) clearTimeout(moveTimer); if (active.upTimer) clearTimeout(active.upTimer); downTimer = 0; moveTimer = 0; active = null; } } catch (e) {} });
  window.addEventListener('touchstart', onStart, { capture: true, passive: false });
  window.addEventListener('touchmove', onMove, { capture: true, passive: false });
  window.addEventListener('touchend', onEnd, { capture: true, passive: false });
  window.addEventListener('touchcancel', onEnd, { capture: true, passive: false });
  window.addEventListener('gesturestart', (e) => { try { e.preventDefault(); } catch (err) { /* ignore */ } }, { passive: false });
  window.addEventListener('dblclick', (e) => { try { e.preventDefault(); } catch (err) { /* ignore */ } }, { passive: false });
  pushLog('patch', 'touch bridge installed (canvas touches -> synthetic mouse events; scroll/zoom suppressed)');
}
function guestPowerDomMove(fx, fy) {
  try {
    if (ROLE !== 'guest' || !state.frozen || !guestBattleActive()) return;
    const w = window.__coop || {};
    if (w._powerBy !== 'guest' || !w._powerPushed) return;
    const pf = powerupComp(); if (!pf || !(Number(pf.index) >= 0)) return;
    const nowM = Date.now();
    if (nowM - (co._powerMoveAt || 0) < 12) return;
    co._powerMoveAt = nowM;
    const ccx = getCC(); if (!ccx || !ccx.view || typeof ccx.view.getVisibleSize !== 'function') return;
    const vis = ccx.view.getVisibleSize();
    const wx = fx * vis.width, wy = (1 - fy) * vis.height;
    const prev = co._guestPowerLastW || { x: wx, y: wy };
    co._guestPowerLastW = { x: wx, y: wy };
    sendIntent('powerup', { action: 'move', wx: round2(wx), wy: round2(wy),
      l0wx: round2(prev.x), l0wy: round2(prev.y), l1wx: round2(wx), l1wy: round2(wy),
      l0x: 0, l0y: 0, l1x: 0, l1y: 0 });
  } catch (e) { /* ignore */ }
}
function onLocalPointerMove(ev) {
  try {
    // Perf (Round 24): pointermove can fire 60-120 times/s; never call querySelector or
    // getBoundingClientRect per event. Reuse the cached canvas rect (refreshed on
    // resize/scroll/fullscreen/ResizeObserver or every 800ms).
    const nowR = Date.now();
    let rect = cursor._rect;
    if (!(rect && rect.width > 0 && rect.height > 0 && nowR - (cursor._rectAt || 0) < 800)) {
      const canvas = cursor._canvas || (cursor._canvas = document.querySelector('canvas'));
      if (!canvas) return;
      rect = canvas.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0)) return;
      cursor._rect = { left: rect.left, top: rect.top, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom };
      cursor._rectAt = nowR;
    }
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
    // Round 24: stream pressed-guest PowerUps pointer drags directly from the DOM pointer
    // event. Relying on the native Mouse.onMouseMove hook missed drags in some loads (Toss
    // never crossed a zombie without the 28ms keepalive sampling a nonzero frame segment).
    guestPowerDomMove(x, y);
  } catch { /* ignore */ }
}
function scheduleCursorFlush() {
  if (cursor.timer) return;
  const wait = Math.max(0, (coarsePointer() ? 50 : 33) - (Date.now() - cursor.lastSentAt));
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
    const held = heldDescriptor(); cursor.local.held = held;
    const msg = { t: 'cursor', vis: !!vis, x: x != null ? round2(x * 1000) / 1000 : round2(cursor.local.x * 1000) / 1000, y: y != null ? round2(y * 1000) / 1000 : round2(cursor.local.y * 1000) / 1000, name: NAME, held: vis ? held : null };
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
    cursor.remote.held = sanitizeHeld(m.held);
    cursor.remote.updatedAt = Date.now();
    scheduleRemoteCursorRender();
  } catch { /* ignore */ }
}
function scheduleRemoteCursorRender() {
  if (cursor._raf) return;
  const run = () => { cursor._raf = 0; try { renderRemoteCursor(); } catch (e) { /* ignore */ } };
  cursor._raf = (typeof requestAnimationFrame === 'function') ? requestAnimationFrame(run) : setTimeout(run, 16);
}
function refreshRemoteCursorRect(force) {
  const now = Date.now();
  if (force || !cursor._rect || now - (cursor._rectAt || 0) > 800) {
    cursor._rect = canvasViewRect(); cursor._rectAt = now;
    const el = document.getElementById('coop-remote-cursor');
    const layer = document.getElementById('coop-cursor-layer');
    cursor._layerRect = layer ? layer.getBoundingClientRect() : null;
  }
}
function heldGlyph(h) {
  try {
    if (!h) return '';
    if (h.k === 'powerup') return ['🔥', '❄️', '🌀', '⚡', '🍒'][Number(h.i) | 0] || '✨';
    if (h.k === 'tool') return h.i === 'shovel' ? '🛠️' : (h.i === 'plantfood' ? '⚡' : (h.i === 'sniper' ? '🎯' : '🧰'));
    const pk = String(h.t ? heldPlantKey(h.t) : '').toLowerCase();
    const m = { sunflower: '🌻', twinsunflower: '🌻', peashooter: '🌱', repeater: '🌿', snowpea: '❄️', wallnut: '🌰', tallnut: '🌰', potatomine: '🥔', cherrybomb: '🍒', jalapeno: '🌶️', chomper: '🌺', squash: '🎃', puffsroom: '🍄', sunshroom: '🍄', fume: '☁️', cactus: '🌵', bonkchoy: '🥬', torchwood: '🔥', magnet: '🧲', icelettuce: '🥬' };
    return m[pk] || '🌿';
  } catch (e) { return '🌿'; }
}
function coarsePointer() {
  try { return !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches); } catch (e) { return false; }
}
// Round 27: mirror the peer's held plant as the ORIGINAL native placement ghost (the same
// visual prefab LnC.plantGhost() builds: Plants.loadPlantsInCard(...).plantDIS, idle pose,
// static pose, translucent). No custom DOM card/emoji tile. If the peer hovers a lawn cell
// while holding a seed packet, the ghost appears at that cell on our board too.
const remotePlantGhost = { key: '', type: '', l: -1, c: -1, node: null, token: 0 };
function destroyRemotePlantGhost() {
  remotePlantGhost.token++;
  remotePlantGhost.key = ''; remotePlantGhost.type = ''; remotePlantGhost.l = -1; remotePlantGhost.c = -1;
  const n = remotePlantGhost.node; remotePlantGhost.node = null;
  if (n) { try { if (n.isValid !== false) n.destroy(); } catch (e) { /* ignore */ } }
}
function positionRemotePlantGhost() {
  try {
    const n = remotePlantGhost.node; if (!n || n.isValid === false) return;
    const cc = getCC();
    const lnc = M.Square && M.Square.getLnC ? M.Square.getLnC(remotePlantGhost.l, remotePlantGhost.c) : null;
    // Round 35: mirror native LnC.plantGhost — at plantPoint world position
    // (+ currentPlantStartingHeight), on the ghost layer, with no alpha override. Keep the
    // node as a sibling (right after ghostPoint), NOT a child of ghostPoint: native host
    // plantGhost()/readIndex() calls ghostPoint.destroyAllChildren(), which used to delete the
    // remote preview as soon as the host lawn refreshed.
    if (lnc && lnc.ghostPoint) {
      let holder = null; try { holder = lnc.ghostPoint.parent || null; } catch (e0) { holder = null; }
      if (holder && n.parent !== holder) { try { n.parent = holder; } catch (e0) { /* ignore */ } }
      try { if (n.setLayerWithAllChildren) n.setLayerWithAllChildren(lnc.ghostPoint.layer); else n.layer = lnc.ghostPoint.layer; } catch (e0) { /* ignore */ }
      try { if (holder && n.parent === holder) { const gi = lnc.ghostPoint.getSiblingIndex(); if (n.getSiblingIndex() <= gi) n.setSiblingIndex(gi + 1); } } catch (e0) { /* ignore */ }
    }
    let wp = null;
    try { wp = (lnc && lnc.plantPoint && lnc.plantPoint.worldPosition) || (lnc && lnc.node && lnc.node.worldPosition) || null; } catch (e) { wp = null; }
    if (!wp && M.Square && M.Square.getSquareWorldPosition) { const w = M.Square.getSquareWorldPosition(remotePlantGhost.l, remotePlantGhost.c); wp = { x: w.x, y: w.y, z: 0 }; }
    if (wp) {
      let yy = wp.y;
      try { if (M.component && M.component.currentPlantStartingHeight) yy += Number(M.component.currentPlantStartingHeight) || 0; } catch (e0) { /* ignore */ }
      n.worldPosition = new cc.Vec3(wp.x, yy, wp.z || 0);
    }
  } catch (e) { /* ignore */ }
}
function updateRemotePlantGhost(c) {
  try {
    let h = c && c.vis ? c.held : null;
    if (h && h.k !== 'card') h = null;
    if (!h || !state.ready || sceneName() !== 'inGameScene' || state.ended || !h.t) {
      if (remotePlantGhost.node || remotePlantGhost.key) destroyRemotePlantGhost();
      return;
    }
    const cc = getCC();
    const vis = cc.view.getVisibleSize();
    const wx = Math.max(0, Math.min(1, c.x)) * vis.width;
    const wy = (1 - Math.max(0, Math.min(1, c.y))) * vis.height;
    let l = -1, col = -1;
    try { l = M.Square.judgeLIndex(wy); col = M.Square.judgeCIndex(wx); } catch (e) { l = -1; col = -1; }
    if (!(l >= 0 && l <= 4 && col >= 0 && col <= 8)) {
      if (remotePlantGhost.node || remotePlantGhost.key) destroyRemotePlantGhost();
      return;
    }
    const key = String(h.t) + '|' + l + '|' + col;
    if (key === remotePlantGhost.key) { positionRemotePlantGhost(); return; }
    if (remotePlantGhost.type === String(h.t) && remotePlantGhost.node && remotePlantGhost.node.isValid !== false) {
      remotePlantGhost.key = key; remotePlantGhost.l = l; remotePlantGhost.c = col;
      positionRemotePlantGhost();
      return;
    }
    destroyRemotePlantGhost();
    remotePlantGhost.key = key; remotePlantGhost.type = String(h.t); remotePlantGhost.l = l; remotePlantGhost.c = col;
    const token = remotePlantGhost.token;
    Promise.resolve().then(async () => {
      const P = M.Plants;
      if (!P || typeof P.getPlantEnumWithPropByPlantTypes !== 'function' || typeof P.loadPlantsInCard !== 'function') return;
      const en = P.getPlantEnumWithPropByPlantTypes(h.t);
      if (!en) return;
      const spf = en.spf || {};
      let loaded = null;
      try { loaded = await P.loadPlantsInCard(en.id, false, spf.RES); } catch (e) { loaded = null; }
      if (!loaded || !loaded.plantDIS) return;
      if (token !== remotePlantGhost.token) return;
      const D = cc.instantiate(loaded.plantDIS);
      const lnc0 = M.Square && M.Square.getLnC ? M.Square.getLnC(remotePlantGhost.l, remotePlantGhost.c) : null;
      const holder = (lnc0 && lnc0.ghostPoint && lnc0.ghostPoint.parent) || (M.Square && M.Square.plantghostLayer) || cc.find('Canvas/LawnCommon') || cc.find('Canvas');
      if (!holder) { try { D.destroy(); } catch (e) { /* ignore */ } return; }
      D.parent = holder;
      const ac = (M.AnimationController && D.getComponent(M.AnimationController)) || D.getComponent('AnimationController');
      if (ac) {
        try {
          ac.playIdle(0, 0);
          ac.timeScale = 0; ac.selfFixTimeScale = true;
          ac.readCostumeByType(h.t);
          // Round 35: no artificial alpha tint — native LnC.plantGhost uses the same display
          // prefab with playIdle/timeScale 0 and no color override, so the host preview now
          // matches what the guest sees in its own native placement ghost.
        } catch (e) { /* ignore */ }
      }
      remotePlantGhost.node = D;
      positionRemotePlantGhost();
      try { pushLog('ghost', 'native plant ghost shown type=' + h.t + ' l=' + l + ' c=' + col); } catch (e) { /* ignore */ }
    }).catch(() => {});
  } catch (e) { /* ignore */ }
}
function remotePlantGhostInfo() {
  try {
    const n = remotePlantGhost.node;
    return { key: remotePlantGhost.key, type: remotePlantGhost.type, l: remotePlantGhost.l, c: remotePlantGhost.c, active: !!(n && n.isValid !== false && n.parent), uuid: n && n.uuid ? String(n.uuid).slice(0, 18) : null };
  } catch (e) { return { key: '', active: false }; }
}
function renderRemoteCursor() {
  const el = document.getElementById('coop-remote-cursor'); if (!el) return;
  const c = cursor.remote;
  // A static remote cursor is only valid for a few seconds without pointer
  // updates (scene switches / disconnect hide it); this prevents a stale arrow
  // from the previous scene (e.g. hovering the watering can) from misleading.
  const stale = c.updatedAt ? (Date.now() - c.updatedAt > 8000) : false;
  if (!c.vis || stale || state.wsState !== 'open' || !state.paired) { if (el.style.display !== 'none') el.style.display = 'none'; if (remotePlantGhost.node) destroyRemotePlantGhost(); return; }
  const color = c.seat === 0 ? '#4caf50' : '#ff9800';
  if (el.style.display !== 'block') el.style.display = 'block';
  // Perf (Round 19): avoid forcing a layout read via getBoundingClientRect on every cursor
  // frame (30 Hz from the peer); cache the canvas/layer rect and position via transform.
  refreshRemoteCursorRect(false);
  const r = cursor._rect;
  if (!r) return;
  const lr = cursor._layerRect;
  const ox = lr ? lr.left : 0, oy = lr ? lr.top : 0;
  const px = r.left + Math.max(0, Math.min(1, c.x)) * r.width - ox;
  const py = r.top + Math.max(0, Math.min(1, c.y)) * r.height - oy;
  if (el.style.left !== '0px') el.style.left = '0px';
  if (el.style.top !== '0px') el.style.top = '0px';
  if (el.__tx !== Math.round(px) || el.__ty !== Math.round(py)) { el.__tx = Math.round(px); el.__ty = Math.round(py); el.style.transform = 'translate3d(' + Math.round(px) + 'px,' + Math.round(py) + 'px,0)'; }
  const arrow = el.__arrow || (el.__arrow = document.getElementById('coop-remote-cursor-arrow')); if (arrow && arrow.__fill !== color) { arrow.__fill = color; arrow.setAttribute('fill', color); }
  const label = el.__label || (el.__label = document.getElementById('coop-remote-cursor-label'));
  if (label) { const nm = c.name || ('P' + c.seat); if (label.__nm !== nm) { label.__nm = nm; label.textContent = nm; } if (label.__bg !== color) { label.__bg = color; label.style.background = color; } }
  // Round 27: peer's held plant uses the native placement ghost (see updateRemotePlantGhost).
  updateRemotePlantGhost(c);
}

// ---------------------------------------------------------------------------
// Round 4: heartbeat / connection status / offline overlay / toast
// ---------------------------------------------------------------------------
function peerDisplayName() { return pairNameSafe(); }
function notePeerMessage() {
  connState.lastPeerAt = Date.now();
  if (connState.offlineSince) {
    const wasOffline = connState.offlineSince;
    connState.offlineSince = 0;
    if (wasOffline) pushLog('conn', 'peer messages resumed');
  }
  // Round 15: receiving any data message proves the relay is forwarding from the other seat.
  // A `peer-joined` control frame can be lost (relay backpressure / reconnect ordering): the
  // guest then stayed `paired=false` showing "主机已离线，正在重连…" forever while the host
  // kept seeing the guest online and messages kept flowing. Recover the paired state from the
  // first peer data message and hide the stale offline overlay.
  try {
    if (!state.paired && wsOpen()) {
      state.paired = true; state.peerLeftAt = 0; connState.offlineSince = 0;
      pushLog('ws', 'paired restored from peer data message (' + ROLE + ')');
      if (ROLE === 'guest') {
        hideReenterButton();
        try { if (connState.overlayKind === 'guest-wait') hideOfflineOverlay(); } catch (e) { /* ignore */ }
        if (state.hostStartTs && (state.guestGameStarted || state.guestStarting)) { try { sendFrame({ t: 'resync-req', reason: 'guest-repaired' }); } catch (e) { /* ignore */ } }
        try { sendSceneAck(sceneState.hostInfo || { seq: 0 }); } catch (e) { /* ignore */ }
      } else if (ROLE === 'host') {
        hostIntentState.lastSeq = 0;
        connState.ignorePeerPause = false;
        if (connState.hostPaused) { try { setHostPaused(false, 'peer data message'); } catch (e) { /* ignore */ } }
        try { if (hostStartInfo && (state.hostStarted || state.hostChoosing)) { sendHostStart(true); hostTickSnapshot(true); sendSceneBroadcast(true); } } catch (e) { /* ignore */ }
      }
      updateHud();
      try { updateConnectionState(); } catch (e) { /* ignore */ }
    }
  } catch (e) { /* ignore */ }
}
function ensureToastEl() {
  if (document.getElementById('coop-toast')) return;
  const t = document.createElement('div');
  t.id = 'coop-toast';
  t.style.cssText = 'position:' + (shellMode ? 'absolute' : 'fixed') + ';left:50%;top:' + (shellMode ? '14px' : '70px') + ';transform:translateX(-50%);z-index:99994;pointer-events:none;padding:6px 16px;border-radius:8px;background:rgba(20,40,30,.88);color:#b9ffcf;border:1px solid #4caf50;font:13px system-ui,Segoe UI,sans-serif;text-shadow:0 1px 2px #000;display:none;white-space:nowrap;';
  appendStageChild(t);
}
let toastTimer = null;
function showToast(text, ms) {
  try {
    ensureToastEl();
    const t = document.getElementById('coop-toast'); if (!t) return;
    t.textContent = String(text); t.style.display = 'block';
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.style.display = 'none'; toastTimer = null; }, ms || 2200);
  } catch { /* ignore */ }
}
function ensureOfflineOverlay() {
  if (document.getElementById('coop-offline-overlay')) return document.getElementById('coop-offline-overlay');
  const o = document.createElement('div');
  o.id = 'coop-offline-overlay';
  o.style.cssText = 'position:' + (shellMode ? 'absolute' : 'fixed') + ';inset:0;z-index:99993;display:none;align-items:center;justify-content:center;background:rgba(0,0,0,.45);pointer-events:none;font-family:system-ui,Segoe UI,sans-serif;color:#fff;text-shadow:0 2px 6px #000;';
  const box = document.createElement('div');
  box.style.cssText = 'min-width:360px;max-width:80vw;padding:20px 26px;border-radius:14px;background:rgba(22,28,38,.94);border:1px solid #ff6b6b;box-shadow:0 12px 40px rgba(0,0,0,.6);text-align:center;pointer-events:auto;';
  const title = document.createElement('div');
  title.id = 'coop-offline-title'; title.style.cssText = 'font-size:22px;font-weight:700;color:#ffb3b3;margin-bottom:8px;';
  const sub = document.createElement('div');
  sub.id = 'coop-offline-sub'; sub.style.cssText = 'font-size:14px;opacity:.9;margin-bottom:14px;';
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;gap:10px;justify-content:center;';
  const cancel = document.createElement('button');
  cancel.id = 'coop-wait-cancel'; cancel.type = 'button'; cancel.textContent = '取消等待，继续单人';
  cancel.style.cssText = 'pointer-events:auto;display:none;font:13px system-ui;padding:6px 14px;border-radius:8px;border:1px solid #9cf;background:#243447;color:#cdf;cursor:pointer;';
  cancel.addEventListener('click', (e) => {
    e.stopPropagation();
    connState.ignorePeerPause = true; connState.hostPaused = false; co._hostPaused = false;
    hideOfflineOverlay();
    pushLog('conn', 'host cancelled wait -> continue solo');
    updateHud();
  });
  cancel.addEventListener('mousedown', (e) => e.stopPropagation());
  const back = document.createElement('button');
  back.id = 'coop-offline-back'; back.type = 'button'; back.textContent = '返回房间';
  back.style.cssText = 'pointer-events:auto;font:13px system-ui;padding:6px 14px;border-radius:8px;border:1px solid #fc9;background:#3a2a20;color:#ffd7ad;cursor:pointer;';
  back.addEventListener('click', (e) => { e.stopPropagation(); returnToLobby(); });
  back.addEventListener('mousedown', (e) => e.stopPropagation());
  row.appendChild(cancel); row.appendChild(back);
  box.appendChild(title); box.appendChild(sub); box.appendChild(row);
  o.appendChild(box);
  o.addEventListener('mousedown', (e) => e.stopPropagation());
  o.addEventListener('click', (e) => e.stopPropagation());
  appendStageChild(o);
  return o;
}
function showOfflineOverlay(kind, titleText, subTextStr, opts) {
  try {
    const o = ensureOfflineOverlay();
    const wasVisible = o.style.display === 'flex' && connState.overlayKind === kind;
    connState.overlayKind = kind;
    o.style.display = 'flex';
    const title = document.getElementById('coop-offline-title');
    const sub = document.getElementById('coop-offline-sub');
    if (title) title.textContent = titleText;
    if (sub) sub.textContent = subTextStr;
    const cancel = document.getElementById('coop-wait-cancel');
    if (cancel) cancel.style.display = (kind === 'host-wait' && !opts?.noCancel) ? 'inline-block' : 'none';
    const back = document.getElementById('coop-offline-back');
    if (back) back.style.display = (opts && opts.returnBtn === false && kind === 'host-wait') ? 'none' : 'inline-block';
    const p = o.firstElementChild;
    if (p) p.style.borderColor = kind === 'host-wait' ? '#ffc107' : (kind === 'room-closed' ? '#f44336' : '#ff9800');
    if (!wasVisible) pushLog('conn', 'overlay ' + kind);
    void wasVisible;
  } catch { /* ignore */ }
}
function hideOfflineOverlay() {
  try {
    const o = document.getElementById('coop-offline-overlay');
    if (o && o.style.display !== 'none') o.style.display = 'none';
    connState.overlayKind = null;
  } catch { /* ignore */ }
}
function overlayIsVisible() {
  try { const o = document.getElementById('coop-offline-overlay'); return !!(o && o.style.display === 'flex'); } catch { return false; }
}
// Host pauses its authoritative simulation while the guest is offline (same guard style as the
// guest's frozen flag): Character.update & levelController.update return early, rendering/UI keep running.
function setHostPaused(v, reason) {
  if (ROLE !== 'host') return;
  const nv = !!v;
  if (connState.hostPaused === nv) return;
  connState.hostPaused = nv; co._hostPaused = nv;
  state.hostPaused = nv;
  if (nv) { try { abortHostGuestPower('host-paused' + (reason ? ':' + reason : '')); } catch (e) { /* ignore */ } }
  pushLog('conn', (nv ? 'HOST PAUSED' : 'HOST RESUMED') + (reason ? ' (' + reason + ')' : ''));
  updateHud();
}
function sendPingTick() {
  try {
    if (!wsOpen()) return;
    const now = Date.now();
    if (now - connState.lastPingAt < PING_MS) return;
    connState.lastPingAt = now; connState.pings++;
    sendFrame({ t: 'ping', ts: now });
  } catch { /* ignore */ }
}
function handlePing(m) {
  try { sendFrame({ t: 'pong', ts: Number(m.ts) || 0 }); } catch { /* ignore */ }
}
function handlePong(m) {
  try {
    connState.pongs++;
    const ts = Number(m.ts);
    if (Number.isFinite(ts) && ts > 0) {
      const rtt = Math.max(0, Math.min(9999, Date.now() - ts));
      connState.rttMs = connState.rttMs == null ? rtt : Math.round(connState.rttMs * 0.6 + rtt * 0.4);
    }
  } catch { /* ignore */ }
}
function connectionStatusNow() {
  if (!wsOpen()) return 'reconnecting';
  if (!state.paired) return 'waiting';
  const age = Date.now() - (connState.lastPeerAt || 0);
  if (connState.lastPeerAt && age > PEER_OFFLINE_MS) return 'offline';
  if (connState.lastPeerAt && age > PEER_UNSTABLE_MS) return 'unstable';
  return 'ok';
}
function onlineInGame() {
  try {
    return sceneName() === 'inGameScene' && !!(lc());
  } catch { return false; }
}
// Re-evaluated every watcher tick (250ms): heartbeat health, host pause + overlays, reconnect resync.
function updateConnectionState() {
  try {
    const st = connectionStatusNow();
    const prev = connState.status;
    connState.status = st;
    const now = Date.now();
    if (st === 'offline' && !connState.offlineSince) connState.offlineSince = now;
    if (st === 'ok') connState.offlineSince = 0;
    // A peer-left control frame sets paired=false immediately; treat as offline too.
    const effectivelyOffline = st === 'offline' || st === 'reconnecting' || (!state.paired && state.peerLeftAt && wsOpen());
    if (ROLE === 'host') {
      if (effectivelyOffline && !connState.ignorePeerPause && (state.hostStarted || state.hostChoosing)) {
        if (!connState.hostPaused) setHostPaused(true, 'peer offline (' + st + ')');
      }
      if (connState.hostPaused && onlineInGame()) {
        const since = state.peerLeftAt || connState.offlineSince || now;
        const secs = Math.max(0, Math.floor((now - since) / 1000));
        showOfflineOverlay('host-wait', '队友已掉线，已暂停等待重连', `等待队友 ${pairNameSafe()} 重连… 已等待 ${secs}s`, { returnBtn: true });
      } else if (connState.overlayKind === 'host-wait' && !connState.hostPaused) {
        hideOfflineOverlay();
      }
      // Host: when the guest comes back online (paired & ok), un-pause and push a full resync.
      if (connState.hostPaused && state.paired && st === 'ok' && !connState.ignorePeerPause) {
        setHostPaused(false, 'peer recovered');
        hideOfflineOverlay();
      }
      if (state.paired && st === 'ok' && prev !== 'ok' && (state.hostStarted || state.hostChoosing || state.guestGameStarted)) {
        // peer recovered from unstable/offline: full-state resync (guest may have missed frames)
        if (prev === 'offline' || prev === 'reconnecting') sendResync('peer-recovered');
      }
    } else {
      if (effectivelyOffline) {
        if (state.hostClosed) {
          showOfflineOverlay('room-closed', '房间已关闭或主机已离开', '可以返回房间重新创建或加入。', { returnBtn: true });
        } else if (connState.overlayKind !== 'room-closed') {
          const secs = Math.floor(((connState.offlineSince || state.peerLeftAt || now) && (now - (connState.offlineSince || state.peerLeftAt || now))) / 1000);
          showOfflineOverlay('guest-wait', '主机已离线，正在重连…', `等待主机 ${pairNameSafe()} 恢复… 已等待 ${Math.max(0, secs)}s`, { returnBtn: true });
        }
      } else if (st === 'ok' && prev !== 'ok' && connState.overlayKind === 'guest-wait') {
        hideOfflineOverlay();
      } else if (st === 'ok' && connState.overlayKind === 'guest-wait') {
        hideOfflineOverlay();
      }
    }
    if (st !== prev) { pushLog('conn', 'status ' + prev + ' -> ' + st); updateHud(); }
  } catch (e) { /* ignore */ }
}
function pairNameSafe() { try { return connState.peerName || NAMES[1 - SEAT] || ('P' + (1 - SEAT)); } catch { return NAMES[1 - SEAT] || ('P' + (1 - SEAT)); } }

// ---------------------------------------------------------------------------
// Round 4: room save (host-authoritative, server-persisted per room)
// Save blob: { v:1, room, game:'pvz2-gardendless', hostName, pp:<PvZ2_PlayerProperties JSON string>,
//              settings:{Language:1, PlayerIndex:0}, free:true, savedAt }
// ---------------------------------------------------------------------------
function waitInitialRoomSave(ms) {
  return new Promise((res) => {
    if (roomSaveBoot.received) return res(true);
    let done = false;
    const t = setTimeout(() => { if (done) return; done = true; res(false); }, ms);
    roomSaveBoot.waiters.push(() => { if (done) return; done = true; clearTimeout(t); res(true); });
  });
}
function notifyRoomSaveBoot() { for (const fn of roomSaveBoot.waiters.splice(0)) { try { fn(); } catch { /* ignore */ } } }
function parseSavePP(data) {
  try { if (typeof data === 'string') { const p = JSON.parse(data); return ''; } } catch { /* not a bare pp string */ }
  try { return data && typeof data.pp === 'string' ? data.pp : ''; } catch { return ''; }
}
function utf8Bytes(s) { try { return new TextEncoder().encode(s).length; } catch { return s.length; } }
// Round 6: normal progression saves only (no forced all-world unlock / no free
// coin/gem boost). saveSchema 2 marks a normalized normal-progression room save.
const SAVE_SCHEMA = 2;
function buildHostSaveData() {
  const pp = (() => { try { return localStorage.getItem(SAVE_KEY) || ''; } catch { return ''; } })();
  return { v: 1, room: ROOM, game: 'pvz2-gardendless', hostName: NAMES[0] || 'Host', pp, settings: { Language: 1, PlayerIndex: 0 }, free: false, saveSchema: SAVE_SCHEMA, progression: 'normal', savedAt: Date.now() };
}
function localPPArr() {
  try { const a = JSON.parse(localStorage.getItem(SAVE_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch { return []; }
}
// Signature of the old coop.js "free save" patch (all features/tutorials forced
// on, every world unlocked, coin/gem boosted). Used once to migrate legacy
// browser saves off the forced all-unlocked state.
function localForcedFree(pp) {
  try {
    if (!pp || typeof pp !== 'object') return false;
    const f = pp.features || {}, t = pp.tutorial || {};
    const feats = ['feature_lod', 'feature_zengarden', 'feature_almanac', 'feature_coins', 'feature_worldmap', 'feature_worldkeys', 'feature_plantfood', 'feature_powerup', 'feature_store'];
    if (!feats.every(k => f[k] === true)) return false;
    const tks = ['plantfood', 'worldmap', 'worldkey', 'almanac_open', 'almanac_intro', 'zengarden_open', 'zengarden_intro', 'store_open', 'store_intro'];
    if (!tks.every(k => t[k] === true)) return false;
    const wp = pp.worldProps || {};
    for (let i = 0; i < 20; i++) { const w = wp[i] || wp[String(i)]; if (!w || w.unlocked !== true) return false; }
    return Number(pp.coin) >= 20000 && Number(pp.gem) >= 300;
  } catch { return false; }
}
// Round 6 normal-progression baseline for co-op rooms: the tutorial is treated
// as completed (so the shared co-op menus are available) and ONLY the starting
// Egypt day 1 is unlocked; every other world/day stays locked and unlocks by
// completing levels through the game's own progression. Coins/gems are not
// boosted (a fresh save keeps the game's 0/0 defaults; a migrated save keeps
// the player's existing inventory/plants but loses the forced level unlocks).
const BASELINE_FEATURES = { feature_lod: true, feature_zengarden: true, feature_almanac: true, feature_coins: true, feature_worldmap: true, feature_worldkeys: true, feature_plantfood: true, feature_powerup: true, feature_store: true };
const BASELINE_TUTORIAL = { plantfood: true, worldmap: true, worldkey: true, almanac_open: true, almanac_intro: true, zengarden_open: true, zengarden_intro: true, store_open: true, store_intro: true, premium_light_up: true, premium_bring_out: true, premium_unlock: true };
function applyCoopProgressionBaseline(pp) {
  if (!pp || typeof pp !== 'object') return pp;
  try {
    pp.forceLevel = '';
    pp.features = Object.assign({}, pp.features || {}, BASELINE_FEATURES);
    pp.tutorial = Object.assign({}, pp.tutorial || {}, BASELINE_TUTORIAL);
    pp.levelProps = pp.levelProps || {};
    for (const k of Object.keys(pp.levelProps)) {
      const cur = pp.levelProps[k] || {};
      const progress = /^tutorial/.test(k) ? 4 : (/^egypt1$/.test(k) ? 1 : 0);
      pp.levelProps[k] = Object.assign({}, cur, { progress });
    }
    for (const k of ['tutorial1', 'tutorial2', 'tutorial3', 'tutorial4']) pp.levelProps[k] = Object.assign({}, pp.levelProps[k] || {}, { progress: 4 });
    pp.levelProps.egypt1 = Object.assign({}, pp.levelProps.egypt1 || {}, { progress: 1 });
    pp.worldProps = pp.worldProps || {};
    for (let i = 0; i < 28; i++) {
      const cur = pp.worldProps[i] || {};
      pp.worldProps[i] = Object.assign({}, cur, { unlocked: i === 1, viewed: i === 1 });
    }
    pp.worldProps.currentWM = 1; // Egypt is the only unlocked world
    pp.worldProps.worldChooserPos = 0;
  } catch { /* ignore */ }
  return pp;
}
function writeLocalSaveArray(arr) {
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(arr)); return true; } catch { return false; }
}
// Create the game's own default "New Player" save, then apply the co-op
// post-tutorial baseline (only Egypt day 1 unlocked; no currency boost).
function createFreshNormalLocalSave() {
  try { localStorage.removeItem(SAVE_KEY); } catch { /* ignore */ }
  const APP = M.AllPlayerProperties;
  co._applyingRoomSave = true;
  try {
    if (APP && typeof APP.getPlayer === 'function') {
      APP.getPlayer(0, false);
      const pp = APP.currentPlayer || (localPPArr()[0] || null);
      if (pp) applyCoopProgressionBaseline(pp);
      if (typeof APP.savePP === 'function') APP.savePP();
    }
  } catch (e) { pushWarn('fresh normal save: ' + (e.message || e)); }
  finally { co._applyingRoomSave = false; }
  try { localStorage.setItem('PvZ2_Coop_SaveSchema', String(SAVE_SCHEMA)); } catch { /* ignore */ }
}
// One-time migration of the local browser save:
//  - legacy forced-free save: keep its inventory/plants, reset level/world
//    unlocks to the normal Egypt-1 baseline (no more all-unlocked).
//  - missing save: create the game's default fresh normal save + baseline.
function normalizeLocalSaveSchema() {
  let marker = null; try { marker = localStorage.getItem('PvZ2_Coop_SaveSchema'); } catch { /* ignore */ }
  const arr = localPPArr();
  if (!arr.length) { createFreshNormalLocalSave(); pushLog('save', 'created fresh normal default save (Egypt1 unlocked, tutorial complete)'); return true; }
  if (localForcedFree(arr[0])) {
    applyCoopProgressionBaseline(arr[0]);
    writeLocalSaveArray(arr);
    try { localStorage.setItem('PvZ2_Coop_SaveSchema', String(SAVE_SCHEMA)); } catch { /* ignore */ }
    pushLog('save', 'normalized legacy forced-free local save -> normal progression (Egypt1 only)');
    return true;
  }
  if (marker !== String(SAVE_SCHEMA)) {
    // Fresh game default from an older version (never played): apply baseline
    // so the room starts at the co-op Egypt starting point, not the tutorial.
    const pp = arr[0];
    const freshDefault = pp && Number(pp.coin || 0) === 0 && Number(pp.gem || 0) === 0 && pp.forceLevel === 'tutorial1';
    if (freshDefault) { applyCoopProgressionBaseline(pp); writeLocalSaveArray(arr); pushLog('save', 'fresh default save -> co-op Egypt1 baseline'); }
    try { localStorage.setItem('PvZ2_Coop_SaveSchema', String(SAVE_SCHEMA)); } catch { /* ignore */ }
    return true;
  }
  return false;
}
// Legacy room save (free:true): keep the player's stored profile (plants,
// inventory, name) but strip the forced all-unlocked progression before use.
function normalizeLegacyRoomSaveData(data) {
  try {
    const ppStr = parseSavePP(data);
    if (!ppStr) return false;
    const parsed = JSON.parse(ppStr);
    if (!Array.isArray(parsed) || !parsed.length || !parsed[0] || typeof parsed[0] !== 'object') return false;
    applyCoopProgressionBaseline(parsed[0]);
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(parsed)); } catch { /* ignore */ }
    try { localStorage.setItem('PvZ2_Coop_SaveSchema', String(SAVE_SCHEMA)); } catch { /* ignore */ }
    return true;
  } catch { return false; }
}
function scheduleHostSave(reason) {
  if (ROLE !== 'host') return;
  if (saveState.bootPhase) return; // boot: room-save snapshot decides whether we load or create the save
  saveState.dirty = true;
  if (saveState.timer) clearTimeout(saveState.timer);
  saveState.timer = setTimeout(() => { saveState.timer = null; flushHostSave(reason || 'change'); }, SAVE_DEBOUNCE_MS);
}
function flushHostSave(reason) {
  if (ROLE !== 'host') return false;
  if (saveState.bootPhase) return false;
  if (!wsOpen()) { saveState.dirty = true; return false; }
  saveState.dirty = false;
  const data = buildHostSaveData();
  if (!data.pp) { return false; }
  const bytes = utf8Bytes(data.pp) + 260;
  if (bytes > SAVE_MAX_BYTES) {
    saveState.error = 'save-too-large';
    pushWarn('room save too large: ' + bytes + ' bytes');
    updateHud();
    return false;
  }
  saveState.pending = true; saveState.lastSentAt = Date.now(); saveState.bytes = bytes; saveState.revisions++;
  saveState.error = null;
  const ok = sendFrame({ t: 'save', data, rev: saveState.ackRev || 0 });
  if (!ok) { saveState.dirty = true; saveState.pending = false; return false; }
  saveState.lastPP = data.pp;
  pushLog('save', 'host save sent rev=' + (saveState.ackRev || 0) + ' bytes=' + bytes + (reason ? ' (' + reason + ')' : ''));
  updateHud();
  return true;
}
function flushHostSaveSync(reason) {
  if (ROLE !== 'host') return;
  try {
    if (saveState.timer) { clearTimeout(saveState.timer); saveState.timer = null; }
    if (!saveState.dirty && saveState.pending) return;
    flushHostSave(reason || 'pagehide');
  } catch { /* ignore */ }
}
function installSaveHooks() {
  const APP = M.AllPlayerProperties;
  if (!APP || typeof APP.savePP !== 'function' || APP.__coopSaveWrapped) return;
  const orig = APP.savePP;
  APP.savePP = function () {
    try {
      const w = window.__coop;
      if (w && w.role === 'guest') {
        // Guest never persists its own save (even while applying a room-save): in the
        // same browser profile both tabs share localStorage, and a guest game's
        // getPlayer()->savePP() round-trip rewrote the PP string, which the host's
        // storage-diff watcher saw as a new save -> endless save ping-pong.
        state.suppressedGuestSaves = (state.suppressedGuestSaves || 0) + 1;
        return undefined;
      }
    } catch { /* ignore */ }
    const r = orig.apply(this, arguments);
    try {
      if (ROLE === 'host' && !co._applyingRoomSave && !saveState.applying) scheduleHostSave('savePP');
    } catch { /* ignore */ }
    return r;
  };
  APP.__coopSaveWrapped = true;
  pushLog('patch', 'AllPlayerProperties.savePP wrapped (host -> room-save; guest suppressed)');
}
// Round 9: default game audio volume 50% (music + SFX). PvZ2 settings default to 100%;
// apply once per browser storage namespace after the game modules are loaded, then leave
// the player's own in-game volume slider changes alone (marker stays set).
async function applyDefaultVolume50() {
  try {
    if (localStorage.getItem('PvZ2_Coop_Volume50_Applied') === '1') return;
    const SC = await imp('SoundsController');
    const SW = await imp('SettingWindow');
    if (SC && SC.MusicController) { try { SC.MusicController.MusicVolume = 0.5; if (typeof SC.MusicController.setMusicVolume === 'function') SC.MusicController.setMusicVolume(0.5); } catch (e) { /* ignore */ } }
    if (SC && SC.SoundFXController) { try { SC.SoundFXController.SoundFXVolume = 0.5; if (typeof SC.SoundFXController.setSoundFxVolume === 'function') SC.SoundFXController.setSoundFxVolume(0.5); } catch (e) { /* ignore */ } }
    const SettingCls = SW && SW.Setting;
    let cs = null;
    try { cs = SettingCls && SettingCls.currentSetting; } catch (e) { cs = null; }
    if (cs) { cs.MusicVolume = 0.5; cs.SFXVolume = 0.5; }
    if (SettingCls && typeof SettingCls.saveSettings === 'function') { try { SettingCls.saveSettings(); } catch (e) { /* ignore */ } }
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') || {};
    s.MusicVolume = 0.5; s.SFXVolume = 0.5;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
    localStorage.setItem('PvZ2_Coop_Volume50_Applied', '1');
    state.volume = 0.5;
    pushLog('audio', 'default volume set to 50% (music + sfx)');
  } catch (e) { pushWarn('applyDefaultVolume50: ' + (e.message || e)); }
}
// Round 12: co-op is played in two side-by-side windows. The game's AutoPause pauses itself
// whenever the window loses focus (clicking the other player's window) and opens a local
// PauseScreen; force AutoPause off at boot so focus changes never pause one side only.
async function applyCoopRuntimeSettings() {
  try {
    const SW = await imp('SettingWindow');
    const S = SW && SW.Setting;
    if (S) {
      try { S.AutoPause = false; } catch (e) { /* ignore */ }
      try { const cs = S.currentSetting; if (cs) cs.AutoPause = false; } catch (e) { /* ignore */ }
      try { if (typeof S.saveSettings === 'function') S.saveSettings(); } catch (e) { /* ignore */ }
    }
    const st = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') || {};
    if (st.AutoPause !== false) { st.AutoPause = false; localStorage.setItem(SETTINGS_KEY, JSON.stringify(st)); }
  } catch (e) { /* ignore */ }
}
function ensureSettingsChinese() {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    s.Language = 1; s.PlayerIndex = 0;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
    try { if (M.Setting) M.Setting._currentSetting = null; } catch { /* ignore */ }
  } catch { /* ignore */ }
}
function patchFreeSaveData() {
  let arr;
  try { arr = JSON.parse(localStorage.getItem(SAVE_KEY) || '[]'); } catch { arr = []; }
  if (!Array.isArray(arr) || !arr.length) return false;
  for (const p of arr) {
    if (!p || typeof p !== 'object') continue;
    p.forceLevel = '';
    p.features = Object.assign({ feature_lod: false, feature_zengarden: false, feature_almanac: false, feature_coins: false, feature_worldmap: false, feature_worldkeys: false, feature_plantfood: false, feature_powerup: false, feature_store: false }, p.features || {}, {
      feature_lod: true, feature_zengarden: true, feature_almanac: true, feature_coins: true, feature_worldmap: true, feature_worldkeys: true, feature_plantfood: true, feature_powerup: true, feature_store: true,
    });
    p.tutorial = Object.assign({}, p.tutorial || {}, {
      plantfood: true, worldmap: true, worldkey: true, almanac_open: true, almanac_intro: true,
      zengarden_open: true, zengarden_intro: true, store_open: true, store_intro: true,
      premium_light_up: true, premium_bring_out: true, premium_unlock: true,
    });
    p.levelProps = p.levelProps || {};
    for (const w of (levelCatalog?.worlds || FALLBACK_CATALOG.worlds)) {
      for (const d of (w.days || [])) {
        const id = w.id + d; const cur = p.levelProps[id] || {};
        if (!(Number(cur.progress) >= 3)) p.levelProps[id] = Object.assign({}, cur, { progress: 3 });
      }
    }
    for (let i = 1; i <= 4; i++) { const id = 'tutorial' + i; const cur = p.levelProps[id] || {}; p.levelProps[id] = Object.assign({}, cur, { progress: Math.max(Number(cur.progress) || 0, 3) }); }
    p.worldProps = p.worldProps || {};
    for (let i = 0; i < 28; i++) {
      const cur = p.worldProps[i] || {};
      p.worldProps[i] = Object.assign({ unlocked: false, viewed: false, wmx: 0 }, cur, { unlocked: true, viewed: true });
    }
    p.worldProps.currentWM = 1; // worldMapScene.start -> Egypt world directly (tutorial.worldmap/key already true)
    p.worldProps.worldChooserPos = 0;
    p.coin = Math.max(Number(p.coin) || 0, 20000);
    p.gem = Math.max(Number(p.gem) || 0, 300);
    p.ticket = Math.max(Number(p.ticket) || 0, 10);
    p.worldkey = Math.max(Number(p.worldkey) || 0, 5);
  }
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(arr)); } catch { /* ignore */ }
  return true;
}
// Re-enter the current menu scene after the player data changed so all UI reads the new save.
// mainScene needs no reload (name/Play read currentPlayer live); in-game/award are mirrored by
// snapshots or read the save on entry. worldMap/store reloads are serialized & debounced so
// they never race a host-scene follow or a switchWM tween.
// In-place UI refresh after a room-save was applied: updates the currency HUD components and
// store commodity sold-out flags. No scene reloads are issued (reloading a menu scene while a
// host-scene follow or switchWM tween is in flight caused engine loadScene races).
function refreshSaveUi(reason) {
  try {
    const pp = M.AllPlayerProperties?.currentPlayer; if (!pp) return;
    const prev = co._applyingRoomSave; co._applyingRoomSave = true;
    try {
      const setVal = (comp, v) => {
        try {
          // The static .component can still point at a destroyed HUD from the previous scene;
          // writing .value on it would touch its destroyed label node.
          if (!comp || !comp.node || !comp.node.isValid || !comp.node.activeInHierarchy) return;
          if (typeof v !== 'number') return;
          if ('value' in comp) comp.value = v; else if (typeof comp.setValue === 'function') comp.setValue(v);
        } catch { /* ignore */ }
      };
      setVal(M.CoinCount?.component, pp.coin);
      setVal(M.GemCount?.component, pp.gem);
      setVal(M.TicketCount?.component, pp.ticket);
      // Store: mark commodities of already-owned plants/upgrades as sold out.
      const SC = (() => { try { return cc.js.getClassByName('StoreCommodity'); } catch { return null; } })();
      const st = M.Store?.component;
      if (SC && st && st.node) {
        const upOk = (name) => { try { const u = M.AllPlayerProperties?.getUpgradeProgressByID ? M.AllPlayerProperties.getUpgradeProgressByID(name) : ((pp.player_upgrades || [])[Number(name)]); return !!(u && Number(u.progress) > 0); } catch { return false; } };
        const walk = (n) => { if (!n) return; try { const c = n.getComponent(SC); if (c && c.currentCommodity) { const d = c.currentCommodity; if ((d.CommodityType === 'plant' && (pp.plantProps || {})[d.CommodityName] && pp.plantProps[d.CommodityName].progress > 0) || (d.CommodityType === 'upgrade' && upOk(d.CommodityName))) c.soldout = true; } } catch { /* ignore */ } (n.children || []).forEach(walk); };
        walk(st.node);
        if (sceneName() === 'storeScene') {
          const mapTab = { Plants: 'switchToPlants', Upgrades: 'switchToUpgrades', Coin: 'switchToCoin', Gem: 'switchToGem', Zen: 'switchToZen', Costume: 'switchToCostume' };
          const fn = mapTab[st.__coopTab]; if (fn && typeof st[fn] === 'function' && !st.waiting) { try { st[fn](); } catch (e) { /* ignore */ } }
        }
      }
    } finally { co._applyingRoomSave = prev; }
    pushLog('save', 'save UI refreshed in place (' + (reason || 'save') + ')');
  } catch (e) { pushWarn('refreshSaveUi: ' + (e.message || e)); }
}
let gardenRefreshTimer = null, gardenRefreshBusy = false;
function scheduleGuestGardenRefresh() {
  if (ROLE !== 'guest') return;
  if (sceneName() !== 'zenGardenScene') return;
  if (gardenRefreshTimer) return;
  gardenRefreshTimer = setTimeout(async () => {
    gardenRefreshTimer = null;
    if (gardenRefreshBusy) return;
    if (sceneName() !== 'zenGardenScene' || !M.KeyListener) return;
    gardenRefreshBusy = true;
    try {
      await waitTweenOk(3000).catch(() => {});
      if (sceneName() !== 'zenGardenScene') return;
      if (typeof M.KeyListener.GoToZenGarden === 'function') await M.KeyListener.GoToZenGarden();
      await guestWaitScene('zenGardenScene', 12000);
      pushLog('scene', 'guest refreshed zenGarden after room-save');
    } catch { /* ignore */ } finally { gardenRefreshBusy = false; }
  }, 450);
}
async function refreshMenuSceneAfterSave(reason) { refreshSaveUi(reason); scheduleGuestGardenRefresh(); }
// Apply a server-normalized save blob to local storage + in-memory player, then refresh menu UI.
async function applyRoomSaveToGame(data, rev, opts) {
  try {
    if (!data) return false;
    const ppStr = parseSavePP(data);
    if (!ppStr) { pushWarn('room-save without pp'); return false; }
    const revNum = Number(rev) || 0;
    let cur = ''; try { cur = localStorage.getItem(SAVE_KEY) || ''; } catch { /* ignore */ }
    if (revNum && revNum <= (saveState.appliedRev || 0) && cur === ppStr) { return false; }
    const changed = cur !== ppStr;
    co._applyingRoomSave = true; saveState.applying = true;
    try {
      if (changed) { try { localStorage.setItem(SAVE_KEY, ppStr); } catch (e) { pushWarn('room-save write: ' + (e.message || e)); } }
      if (data.settings && typeof data.settings === 'object') {
        try { const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'); s.PlayerIndex = 0; if (!state.manualLang) s.Language = 1; localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* ignore */ }
        try { if (M.Setting) M.Setting._currentSetting = null; } catch { /* ignore */ }
      }
      // Re-initialise the in-memory player from the (now authoritative) storage; the wrapped
      // savePP is bypassed by _applyingRoomSave so this does not echo back to the relay.
      try { if (M.AllPlayerProperties && typeof M.AllPlayerProperties.getPlayer === 'function') M.AllPlayerProperties.getPlayer(0, false); } catch (e) { pushWarn('getPlayer after save: ' + (e.message || e)); }
      // The game's getPlayer re-initialisation may normalise/re-serialise the array;
      // restore the exact host-authored blob so shared localStorage stops oscillating.
      try { if (localStorage.getItem(SAVE_KEY) !== ppStr) localStorage.setItem(SAVE_KEY, ppStr); } catch { /* ignore */ }
      saveState.lastPP = ppStr;
      saveState.appliedRev = Math.max(saveState.appliedRev || 0, revNum);
      saveState.ackRev = Math.max(saveState.ackRev || 0, revNum);
      if (ROLE === 'guest') saveState.rev = saveState.appliedRev; else saveState.rev = Math.max(saveState.rev || 0, revNum);
      saveState.lastSavedAt = Date.now();
      try { if (!state.manualLang) ensureSettingsChinese(); } catch { /* ignore */ }
    } finally { co._applyingRoomSave = false; saveState.applying = false; }
    pushLog('save', (ROLE === 'guest' ? 'applied room-save' : 'room-save ack') + ' rev=' + revNum + ' changed=' + changed + ' bytes=' + utf8Bytes(ppStr));
    if (ROLE === 'guest' && changed) { await refreshMenuSceneAfterSave('room-save'); }
    else if (ROLE === 'host' && opts && opts.refresh && changed) { await refreshMenuSceneAfterSave('host-boot-save'); }
    updateHud();
    return changed;
  } catch (e) { pushWarn('applyRoomSaveToGame: ' + (e.message || e)); return false; }
}
function onRoomSaveFrame(m) {
  try {
    const data = m.data; const rev = Number(m.rev) || 0;
    if (!roomSaveBoot.received) {
      roomSaveBoot.received = true; roomSaveBoot.data = data; roomSaveBoot.rev = rev;
      notifyRoomSaveBoot();
      return; // boot path consumes it (host applies / guest applies after mainScene is ready)
    }
    if (ROLE === 'host') {
      if (rev <= (saveState.ackRev || 0)) return;
      saveState.ackRev = rev; saveState.rev = rev; saveState.pending = false; saveState.lastAckAt = Date.now(); saveState.error = null;
      // If the server replaced our data with an older/different blob, keep host authoritative: re-save.
      if (saveState.dirty) scheduleHostSave('pending-after-ack');
      updateHud();
    } else {
      if (rev <= (saveState.appliedRev || 0)) return;
      void applyRoomSaveToGame(data, rev, { refresh: false });
    }
  } catch (e) { pushWarn('onRoomSaveFrame: ' + (e.message || e)); }
}
function onSaveErrorFrame(m) {
  try {
    const err = String(m.error || 'unknown');
    saveState.error = err; saveState.pending = false;
    pushWarn('save-error: ' + err);
    if (ROLE === 'host' && (err === 'persist-failed' || err === 'save-invalid') && (saveState.retries || 0) < 3) {
      saveState.retries = (saveState.retries || 0) + 1; saveState.dirty = true;
      setTimeout(() => { flushHostSave('retry-' + err); }, 700);
    }
    updateHud();
  } catch { /* ignore */ }
}
function hostSavePollTick() {
  if (ROLE !== 'host') return;
  try {
    if (saveState.bootPhase) return;
    if (saveState.applying || co._applyingRoomSave) return;
    const cur = localStorage.getItem(SAVE_KEY) || '';
    // Only arm a new debounce timer when none is pending (re-arming on every poll would
    // postpone the flush forever because a 300ms debounce < the 250ms poll interval).
    if (cur && cur !== saveState.lastPP && !saveState.timer && !saveState.pending) {
      let sameContent = false;
      if (saveState.lastPP) { try { sameContent = JSON.stringify(JSON.parse(cur)) === JSON.stringify(JSON.parse(saveState.lastPP)); } catch { sameContent = false; } }
      if (sameContent) saveState.lastPP = cur; // formatting-only rewrite (e.g. other tab's game re-init): not a new save
      else if (Date.now() - (saveState.lastStorageSaveAt || 0) > 900) { saveState.lastStorageSaveAt = Date.now(); scheduleHostSave('storage-diff'); }
    }
    if (saveState.pending && Date.now() - saveState.lastSentAt > 2600 && (saveState.retries || 0) < 3) {
      saveState.pending = false; saveState.dirty = true; saveState.retries = (saveState.retries || 0) + 1;
      flushHostSave('ack-timeout-retry');
    }
    if (!saveState.pending && !saveState.dirty) saveState.retries = 0;
  } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------
// Round 4: scene-level sync (host broadcasts scene + key UI state; guest follows serially)
// ---------------------------------------------------------------------------
function guestWorldWM() {
  try { const wm = M.WorldMapScene?.component; const cw = wm?.currentWM; return cw ? (cw.displayEnum ?? 0) : 0; } catch { return 0; }
}
function detectStoreTab(store) {
  try { return store && store.__coopTab ? store.__coopTab : null; } catch { return null; }
}
// Detect a freshly loaded inGameScene level instance on the host and bump the level epoch
// immediately (called from the watcher and before building any scene broadcast, so a scene
// frame can never leak the previous epoch for a new level).
function hostMaybeNewLevel() {
  if (ROLE !== 'host') return;
  if (sceneName() !== 'inGameScene') return;
  const c = lc(); if (!c) return;
  if (hostCycleRunning) return;
  if (hostLastLc && c === hostLastLc) return;
  state.awaitingNewLc = false; // a new level instance arrived for the pending restart/switch
  hostLastLc = c; sceneState.hostLevelEpoch++; hostLevelEpoch = sceneState.hostLevelEpoch;
  state.hostStarted = false; state.hostChoosing = false; state.hostEnded = null; state.hostEndedSentAt = 0;
  state.hostAward = null;
  pushLog('scene', 'host new inGameScene levelController -> epoch ' + sceneState.hostLevelEpoch + ' level=' + CURRENT_LEVEL);
  void hostLevelCycle(c);
}
function captureHostAward() {
  try {
    const a = M.AwardScene || {}; const ui = M.UI?.component; const c = M.LevelPlay?.component; const ld = (c && c.levelDefinition) || {};
    const prev = state.hostAward || {};
    const pick = (v) => (v !== undefined && v !== null && v !== '') ? v : undefined;
    // A reward was actually granted only if the game set AwardScene statics (at spawnPrize)
    // and/or UI.awardScene=true; otherwise do not resurrect levelDefinition.FirstReward* into
    // a fake award payload for levels where the reward was already claimed.
    const active = (a.RewardType !== undefined && a.RewardType !== null) || !!(ui && ui.awardScene) || sceneName() === 'awardScene';
    const type = pick(a.RewardType) ?? pick(ui?.FirstRewardType) ?? (active ? pick(ld.FirstRewardType) : undefined) ?? pick(prev.type);
    const param = pick(a.RewardParam) ?? pick(ui?.FirstRewardParam) ?? (active ? pick(ld.FirstRewardParam) : undefined) ?? pick(prev.param);
    const next = pick(a.ForceNextLevel) ?? pick(ui?.ForceNextLevel) ?? (sceneName() === 'awardScene' ? pick(ld.ForceNextLevel) : undefined) ?? pick(prev.next);
    const toMap = !!((sceneName() === 'awardScene' && ld.ForceToWorldMap) || a.ForceToWorldMap || ui?.ForceToWorldMap || prev.toMap);
    if (active || prev.type !== undefined || sceneName() === 'awardScene') {
      if (type !== undefined || param !== undefined || next !== undefined || toMap || prev.type !== undefined) {
        state.hostAward = { type: (type !== undefined ? type : null), param: (param !== undefined ? param : null), next: (next !== undefined ? next : null), toMap: !next && toMap };
      }
    }
  } catch (e) { /* ignore */ }
}
function installAwardHooks() {
  const A = M.AwardScene;
  if (!A || !A.prototype || A.prototype.__coopAwardHook) return;
  const origStart = A.prototype.start;
  A.prototype.start = function () {
    try {
      if (ROLE === 'host') {
        const next = (A.ForceNextLevel !== undefined) ? A.ForceNextLevel : null;
        const toMap = !!A.ForceToWorldMap;
        if (A.RewardType !== undefined || A.RewardParam !== undefined || next || toMap || (state.hostAward && state.hostAward.type)) {
          state.hostAward = { type: (A.RewardType !== undefined ? A.RewardType : null), param: (A.RewardParam !== undefined ? A.RewardParam : null), next: next || null, toMap: !next && toMap };
          co.hostAward = state.hostAward;
          pushLog('award', 'host captured award before start: ' + JSON.stringify(state.hostAward));
          try { sendSceneBroadcast(true); } catch (e) { /* ignore */ }
        }
      }
    } catch (e) { /* ignore */ }
    return origStart.apply(this, arguments);
  };
  A.prototype.__coopAwardHook = true;
  pushLog('patch', 'award hook installed');
}
// Round 32: Almanac (图鉴) state — native Almanac has currentWindow (0 plants/1 zombies/2
// upgrades); AlmanacPlantPage/AlmanacZombiePage keep currentPlantCF/currentZombieCF and a
// ScrollView whose offset changes when the user presses the page arrows or drags the list.
function almanacHostSnapshot() {
  try {
    const al = M.Almanac && M.Almanac.component;
    if (!al) return null;
    const scrollOf = (page) => {
      try { const sv = page && page.scrollView; const o = sv && sv.getScrollOffset ? sv.getScrollOffset() : null; return o ? { x: Math.round((Number(o.x) || 0) * 10) / 10, y: Math.round((Number(o.y) || 0) * 10) / 10 } : null; } catch (e) { return null; }
    };
    const win = Number(al.currentWindow) || 0;
    const out = { win, plant: null, zombie: null, scroll: null, medals: !!(al.MedalsWindow && al.MedalsWindow.node && al.MedalsWindow.node.active) };
    if (win === 0 && al.almanacPlant) {
      out.plant = al.almanacPlant.currentPlantCF ? al.almanacPlant.currentPlantCF.ID : null;
      out.scroll = scrollOf(al.almanacPlant);
      try { const disp = al.almanacPlant.plantDisplayed; const ctrl = disp && M.AnimationController ? disp.getComponent(M.AnimationController) : null; out.costume = ctrl && ctrl.currentCos != null ? Number(ctrl.currentCos) : null; } catch (e0) { out.costume = null; }
    } else if (win === 1 && al.almanacZombie) {
      out.zombie = al.almanacZombie.currentZombieCF ? al.almanacZombie.currentZombieCF.ID : null;
      out.scroll = scrollOf(al.almanacZombie);
    } else if (win === 2 && al.almanacUpgrade) {
      out.scroll = scrollOf(al.almanacUpgrade);
    }
    return out;
  } catch (e) { return null; }
}
function guestApplyAlmanac(info) {
  try {
    if (ROLE !== 'guest' || sceneName() !== 'almanacScene') return false;
    const a = info && info.almanac;
    const al = M.Almanac && M.Almanac.component;
    if (!a || !al) return false;
    try { if (al.isBusy && al.isBusy()) return false; } catch (e0) { /* ignore */ }
    const win = Number(a.win) || 0;
    if ((Number(al.currentWindow) || 0) !== win) {
      co._applyingAlmanac = true;
      try {
        if (win === 0 && typeof al.switchToPlants === 'function') al.switchToPlants();
        else if (win === 1 && typeof al.switchToZombies === 'function') al.switchToZombies();
        else if (win === 2 && typeof al.switchToUpgrades === 'function') al.switchToUpgrades();
      } catch (e0) { /* ignore */ }
      co._applyingAlmanac = false;
      return true;
    }
    // Round 33: complete Almanac visible state: medals window + plant costume selection.
    try { if (a.medals != null && al.MedalsWindow && al.MedalsWindow.node) al.MedalsWindow.node.active = !!a.medals; } catch (e0) { /* ignore */ }
    const page = win === 0 ? al.almanacPlant : (win === 1 ? al.almanacZombie : al.almanacUpgrade);
    if (!page) return false;
    if (win === 0 && a.plant != null && !page.waiting) {
      const cur = page.currentPlantCF;
      if (!cur || String(cur.ID) !== String(a.plant)) {
        const cf = (page.plantCFs || []).find(c => c && (String(c.ID) === String(a.plant) || String(c.oID) === String(a.plant)));
        if (cf) {
          page.currentPlantCF = cf; co._applyingAlmanac = true;
          try { const r = page.switchPlantID(cf.ID); if (r && typeof r.catch === 'function') r.catch(() => {}); } catch (e0) { /* ignore */ }
          co._applyingAlmanac = false;
          pushLog('almanac', 'guest switchPlantID -> ' + cf.ID);
          // switchPlantID loads the plant display asynchronously and calls readCostume() which resets
          // the costume to guest PP; re-apply host costume after it settles (and retry once).
          try { setTimeout(() => { try { guestApplyAlmanac(info); } catch (e0) { /* ignore */ } }, 380); } catch (e0) { /* ignore */ }
          return true;
        }
      }
    } else if (win === 1 && a.zombie != null && !page.waiting) {
      const cur = page.currentZombieCF;
      if (!cur || String(cur.ID) !== String(a.zombie)) {
        const cf = (page.zombieCFs || []).find(c => c && (String(c.ID) === String(a.zombie) || String(c.oID) === String(a.zombie)));
        if (cf) {
          page.currentZombieCF = cf; co._applyingAlmanac = true;
          try { const r = page.switchZombieID(cf.ID); if (r && typeof r.catch === 'function') r.catch(() => {}); } catch (e0) { /* ignore */ }
          co._applyingAlmanac = false;
          pushLog('almanac', 'guest switchZombieID -> ' + cf.ID);
          return true;
        }
      }
    }
    if (win === 0 && a.costume != null) {
      try {
        const disp = page.plantDisplayed; const ctrl = disp && M.AnimationController ? disp.getComponent(M.AnimationController) : null;
        if (ctrl && Number(ctrl.currentCos) !== Number(a.costume) && typeof ctrl.switchCostume === 'function') { ctrl.switchCostume(Number(a.costume)); pushLog('almanac', 'guest costume -> ' + a.costume); }
      } catch (e0) { /* ignore */ }
    }
    if (a.scroll && page.scrollView && page.scrollView.scrollToOffset) {
      try {
        const o = page.scrollView.getScrollOffset ? page.scrollView.getScrollOffset() : null;
        const dx = Math.abs((Number(o && o.x) || 0) - Number(a.scroll.x));
        const dy = Math.abs((Number(o && o.y) || 0) - Number(a.scroll.y));
        if (dx > 4 || dy > 4) {
          const ccx = getCC();
          pushLog('almanac', 'guest scroll -> ' + JSON.stringify(a.scroll) + ' cur=' + JSON.stringify(o));
          // Native Almanac scrowL/R passes the NEGATED getScrollOffset() value to scrollToOffset (offset
          // convention: getScrollOffset returns -offset). Passing a.scroll.x directly clamped to 0.
          page.scrollView.scrollToOffset(new ccx.Vec2(-(Number(a.scroll.x) || 0), -(Number(a.scroll.y) || 0)), 0.1);
        }
      } catch (e0) { /* ignore */ }
    }
    return true;
  } catch (e) { return false; }
}
function computeHostSceneInfo() {
  hostMaybeNewLevel();
  try { captureHostAward(); } catch (e) { /* ignore */ }
  const sc = sceneName(); const now = Date.now();
  const info = { t: 'scene', seq: ++sceneState.seq, scene: sc, ts: now, hostName: NAMES[0] || 'Host' };
  if (sc === 'inGameScene') {
    const c = lc();
    info.levelId = CURRENT_LEVEL; info.levelEpoch = sceneState.hostLevelEpoch;
    info.startTs = hostStartInfo?.ts ?? state.hostStartTs ?? null;
    info.choosing = !!state.hostChoosing;
    info.phase = c ? (c.gameStarted ? 'playing' : (state.hostChoosing ? 'choosing' : 'starting')) : 'loading';
    info.noChooser = !(M.LevelPlay && M.LevelPlay.chooseCardMode);
    info.gameStarted = !!c?.gameStarted;
  } else if (sc === 'worldMapScene') {
    try {
      const wm = M.WorldMapScene?.component; const cw = wm?.currentWM;
      info.currentWM = cw ? (cw.displayEnum ?? 0) : null; // null = world map still loading; don't broadcast a bogus WM
      if (cw) sceneState.lastHostWM = cw.displayEnum ?? 0;
      info.mapX = cw ? cw.mapX : null;
      info.mapVelocity = cw ? (Number(cw.velocity) || 0) : 0;
      info.chooserPos = (M.AllPlayerProperties?.currentPlayer?.worldProps || {}).worldChooserPos ?? 0;
      info.busy = !!(wm && wm.isBusy && wm.isBusy());
      info.wmPanel = { setting: !!(wm && wm.settingWindow && wm.settingWindow.active), arcade: !!(wm && wm.arcadeWindow && wm.arcadeWindow.active),
        unlock: !!(wm && wm.unlockWindow && wm.unlockWindow.node && wm.unlockWindow.node.active),
        keyShower: !!(wm && wm.KeyShower && wm.KeyShower.node && wm.KeyShower.node.active) };
    } catch { info.currentWM = sceneState.lastHostWM ?? 0; }
  } else if (sc === 'almanacScene') {
    try { info.almanac = almanacHostSnapshot(); } catch (e) { info.almanac = null; }
  } else if (sc === 'storeScene') {
    try { info.tab = detectStoreTab(M.Store?.component); } catch { info.tab = null; }
    try {
      const st = M.Store && M.Store.component; const sv = st && (st.scrollview || st.scrollView);
      const o = sv && sv.getScrollOffset ? sv.getScrollOffset() : null;
      info.storeScroll = o ? { x: Math.round((Number(o.x) || 0) * 10) / 10, y: Math.round((Number(o.y) || 0) * 10) / 10 } : null;
      info.storeWaiting = !!(st && st.waiting);
    } catch (e) { info.storeScroll = null; }
  } else if (sc === 'awardScene') {
    try {
      captureHostAward();
      const a = M.AwardScene?.component;
      const ha = state.hostAward || {};
      info.award = {
        type: (a && a.RewardType) ?? ha.type ?? null,
        param: (a && a.RewardParam) ?? ha.param ?? null,
        next: (a && a.ForceNextLevel) || ha.next || null,
        toMap: !!((a && a.ForceToWorldMap) || (!((a && a.ForceNextLevel) || ha.next) && ha.toMap)),
        saveRev: saveState.ackRev || saveState.rev || 0,
        levelId: CURRENT_LEVEL,
        levelEpoch: sceneState.hostLevelEpoch,
      };
      if (info.award.next) info.award.toMap = false;
    } catch { /* ignore */ }
  } else if (sc === 'mainScene') {
    try {
      const m = cc.find('Canvas') && M.MainScene ? cc.find('Canvas').getComponent(M.MainScene) : null;
      info.mainPanel = { setting: !!(m && m.settingWindow && m.settingWindow.active), players: !!(m && m.playersWindow && m.playersWindow.active) };
    } catch (e) { /* ignore */ }
  }
  return info;
}
function hostSceneKeyOf(info) { return [info.scene, info.currentWM ?? '', info.levelEpoch ?? '', info.tab ?? '', info.choosing ? 1 : 0, info.award ? [info.award.type, info.award.param, info.award.next, info.award.toMap ? 1 : 0].join(',') : '', info.mainPanel ? [info.mainPanel.setting ? 1 : 0, info.mainPanel.players ? 1 : 0].join(',') : '', info.wmPanel ? [info.wmPanel.setting ? 1 : 0, info.wmPanel.arcade ? 1 : 0, info.wmPanel.unlock ? 1 : 0, info.wmPanel.keyShower ? 1 : 0].join(',') : '', info.almanac ? [info.almanac.win, info.almanac.plant, info.almanac.zombie, info.almanac.costume ?? '', info.almanac.medals ? 1 : 0, info.almanac.scroll ? [info.almanac.scroll.x, info.almanac.scroll.y].join(',') : ''].join(',') : '', info.storeScroll ? [info.storeScroll.x, info.storeScroll.y].join(',') : ''].join('|'); }
function guestApplyMainPanels(info) {
  try {
    if (ROLE !== 'guest' || !info || info.scene !== 'mainScene' || !info.mainPanel) return;
    if (sceneName() !== 'mainScene') return;
    const m = M.MainScene ? (cc.find('Canvas')?.getComponent(M.MainScene)) : null;
    if (!m) return;
    const wantS = !!info.mainPanel.setting, wantP = !!info.mainPanel.players;
    try { if (m.settingWindow) m.settingWindow.active = wantS; if (wantS) { m.settingsShown = true; } else { m.settingsShown = false; } } catch (e) { /* ignore */ }
    try { if (m.playersWindow) m.playersWindow.active = wantP; if (wantP) { m.playersShown = true; } else { m.playersShown = false; } } catch (e) { /* ignore */ }
  } catch (e) { /* ignore */ }
}
function guestApplyWorldMapPanels(info) {
  try {
    if (ROLE !== 'guest' || !info || info.scene !== 'worldMapScene' || !info.wmPanel) return;
    if (sceneName() !== 'worldMapScene') return;
    const wm = M.WorldMapScene?.component; if (!wm) return;
    const wantS = !!info.wmPanel.setting, wantA = !!info.wmPanel.arcade;
    try { if (wm.settingWindow) wm.settingWindow.active = wantS; } catch (e) { /* ignore */ }
    try { if (wm.arcadeWindow) wm.arcadeWindow.active = wantA; wm.arcadeShown = wantA; } catch (e) { /* ignore */ }
    try { if (info.wmPanel.unlock != null && wm.unlockWindow && wm.unlockWindow.node) wm.unlockWindow.node.active = !!info.wmPanel.unlock; } catch (e) { /* ignore */ }
    try { if (info.wmPanel.keyShower != null && wm.KeyShower && wm.KeyShower.node) wm.KeyShower.node.active = !!info.wmPanel.keyShower; } catch (e) { /* ignore */ }
  } catch (e) { /* ignore */ }
}
function guestApplyStoreScroll(info) {
  try {
    if (ROLE !== 'guest' || sceneName() !== 'storeScene') return;
    const st = M.Store && M.Store.component; const sv = st && (st.scrollview || st.scrollView);
    const s = info && info.storeScroll; if (!st || !sv || !s || !sv.scrollToOffset) return;
    const o = sv.getScrollOffset ? sv.getScrollOffset() : null;
    const dx = Math.abs((Number(o && o.x) || 0) - Number(s.x)); const dy = Math.abs((Number(o && o.y) || 0) - Number(s.y));
    if (dx > 4 || dy > 4) {
      // Native Store.scrowL/R also passes negated getScrollOffset() to scrollToOffset.
      sv.scrollToOffset(new (getCC().Vec2)(-Number(s.x) || 0, -Number(s.y) || 0), 0.1);
    }
  } catch (e) { /* ignore */ }
}
function guestApplyWorldMapX(info) {
  try {
    if (ROLE !== 'guest' || !info || info.scene !== 'worldMapScene') return;
    if (sceneName() !== 'worldMapScene' || sceneState.applying) return;
    guestApplyWorldMapPanels(info);
    const wmComp = M.WorldMapScene?.component; const cur = wmComp?.currentWM;
    if (!cur || (wmComp.isBusy && wmComp.isBusy())) return;
    if (guestWorldWM() !== (Number(info.currentWM) || 0)) return;
    const x = Number(info.mapX); if (!Number.isFinite(x)) return;
    // Round 30: local guest panning is authoritative for feel during the swipe; do not yank it
    // back to the host's slightly-behind mapX until 260ms after release.
    if (guestDragState.down && guestDragState.moved) return;
    if (guestDragState.upAt && Date.now() - guestDragState.upAt < 260) return;
    // Round 32: mirror host map velocity too (host's own drag has native inertia). While the
    // guest is dragging or within 260ms after release, keep the local position untouched.
    const v = Number(info.mapVelocity) || 0;
    if (Math.abs((Number(cur.mapX) || 0) - x) > 0.5) { cur.mapX = x; }
    if (Number(cur.velocity || 0) !== v) { try { cur.velocity = v; } catch (e) { /* ignore */ } }
  } catch (e) { /* ignore */ }
}
function sendSceneBroadcast(force) {
  if (ROLE !== 'host') return null;
  try {
    const info = computeHostSceneInfo();
    if (info.scene === 'worldMapScene' && info.currentWM == null) return info; // wait until the host world map picked its world
    sceneState.hostInfo = info;
    const key = hostSceneKeyOf(info);
    const mapMoved = info.scene === 'worldMapScene' && typeof info.mapX === 'number' && Math.abs((Number(sceneState.lastSentMapX) || 0) - info.mapX) > 0.5;
    if (force || key !== sceneState.lastBroadcastKey || Date.now() - sceneState.lastBroadcastAt > SCENE_BROADCAST_MS || (mapMoved && Date.now() - sceneState.lastBroadcastAt > 80)) {
      // also include host game/chooser details for robustness
      if (info.scene === 'inGameScene') { info.hostStarted = !!state.hostStarted; info.gameStarted = !!(lc() && lc().gameStarted); }
      sendFrame(info);
      sceneState.lastBroadcastAt = Date.now(); sceneState.lastBroadcastKey = key;
      if (info.scene === 'worldMapScene' && typeof info.mapX === 'number') sceneState.lastSentMapX = Math.round(info.mapX * 10) / 10;
    }
    return info;
  } catch { return null; }
}
function guestSceneMatches(info) {
  if (!info || !info.scene) return true;
  const cur = sceneName();
  if (cur !== info.scene) return false;
  if (info.scene === 'worldMapScene') return guestWorldWM() === (Number(info.currentWM) || 0);
  if (info.scene === 'inGameScene') return sceneState.guestLevelEpoch === (Number(info.levelEpoch) || 0) && String(CURRENT_LEVEL) === String(info.levelId || CURRENT_LEVEL);
  if (info.scene === 'storeScene' && info.tab) { try { const s = M.Store?.component; if (s && s.__coopTab && s.__coopTab !== info.tab) return false; } catch { /* ignore */ } }
  return true;
}
let sceneAckLast = 0;
function sendSceneAck(info) {
  if (ROLE !== 'guest') return;
  const now = Date.now(); if (now - sceneAckLast < 250) return; sceneAckLast = now;
  try {
    sendFrame({ t: 'scene-ack', seq: info.seq, scene: sceneName(), worldWM: guestWorldWM(), levelId: sceneName() === 'inGameScene' ? CURRENT_LEVEL : null, levelEpoch: sceneState.guestLevelEpoch, ts: now });
  } catch { /* ignore */ }
}
async function waitTweenOk(timeout = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { if (!M.KeyListener || !M.KeyListener.screenColorTweening) return true; } catch { return true; }
    await sleep(120);
  }
  return false;
}
async function guestWaitScene(name, ms = 25000) {
  await waitUntil(() => sceneName() === name, ms, 'guest scene ' + name, 150);
}
async function guestApplyHostScene(info) {
  const K = M.KeyListener; if (!K) throw new Error('KeyListener missing');
  const target = info.scene;
  if (target !== 'inGameScene') {
    // Leaving the match (to award / worldmap / store / main): drop the in-game session state so
    // the next host start is treated as a fresh, non-transition chooser session.
    // Round 28: if the host exits from the pause menu, the guest's native UI was paused too.
    // Leaving `UI.paused=true` into worldMapScene/Store broke that scene's initialization
    // (currentWM/WMSlot stayed null, spinner/black screen, guest click forwarding dead). Close
    // the guest pause screen locally *before* following the host out of the battle.
    if (ROLE === 'guest') {
      try {
        const uiP0 = uiComp();
        if (uiP0) {
          const prevApply = co._applyingPause; co._applyingPause = true;
          try { if (uiP0.paused && typeof M.UI.prototype.pauseMenu === 'function') M.UI.prototype.pauseMenu.call(uiP0); } catch (e) { /* ignore */ }
          co._applyingPause = prevApply;
          try { uiP0.paused = false; } catch (e) { /* ignore */ }
          try { if (uiP0.pauseScreen && uiP0.pauseScreen.node) uiP0.pauseScreen.node.active = false; } catch (e) { /* ignore */ }
        }
        try { if (M.PauseScreen && M.PauseScreen.component && M.PauseScreen.component.node) M.PauseScreen.component.node.active = false; } catch (e) { /* ignore */ }
        if (connState.hostPaused || co._hostPaused) { connState.hostPaused = false; co._hostPaused = false; state.hostPaused = false; }
        if (state.frozen) { setFrozen(false); }
      } catch (e) { /* ignore */ }
    }
    if (state.guestGameStarted || guestLastLc || co._guestTransitioning || state.hostChoosingStage) {
      state.guestGameStarted = false; state.guestStarting = false; guestStartBusy = false;
      guestLastLc = null; co._guestTransitioning = false; co._guestHoldSim = false; state.guestHoldSim = false; state.hostChoosingStage = null;
      pendingStart = null; pendingSnapshot = null; state.snapshots = 0; state.seq = 0;
      state.snapshot = null; co.snapshot = null; co.lastSnapshot = null;
    }
    if (state.ended) { resetGuestEnded(); hideEndOverlay(); }
  }
  if (target === 'mainScene') {
    if (sceneName() !== 'mainScene' || !M.MainScene) { await waitTweenOk(); await K.GoToMain(); await guestWaitScene('mainScene'); }
    return;
  }
  if (target === 'worldMapScene') {
    if (sceneName() !== 'worldMapScene') { await waitTweenOk(); await K.GoToWorldmap(); await guestWaitScene('worldMapScene'); }
    await waitUntil(() => !!(M.LevelJsonAssets && M.LevelJsonAssets.cp), 12000, 'LevelJsonAssets.cp', 150).catch(() => {});
    await sleep(500);
    // Round 28: the real "stuck world map" cause was the guest's native UI staying paused when
    // the host exits from the pause menu (fixed in guestApplyHostScene's leaving-match cleanup).
    // For ZenGarden/Store returns the map loads normally, just sometimes slower than 7s; do NOT
    // force-reenter mainScene while native loading is in progress (that raced loadWM/unloadWM and
    // threw null _prefab / WMSlot.node page errors). Wait longer for the native component.
    await waitUntil(() => { try { const c = M.WorldMapScene?.component; return !!(c && c.currentWM && c.WMSlot && c.WMSlot.node && c.node && c.node.isValid); } catch (e) { return false; } }, 15000, 'guest worldmap initialized', 150).catch(() => false);
    const wmComp = M.WorldMapScene?.component; if (!wmComp) throw new Error('worldMapScene component missing');
    // Let the guest world map finish its own enter tween / initial switch before comparing.
    await waitUntil(() => !!wmComp.currentWM && !(M.KeyListener && M.KeyListener.screenColorTweening), 10000, 'guest worldmap settled', 150).catch(() => {});
    const wantWM = Number(info.currentWM) || 0;
    let busyTicks = 0;
    for (let i = 0; i < 60; i++) {
      const cur = guestWorldWM();
      const wmBusyNow = !!(wmComp.isBusy && wmComp.isBusy());
      // Once the target world is the current world and the colour transition ended, the
      // follow is done. isBusy() also reflects tutorial pointer flags / native enter tweens; waiting
      // on it here kept sceneState.applying latched and swallowed the guest's world-map menu clicks
      // (verify-round14 A7/A8). The busy branch below only handles a busy map with a WRONG world.
      if (cur === wantWM && !(M.KeyListener && M.KeyListener.screenColorTweening)) return;
      try {
        await waitTweenOk(3000);
        if (M.KeyListener && M.KeyListener.screenColorTweening) { await sleep(400); continue; }
        const slotOk = !!(wmComp.WMSlot && wmComp.WMSlot.node && wmComp.node && wmComp.node.isValid);
        if (!slotOk) {
          if (i >= 20) throw new Error('guest worldmap component uninitialized (WMSlot null)');
          await sleep(300); continue;
        }
        if (wmBusyNow) {
          busyTicks++;
          try { const nc = M.NPCNs?.npc_controller; if (nc && nc.HasFlow && nc.HasFlow()) { nc.CurrentFlowStep = (nc.CurrentFlow || []).length; nc.RunFlow(); } } catch { /* ignore */ }
          wmComp.almanacPointed = false; wmComp.storePointed = false; wmComp.zengardenPointed = false;
          // Very long busy state: stop the stuck tween and retry native switchWM ONLY when the
          // world-map component is still valid (never during teardown / null WMSlot).
          if (busyTicks === 18 && slotOk) {
            pushWarn('guest world map busy too long -> retry switchWM');
            try { if (wmComp.wmSwitchingTween && wmComp.wmSwitchingTween.stop) wmComp.wmSwitchingTween.stop(); } catch (e) { /* ignore */ }
            try { if (wmComp.BGUpper) wmComp.BGUpper.opacity = 255; } catch (e) { /* ignore */ }
            try { wmComp.switchWM(wantWM); } catch (e) { /* ignore */ }
          }
          await sleep(500); continue;
        }
        if (cur !== wantWM) wmComp.switchWM(wantWM);
      } catch { /* retry */ }
      await sleep(1200);
    }
    if (guestWorldWM() !== wantWM || (wmComp.isBusy && wmComp.isBusy())) throw new Error('switchWM timeout want=' + wantWM + ' got=' + guestWorldWM() + ' busy=' + !!(wmComp.isBusy && wmComp.isBusy()));
    guestApplyWorldMapX(info);
    return;
  }
  if (target === 'storeScene') {
    if (sceneName() !== 'storeScene') { await waitTweenOk(); await K.GoToStore(); await guestWaitScene('storeScene'); }
    try { guestApplyStoreScroll(info); } catch (e) { /* ignore */ }
    await sleep(350);
    const store = M.Store?.component;
    if (store && info.tab && store.__coopTab !== info.tab) {
      try {
        const fn = { Plants: 'switchToPlants', Upgrades: 'switchToUpgrades', Coin: 'switchToCoin', Gem: 'switchToGem', Zen: 'switchToZen', Costume: 'switchToCostume' }[info.tab];
        if (fn && typeof store[fn] === 'function') store[fn]();
      } catch { /* ignore */ }
    }
    return;
  }
  if (target === 'awardScene') {
    try {
      if (M.AwardScene) {
        const a = info.award || {};
        // Round 17: AwardScene.start() consumes RewardType/RewardParam from its statics;
        // inject the host's cached reward BEFORE entering so the guest shows the same
        // native popup (new plant/note/world trophy/upgrade) instead of placeholder text.
        if (a.type) M.AwardScene.RewardType = a.type; else M.AwardScene.RewardType = undefined;
        if (a.param !== undefined && a.param !== null) M.AwardScene.RewardParam = a.param; else M.AwardScene.RewardParam = undefined;
        if (a.next) { M.AwardScene.ForceNextLevel = a.next; M.AwardScene.ForceToWorldMap = false; }
        else if (a.toMap) { M.AwardScene.ForceNextLevel = undefined; M.AwardScene.ForceToWorldMap = true; }
        else { M.AwardScene.ForceNextLevel = undefined; M.AwardScene.ForceToWorldMap = false; }
      }
    } catch { /* ignore */ }
    if (sceneName() !== 'awardScene') { await waitTweenOk(); await K.GoToAward(); await guestWaitScene('awardScene'); }
    // If this award unlocked an item, wait briefly for the host save rev that contains it
    // before the player can interact with the reward / continue.
    try { const needRev = Number(info.award && info.award.saveRev) || 0; if (needRev > 0 && (saveState.appliedRev || 0) < needRev) await waitUntil(() => (saveState.appliedRev || 0) >= needRev, 3000, 'award save rev ' + needRev, 100).catch(() => {}); } catch (e) { /* ignore */ }
    return;
  }
  if (target === 'almanacScene') {
    if (sceneName() !== 'almanacScene') {
      await waitTweenOk();
      if (typeof K.GoToAlmanac === 'function') await K.GoToAlmanac();
      else await K.GoToScene('almanacScene');
      await guestWaitScene('almanacScene', 20000);
    }
    // Round 32: sync the selected plant/tab/scroll once the scene exists; repeated scene
    // broadcasts (700ms) keep applying further host changes.
    try { await waitUntil(() => !!M.Almanac && !!M.Almanac.component, 3000, 'almanac component', 100).catch(() => false); guestApplyAlmanac(info); } catch (e) { /* ignore */ }
    return;
  }
  if (target === 'zenGardenScene') {
    if (sceneName() !== 'zenGardenScene') {
      await waitTweenOk();
      if (typeof K.GoToZenGarden === 'function') await K.GoToZenGarden();
      else await K.GoToScene('zenGardenScene');
      await guestWaitScene('zenGardenScene', 20000);
    }
    return;
  }
  if (target === 'inGameScene') {
    if (state.ended) { resetGuestEnded(); hideEndOverlay(); }
    const lvl = String(info.levelId || CURRENT_LEVEL || 'egypt1');
    const epoch = Number(info.levelEpoch) || 0;
    if (sceneName() === 'inGameScene' && sceneState.guestLevelEpoch === epoch && String(CURRENT_LEVEL) === lvl) return;
    const oldLc = lc();
    const prevEpoch = sceneState.guestLevelEpoch;
    sceneState.guestLevelEpoch = epoch;
    CURRENT_LEVEL = lvl; co.levelId = lvl; state.currentLevelId = lvl;
    try {
      const current = sceneName();
      if (current === 'inGameScene' && uiComp() && typeof uiComp().gotoNextLevel === 'function') {
        pushLog('scene', 'guest gotoNextLevel(' + lvl + ') for host epoch ' + epoch);
        try { Promise.resolve(uiComp().gotoNextLevel(lvl)).catch((e) => pushWarn('guest gotoNextLevel failed: ' + (e.message || e))); } catch { /* ignore */ }
      } else if (current === 'worldMapScene') {
        if (!(M.LevelJsonAssets && M.LevelJsonAssets.cp)) {
          await waitUntil(() => !!(M.LevelJsonAssets && M.LevelJsonAssets.cp), 10000, 'cp', 150).catch(() => {});
          await sleep(300);
        }
        await sleep(500);
        await waitTweenOk(); await K.goToLevel([lvl], [], false, false);
      } else {
        // Any other scene (main/store/award/almanac/zenGarden/...): entering a
        // level requires the world-map context (LevelJsonAssets.cp).
        if (!(M.LevelJsonAssets && M.LevelJsonAssets.cp)) {
          await waitTweenOk(); await K.GoToWorldmap(); await guestWaitScene('worldMapScene');
          await waitUntil(() => !!(M.LevelJsonAssets && M.LevelJsonAssets.cp), 10000, 'cp', 150).catch(() => {});
          await sleep(700);
        }
        await waitTweenOk(); await K.goToLevel([lvl], [], false, false);
      }
    } catch (e) { sceneState.guestLevelEpoch = prevEpoch; throw e; }
    await guestWaitScene('inGameScene', 25000);
    // Round 16: when the guest is already inGameScene (chooser/battle) and the host switches
    // to another level, ui.gotoNextLevel() can be a silent no-op (KeyListener.screenColorTweening
    // guard) while guestWaitScene() returns immediately. Wait for the actual new LevelPlay
    // instance and fall back to the native goToLevel path if nothing happened.
    try {
      await waitUntil(() => { try { const cc0 = lc(); return !!cc0 && (cc0 !== oldLc || String(cc0.thisLevelsID || '') === lvl); } catch (e) { return false; } }, 10000, 'guest level switched to ' + lvl, 150);
    } catch (e) {
      pushWarn('guest level switch produced no new LevelPlay -> fallback goToLevel(' + lvl + ')');
      try {
        await waitTweenOk(3000);
        if (M.KeyListener && M.KeyListener.restartRelease) M.KeyListener.restartRelease();
        await waitTweenOk(3000);
        await K.goToLevel([lvl], [], false, false);
        await guestWaitScene('inGameScene', 25000);
      } catch (e2) { pushWarn('guest level switch fallback failed: ' + (e2.message || e2)); }
    }
    await waitUntil(() => !!lc(), 10000, 'guest new LevelPlay', 100).catch(() => {});
    return;
  }
  if (target && target !== 'splashScene' && target !== 'preSplashScene') {
    // Generic fallback for any other native scene (e.g. arcadePlantDecoding).
    if (sceneName() !== target) {
      await waitTweenOk();
      if (typeof K.GoToScene === 'function') { await K.GoToScene(target); await guestWaitScene(target, 20000); }
      else throw new Error('no scene entry for ' + target);
    }
    return;
  }
}
async function guestFollowHostScene(info) {
  if (ROLE !== 'guest' || !info || !info.scene) return;
  if (!mainMenuReady) return; // never interrupt our own splash -> mainScene boot with a host scene follow
  if (info.scene === 'splashScene' || info.scene === 'preSplashScene') return;
  if (sceneState.applying) return;
  if (Date.now() < (sceneState.nextFollowAt || 0)) return;
  if (guestSceneMatches(info)) { sceneState.nextFollowAt = 0; if (info.scene === 'worldMapScene') guestApplyWorldMapX(info); else if (info.scene === 'almanacScene') guestApplyAlmanac(info); sendSceneAck(info); return; }
  sceneState.applying = true; sceneState.lastFollowAt = Date.now(); sceneState.lastError = null;
  try {
    await guestApplyHostScene(info);
    sceneState.lastAckSeq = Number(info.seq) || sceneState.lastAckSeq;
    sceneState.failCount = 0; sceneState.nextFollowAt = 0;
    sendFrame({ t: 'scene-ack', seq: info.seq, scene: sceneName(), worldWM: guestWorldWM(), levelId: sceneName() === 'inGameScene' ? CURRENT_LEVEL : null, levelEpoch: sceneState.guestLevelEpoch, ts: Date.now() });
    pushLog('scene', 'guest followed host scene ' + info.scene + (info.currentWM != null ? ' WM=' + info.currentWM : '') + (info.levelId ? ' level=' + info.levelId + '#' + info.levelEpoch : ''));
  } catch (e) {
    sceneState.failCount++; sceneState.lastError = String(e && e.message || e);
    // Bounded backoff: a failing follow (e.g. transition race) retries after 0.5s,
    // 1s, 1.5s ... 4s instead of hammering every broadcast / watcher tick.
    sceneState.nextFollowAt = Date.now() + Math.min(4000, 500 * Math.min(8, sceneState.failCount));
    pushWarn('guest scene follow failed (' + sceneState.failCount + '): ' + sceneState.lastError);
  } finally { sceneState.applying = false; updateHud(); }
}

// ---------------------------------------------------------------------------
// Round 4: guest menu click forwarding (capture phase) -> host synthetic mouse events
// ---------------------------------------------------------------------------
const guestDragState = { down: false, lastMove: 0, startX: 0, startY: 0, lastX: 0, lastY: 0, moved: false };
const hostClickState = { down: false, lastAt: 0 };
function guestForwardClicks() {
  try {
    if (!wsOpen() || !state.paired) return false;
    if (state.ended || co._guestTransitioning || sceneState.applying) return false;
    const sc = sceneName();
    if (sc === 'splashScene' || sc === 'preSplashScene') return false;
    if (sc !== 'inGameScene') {
      const hi = sceneState.hostInfo;
      if (hi && hi.scene && hi.scene !== sc) return false; // host has not followed to our scene yet: do not swallow local click
      return true;
    }
    const ui = uiComp(); const c = lc();
    if (!c) return true;
    if (!c.gameStarted) return false; // Round 10: guest picks its own chooser deck natively; do not forward clicks to host
    if (ui && (ui.paused || (ui.pauseScreen && ui.pauseScreen.node && ui.pauseScreen.node.active))) return false; // Round 12: pause menu buttons must work locally (continue/restart/exit)
    return false;
  } catch { return false; }
}
function installMenuClickForwarding() {
  if (ROLE !== 'guest') return;
  const handler = (ev) => {
    try {
      if (!guestForwardClicks()) return;
      const t = ev.target; const cv = document.getElementById('GameCanvas');
      if (!cv || t !== cv) return; // our HUD DOM buttons work locally
      const rect = cv.getBoundingClientRect(); if (!(rect.width > 0 && rect.height > 0)) return;
      const fx = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
      const fy = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
      const now = Date.now();
      const sc = sceneName();
      let wx = null, wy = null;
      try { const vis = cc.view.getVisibleSize(); if (vis && vis.width > 0 && vis.height > 0) { wx = Math.round(fx * vis.width * 100) / 100; wy = Math.round((1 - fy) * vis.height * 100) / 100; } } catch (e) { /* ignore */ }
      if (ev.type === 'wheel') {
        const seqW = sendIntent('click', { type: 'wheel', fx: Math.round(fx * 10000) / 10000, fy: Math.round(fy * 10000) / 10000, wx, wy, dx: Number(ev.deltaX) || 0, dy: Number(ev.deltaY) || 0 });
        if (!seqW) return;
        ev.preventDefault(); ev.stopImmediatePropagation(); ev.stopPropagation();
        return;
      }
      // World map: send normalized drag deltas to the host's WorldMap.moveBy instead of
      // synthetic mouse events, so the guest's swipe never mixes with the host's real
      // mouse / engine touch id 0 state. A short press (no movement) still becomes a click.
      if (sc === 'worldMapScene' && (ev.type === 'mousedown' || ev.type === 'mousemove' || ev.type === 'mouseup')) {
        if (ev.type === 'mousedown') {
          guestDragState.down = true; guestDragState.moved = false; guestDragState.lastMove = 0;
          guestDragState.startX = ev.clientX; guestDragState.startY = ev.clientY; guestDragState.lastX = ev.clientX; guestDragState.lastY = ev.clientY;
          guestDragState.pendingDx = 0; guestDragState.upAt = 0;
          ev.preventDefault(); ev.stopImmediatePropagation(); ev.stopPropagation();
          return;
        }
        if (!guestDragState.down) return;
        if (ev.type === 'mousemove') {
          const tx = ev.clientX - guestDragState.startX, ty = ev.clientY - guestDragState.startY;
          if (guestDragState.moved) {
            // Local, immediate pan on the guest's own world map: waiting for host moveBy + scene
            // broadcasts made the phones feel like 3-4 fps. Host still receives drag intents
            // (<=30Hz) to remain authoritative; guestApplyWorldMapX ignores host mapX while dragging.
            const dxPx = ev.clientX - guestDragState.lastX, dyPx = ev.clientY - guestDragState.lastY;
            guestDragState.lastX = ev.clientX; guestDragState.lastY = ev.clientY;
            if (dxPx || dyPx) {
              try {
                const wmC = M.WorldMapScene && M.WorldMapScene.component; const cwG = wmC && wmC.currentWM;
                if (cwG && cwG.node && cwG.node.isValid) {
                  const wsG = Number(cwG.node && cwG.node.worldScale && cwG.node.worldScale.x) || 1;
                  // Map-space delta with a fixed 1024-unit logical width (host and phone report
                  // different visible/design resolutions, 1280 vs 1024, which made host pan 1.25x
                  // farther). The exact same map delta is sent to the host via dxMap below.
                  const localDx = (dxPx / rect.width) * 1024;
                  if (localDx) { try { cwG.velocity = 0; } catch (e) { /* ignore */ } try { cwG.moveBy(localDx, 0); } catch (e) { /* ignore */ } }
                  guestDragState.pendingDx += localDx;
                  guestDragState.pendingDy = (guestDragState.pendingDy || 0) + (dyPx / rect.height) * 1024;
                }
              } catch (e) { /* ignore */ }
            }
            if (now - guestDragState.lastMove >= 33) {
              const ndx = guestDragState.pendingDx, ndy = guestDragState.pendingDy || 0;
              guestDragState.pendingDx = 0; guestDragState.pendingDy = 0; guestDragState.lastMove = now;
              if (ndx || ndy) sendIntent('click', { type: 'drag', dxMap: Math.round(ndx * 100) / 100, dyMap: Math.round(ndy * 100) / 100, dx: Math.round((ndx / 1024) * 100000) / 100000, dy: Math.round((ndy / 1024) * 100000) / 100000 });
            }
            ev.preventDefault(); ev.stopImmediatePropagation(); ev.stopPropagation();
            return;
          }
          if (Math.abs(tx) + Math.abs(ty) < 6) { ev.preventDefault(); ev.stopImmediatePropagation(); ev.stopPropagation(); return; }
          guestDragState.moved = true; guestDragState.lastMove = now;
          guestDragState.lastX = ev.clientX; guestDragState.lastY = ev.clientY;
          ev.preventDefault(); ev.stopImmediatePropagation(); ev.stopPropagation();
          return;
        }
        if (ev.type === 'mouseup') {
          guestDragState.down = false; guestDragState.upAt = Date.now();
          if (guestDragState.moved && guestDragState.pendingDx) {
            sendIntent('click', { type: 'drag', dxMap: Math.round(guestDragState.pendingDx * 100) / 100, dyMap: Math.round((guestDragState.pendingDy || 0) * 100) / 100, dx: Math.round((guestDragState.pendingDx / 1024) * 100000) / 100000, dy: Math.round(((guestDragState.pendingDy || 0) / 1024) * 100000) / 100000 });
            guestDragState.pendingDx = 0; guestDragState.pendingDy = 0;
          }
          if (!guestDragState.moved) {
            const sx = Math.round(fx * 10000) / 10000, sy = Math.round(fy * 10000) / 10000;
            sendIntent('click', { type: 'down', fx: sx, fy: sy, wx, wy });
            sendIntent('click', { type: 'up', fx: sx, fy: sy, wx, wy });
          }
          ev.preventDefault(); ev.stopImmediatePropagation(); ev.stopPropagation();
          return;
        }
      }
      const kindMap = { mousedown: 'down', mouseup: 'up', mousemove: 'move' };
      const type = kindMap[ev.type]; if (!type) return;
      if (type === 'move') { if (!guestDragState.down) return; if (now - guestDragState.lastMove < 33) return; guestDragState.lastMove = now; }
      if (type === 'up' && !guestDragState.down) return;
      if (type === 'down') guestDragState.down = true;
      const seq = sendIntent('click', { type, fx: Math.round(fx * 10000) / 10000, fy: Math.round(fy * 10000) / 10000, wx, wy });
      if (!seq) { if (type === 'down') guestDragState.down = false; return; }
      ev.preventDefault(); ev.stopImmediatePropagation(); ev.stopPropagation();
      if (type === 'up') guestDragState.down = false;
    } catch { /* ignore */ }
  };
  for (const t of ['mousedown', 'mouseup', 'mousemove']) { try { window.addEventListener(t, handler, true); } catch { /* ignore */ } }
  try { window.addEventListener('wheel', handler, { capture: true, passive: false }); } catch { /* ignore */ }
  try { window.addEventListener('blur', () => { guestDragState.down = false; }); } catch { /* ignore */ }
  pushLog('patch', 'guest menu click forwarding installed (window capture)');
}
function dispatchSyntheticMouse(type, clientX, clientY, buttons) {
  try {
    const cv = document.getElementById('GameCanvas'); if (!cv) return false;
    const ev = new MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX, clientY, button: 0, buttons: buttons != null ? buttons : (type === 'mouseup' ? 0 : 1) });
    cv.dispatchEvent(ev); return true;
  } catch { return false; }
}
// Round 32: synthetic MouseEvents reach normal menu buttons but not Almanac cards (they listen
// TOUCH_END inside a ScrollView). For guest clicks on the Almanac, hit-test card/tab nodes
// directly in UI/world space and run the same native switch methods host clicks use.
function hostAlmanacClick(fx, fy) {
  try {
    if (ROLE !== 'host' || sceneName() !== 'almanacScene') return false;
    const al = M.Almanac && M.Almanac.component; if (!al) return false;
    const v = cc.view.getVisibleSize(); const pt = new cc.Vec2(fx * v.width, (1 - fy) * v.height);
    const inBox = (node) => {
      try {
        if (!node || !node.isValid || !node.activeInHierarchy) return false;
        const ut = node.getComponent && node.getComponent(cc.UITransform);
        if (ut && ut.getBoundingBoxToWorld) { const b = ut.getBoundingBoxToWorld(); return !!b && pt.x >= b.x && pt.x <= b.x + b.width && pt.y >= b.y && pt.y <= b.y + b.height; }
        const w = node.worldPosition; return !!w && Math.abs(w.x - pt.x) < 80 && Math.abs(w.y - pt.y) < 110;
      } catch (e) { return false; }
    };
    // Round 34: MedalsWindow overlays the page and has its own cc.Button children (buttonExit,
    // prev/next, tutorial). Handle those first so guest clicks (forwarded as click intents) can
    // close/page the medals window; clicking empty window space must not fall through to cards.
    try {
      if (al.MedalsWindow && al.MedalsWindow.node && al.MedalsWindow.node.activeInHierarchy) {
        const root = al.MedalsWindow.node;
        let btns = []; try { btns = root.getComponentsInChildren(cc.Button) || []; } catch (e0) { btns = []; }
        for (const b of btns) {
          if (!b || !b.node || !inBox(b.node)) continue;
          const evs = Array.isArray(b.clickEvents) ? b.clickEvents : [];
          for (const ev of evs) {
            const h = ev && ev.handler ? String(ev.handler) : '';
            if (h && typeof al.MedalsWindow[h] === 'function') {
              try { al.MedalsWindow[h](ev.customEventData != null ? ev.customEventData : 0); } catch (e0) { /* ignore */ }
              pushLog('almanac', 'host click medals ' + String(b.node.name || h));
            }
          }
          return true;
        }
        if (inBox(root)) return true;
      }
    } catch (e0) { /* ignore */ }
    const hitTab = (comp) => {
      try {
        let n = comp && (comp.node || comp); if (!n) return false;
        for (let d = 0; d < 3 && n; d++) { if (inBox(n)) return true; n = n.parent; }
      } catch (e) { /* ignore */ }
      return false;
    };
    if (hitTab(al.zombieIcon) && (Number(al.currentWindow) | 0) !== 1) { al.switchToZombies(); pushLog('almanac', 'host click tab zombies'); return true; }
    if (hitTab(al.upgradeIcon) && (Number(al.currentWindow) | 0) !== 2) { al.switchToUpgrades(); pushLog('almanac', 'host click tab upgrades'); return true; }
    if (hitTab(al.plantIcon) && (Number(al.currentWindow) | 0) !== 0) { al.switchToPlants(); pushLog('almanac', 'host click tab plants'); return true; }
    const win = Number(al.currentWindow) | 0;
    const page = win === 0 ? al.almanacPlant : (win === 1 ? al.almanacZombie : null); if (!page) return false;
    const arr = win === 0 ? page.plantCFs : page.zombieCFs;
    for (const cf of (arr || [])) {
      if (!cf || !cf.node || !inBox(cf.node)) continue;
      if (win === 0) {
        if (page.currentPlantCF === cf) return true;
        page.currentPlantCF = cf; try { const r = page.switchPlantID(cf.ID); if (r && typeof r.catch === 'function') r.catch(() => {}); } catch (e) { /* ignore */ }
        pushLog('almanac', 'host click plant card -> ' + cf.ID); return true;
      }
      if (page.currentZombieCF === cf) return true;
      page.currentZombieCF = cf; try { const r = page.switchZombieID(cf.ID); if (r && typeof r.catch === 'function') r.catch(() => {}); } catch (e) { /* ignore */ }
      pushLog('almanac', 'host click zombie card -> ' + cf.ID); return true;
    }
    return false;
  } catch (e) { return false; }
}
function hostHandleClickIntent(m) {
  try {
    const type = String(m.type || 'down');
    let fx = Math.max(0, Math.min(1, Number(m.fx) || 0)), fy = Math.max(0, Math.min(1, Number(m.fy) || 0));
    try {
      if (m.wx != null && m.wy != null) {
        const vis = cc.view.getVisibleSize();
        if (vis && vis.width > 0 && vis.height > 0) { fx = Math.max(0, Math.min(1, Number(m.wx) / vis.width)); fy = Math.max(0, Math.min(1, 1 - Number(m.wy) / vis.height)); }
      }
    } catch (e) { /* ignore */ }
    const cv = document.getElementById('GameCanvas'); if (!cv) return false;
    const rect = cv.getBoundingClientRect(); if (!(rect.width > 0 && rect.height > 0)) return false;
    const cx = rect.left + fx * rect.width, cy = rect.top + fy * rect.height;
    hostClickState.lastAt = Date.now(); hostClickState.lastX = cx; hostClickState.lastY = cy;
    if (type === 'wheel') {
      try {
        const evW = new WheelEvent('wheel', { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy, deltaX: Number(m.dx) || 0, deltaY: Number(m.dy) || 0, deltaMode: 0 });
        cv.dispatchEvent(evW); return true;
      } catch (e) { return false; }
    }
    if (type === 'drag') {
      try {
        if (sceneName() !== 'worldMapScene') return false;
        const wm = M.WorldMapScene?.component; const cw = wm?.currentWM;
        if (!cw || (wm.isBusy && wm.isBusy())) return false;
        // Prefer the exact map-space delta computed by the guest (dxMap); legacy dx is a
        // fraction of the guest's 1024-unit logical width. Both pan the same map distance.
        const dx = (m.dxMap != null) ? (Number(m.dxMap) || 0) : ((Number(m.dx) || 0) * 1024);
        if (dx) { cw.velocity = 0; cw.moveBy(dx, 0); }
        try { sendSceneBroadcast(false); } catch (e2) { /* ignore */ }
        return true;
      } catch (e) { return false; }
    }
    if (type === 'down') {
      if (hostClickState.down) { try { dispatchSyntheticMouse('mouseup', hostClickState.lastX || cx, hostClickState.lastY || cy, 0); } catch (e) { /* ignore */ } }
      hostClickState.down = true;
      dispatchSyntheticMouse('mousemove', cx, cy, 0);
      return dispatchSyntheticMouse('mousedown', cx, cy, 1);
    }
    if (type === 'move') {
      if (!hostClickState.down) return false;
      return dispatchSyntheticMouse('mousemove', cx, cy, 1);
    }
    if (type === 'up') {
      if (!hostClickState.down) return false;
      hostClickState.down = false;
      const okNative = dispatchSyntheticMouse('mouseup', cx, cy, 0);
      // Almanac cards/tabs are TOUCH_END inside a ScrollView and don't respond to synthetic
      // mouse events; run the authoritative hit-test as well (idempotent if native already hit).
      if (sceneName() === 'almanacScene') { try { if (hostAlmanacClick(fx, fy)) return true; } catch (e) { /* ignore */ } }
      return okNative;
    }
    return false;
  } catch { return false; }
}

// ---------------------------------------------------------------------------
// Round 4: anti-divergence resync protocol (hash + guest integrity watchdog)
// ---------------------------------------------------------------------------
function fnv1a(str) { let h = 0x811c9dc5; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(16).padStart(8, '0'); }
function computeSnapHash(snap) {
  try {
    if (!snap) return null;
    const parts = [snap.levelId || '', snap.phase || '', snap.started ? 1 : 0, snap.sun | 0, snap.pf | 0, snap.wave | 0, snap.gt != null ? Math.floor(snap.gt * 10) : 0];
    for (const p of snap.plants || []) parts.push('p' + p.id + ':' + p.type + ':' + p.l + ':' + p.c + ':' + (p.hp | 0));
    for (const z of snap.zombies || []) parts.push('z' + z.id + ':' + z.type + ':' + z.l + ':' + Math.round(z.x) + ':' + (z.hp | 0));
    for (const s of snap.suns || []) parts.push('s' + s.id + ':' + (s.v | 0));
    for (const pr of snap.projectiles || []) parts.push('j' + pr.id + ':' + Math.round(pr.x));
    return fnv1a(parts.join('|'));
  } catch { return null; }
}
function sendResync(reason) {
  if (ROLE !== 'host') return;
  try {
    resyncState.hostEpoch++; resyncState.hostCount++; resyncState.lastResyncAt = Date.now(); resyncState.lastReason = reason || '';
    const snap = buildSnapshot();
    const msg = { t: 'resync', epoch: resyncState.hostEpoch, reason: reason || '', ts: Date.now(), scene: computeHostSceneInfo(), start: hostStartInfo, levelId: CURRENT_LEVEL, levelEpoch: sceneState.hostLevelEpoch, saveRev: saveState.rev, snapshot: snap, choosing: !!state.hostChoosing, hostEnded: state.hostEnded };
    sendFrame(msg);
    if (snap) { sendFrame(snap); co.lastSnapshot = snap; state.lastHash = snap.hash; }
    pushLog('resync', 'host sent resync epoch=' + resyncState.hostEpoch + ' reason=' + reason + ' levelEpoch=' + sceneState.hostLevelEpoch);
    updateHud();
  } catch (e) { pushWarn('sendResync: ' + (e.message || e)); }
}
function guestRequestResync(reason) {
  if (ROLE !== 'guest') return;
  const now = Date.now();
  if (now - resyncState.lastReqAt < 1500) return;
  resyncState.lastReqAt = now; resyncState.reqCount++;
  pushLog('resync', 'guest request resync (' + reason + ')');
  sendIntent('resync', { reason: String(reason || '') });
  showToast('检测到状态偏差，正在同步修正…', 1600);
}
async function guestApplyResync(m) {
  try {
    resyncState.guestCount++; resyncState.guestEpoch = Number(m.epoch) || 0; resyncState.lastResyncAt = Date.now(); resyncState.lastReason = String(m.reason || '');
    pushLog('resync', 'guest received resync epoch=' + resyncState.guestEpoch + ' reason=' + resyncState.lastReason);
    if (m.start) { pendingStart = m.start; state.startInfo = m.start; state.hostStartTs = m.start.ts ?? state.hostStartTs; }
    if (m.scene) { sceneState.hostInfo = m.scene; if (m.scene.hostName) connState.peerName = m.scene.hostName; }
    const inSameLevel = sceneName() === 'inGameScene' && !!lc() && (Number(m.levelEpoch) || 0) === sceneState.guestLevelEpoch;
    if (m.snapshot && state.frozen && state.guestGameStarted && inSameLevel && !state.ended) {
      clearMirrors(true); pendingSnapshot = null; applySnapshot(m.snapshot);
    } else if (m.snapshot) {
      pendingSnapshot = m.snapshot;
    }
    showToast('同步已修正 (#' + resyncState.guestCount + ')', 2000);
    updateHud();
  } catch (e) { pushWarn('guestApplyResync: ' + (e.message || e)); }
}
function guestCheckMirrorIntegrity() {
  if (ROLE !== 'guest' || !state.frozen || !state.guestGameStarted || state.ended) return;
  if (state.awaitingNewLc || co._guestTransitioning || sceneName() !== 'inGameScene') return;
  const snap = state.snapshot; if (!snap || !snap.seq) return;
  const problems = [];
  try {
    const zAll = [...(snap.zombies || []), ...((snap.dyingZombies || []).map(z => ({ ...z, dead: true })))];
    for (const [kind, arr, deadAllowed] of [['plants', snap.plants || [], false], ['zombies', zAll, true], ['suns', snap.suns || [], false], ['projectiles', snap.projectiles || [], false], ['drops', snap.drops || [], false]]) {
      const map = mirror[kind];
      for (const item of arr) {
        if (!item) continue;
        if (item.dead && !deadAllowed) continue;
        const e = map.get(item.id);
        if (!e) { problems.push(kind + ':missing-entry#' + item.id); continue; }
        if (e.removed) { problems.push(kind + ':removed#' + item.id); continue; }
        if (e.entity) {
          if (!e.entity.node || !e.entity.node.isValid) { problems.push(kind + ':dead-node#' + item.id); continue; }
          if (!item.dead && item.hp != null && Math.abs((e.entity.health ?? item.hp) - item.hp) > 25) problems.push(kind + ':hp#' + item.id);
        }
      }
      const arrIds = new Set(); for (const x of arr) if (x && x.id != null) arrIds.add(x.id);
      for (const [id, e] of map) {
        if (e && e.entity && e.entity.__coopLocalFly) continue; // guest is playing the ~1s collect flight; host already removed it from the list
        if (e && e.entity && ((e.entity.__coopHoldUntil && Date.now() < e.entity.__coopHoldUntil) || (e.entity.__coopHoldAnimUntil && Date.now() < e.entity.__coopHoldAnimUntil) || e.entity.__coopHostDead)) continue; // Round 32: dying animation in progress, intentionally absent from snapshot
        if (!arrIds.has(id)) { problems.push(kind + ':stale#' + id); if (problems.length > 6) break; }
      }
    }
  } catch (e) { problems.push('check:' + (e.message || e)); }
  if (problems.length) {
    pushLog('resync', 'integrity mismatch: ' + problems.slice(0, 5).join(', '));
    guestRequestResync('integrity:' + problems.slice(0, 3).join(','));
  }
}

// ---------------------------------------------------------------------------
// Round 5: language preference (default ZH at boot, respect manual change afterwards)
// ---------------------------------------------------------------------------
function setLanguage(code, opts) {
  try {
    const ML = M.MultiLanguage; if (!ML) return false;
    const n = Number(code); if (!Number.isFinite(n)) return false;
    const manual = !(opts && opts.manual === false);
    ML.currentLanguage = ((Math.trunc(n) % 2) + 2) % 2;
    try { if (M.Setting && typeof M.Setting.saveSettings === 'function') M.Setting.saveSettings(); } catch { /* ignore */ }
    try { const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'); s.Language = ML.currentLanguage; localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* ignore */ }
    if (manual) { state.manualLang = true; try { localStorage.setItem(LANG_MANUAL_KEY, '1'); } catch { /* ignore */ } }
    else { state.manualLang = false; try { localStorage.removeItem(LANG_MANUAL_KEY); } catch { /* ignore */ } }
    state.langForced = !state.manualLang;
    pushLog('lang', 'setLanguage ' + ML.currentLanguage + ' manual=' + state.manualLang);
    updateHud();
    return true;
  } catch { return false; }
}
function enforceDefaultChinese() {
  // Boot default (and self-heal only while the player has not chosen a language): force ZH.
  if (state.manualLang) return;
  forceChinese(true); state.langForced = true;
}
function ensureBootLanguage() {
  try {
    let manual = false; try { manual = localStorage.getItem(LANG_MANUAL_KEY) === '1'; } catch { /* ignore */ }
    state.manualLang = manual; state.langForced = !manual;
    if (manual) {
      try { const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'); const ML = M.MultiLanguage; if (ML && (s.Language === 0 || s.Language === 1)) ML.currentLanguage = s.Language; } catch { /* ignore */ }
      pushLog('lang', 'boot: manual language preference honored (lang=' + (M.MultiLanguage ? M.MultiLanguage.currentLanguage : '?') + ')');
    } else {
      forceChinese(true); state.langForced = true;
      pushLog('lang', 'boot: default Chinese (not manual) -> ML.currentLanguage=' + (M.MultiLanguage ? M.MultiLanguage.currentLanguage : '?'));
    }
  } catch { /* ignore */ }
}
function installLanguageHooks() {
  const S = M.SettingWindow;
  if (!S || !S.prototype || S.prototype.__coopLangPatch) return;
  const origSwitch = S.prototype.switchLanguage;
  if (typeof origSwitch === 'function') {
    S.prototype.switchLanguage = function () {
      const r = origSwitch.apply(this, arguments);
      try {
        state.manualLang = true; state.langForced = false;
        try { localStorage.setItem(LANG_MANUAL_KEY, '1'); } catch { /* ignore */ }
        pushLog('lang', 'switchLanguage (manual) -> ' + (M.MultiLanguage ? M.MultiLanguage.currentLanguage : '?'));
        updateHud();
      } catch { /* ignore */ }
      return r;
    };
  }
  S.prototype.__coopLangPatch = true;
  pushLog('patch', 'SettingWindow.switchLanguage language-preference hook installed');
}

// ---------------------------------------------------------------------------
// Round 5: conveyor levels (host snapshot + guest mirror, guest conveyor frozen)
// ---------------------------------------------------------------------------
function getConveyor() { try { return M.Conveyor?.component || null; } catch { return null; } }
function conveyorCardsOf(cv) {
  if (!cv) return [];
  const out = [];
  const pushSlots = (arr, lane) => (arr || []).forEach((s, i) => {
    const card = s && s.card; if (!card) return;
    let type = null; try { type = card.Type || (card.ca && card.ca.Type) || null; } catch { /* ignore */ }
    if (!type) return;
    out.push({ type, lane, slot: i, chosen: !!(card.ca && card.ca.Chosen), boosted: !!(card.PP_BOOSTED || card.FORCE_BOOSTED) });
  });
  if (cv.isVertical) pushSlots(cv.laneVertslots, 0); else { pushSlots(cv.lane1slots, 1); pushSlots(cv.lane2slots, 2); }
  return out;
}
function hostConveyorSnapshot() {
  try {
    const cv = getConveyor(); if (!cv) return null;
    const cards = conveyorCardsOf(cv);
    const list = (cv.plantList || []).map(p => ({ type: p.PlantType, weight: p.Weight, maxDelivered: p.MaxDelivered }));
    if (!cards.length && !list.length && !cv.shown) return null;
    const ui = uiComp();
    let sel = null; try { sel = ui && ui.index === 8 && ui.currentFreeCF ? (ui.currentFreeCF.Type || null) : null; } catch { sel = null; }
    return { isVertical: !!cv.isVertical, cards, drop: round2(Number(cv.dropCountdown) || 0), sel, plantList: list, shown: !!cv.shown, maxSlots: cv.isVertical ? ((cv.laneVertslots || []).length) : ((cv.lane1slots || []).length + (cv.lane2slots || []).length) };
  } catch { return null; }
}
async function guestReconcileConveyor(hostInfo) {
  if (ROLE !== 'guest' || !hostInfo) return;
  const cv = getConveyor(); if (!cv) return;
  const hostCards = Array.isArray(hostInfo.cards) ? hostInfo.cards : [];
  const cur = conveyorCardsOf(cv);
  const key = (arr) => arr.map(c => c.lane + ':' + c.type).join('|');
  if (key(cur) !== key(hostCards)) {
    try { for (const c of (cv.getCards ? cv.getCards() : [])) { try { cv.spliceCard(c); } catch { /* ignore */ } } } catch { /* ignore */ }
    await sleep(30);
    const sorted = hostCards.slice().sort((a, b) => (a.lane - b.lane) || (a.slot - b.slot));
    for (const hc of sorted) {
      try {
        const lane = cv.isVertical ? 0 : (hc.lane === 2 ? 2 : 1);
        await cv.sendPlant({ PlantType: hc.type, PlantTypeData: 1, Weight: 1, MaxDelivered: 1 }, lane, false, !!hc.boosted);
      } catch (e) { noteMirrorError('conveyor mirror add ' + hc.type + ': ' + (e.message || e)); }
      await sleep(25);
    }
    pushLog('conveyor', 'guest conveyor rebuilt ' + JSON.stringify(conveyorCardsOf(cv).map(c => c.type)) + ' (host ' + JSON.stringify(hostCards.map(c => c.type)) + ')');
  }
  try {
    if (typeof hostInfo.drop === 'number') {
      cv.dropCountdown = hostInfo.drop;
      cv.__coopDropBase = hostInfo.drop; cv.__coopDropAt = Date.now();
    }
  } catch { /* ignore */ }
  try {
    const ui = uiComp();
    const wantSel = hostInfo.sel || null;
    const curSel = ui && ui.index === 8 && ui.currentFreeCF ? (ui.currentFreeCF.Type || null) : null;
    if (wantSel !== curSel) {
      co._applyingConveyor = true; co._applyingUi = true;
      try {
        if (!wantSel) { if (ui && ui.index !== -1 && M.UI && M.UI.prototype) M.UI.prototype.tryChangingIndex.call(ui, -1); }
        else { const card = (cv.getCards ? cv.getCards() : []).find(c => c && c.Type === wantSel); if (card) cv.chooseCard(card, card.ca); }
      } catch { /* ignore */ } finally { co._applyingUi = false; co._applyingConveyor = false; }
    }
  } catch { /* ignore */ }
}
function conveyorStateView() {
  try {
    if (ROLE === 'host') { const h = hostConveyorSnapshot(); return { host: h, guest: null, mirrored: false, at: Date.now() }; }
    const cv = getConveyor();
    let sel = null; try { const ui = uiComp(); sel = ui && ui.index === 8 && ui.currentFreeCF ? (ui.currentFreeCF.Type || null) : null; } catch { sel = null; }
    let gDrop = cv ? round2(Number(cv.dropCountdown) || 0) : 0;
    if (cv && typeof cv.__coopDropBase === 'number' && cv.__coopDropAt) gDrop = round2(Math.max(0, cv.__coopDropBase - (Date.now() - cv.__coopDropAt) / 1000));
    const g = cv ? { isVertical: !!cv.isVertical, cards: conveyorCardsOf(cv), drop: gDrop, sel, frozen: true } : null;
    const h = state.snapshotDetail?.conveyor || state.snapshot?.conveyor || null;
    return { host: h, guest: g, mirrored: !!(g && h && (() => { const k = (arr) => (arr || []).map(c => c.lane + ':' + c.type).join('|'); return k(g.cards) === k(h.cards); })()), at: Date.now() };
  } catch { return { host: null, guest: null, mirrored: false, at: Date.now() }; }
}

// ---------------------------------------------------------------------------
// Round 5: drops (coins/gems/plant-food/sprouts) mirror + collect intents
// ---------------------------------------------------------------------------
function droppingLayerNode() { try { return M.droppings?.layer || getCC().find('Canvas/UIInGameUpper/Dropping') || null; } catch { return null; } }
function dropCompOfNode(node) {
  try { const comps = node.components || node._components || []; for (const c of comps) { if (c && typeof c.DroppingType === 'string') return c; } } catch { /* ignore */ }
  return null;
}
function hostAllDrops() {
  const out = []; const seen = new Set();
  try {
    const layer = droppingLayerNode();
    if (layer) {
      for (const node of layer.children || []) {
        if (!node || !node.isValid) continue;
        const comp = dropCompOfNode(node); if (!comp || comp.collected) continue;
        const dt = comp.DroppingType || 'sun';
        if (!comp.__netId) comp.__netId = ++netSeq;
        let gold = false;
        if (dt === 'coin') gold = comp.__coopDropGold != null ? !!comp.__coopDropGold : (Number(comp.value) >= 100);
        out.push({ id: comp.__netId, kind: dt === 'coin' ? (gold ? 'coinGold' : 'coinSilver') : dt, dt, value: Number(comp.value) || 0, gold, x: round1(comp.worldPositionX), y: round1(comp.worldPositionY), h: round1(comp.height || 0) });
        seen.add(comp.__netId);
      }
    }
    for (const s of (getDroppingsController()?.sunPool || [])) {
      if (!s || s.collected) continue;
      if (!s.__netId) s.__netId = ++netSeq;
      if (seen.has(s.__netId)) continue;
      out.push({ id: s.__netId, kind: 'sun', dt: 'sun', value: Number(s.value) || 0, gold: false, x: round1(s.worldPositionX), y: round1(s.worldPositionY), h: round1(s.height || 0) });
    }
  } catch { /* ignore */ }
  return out;
}
async function spawnDropMirror(d) {
  const cc = getCC(); const helper = M.sunflower; const pos = new cc.Vec2(d.x, d.y);
  const kind = d.kind || 'coinSilver';
  let ent = null;
  const need = (fn, ...args) => { if (!helper || typeof helper[fn] !== 'function') throw new Error('sunflower.' + fn + ' missing'); return helper[fn](...args); };
  if (kind === 'coinSilver' || kind === 'coinGold') ent = need('dropOneCoin', pos, kind === 'coinGold' ? 1 : 0);
  else if (kind === 'gem') ent = need('dropOneGem', pos);
  else if (kind === 'plantfood') ent = need('producePlantFood', pos);
  else if (kind === 'sprout') ent = need('dropOneSprout', pos);
  else if (kind === 'ticket') ent = need('dropOneTicket', pos);
  else if (kind === 'sun') ent = (M.sunflower && typeof M.sunflower.produceSun === 'function') ? M.sunflower.produceSun(d.value || 50, pos, 0, false)[0] : null;
  if (!ent) throw new Error('no drop helper for ' + kind);
  ent.__coopMirror = true; ent.__coopMirrorKind = 'drop'; ent.__netId = d.id; ent.__coopDropGold = kind === 'coinGold';
  silenceMirrorDb(ent);
  try {
    ent.linearVelocity = new cc.Vec2(0, 0); ent.bodyLinearVelocity = 0; ent.gravity = 0;
    ent.existTime = 1e9; ent.willFade = false; ent.fadingStarted = false; ent.fadingCountdown = 1e9; ent.collected = false;
    ent.worldPositionX = d.x; ent.worldPositionY = d.y; ent.height = d.h || 0;
  } catch { /* ignore */ }
  ent.__coopTx = d.x; ent.__coopTy = d.y; ent.__coopTz = d.h || 0;
  return ent;
}
function updateDropMirror(ent, d) {
  ent.__coopTx = d.x; ent.__coopTy = d.y; ent.__coopTz = d.h || 0;
  try {
    const dx = Math.abs((ent.worldPositionX ?? d.x) - d.x), dy = Math.abs((ent.worldPositionY ?? d.y) - d.y);
    if (dx > 160 || dy > 160) { ent.worldPositionX = d.x; ent.worldPositionY = d.y; ent.height = d.h || 0; }
    if (ent.__coopIntentSent && Date.now() - (ent.__coopIntentAt || 0) > 900) { try { if (!ent.collectable || ent.collectable()) ent.__coopIntentSent = false; } catch { /* ignore */ } }
  } catch { /* ignore */ }
}
function hostCollectDrop(id) {
  try {
    const layer = droppingLayerNode();
    if (layer) {
      for (const node of layer.children || []) {
        const comp = dropCompOfNode(node);
        if (comp && comp.__netId === id && !comp.collected) {
          if (!comp.collectable || comp.collectable()) { comp.collect(); return true; }
          return false;
        }
      }
    }
    const sun = (getDroppingsController()?.sunPool || []).find(s => s && s.__netId === id && !s.collected);
    if (sun && sun.collectable && sun.collectable()) { sun.collect(); return true; }
    return false;
  } catch { return false; }
}
function countDrops(list) { const c = {}; for (const d of list || []) { const k = d.kind || d.dt || '?'; c[k] = (c[k] || 0) + 1; } return c; }
function dropsStateView() {
  try {
    if (ROLE === 'host') { const list = hostAllDrops(); return { host: list, guest: null, counts: { host: countDrops(list), guest: {} }, mirrored: false }; }
    const g = [];
    for (const e of mirror.drops.values()) g.push({ id: e.id, kind: e.type || (e.data && e.data.kind), has: !!e.entity, pending: !!e.pending, failed: !!e.failed, x: e.data && e.data.x, y: e.data && e.data.y, h: e.data && e.data.h });
    for (const e of mirror.suns.values()) g.push({ id: e.id, kind: 'sun', has: !!e.entity, pending: !!e.pending, failed: !!e.failed, x: e.data && e.data.x, y: e.data && e.data.y, h: e.data && e.data.h });
    const snap = state.snapshotDetail || state.snapshot;
    const h = []; if (snap) { for (const d of snap.drops || []) h.push({ ...d }); for (const s of snap.suns || []) h.push({ id: s.id, kind: 'sun', value: s.v, x: s.x, y: s.y, h: s.h }); }
    return { host: h, guest: g, counts: { host: countDrops(h), guest: countDrops(g) }, mirrored: h.length === g.filter(x => x.has).length };
  } catch { return { host: [], guest: [], counts: { host: {}, guest: {} }, mirrored: false }; }
}

// ---------------------------------------------------------------------------
// Round 5: tombstones mirror (host cm.tombPool -> guest LnC.SpawnTomb)
// ---------------------------------------------------------------------------
function hostTombs() {
  const out = [];
  try {
    const cm = getCm(); if (!cm) return out;
    for (const t of (cm.tombPool || [])) {
      if (!t || !t.node || !t.node.isValid) continue;
      if (!t.__netId) t.__netId = ++netSeq;
      const type = t.Tombstone_Type || (t.Tomb_Type_Data && (t.Tomb_Type_Data.CODENAME || t.Tomb_Type_Data.Zombie_Type)) || null;
      out.push({ id: t.__netId, type, l: t.lIndex, c: t.cIndex, x: round1(t.worldPositionX), y: round1(t.worldPositionY), hp: Number(t.health) || 0 });
    }
  } catch { /* ignore */ }
  return out;
}
async function guestReconcileTombs(list) {
  if (ROLE !== 'guest') return;
  const arr = Array.isArray(list) ? list : [];
  try {
    const cm = getCm();
    if (cm) {
      for (const t of [...(cm.tombPool || [])]) {
        if (!t || !t.node || !t.node.isValid) continue;
        // Keep mirrored tombs AND any cell that is currently being (re)spawned from the host list;
        // never destroy our own pending tomb between the async SpawnTomb and its entity assignment.
        const wanted = [...mirror.tombs.values()].some(e => e.entity === t || (e.data && e.data.l === t.lIndex && e.data.c === t.cIndex))
          || arr.some(g => g && g.l === t.lIndex && g.c === t.cIndex);
        if (!wanted) { try { t.node.destroy(); } catch { /* ignore */ } }
      }
    }
  } catch { /* ignore */ }
  const seen = new Set();
  for (const g of arr) {
    if (!g || !g.id || !g.type) continue;
    seen.add(g.id);
    let e = mirror.tombs.get(g.id);
    if (!e) {
      e = { id: g.id, type: g.type, data: g, entity: null, pending: true };
      mirror.tombs.set(g.id, e);
      (async () => {
        try {
          await sleep(180); // let destroyed local gravestones release their LnC.tombstone flags
          const lnc = M.Square.getLnC(g.l, g.c); if (!lnc) throw new Error('no LnC');
          let tomb = null;
          for (let attempt = 0; attempt < 4 && !tomb; attempt++) {
            try { await lnc.SpawnTomb(g.type, false, false, false); } catch (err) { pushLog('tomb', 'SpawnTomb attempt ' + attempt + ': ' + (err && err.message || err)); }
            await sleep(140 + attempt * 80);
            const cm = getCm();
            tomb = lnc.tombstone || (cm?.tombPool || []).find(t => t && t.lIndex === g.l && t.cIndex === g.c) || null;
          }
          if (!tomb) throw new Error('tomb not spawned (cell=' + g.l + ',' + g.c + ')');
          tomb.__coopMirror = true; tomb.__coopMirrorKind = 'tomb'; tomb.__netId = g.id;
          e.entity = tomb; e.pending = false;
        } catch (err) { e.pending = false; e.failed = true; noteMirrorError('tomb mirror ' + g.type + '@' + g.l + ',' + g.c + ' failed: ' + (err && err.message || err)); }
      })();
    } else { e.data = g; }
  }
  for (const [id, e] of [...mirror.tombs]) {
    if (seen.has(id)) continue;
    mirror.tombs.delete(id);
    try { if (e.entity && e.entity.node && e.entity.node.isValid) e.entity.node.destroy(); } catch { /* ignore */ }
  }
}
function gravesStateView() {
  try {
    if (ROLE === 'host') { const h = hostTombs(); return { host: h, guest: null, mirrored: false }; }
    const g = [...mirror.tombs.values()].map(e => ({ id: e.id, type: e.type, l: e.data && e.data.l, c: e.data && e.data.c, has: !!e.entity, pending: !!e.pending, failed: !!e.failed }));
    const snap = state.snapshotDetail || state.snapshot; const h = (snap && Array.isArray(snap.graves) ? snap.graves : []).map(x => ({ ...x }));
    return { host: h, guest: g, mirrored: h.length === g.filter(x => x.has).length && g.every(x => x.has) };
  } catch { return { host: [], guest: [], mirrored: false }; }
}

// ---------------------------------------------------------------------------
// Round 5: dying zombies (dead but still animating on host) + hit reaction
// ---------------------------------------------------------------------------
function hostDyingZombies(aliveIds) {
  const out = []; const seen = new Set();
  try {
    const zComp = M.Zombie;
    for (let l = 0; l < 5; l++) {
      let lane = null; try { lane = M.Square.getLane(l); } catch { lane = null; }
      const layer = lane && lane.zombieLayer; if (!layer) continue;
      for (const node of layer.children || []) {
        if (!node || !node.isValid) continue;
        let z = null;
        try { z = zComp ? node.getComponent(zComp) : null; } catch { z = null; }
        if (!z) { try { const cs = node.components || node._components || []; z = cs.find(c => c && c.Zombie_Type != null && c.dead === true) || null; } catch { z = null; } }
        if (!z || !z.dead) continue;
        if (aliveIds && z.__netId != null && aliveIds.has(z.__netId)) continue;
        if (seen.has(z)) continue; seen.add(z);
        if (!z.__netId) z.__netId = ++netSeq;
        out.push({ id: z.__netId, type: z.Zombie_Type, l, x: round1(z.worldPositionX), y: round1(z.worldPositionY), ht: round1(z.height || 0), head: !!z.haveHead, arm: !!z.haveArm, slots: hostSlotState(z), children: hostChildState(z), anim: animNameOf(z), animT: animTimeOf(z), hyp: !!z.hypnotized, rev: !!z.reversed, dead: true, armors: [] });
      }
    }
  } catch { /* ignore */ }
  return out;
}
function dyingZombiesStateView() {
  try {
    if (ROLE === 'host') {
      const alive = new Set();
      try { const cm = getCm(); for (const z of [...(cm?.zombiePool || []), ...(cm?.hypnoZombiePool || [])]) if (z && z.__netId != null) alive.add(z.__netId); } catch { /* ignore */ }
      return { host: hostDyingZombies(alive), guest: null };
    }
    const g = [];
    for (const e of mirror.zombies.values()) { if (e.data && e.data.dead) g.push({ id: e.id, type: e.type, anim: e.data.anim || null, has: !!e.entity, pending: !!e.pending, failed: !!e.failed, dead: true }); }
    const snap = state.snapshotDetail || state.snapshot;
    const h = (snap && Array.isArray(snap.dyingZombies) ? snap.dyingZombies : []).map(z => ({ id: z.id, type: z.type, anim: z.anim || null, dead: true }));
    return { host: h, guest: g };
  } catch { return { host: [], guest: [] }; }
}
function projectilesStateView() {
  try {
    if (ROLE === 'host') {
      const list = []; const pmc = M.projectileHelper?.manager;
      for (const p of ((pmc && pmc.prjPool) || [])) { if (!p || !p.node) continue; list.push({ id: p.__netId || null, type: p.__coopPrjType || null, x: Math.round(p.worldPositionX || 0), y: Math.round(p.worldPositionY || 0), dead: !!p.dead }); }
      return { host: list, guest: null };
    }
    const snap = state.snapshotDetail || state.snapshot;
    const h = (snap && snap.projectiles || []).map(p => ({ id: p.id, type: p.type, x: p.x, y: p.y, h: p.ht }));
    const g = mirrorInfo().projectiles.map(e => ({ id: e.id, type: e.type, has: e.has, failed: e.failed }));
    return { host: h, guest: g };
  } catch { return { host: [], guest: [] }; }
}

let endOverlayEl = null;
function showEndOverlay(result) {
  try {
    if (!endOverlayEl) {
      endOverlayEl = document.createElement('div');
      endOverlayEl.id = 'pvz2-ended-overlay';
      endOverlayEl.style.cssText = 'position:' + (shellMode ? 'absolute' : 'fixed') + ';left:50%;top:14px;transform:translateX(-50%);z-index:99995;display:none;flex-direction:column;align-items:center;justify-content:center;gap:4px;padding:8px 18px;border-radius:10px;background:rgba(0,0,0,.62);color:#fff;pointer-events:none;font-family:inherit;text-align:center;';
      const title = document.createElement('div');
      title.id = 'pvz2-ended-title';
      title.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;';
      const sub = document.createElement('div');
      sub.id = 'pvz2-ended-sub';
      sub.style.cssText = 'font-size:13px;opacity:.92;';
      endOverlayEl.appendChild(title);
      endOverlayEl.appendChild(sub);
      appendStageChild(endOverlayEl);
    }
    const title = endOverlayEl.querySelector('#pvz2-ended-title');
    const sub = endOverlayEl.querySelector('#pvz2-ended-sub');
    if (result === 'win') {
      title.textContent = '胜利！'; title.style.color = '#ffe66d';
      sub.textContent = '等待房主领取奖励并继续…（自动跟随原生结算）';
    } else {
      title.textContent = '失败'; title.style.color = '#ff6b6b';
      sub.textContent = '等待房主重新开始或返回…';
    }
    endOverlayEl.style.display = 'flex';
    endOverlayEl.style.pointerEvents = 'none';
  } catch (e) { pushWarn('showEndOverlay: ' + (e.message || e)); }
}
function hideEndOverlay() {
  try {
    if (endOverlayEl) endOverlayEl.style.display = 'none';
    const back = document.getElementById('pvz2-return-lobby');
    if (back && endOverlayEl && endOverlayEl.contains(back)) {
      if (shellMode) {
        (document.getElementById('pz-nav') || document.body).appendChild(back);
        shellStyleButton(back);
        back.style.cssText += ';background:#ffdc53!important;color:#5c3900!important;border-color:#ffd23b!important;box-shadow:0 2px 0 #dcb545;min-height:38px;padding:7px 12px;font-size:13px;';
      } else {
        document.body.appendChild(back);
        back.style.position = 'fixed'; back.style.right = '6px'; back.style.bottom = '30px';
        back.style.opacity = '0.75'; back.style.fontSize = '11px'; back.style.padding = '2px 7px';
      }
    }
  } catch { /* ignore */ }
}
function finishGuestGame(result, snap) {
  if (ROLE !== 'guest' || state.ended) return;
  const res = result === 'lose' ? 'lose' : 'win';
  state.ended = res; co.ended = res;
  pushLog('guest', 'level ended: ' + res + (snap && snap.gt != null ? ' gt=' + snap.gt : '') + ' -> keep mirroring, waiting for host native continue');
  // Round 17: do NOT freeze a final frame behind a custom 'return to room' overlay. Keep
  // mirroring snapshots and follow the host's native victory -> prize -> award / next level flow.
  guestResetPowerLocal('level-ended');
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
    // Hide the remote cursor when the scene changes so a stale arrow never
    // stays at the old position (e.g. a menu icon in the previous scene).
    const curScene = sceneName();
    if (curScene !== hudLastScene) {
      hudLastScene = curScene;
      try { cursor.remote.vis = false; renderRemoteCursor(); } catch { /* ignore */ }
    }
    // ---- persistent status bar (green / yellow / red) ----
    const st = connectionStatusNow();
    const age = connState.lastPeerAt ? Date.now() - connState.lastPeerAt : null;
    const peer = pairNameSafe();
    const rtt = connState.rttMs != null ? Math.round(connState.rttMs) + 'ms' : '--';
    let text = '', color = '#4caf50';
    if (state.wsState !== 'open') { text = '连接断开，正在重连…'; color = '#f44336'; }
    else if (!state.paired) { text = '等待队友加入…（房间 ' + ROOM + '）'; color = '#ffc107'; }
    else if (st === 'offline') {
      const secs = Math.floor(((connState.offlineSince || state.peerLeftAt || Date.now()) && (Date.now() - (connState.offlineSince || state.peerLeftAt || Date.now()))) / 1000);
      text = (ROLE === 'host' ? '队友已离线，已暂停等待重连…' : '主机已离线，正在重连…') + '（' + Math.max(0, secs) + 's）';
      color = '#f44336';
    } else if (st === 'unstable') { text = '网络不稳定 · 队友:' + peer + ' · ' + rtt; color = '#ffc107'; }
    else { text = '联机正常 · 队友:' + peer + ' · ' + rtt; color = '#4caf50'; }
    if (shellMode) { color = color === '#4caf50' ? '#1b8a4a' : (color === '#ffc107' ? '#b7791f' : '#d93025'); }
    if (hudStatusEl && (hudStatusEl.__txt !== text || hudStatusEl.__color !== color)) {
      hudStatusEl.__txt = text; hudStatusEl.__color = color;
      hudStatusEl.textContent = text; hudStatusEl.style.color = color;
    }
    const line1 = `COOP ${ROLE.toUpperCase()} · room ${ROOM} · ${NAME}${connState.hostPaused ? ' · 已暂停' : ''}`;
    const line2 = `phase:${state.phase} · seq:${state.seq} · frozen:${state.frozen ? 'yes' : 'no'} · ${ROLE === 'host' ? '' : 'mirror '}${ROLE === 'host' ? '' : `p${mirror.plants.size}/z${mirror.zombies.size}/s${mirror.suns.size}/j${mirror.projectiles.size}`} · sun:${ROLE === 'host' ? (sunComp()?.CurrentValue ?? '-') : (snapSun ?? '-')}` + (state.ended ? ` · ENDED:${state.ended}` : '');
    let extra = '';
    extra += `\nsave rev:${ROLE === 'guest' ? saveState.appliedRev : saveState.ackRev}${saveState.pending ? ' (保存中…)' : ''}${saveState.error ? ' · ERR:' + saveState.error : ''} · ping:${connState.rttMs != null ? Math.round(connState.rttMs) + 'ms' : '--'} · resync:${ROLE === 'host' ? resyncState.hostCount : resyncState.guestCount}`;
    if (state.error) extra += '\nERR: ' + state.error;
    if (state.resyncError) extra += '\nRESYNC: ' + state.resyncError;
    if (ROLE === 'guest' && !state.paired && state.peerLeftAt && !state.ended) extra += '\n等待主机重连…';
    if (shellMode) {
      // Standard page: concise status line + two player cards + connection/level
      // fields in the left panel; detailed COOP HOST/phase text only in #coop-debug.
      hudLineEl.textContent = '房主:' + (NAMES[0] || '房主') + ' · 队友:' + (NAMES[1] || '队友');
      if (pzPlayersEl) {
        const selfOnline = state.wsState === 'open';
        const peerOnline = state.paired && state.wsState === 'open' && st !== 'offline';
        const cards = [0, 1].map((seat) => {
          const self = seat === SEAT;
          const online = self ? selfOnline : peerOnline;
          const nm = NAMES[seat] || (seat === 0 ? '房主' : '队友');
          let status;
          if (online) status = (seat === 0 ? '房主' : '队友') + ' · 在线';
          else if (self) status = (seat === 0 ? '房主' : '队友') + ' · 连接中…';
          else if (state.wsState === 'open' && !state.paired) status = '队友 · 等待加入/重连';
          else status = '队友 · 离线/重连中';
          return '<div class="pz-player' + (online ? '' : ' offline') + '" data-seat="' + seat + '"><strong>' + escHtml(nm) + (self ? '<span class="tag">你</span>' : '') + '</strong><small><span class="dot"></span>' + escHtml(status) + '</small></div>';
        }).join('');
        if (cards !== playersCardsSig) { pzPlayersEl.innerHTML = cards; playersCardsSig = cards; }
      }
      const lvTxt = sceneLabelForHud();
      if (pzLevelEl && pzLevelEl.__txt !== lvTxt) { pzLevelEl.__txt = lvTxt; pzLevelEl.textContent = lvTxt; }
      const roomTxt = ROOM || '-';
      if (pzRoomEl && pzRoomEl.__txt !== roomTxt) { pzRoomEl.__txt = roomTxt; pzRoomEl.textContent = roomTxt; }
      if (pzConnEl) {
        let ctext;
        if (state.wsState !== 'open') ctext = '连接中…';
        else if (!state.paired) ctext = '等待队友';
        else if (st === 'offline') ctext = ROLE === 'host' ? '队友掉线' : '正在重连';
        else if (st === 'unstable') ctext = '网络不稳定';
        else ctext = '在线';
        if (pzConnEl.__txt !== ctext) { pzConnEl.__txt = ctext; pzConnEl.textContent = ctext; }
      }
      const botTxt = state.ready ? ('房间 ' + ROOM + ' · 你是' + (ROLE === 'host' ? '房主' : '队友') + ' · 切到后台标签页可能降低帧率') : '正在加载游戏…';
      if (pzBottomEl && pzBottomEl.__txt !== botTxt) { pzBottomEl.__txt = botTxt; pzBottomEl.textContent = botTxt; }
      const loadEl = document.getElementById('pz-loading');
      if (loadEl) {
        if (state.ready) {
          if (!hudLoadDone) { hudLoadDone = true; loadEl.classList.add('hide'); bootReadySignal(); }
        } else if (!window.__pvz2Boot) {
          if (loadEl.classList.contains('hide')) loadEl.classList.remove('hide');
          const loadText = document.getElementById('pz-loading-text');
          if (loadText && loadText.__txt !== '正在加载游戏资源…（共 500+ 个文件，首次进入约 10–20 秒）') { loadText.__txt = '正在加载游戏资源…（共 500+ 个文件，首次进入约 10–20 秒）'; loadText.textContent = loadText.__txt; }
        }
      }
      if (debugEl && debugOpen) { try { debugEl.textContent = JSON.stringify(dumpState(), null, 1).slice(0, 2500); } catch { /* ignore */ } }
      return;
    }
    const _hudTxt = line1 + '\n' + line2 + extra;
    if (hudLineEl.__txt !== _hudTxt) { hudLineEl.__txt = _hudTxt; hudLineEl.textContent = _hudTxt; }
    if (debugEl && debugOpen) {
      const st2 = dumpState();
      debugEl.textContent = JSON.stringify(st2, null, 1).slice(0, 2500);
    }
  } catch { /* ignore */ }
}
rAFEvery(250, () => { try { updateHud(); } catch (e) { /* ignore */ } });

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
function sendJsonRaw(json) {
  if (!wsOpen()) return false;
  try { ws.send(json); return true; } catch (e) { pushWarn('ws send: ' + e.message); return false; }
}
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
    sendFrame({ t: 'hello', seat: SEAT, role: ROLE, room: ROOM, name: NAME, levelId: CURRENT_LEVEL, phase: state.phase, frozen: state.frozen, lang: (() => { try { return M.MultiLanguage ? M.MultiLanguage.currentLanguage : 1; } catch { return 1; } })() });
    if (ROLE === 'host' && hostStartInfo && (state.hostStarted || state.hostChoosing)) { sendHostStart(true); if (state.hostStarted) { hostTickSnapshot(true); } }
    if (ROLE === 'guest' && state.hostStartTs && state.guestGameStarted) { /* host will push scene/start/resync on peer-joined */ }
  });
  sock.addEventListener('message', (ev) => {
    if (ws !== sock) return;
    if (typeof ev.data !== 'string') return;
    if (ev.data.length > MAX_WS_FRAME) { pushWarn('ws frame too large ignored (' + ev.data.length + ')'); return; }
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (!m || typeof m !== 'object') return;
    try {
      // Control frames (no `t`): room save channel comes first (round 4 server contract).
      if (!m.t) {
        if (m.type === 'room-save') { onRoomSaveFrame(m); return; }
        if (m.type === 'save-error') { onSaveErrorFrame(m); return; }
        onControlMessage(m);
        return;
      }
      notePeerMessage();
      onDataMessage(m);
    } catch (e) { pushWarn('message handler: ' + (e && e.message || e)); }
  });
  sock.addEventListener('close', (ev) => {
    if (ws !== sock) return;
    state.wsState = 'closed'; state.paired = false; updateHud();
    connState.status = 'reconnecting';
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
    notePeerMessage();
    if (ROLE === 'guest' && paired) {
      state.peerLeftAt = 0; connState.offlineSince = 0; hideReenterButton();
      if (connState.hostClosed) { /* room was replaced by a new host page: reset closed flag */ connState.hostClosed = false; }
      if (connState.overlayKind === 'guest-wait') hideOfflineOverlay();
      state.resyncError = null;
      // Recovered from an outage: ask the host for a full state resync.
      if (state.hostStartTs && (state.guestGameStarted || state.guestStarting)) {
        try { sendFrame({ t: 'resync-req', reason: 'guest-rejoined' }); } catch { /* ignore */ }
      }
      sendSceneAck(sceneState.hostInfo || { seq: 0 });
    }
    if (ROLE === 'host' && paired) {
      hostIntentState.lastSeq = 0; // a (re)joining guest restarts its intent sequence
      connState.ignorePeerPause = false;
      connState.offlineSince = 0; state.peerLeftAt = 0;
      if (connState.hostPaused) { setHostPaused(false, 'peer re-joined'); hideOfflineOverlay(); }
      if (hostStartInfo && (state.hostStarted || state.hostChoosing)) { sendHostStart(true); hostTickSnapshot(true); }
      sendSceneBroadcast(true);
      if (state.hostStarted || state.hostChoosing) sendResync('peer-joined');
      if (saveState.lastPP) { saveState.dirty = true; flushHostSave('peer-joined'); }
    }
  } else if (m.type === 'peer-left') {
    state.paired = false; state.peerLeftAt = Date.now(); connState.offlineSince = Date.now(); updateHud();
    pushLog('ws', 'peer-left seat=' + m.seat);
    if (ROLE === 'host') {
      try { abortHostGuestPower('peer-left'); } catch (e) { /* ignore */ }
      if ((state.hostStarted || state.hostChoosing) && !connState.ignorePeerPause) setHostPaused(true, 'peer-left');
      updateConnectionState();
    } else {
      state.peerLeftCount = (state.peerLeftCount || 0) + 1;
      updateConnectionState();
      setTimeout(() => {
        if (ROLE === 'guest' && !state.paired && !state.ended) showReenterButton();
      }, 7000);
    }
  } else if (m.type === 'session-closed') {
    pushLog('ws', 'session-closed ' + (m.reason || ''));
    state.wsState = 'closed'; state.paired = false;
    if (ROLE === 'guest') { connState.hostClosed = true; updateConnectionState(); }
    updateHud();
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
    'ProjectileManager', 'Projectiles', 'NPC_Controller', 'commonShot', 'PauseScreen', 'SettingWindow', 'MultiLanguage', 'Levels',
    'mainScene', 'worldMapScene', 'awardScene', 'Store', 'PlayerProperties', 'Conveyor', 'CoinCount', 'GemCount', 'TicketCount', 'WorldMap',
    'Tombs', 'coin', 'gem', 'plantFood', 'sprout', 'ticket', 'Armors', 'PowerupFingers', 'levelPrize', 'Plants', 'AnimationController', 'Particles', 'Almanac', 'BodyGrouper', 'NodePools'];
  const ns = {};
  for (const n of names) {
    try { ns[n] = await imp(n); } catch (e) { pushWarn('import ' + n + ': ' + (e.message || e)); }
  }
  M.KeyListener = ns.KeyListener?.KeyListener;
  M.LevelPlay = ns.levelController?.LevelPlay;
  M.levelController = ns.levelController?.levelController;
  M.Square = ns.Square?.Square;
  try { M.SquareType = ns.Square?.SquareType || ns.Square?.squareType || null; } catch (e) { M.SquareType = null; }
  M.LnC = ns.LnC?.LnC;
  M.LnCSpawnZombieStyleEnum = ns.LnC?.LnCSpawnZombieStyleEnum;
  M.Lane = ns.Lane?.Lane;
  M.Character = ns.Character?.Character;
  M.Plant = ns.Plant?.Plant;
  M.Zombie = ns.Zombie?.Zombie;
  M.Zombies = ns.Zombies?.Zombies; M.zombies = ns.Zombies?.zombies;
  M.UI = ns.UI?.UIInGame;
  M.UIExports = ns.UI || null;
  try { M.ArmorEnum = (ns.Armors && ns.Armors.armorEnum) || null; } catch (e) { M.ArmorEnum = null; }
  M.Cards = ns.Cards?.Cards;
  M.PowerupFingers = ns.PowerupFingers?.PowerupFingers || null;
  M.Plants = ns.Plants?.plants || null;
  M.PlantEnum = ns.Plants?.PlantEnum || null;
  M.AnimationController = ns.AnimationController?.AnimationController || null;
  M.Particle = ns.Particles?.particle || ns.Particles?.Particles || null;
  M.NodePools = ns.NodePools?.NodePools || null;
  M.PowerupIndex = { Flame: 0, Snow: 1, Toss: 2, Zap: 3, Cherry: 4, Shovel: 5, Shuffle: 6 };
  M.levelPrize = ns.levelPrize?.levelPrize || null;
  M.LineSegment = ns.CharacterManager?.LineSegment || null;
  M.Rectangle = ns.CharacterManager?.Rectangle || null;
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
  M.SettingWindow = ns.SettingWindow?.SettingWindow || null;
  M.MultiLanguage = ns.MultiLanguage?.MultiLanguage || null;
  M.LanguageEnum = ns.MultiLanguage?.LanguageEnum || null;
  M.LevelJsonAssets = ns.Levels?.LevelJsonAssets || null;
  M.MainScene = ns.mainScene?.mainScene || null;
  M.WorldMapScene = ns.worldMapScene?.worldMapScene || null;
  M.AwardScene = ns.awardScene?.awardScene || null;
  M.Store = ns.Store?.Store || null;
  M.Almanac = ns.Almanac?.Almanac || null;
  M.BodyGrouper = ns.BodyGrouper?.BodyGrouper || null;
  M.AllPlayerProperties = ns.PlayerProperties?.AllPlayerProperties || null;
  M.WorldMapSceneDisplayEnum = ns.PlayerProperties?.WorldMapSceneDisplayEnum || null;
  M.Conveyor = ns.Conveyor?.Conveyor || null;
  M.CoinCount = ns.CoinCount?.CoinCount || null;
  M.GemCount = ns.GemCount?.GemCount || null;
  M.TicketCount = ns.TicketCount?.TicketCount || null;
  M.WorldMap = ns.WorldMap?.WorldMap || null;
  M.Tombs = ns.Tombs?.Tombs || null; M.tombsHelper = ns.Tombs?.tombs || null;
  M.coinClass = ns.coin?.coin || null; M.gemClass = ns.gem?.gem || null; M.plantFoodClass = ns.plantFood?.plantFood || null;
  M.sproutClass = ns.sprout?.sprout || null; M.ticketClass = ns.ticket?.ticket || null;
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
// Make sure the seed-bank slot components (Cards.CUs) exist for all slots. The engine's own
// Cards.start()/laySlots() ordering can leave laid=false with only slot 0 when the level loads
// fast; rebuilding the slots here makes card picking (host UI and guest mirror) deterministic.
function ensureCardSlots() {
  try {
    const cards = cardsComp(); if (!cards) return false;
    const max = Number(cards.maxSlotCount) || 0;
    if (!Array.isArray(cards.CUs)) cards.CUs = [];
    // Round 19: NEVER push slot components or call laySlots() ourselves. Native Cards.start()
    // pushes CUs[0] and laySlots() pushes CUs[1..max-1]; seeding CUs before native start ran
    // caused [0,0,1,2,3]: two chosen cards both parented to node "0" (slot 1 visibly stacked)
    // and the last slot left empty. Only repair duplicates if an older build already did it.
    const seen = new Set(); const uniq = [];
    for (const cu of cards.CUs) {
      const n = cu && cu.node;
      if (!n || seen.has(n)) continue;
      seen.add(n); uniq.push(cu);
    }
    if (uniq.length !== cards.CUs.length || cards.CUs.some((cu, i) => uniq[i] !== cu)) {
      uniq.sort((a, b) => (Number(a.node.name) || 0) - (Number(b.node.name) || 0));
      cards.CUs.length = 0; for (const cu of uniq) cards.CUs.push(cu);
      for (let i = 0; i < (cards.CFs || []).length && i < cards.CUs.length; i++) {
        const cf = cards.CFs[i]; const n = cf && cf.node; const slot = cards.CUs[i] && cards.CUs[i].node;
        if (n && slot && n.parent !== slot) {
          try { n.setParent(slot, true); n.setPosition(0, 0, 0); } catch (e) { /* ignore */ }
        }
      }
    }
    return cards.CUs.length > 0;
  } catch (e) { pushWarn('ensureCardSlots: ' + (e.message || e)); return false; }
}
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
  // Round 12: never auto-pause on window focus loss during a co-op battle (two side-by-side
  // windows constantly steal focus; focus loss used to open a local PauseScreen on whichever
  // side lost focus without pausing the authoritative host). Esc/pause button still works and
  // now syncs the shared pause state.
  try {
    const KL = M.KeyListener;
    if (KL && !KL.__coopFocusPauseOff) {
      const origUnfocused = KL.onWindowUnFocused;
      KL.onWindowUnFocused = function () {
        try { const w = window.__coop; if (w && w.role && state && state.ready) { const c = lc(); if (c && c.gameStarted) return; } } catch (e) { /* ignore */ }
        return origUnfocused && origUnfocused.apply(this, arguments);
      };
      KL.__coopFocusPauseOff = true;
      pushLog('patch', 'KeyListener.onWindowUnFocused focus-loss auto-pause disabled in battle');
    }
  } catch (e) { /* ignore */ }
  const C = M.Character;
  if (C && C.prototype && !C.prototype.__coopGuard) {
    const orig = C.prototype.update;
    C.prototype.update = function (dt) {
      const w = window.__coop;
      if (w && w._hostPaused) return; // host paused while the guest is offline
      if (w && w._guestHoldSim) return; // guest holds its own sim while the host is choosing
      if (w && w.frozen) {
        // Mirror suns & drops keep running dropping.update so hover/click/collect intents work.
        if (!(this.__coopMirror && (this.DroppingType === 'sun' || this.__coopMirrorKind === 'drop'))) return;
      }
      return orig.call(this, dt);
    };
    C.prototype.__coopGuard = true;
    pushLog('patch', 'Character.prototype.update guard installed');
  }
  // Round 29: Zombie overrides soundEventListener itself (Character.prototype wrapper does
  // NOT cover it). A dying/mirror zombie with inLnC===null hit by a "fall" sound event threw
  // inside DragonBones dispatch, escaped the Cocos frame callback and STOPPED THE MAIN LOOP
  // (the real "客机突然卡死" root: overlay reported getSquareType/null@index.js:1295). Wrap the
  // Zombie override too and make ALL DragonBones dispatch exceptions non-fatal to the loop.
  try {
    const ZP0 = M.Zombie && M.Zombie.prototype;
    if (ZP0 && typeof ZP0.soundEventListener === 'function' && !ZP0.__coopZombieSoundGuard) {
      const origZS = ZP0.soundEventListener;
      ZP0.soundEventListener = function (t) {
        try {
          if (!this || !this.inLnC || (this.inLnC.node && !this.inLnC.node.isValid)) return;
          return origZS.apply(this, arguments);
        } catch (e) { try { pushWarn('zombie soundEventListener: ' + (e && e.message || e)); } catch (e2) { /* ignore */ } }
      };
      ZP0.__coopZombieSoundGuard = true;
      pushLog('patch', 'Zombie.soundEventListener null-inLnC guard installed');
    }
  } catch (e) { /* ignore */ }
  try {
    const ccx = getCC();
    const dbn = ccx && ccx.dragonBones;
    const AD = dbn && dbn.ArmatureDisplay;
    if (AD && AD.prototype && typeof AD.prototype.dispatchDBEvent === 'function' && !AD.prototype.__coopSafeDispatch) {
      const origDispatch = AD.prototype.dispatchDBEvent;
      AD.prototype.dispatchDBEvent = function () {
        try { return origDispatch.apply(this, arguments); } catch (e) {
          try { pushWarn('DragonBones event ignored (main loop protected): ' + (e && e.message || e)); } catch (e2) { /* ignore */ }
          return undefined;
        }
      };
      AD.prototype.__coopSafeDispatch = true;
      pushLog('patch', 'ArmatureDisplay.dispatchDBEvent main-loop guard installed');
    }
  } catch (e) { /* ignore */ }
  // Round 25: native Character.soundEventListener fires on DragonBones "fall" frame events and
  // calls this.inLnC.getSquareType(). Entities without a lane cell (e.g. the mower, which lives
  // in inLane rather than inLnC) throw inside the DragonBones event dispatch, surfacing as
  // guest page errors. Guard the listener; entity-specific game logic keeps running.
  const CSp = M.Character && M.Character.prototype;
  if (CSp && !CSp.__coopSoundGuard && typeof CSp.soundEventListener === 'function') {
    const origSoundEv = CSp.soundEventListener;
    CSp.soundEventListener = function (t) {
      try { if (!this || !this.inLnC || (this.inLnC.node && !this.inLnC.node.isValid)) return; } catch (e) { return; }
      try { return origSoundEv.apply(this, arguments); } catch (e) { try { pushWarn('soundEventListener: ' + (e && e.message || e)); } catch (e2) { /* ignore */ } }
    };
    CSp.__coopSoundGuard = true;
    pushLog('patch', 'Character.soundEventListener null-inLnC guard installed');
  }
  // Round 29: native playZombieGroan can throw on null groan arrays (seen on guest after settlement).
  // Never let a groan/audio helper kill the main loop.
  try {
    const CMP0 = M.CharacterManager && M.CharacterManager.prototype;
    if (CMP0 && typeof CMP0.playZombieGroan === 'function' && !CMP0.__coopGroanGuard) {
      const origGroan = CMP0.playZombieGroan;
      CMP0.playZombieGroan = function (t) {
        try {
          if (ROLE === 'guest' && state.frozen) return; // mirror zombies have no host groan data
          return origGroan.apply(this, arguments);
        } catch (e) { try { pushWarn('playZombieGroan: ' + (e && e.message || e)); } catch (e2) { /* ignore */ } }
      };
      CMP0.__coopGroanGuard = true;
      pushLog('patch', 'CharacterManager.playZombieGroan guard installed');
    }
  } catch (e) { /* ignore */ }
  // Round 31: native component update loops (CharacterManager -> playZombieGroan / cardsUpdate)
  // and DragonBones FRAME/SOUND listeners can throw on transient null state. One uncaught throw
  // inside the Cocos frame callback stops the main loop (freeze). Guard them so the frame keeps
  // running; log a throttled warning instead of dying.
  try {
    const CMP1 = M.CharacterManager && M.CharacterManager.prototype;
    if (CMP1) {
      for (const fn of ['update', 'characterManagerUpdate']) {
        if (typeof CMP1[fn] !== 'function' || CMP1['__coopGuard_' + fn]) continue;
        const origFn = CMP1[fn];
        CMP1[fn] = function () {
          try { return origFn.apply(this, arguments); } catch (eC) {
            try { const c0 = window.__coop || {}; const n0 = Date.now(); if (!c0._cmWarnAt || n0 - c0._cmWarnAt > 1000) { c0._cmWarnAt = n0; pushWarn('CharacterManager.' + fn + ' guarded: ' + (eC && eC.message || eC)); } } catch (e3) { /* ignore */ }
            return undefined;
          }
        };
        CMP1['__coopGuard_' + fn] = true; pushLog('patch', 'CharacterManager.' + fn + ' main-loop guard installed');
      }
    }
  } catch (e) { /* ignore */ }
  try {
    for (const [clsName, cls] of [['Zombie', M.Zombie], ['Plant', M.Plant]]) {
      const PP = cls && cls.prototype;
      if (PP && typeof PP.animationListener === 'function' && !PP.__coopAnimListenerGuard) {
        const origAL = PP.animationListener;
        PP.animationListener = function () {
          try { return origAL.apply(this, arguments); } catch (eA) {
            try { const c0 = window.__coop || {}; const n0 = Date.now(); if (!c0._alWarnAt || n0 - c0._alWarnAt > 1000) { c0._alWarnAt = n0; pushWarn(clsName + '.animationListener guarded: ' + (eA && eA.message || eA)); } } catch (e3) { /* ignore */ }
            return undefined;
          }
        };
        PP.__coopAnimListenerGuard = true; pushLog('patch', clsName + '.animationListener main-loop guard installed');
      }
    }
  } catch (e) { /* ignore */ }
  const LCp = M.levelController && M.levelController.prototype;
  if (LCp && !LCp.__coopLetsRockPatch) {
    const origRock = LCp.letsRock;
    LCp.letsRock = function () {
      try {
        const w = window.__coop;
        if (w && w.role === 'host' && !co._hostLetsRock) {
          // Round 17/18: a paired chooser level must not start until the guest explicitly
          // confirmed (guestReady) with a full deck. This gate must be active as soon as the
          // native chooser mode is known — NOT only after `state.hostChoosing` is set, because
          // hostLevelCycle sets hostChoosing only after its own chooser wait (which includes
          // intro/objective/slide animation). Clicking Let's Rock early used to bypass the gate
          // and start the host alone while the guest was still in the chooser.
          const c = M.LevelPlay && M.LevelPlay.component;
          if (c && !c.gameStarted && sceneName() === 'inGameScene' && M.LevelPlay && M.LevelPlay.chooseCardMode) {
            const max = Number(cardsComp()?.maxSlotCount) || 0;
            const deckLen = (deckState.guestDeck || []).length;
            const guestOk = !state.paired || (max > 0 && deckState.guestReady === true && deckLen >= max);
            if (!guestOk) {
              state.hostStartRequested = true;
              showToast('等待队友选好卡并在客机点击「一起摇滚吧」确认…（主机收到卡组 ' + deckLen + '/' + (max || '?') + (deckState.guestReady ? ' 已点准备' : ' 未准备') + '）', 2800);
              pushLog('deck', "host Let's Rock requested -> waiting for guest confirmed full deck (" + deckLen + '/' + max + ' ready=' + !!deckState.guestReady + ')');
              return undefined;
            }
          }
        }
        if (w && w.role === 'guest' && !co._guestLetsRock) {
          const c = M.LevelPlay && M.LevelPlay.component;
          if (c && !c.gameStarted) {
            // Guest pressed the native Let's Rock button in the chooser: announce readiness;
            // the host is the one who actually starts the session. Require a complete deck.
            const list = guestDeckListFromCards(cardsComp());
            const max = Number(cardsComp()?.maxSlotCount) || 0;
            if (max > 0 && list.length < max) {
              showToast('请先选满 ' + max + ' 张卡再点击「一起摇滚吧」（当前 ' + list.length + ' 张）', 2200);
              pushLog('deck', 'guest Let\'s Rock blocked: deck ' + list.length + '/' + max);
              return undefined;
            }
            deckState.guestDeck = list; deckState.guestSig = list.map(x => x.type).join('|'); deckState.guestReady = true;
            try { sendFrame({ t: 'guestDeck', cards: list, ready: true, max }); } catch (e) { /* ignore */ }
            try { sendFrame({ t: 'guestReady', cards: list.map(x => x.type) }); } catch (e) { /* ignore */ }
            state.guestChooserReady = true;
            showToast('已发送准备（' + list.length + '/' + max + '），等待主机确认…', 2400);
            pushLog('deck', 'guest pressed Let\'s Rock -> ready ' + JSON.stringify(list.map(x => x.type)) + ' (waiting host ack)');
            return undefined;
          }
        }
        if (w && w.role === 'host' && !co._hostLetsRock) {
          // Round 19: host start is perceived as the trigger for the guest; skip the native
          // 2s camera pan + Ready/Set/Plant warnings on the host too (same fields guest fast-start
          // uses) so both sides reach battle in ~0.3s instead of ~4.5s.
          const c = M.LevelPlay && M.LevelPlay.component;
          if (c && !c.gameStarted && sceneName() === 'inGameScene') {
            try { if (c.levelIntroProps) c.levelIntroProps.PanMoveLeftTime = 0.02; } catch (e) { /* ignore */ }
            try { c.alreadyReadySetPlant = true; } catch (e) { /* ignore */ }
          }
        }
      } catch (e) { /* ignore */ }
      return origRock.apply(this, arguments);
    };
    LCp.__coopLetsRockPatch = true;
  }
  if (LCp && !LCp.__coopGuard) {
    const orig = LCp.update;
    LCp.update = function (dt) {
      const w = window.__coop;
      if (w && (w.frozen || w._hostPaused || w._guestHoldSim)) return;
      return orig.call(this, dt);
    };
    LCp.__coopGuard = true;
    pushLog('patch', 'levelController.prototype.update guard installed');
  }
}
function guestBattleActive() { try { const c = lc(); return !!(c && c.gameStarted); } catch (e) { return false; } }
// Round 17: host clicked Let's Rock before the guest finished choosing. Remember the request
// and start as soon as the guest's deck is complete (or the guest is not connected — late
// join keeps auto-start). Never start the normal paired chooser with a partial guest deck.
function hostMaybeStartRequestedAuto() {
  if (ROLE !== 'host' || !state.hostStartRequested) return false;
  try {
    const c = lc();
    if (!c || c.gameStarted || sceneName() !== 'inGameScene') return false;
    if (!(M.LevelPlay && M.LevelPlay.chooseCardMode)) return false;
    const max = Number(cardsComp()?.maxSlotCount) || 0;
    const deckLen = (deckState.guestDeck || []).length;
    if (state.paired && (max <= 0 || !(deckState.guestReady === true && deckLen >= max))) return false;
    state.hostStartRequested = false;
    co._hostLetsRock = true;
    try { c.letsRock(); } catch (e) { pushWarn('host auto letsRock: ' + (e.message || e)); }
    co._hostLetsRock = false;
    pushLog('deck', "host auto Let's Rock after guest confirmed full deck (" + deckLen + '/' + max + ')');
    return true;
  } catch (e) { return false; }
}
// ---------------------------------------------------------------------------
// Round 23: PowerUps (native "金手指" bottom-left buttons) co-op sync + level victory prize recovery
// ---------------------------------------------------------------------------
const powerSync = { seq: 0, sid: 0, sidIndex: -1, lastKey: '', lastSentAt: 0, lastActive: false, guestActive: false, guestPushed: false, guestIndex: -1, guestOwned: false, lastLogKey: '' };
function powerupComp() { try { return M.PowerupFingers && M.PowerupFingers.component ? M.PowerupFingers.component : null; } catch (e) { return null; } }
function powerMouseState() {
  try {
    const I = M.Mouse; if (!I) return {};
    const org = I.positionOrg || null, wp = I.position || null;
    let l0x = 0, l0y = 0, l1x = 0, l1y = 0;
    try { const ml = I.moveLine; if (ml && typeof ml.getP1 === 'function' && typeof ml.getP2 === 'function') { const a = ml.getP1(), b = ml.getP2(); l0x = a.x; l0y = a.y; l1x = b.x; l1y = b.y; } } catch (e) { /* ignore */ }
    const offx = (wp && org) ? (wp.x - org.x) : 0, offy = (wp && org) ? (wp.y - org.y) : 0;
    return { ox: round2(org ? org.x : 0), oy: round2(org ? org.y : 0), wx: round2(wp ? wp.x : 0), wy: round2(wp ? wp.y : 0), l: Number(I.mouseInL), c: Number(I.mouseInC), l0x: round2(l0x), l0y: round2(l0y), l1x: round2(l1x), l1y: round2(l1y), l0wx: round2(l0x + offx), l0wy: round2(l0y + offy), l1wx: round2(l1x + offx), l1wy: round2(l1y + offy) };
  } catch (e) { return {}; }
}
function silenceMirrorDb(ent) {
  try {
    if (!ent) return;
    // Native characters can register Dart/body DragonBones listeners on ent.db AND ent.body.db
    // (e.g. SOUND_EVENT "fall" -> Character.soundEventListener). Silence every DB dispatcher
    // reachable from the entity, not only ent.db.
    const cands = [ent.db, ent.body && ent.body.db, ent.body && ent.body.armatureDisplay && ent.body.armatureDisplay.db, ent.armature && ent.armature.db, ent.armatureDisplay && ent.armatureDisplay.db];
    for (const db of cands) {
      if (db && typeof db.dispatchDBEvent === 'function' && !db.__coopSilenced) {
        db.__coopSilenced = true;
        db.dispatchDBEvent = function () { /* guest mirror: no native DragonBones events */ };
      }
    }
    // Keep the property override too (older/spawned-late paths may consult it dynamically).
    ent.animationListener = function () { };
  } catch (e) { /* ignore */ }
}
function guardMowerSoundEvents(mw) {
  try {
    if (!mw) return;
    // The mower inherits Character's SOUND_EVENT listener which reads this.inLnC; the mower has
    // no lane cell (it uses inLane), so a "fall" sound event throws an uncaught TypeError inside
    // DragonBones dispatch. Skip ONLY sound events for mower DBs; FRAME_EVENT "switchingFalse"
    // must keep running so Trans -> Attack still works.
    const cands = [mw.db, mw.body && mw.body.db, mw.armatureDisplay && mw.armatureDisplay.db];
    for (const db of cands) {
      if (!db || typeof db.dispatchDBEvent !== 'function' || db.__coopSoundEventGuard) continue;
      db.__coopSoundEventGuard = true;
      const orig = db.dispatchDBEvent;
      db.dispatchDBEvent = function (ev) {
        try { const tp = ev && (ev.type || ev.eventType); if (tp && /sound/i.test(String(tp))) return; } catch (e) { /* ignore */ }
        return orig.apply(this, arguments);
      };
    }
  } catch (e) { /* ignore */ }
}
function guestResetPowerLocal(reason) {
  try {
    const w = window.__coop || {};
    const had = (w._powerBy === 'guest') || (Number(w._powerIndex) >= 0) || !!w._powerPushed || !!co._remotePowerActive;
    w._powerBy = ''; w._powerIndex = -1; w._powerPushed = false; w._powerRemoteActive = false;
    co._remotePowerActive = false; co._powerWasPushed = false; co._powerSid = -1; co._powerMoveAt = 0; co._guestPowerLastW = null;
    const pf = powerupComp(); const ui = uiComp();
    if (pf && (Number(pf.index) >= 0 || (Number(pf.countDown) || 0) > 0 || pf.mousePushed)) {
      co._applyingPower = true;
      try { pf.mousePushed = false; pf.countDown = 0; try { if (pf.killWizardPar) pf.killWizardPar(); if (pf.killFlamePar) pf.killFlamePar(); pf.tossedZombies = []; } catch (e) { /* ignore */ } try { pf.tryChangingIndex(-1, null, false); } catch (e) { /* ignore */ } pf.index = -1; } finally { co._applyingPower = false; }
      if (ui && Number(ui.index) === -5) { try { M.UI.prototype.tryChangingIndex.call(ui, -1); if (Number(ui.index) === -5) ui.index = -1; } catch (e) { /* ignore */ } }
    }
    if (had) { try { pushLog('powerup', 'guest reset local power: ' + (reason || '')); } catch (e) { /* ignore */ } try { broadcastCursorHeld(); } catch (e) { /* ignore */ } }
  } catch (e) { /* ignore */ }
}
function abortHostGuestPower(reason) {
  if (ROLE !== 'host') return;
  const had = !!(powerSync.guestOwned || powerSync.guestActive || co._hostGuestPowerActive);
  powerSync.guestOwned = false; powerSync.guestActive = false; powerSync.guestPushed = false; powerSync.guestIndex = -1;
  co._hostGuestPowerActive = false;
  powerSync.sidIndex = -1;
  if (!had) return;
  try {
    const pf = powerupComp(); const uiS = uiComp();
    if (pf) {
      const prev = co._applyingPower; co._applyingPower = true;
      try {
        if (Number(pf.index) >= 0 || (Number(pf.countDown) || 0) > 0 || pf.mousePushed) {
          pf.mousePushed = false;
          try { pf.onMouseUp && pf.onMouseUp({ preventSwallow: false, getButton: () => 0 }); } catch (e) { /* ignore */ }
          try { pf.tryChangingIndex(-1, null); } catch (e) { /* ignore */ }
          try { pf.index = -1; pf.countDown = 0; } catch (e) { /* ignore */ }
        }
      } finally { co._applyingPower = prev; }
      if (uiS && Number(uiS.index) === -5) { try { M.UI.prototype.tryChangingIndex.call(uiS, -1); if (Number(uiS.index) === -5) uiS.index = -1; } catch (e) { /* ignore */ } }
    }
  } catch (e) { /* ignore */ }
  powerSync.lastActive = false; powerSync.lastKey = 'idle'; powerSync.lastSentAt = Date.now();
  try { pushLog('powerup', 'host aborted guest power session: ' + (reason || '')); } catch (e) { /* ignore */ }
  try { if (wsOpen() && state.paired) sendFrame({ t: 'powerupState', sid: powerSync.sid, seq: ++powerSync.seq, by: 'host', index: -1, countdown: 0, total: 0, pushed: false, active: false, ts: Date.now() }); } catch (e) { /* ignore */ }
  if (ROLE === 'host') { try { resetLawnGhostState(); } catch (e) { /* ignore */ } }
}
function setMousePowerState(m) {
  try {
    const I = M.Mouse; if (!I || !m) return;
    const ox = Number(m.ox), oy = Number(m.oy);
    // `Mouse._position` is UI-space; `Mouse.position` = _position + uiPos + LawnCameraProp.Offset.
    // Host and guest viewports have different offsets, so convert through the shared WORLD point.
    let hoffx = 0, hoffy = 0;
    try { const hp = I.position, ho = I.positionOrg; if (hp && ho) { hoffx = hp.x - ho.x; hoffy = hp.y - ho.y; } } catch (e) { /* ignore */ }
    const wx = Number(m.wx), wy = Number(m.wy);
    if (m.wx != null && m.wy != null && Number.isFinite(wx) && Number.isFinite(wy)) I._position = new cc.Vec2(wx - hoffx, wy - hoffy);
    else if (Number.isFinite(ox) && Number.isFinite(oy)) I._position = new cc.Vec2(ox, oy);
    const l = Number(m.l), c = Number(m.c);
    if (Number.isFinite(l)) I.mouseInL = l;
    if (Number.isFinite(c)) I.mouseInC = c;
    let lnc = null;
    try { if (Number.isFinite(l) && Number.isFinite(c) && M.Square && M.Square.getLnC) { const q = M.Square.getLnC(l, c); if (q && (!q.isInLawn || q.isInLawn())) lnc = q; } } catch (e) { /* ignore */ }
    const old = I.mouseInLnC;
    I.mouseInLnC = lnc;
    const pf = powerupComp();
    if (pf && old !== lnc) { try { pf.onMouseInLnCChanged(old, lnc); } catch (e) { /* ignore */ } }
    const hw0x = (m.l0wx != null ? Number(m.l0wx) - hoffx : Number(m.l0x)), hw0y = (m.l0wy != null ? Number(m.l0wy) - hoffy : Number(m.l0y));
    const hw1x = (m.l1wx != null ? Number(m.l1wx) - hoffx : Number(m.l1x)), hw1y = (m.l1wy != null ? Number(m.l1wy) - hoffy : Number(m.l1y));
    if (M.LineSegment && Number.isFinite(hw0x) && Number.isFinite(hw0y) && Number.isFinite(hw1x) && Number.isFinite(hw1y)) {
      const dx = hw1x - hw0x, dy = hw1y - hw0y;
      // Do not clobber the drag line with zero-length periodic move ticks: Toss/Flamethrower
      // depend on the last real drag segment crossing a zombie. A real new drag (>2px)
      // replaces it; stationary ticks preserve the previous segment.
      if (Math.hypot(dx, dy) > 2) {
        try { I.moveLine = M.LineSegment.createLineLenDir(new cc.Vec2(hw0x, hw0y), Math.hypot(dx, dy), new cc.Vec2(dx, dy)); } catch (e) { /* ignore */ }
      }
    }
  } catch (e) { /* ignore */ }
}
// Round 27: the host normally lets the native lawn update() call onMouseLeave/onMouseEnter
// for the tile under the real mouse. While a guest PowerUp drives the host's synthetic mouse
// we set Mouse.mouseInLnC directly (for Flame/Zap/Toss), which bypasses the old cell's
// onMouseLeave. Left unreset, those cells keep indexPoint=1 and the next time the host picks a
// seed packet the native readIndex()/Lawn.plantGhost() plants a ghost on EVERY stale cell
// ("a pile of preview ghosts"). Clear all tile hover flags/ghosts when powerup control
// starts or ends, then let the native lawn update re-enter the real host cell.
// Round 27: native LnC.plantGhost() is async (loadPlantsInCard) and destroys ghostPoint
// children BEFORE awaiting the prefab, so rapid mouse enter/readIndex calls for the same tile
// can each append a ghost afterwards (2+ wallnut ghosts on one tile). Also clear any tile that
// is not the hovered one. Runs on host snapshots so the lawn never accumulates preview ghosts.
function normalizeLawnGhosts() {
  try {
    if (ROLE !== 'host') return;
    const lawn = M.Square && M.Square.component;
    const cells = [];
    try {
      if (M.Square && typeof M.Square.getAllLnC === 'function') {
        const all = M.Square.getAllLnC() || [];
        for (const x of all) { if (Array.isArray(x)) { for (const y of x) if (y) cells.push(y); } else if (x) cells.push(x); }
      }
    } catch (e) { /* ignore */ }
    if (!cells.length && lawn && Array.isArray(lawn.inLawnLnCs)) {
      for (const row of lawn.inLawnLnCs) for (const cell of (row || [])) if (cell) cells.push(cell);
    }
    for (const c of cells) {
      try {
        const gp = c.ghostPoint; if (!gp || !gp.children) continue;
        const n = gp.children.length; if (!n) continue;
        if (c.indexPoint !== 1) {
          try { if (typeof c.plantGhost === 'function') c.plantGhost(); else gp.destroyAllChildren(); } catch (e) { /* ignore */ }
        } else if (n > 1) {
          const kids = gp.children.slice(0, n - 1);
          for (const ch of kids) { try { ch.destroy(); } catch (e) { /* ignore */ } }
        }
      } catch (e) { /* ignore */ }
    }
  } catch (e) { /* ignore */ }
}
function resetLawnGhostState() {
  try {
    const lawn = M.Square && M.Square.component;
    const cells = [];
    try {
      if (lawn && typeof lawn.getAllLnC === 'function') {
        const all = lawn.getAllLnC() || [];
        for (const x of all) { if (Array.isArray(x)) { for (const y of x) if (y) cells.push(y); } else if (x) cells.push(x); }
      }
    } catch (e) { /* ignore */ }
    if (!cells.length && lawn && Array.isArray(lawn.inLawnLnCs)) {
      for (const row of lawn.inLawnLnCs) for (const cell of (row || [])) if (cell) cells.push(cell);
    }
    for (const cell of cells) { try { cell.indexPoint = 0; if (typeof cell.plantGhost === 'function') cell.plantGhost(); } catch (e) { /* ignore */ } }
    try { if (M.Square && typeof M.Square.deletePlantGhosts === 'function') M.Square.deletePlantGhosts(); } catch (e) { /* ignore */ }
    const I = M.Mouse;
    if (I && ROLE === 'host') { try { I.mouseInL = -2; I.mouseInC = -2; I.mouseInLnC = null; } catch (e) { /* ignore */ } }
    try { if (lawn && typeof lawn.readIndex === 'function') lawn.readIndex(); } catch (e) { /* ignore */ }
  } catch (e) { /* ignore */ }
}
function hostPowerBroadcastTick(force) {
  if (ROLE !== 'host' || !state.ready) return;
  const pf = powerupComp(); if (!pf) return;
  // Lifecycle self-heal: a guest-owned PowerUps session must never leave the host's synthetic
  // Mouse guard (co._hostGuestPowerActive) latched after the guest leaves, pauses, loses the
  // socket, or the scene/level ends — that used to freeze the host's own mouse until reload.
  if (powerSync.guestOwned || powerSync.guestActive || co._hostGuestPowerActive) {
    const uiS0 = uiComp(); const c0 = lc();
    const live = sceneName() === 'inGameScene' && c0 && c0.gameStarted && !c0.gameWon && !c0.gameLost && !c0.gameOver && !state.ended && !state.hostPaused && !(uiS0 && uiS0.paused) && wsOpen() && state.paired;
    if (!live) {
      abortHostGuestPower(!wsOpen() || !state.paired ? 'peer-offline' : (state.ended ? 'level-ended' : ((uiS0 && uiS0.paused) || state.hostPaused ? 'paused' : 'left-battle')));
      if (sceneName() !== 'inGameScene') return;
    }
  }
  if (sceneName() !== 'inGameScene') return;
  const now = Date.now();
  const idx = Number(pf.index) | 0, cd = Number(pf.countDown) || 0, pushed = !!pf.mousePushed;
  if (idx < 0 && cd <= 0 && !pushed && !powerSync.guestActive) {
    // Native countdown ended / selection cleared locally: the guest no longer owns the powerup.
    powerSync.guestOwned = false; powerSync.guestIndex = -1; co._hostGuestPowerActive = false;
  }
  const active = powerSync.guestActive || powerSync.guestOwned || idx >= 0 || cd > 0 || pushed;
  if (!active) {
    if (powerSync.lastActive || force) {
      if (powerSync.lastActive) { try { resetLawnGhostState(); } catch (e) { /* ignore */ } }
      powerSync.lastActive = false; powerSync.sidIndex = -1; powerSync.lastKey = 'idle'; powerSync.lastSentAt = now;
      try { pushLog('powerup', 'host bcast idle'); } catch (e) { /* ignore */ }
      sendFrame({ t: 'powerupState', sid: powerSync.sid, seq: ++powerSync.seq, by: 'host', index: -1, countdown: 0, total: 0, pushed: false, active: false, ts: now });
    }
    return;
  }
  if (idx >= 0 && powerSync.sidIndex !== idx) { powerSync.sid++; powerSync.sidIndex = idx; }
  const by = (powerSync.guestOwned || powerSync.guestActive) ? 'guest' : 'host';
  // Host-used Cherry: native LnC.onMouseDown calls explodeCherry3x3 right after PF.onMouseDown.
  // Tell the guest so it can play the explosion visual too (damage stays host-authoritative).
  if (by === 'host' && idx === 4 && cd > 0) {
    const ckey = String(powerSync.sid);
    if (powerSync.lastCherryKey !== ckey) {
      powerSync.lastCherryKey = ckey;
      try {
        const I = M.Mouse; const l = Number(I && I.mouseInL), c = Number(I && I.mouseInC);
        if (Number.isFinite(l) && Number.isFinite(c)) sendFrame({ t: 'powerupFx', kind: 'cherry', by: 'host', l, c, ts: now });
      } catch (e) { /* ignore */ }
    }
  }
  const ms = powerMouseState();
  const key = [by, idx, pushed ? 1 : 0, ms.ox, ms.oy, ms.l, ms.c, ms.l0x, ms.l0y, ms.l1x, ms.l1y].join('|');
  // Moving pointer: key changes -> send on every 33ms tick. Stationary: 10Hz is plenty for the
  // mirrored countdown; this removes duplicate 16Hz packets while nobody is dragging.
  if (!force && key === powerSync.lastKey && now - powerSync.lastSentAt < 100) return;
  const logKey = by + '|' + idx + '|' + (pushed ? 1 : 0) + '|' + Math.ceil(cd * 2) + '|' + powerSync.sid;
  if (force || logKey !== powerSync.lastLogKey) { try { powerSync.lastLogKey = logKey; pushLog('powerup', 'host bcast by=' + by + ' idx=' + idx + ' pushed=' + (pushed ? 1 : 0) + ' cd=' + round2(cd) + ' sid=' + powerSync.sid); } catch (e) { /* ignore */ } }
  powerSync.lastKey = key; powerSync.lastSentAt = now; powerSync.lastActive = true;
  sendFrame(Object.assign({ t: 'powerupState', sid: powerSync.sid, seq: ++powerSync.seq, by, index: idx, countdown: round2(cd), total: round2(Number(pf.totalTime) || 0), pushed, active: true, ts: now }, ms));
  // Round 27/30: while a powerup is active send snapshots faster than the 83ms base tick, but
  // cap forced full snapshots to ~66ms (was every 33ms: 30Hz*8KB on low-end phones).
  try { if (!powerSync.lastForceSnapAt || now - powerSync.lastForceSnapAt >= 66) { powerSync.lastForceSnapAt = now; hostTickSnapshot(true); } } catch (e) { /* ignore */ }
}
function guestPowerTick() {
  if (ROLE !== 'guest' || !state.frozen || !guestBattleActive()) return;
  const w = window.__coop || {};
  const pf = powerupComp(); const ui = uiComp();
  const selected = (pf && ((Number(pf.index) | 0) >= 0 || (Number(pf.countDown) || 0) > 0)) || (ui && Number(ui.index) === -5) || w._powerIndex >= 0;
  // Only stream pointer moves while the GUEST owns the active powerup; during host-owned
  // powerups the guest must not stomp the host's simulated pointer state.
  if (!selected || w._powerBy !== 'guest') return;
  // Only an actively pressed pointer needs periodic keepalive; a selected-but-idle powerup
  // must not keep sending pointer moves (or drag the host cursor around).
  if (!w._powerPushed) return;
  // Native mousemove events already stream drags at ~12ms; this tick is only a keepalive for
  // stationary/held powerups so a throttled background tab still keeps the host pointer fresh.
  const now = Date.now(); if (now - (co._powerMoveAt || 0) < 120) return; co._powerMoveAt = now;
  const st = powerMouseState();
  sendIntent('powerup', Object.assign({ action: 'move' }, st));
}
function applyGuestPowerState(m) {
  if (ROLE !== 'guest' || !m) return;
  const pf = powerupComp(); if (!pf) return;
  try { co._powerAnyActive = !!m.active && ((Number(m.index) >= 0) || (Number(m.countdown) > 0) || !!m.pushed || m.by === 'guest'); } catch (e) { /* ignore */ }
  const w = window.__coop || {};
  const idx = Number(m.index) | 0, cd = Number(m.countdown) || 0, pushed = !!m.pushed;
  try { const lk = m.sid + '|' + m.by + '|' + idx + '|' + (pushed ? 1 : 0) + '|' + (m.active ? 1 : 0); if (lk !== co._lastGuestPowerLog) { co._lastGuestPowerLog = lk; pushLog('powerup', 'guest apply by=' + m.by + ' idx=' + idx + ' pushed=' + (pushed ? 1 : 0) + ' cd=' + round2(cd) + ' sid=' + m.sid + ' ui=' + (uiComp() ? uiComp().index : null)); } } catch (e) { /* ignore */ }
  w._powerRemoteActive = !!m.active && m.by === 'host';
  w._powerBy = m.by || 'host';
  w._powerIndex = idx;
  w._powerPushed = pushed;
  co._remotePowerActive = w._powerRemoteActive;
  // Only mirror mouse position when the HOST is driving a powerup. When the guest owns it,
  // the guest's own pointer/moveLine is authoritative for its follow-up move intents and
  // must not be stomped by the host's latest mouse state broadcast every ~33ms.
  if (m.by === 'host') setMousePowerState(m);
  const prevPushed = !!co._powerWasPushed;
  const prevSid = co._powerSid;
  co._applyingPower = true;
  try {
    const ui = uiComp();
    const curIdx = Number(pf.index) | 0;
    const newSession = idx >= 0 && prevSid !== m.sid;
    if (newSession || curIdx !== idx) {
      if (idx >= 0) {
        if ((Number(pf.countDown) || 0) > 0 && curIdx !== idx) { try { pf.countDown = 0; pf.index = -1; } catch (e) { /* ignore */ } }
        try { pf.tryChangingIndex(idx, pf.getObjdataByIndex ? pf.getObjdataByIndex(idx) : null, false); } catch (e) { /* ignore */ }
      } else {
        // Host idle/cancel: clear the local countdown first. Native tryChangingIndex(-1) returns
        // early while countDown>0 or waiting, which could leave guest pf.index/UI.index=-5 stuck
        // and swallow the next button click if the idle broadcast arrived a frame early.
        try { pf.countDown = 0; pf.waiting = false; } catch (e) { /* ignore */ }
        try { pf.tryChangingIndex(-1, null, false); } catch (e) { /* ignore */ }
        try { pf.index = -1; pf.mousePushed = false; } catch (e) { /* ignore */ }
      }
    }
    if (idx >= 0) {
      if (newSession) co._powerSid = m.sid;
      // Only start the local countdown/visuals when the host actually started the powerup
      // (countDown > 0). A mere selection (or optimistic local select while host cd=0) must
      // not put the guest into a fake 3s countdown that diverges from the host.
      if (cd > 0.001 && ((Number(pf.countDown) || 0) <= 0 || newSession)) {
        try { pf.powerUpStart(); } catch (e) { /* ignore */ }
      }
      try { pf.index = idx; } catch (e) { /* ignore */ }
      try { if (ui && Number(ui.index) !== -5) { M.UI.prototype.tryChangingIndex.call(ui, -5); if (Number(ui.index) !== -5) ui.index = -5; } } catch (e) { /* ignore */ }
    } else {
      try { if (ui && Number(ui.index) === -5) { M.UI.prototype.tryChangingIndex.call(ui, -1); if (Number(ui.index) === -5) ui.index = -1; } } catch (e) { /* ignore */ }
    }
    if (Number.isFinite(cd)) { try { pf.countDown = cd; } catch (e) { /* ignore */ } }
    if (Number(m.total) > 0) { try { pf.totalTime = Number(m.total); } catch (e) { /* ignore */ } }
    try { pf.mousePushed = pushed; } catch (e) { /* ignore */ }
    if (!pushed && prevPushed) {
      try { if (pf.killWizardPar) pf.killWizardPar(); if (pf.killFlamePar) pf.killFlamePar(); pf.tossedZombies = []; } catch (e) { /* ignore */ }
    }
    co._powerWasPushed = pushed;
    if (idx < 0) { co._powerSid = -1; co._powerWasPushed = false; }
  } catch (e) { /* ignore */ } finally { co._applyingPower = false; }
  try { broadcastCursorHeld(); } catch (e) { /* ignore */ }
}
// Round 27: Toss is a drag-crossing powerup. The guest streams 12-30Hz move intents, and by
// the time the host's next PF.update() runs, a newer move may already have replaced Mouse.moveLine
// — so the crossing segment that should toss the zombie is lost and Toss only ticks down (the
// reported "抛飞不同步/卡顿"). Evaluate the exact segment on every received move: start Toss when
// that segment crosses a leapable zombie, then invoke native tossUpdate immediately.
function hostProcessTossLine(pf) {
  try {
    if (!pf || ((Number(pf.index) | 0) !== 2 && (Number(pf.index) | 0) !== 1) || !pf.mousePushed) return;
    const I = M.Mouse; if (!I || !I.moveLine || !I.moveLine.getVec) return;
    const vec = I.moveLine.getVec(); if (!vec || vec.length() <= 3) return;
    const cm = getCm(); const zs = [...((cm && cm.zombiePool) || [])];
    let hit = false;
    for (const z of zs) {
      try {
        if (z && !z.dead && z.bodyRec && z.bodyRec.judgeCrossLine && z.bodyRec.judgeCrossLine(I.moveLine)) { hit = true; break; }
      } catch (e) { /* ignore */ }
    }
    if (!hit) { for (const tb of ((cm && cm.tombPool) || [])) { try { if (tb && tb.bodyRec && tb.bodyRec.judgeCrossLine && tb.bodyRec.judgeCrossLine(I.moveLine)) { hit = true; break; } } catch (e) { /* ignore */ } } }
    if (!hit) return;
    if (!(Number(pf.countDown) > 0)) { try { pf.powerUpStart(); } catch (e) { /* ignore */ } }
    if ((Number(pf.index) | 0) === 2 && Number(pf.countDown) > 0) { try { pf.tossUpdate(0.016); } catch (e) { /* ignore */ } }
  } catch (e) { /* ignore */ }
}
function hostPowerIntent(act, m, rec) {
  if (act === 'select' || act === 'down') { try { resetLawnGhostState(); } catch (e) { /* ignore */ } }
  if (ROLE !== 'host') return;
  const pf = powerupComp(); const uiS = uiComp();
  if (!pf) { rec.err = 'no powerup ui'; return; }
  if (uiS && uiS.paused) { rec.err = 'paused'; return; }
  if (act === 'select') {
    const want = Number(m.index);
    if (!Number.isFinite(want) || want < -1 || want > 4) { rec.err = 'bad powerup index'; return; }
    if (want < 0) {
      try { pf.tryChangingIndex(-1, null); } catch (e) { rec.err = String(e.message || e); }
      powerSync.guestOwned = false; powerSync.guestIndex = -1; powerSync.guestActive = false; co._hostGuestPowerActive = false;
      rec.index = Number(pf.index) | 0; rec.ok = rec.index === -1; return;
    }
    if ((Number(pf.countDown) || 0) > 0 || pf.waiting) { rec.err = 'powerup cooldown'; return; }
    try { hostGuestSel.index = -1; hostGuestSel.conveyorType = null; pf.tryChangingIndex(want, pf.getObjdataByIndex ? pf.getObjdataByIndex(want) : (pf.PowerUpProperties && pf.PowerUpProperties[want])); } catch (e) { rec.err = String(e && e.message || e); }
    powerSync.guestOwned = true; powerSync.guestIndex = want;
    // Selecting a powerup must NOT latch the host's synthetic-mouse guard: a guest who selects
    // and walks away would otherwise freeze the host's own cursor until the guest cancels.
    // The guard is enabled only for the duration of an actual press (down -> up).
    co._hostGuestPowerActive = false;
    try { if (uiS && Number(uiS.index) !== -5 && uiS.tryChangingIndex) uiS.tryChangingIndex(-5); } catch (e) { /* ignore */ }
    rec.index = Number(pf.index) | 0;
    rec.ok = rec.index === want;
    if (!rec.ok && !rec.err) rec.err = 'not selected';
    return;
  }
  if (act === 'down') {
    if (!(Number(pf.index) >= 0)) { rec.err = 'no powerup selected'; return; }
    setMousePowerState(m);
    powerSync.guestActive = true; powerSync.guestOwned = true; powerSync.guestIndex = Number(pf.index) | 0; powerSync.guestPushed = true;
    co._hostGuestPowerActive = true;
    try { pf.onMouseDown({ preventSwallow: false, getButton: () => 0 }); try { hostProcessTossLine(pf); } catch (e) { /* ignore */ } } catch (e) { rec.err = String(e && e.message || e); }
    // Cherry is executed by native LnC.onMouseDown (outside PowerupFingers.update); a guest's
    // synthetic down bypasses that event path, so run the native 3x3 explosion here and tell
    // the guest to play the visual.
    if (!rec.err && (Number(pf.index) | 0) === 4 && (Number(pf.countDown) || 0) > 0) {
      try {
        const l0 = Number(m.l), c0 = Number(m.c);
        const lnc = (Number.isFinite(l0) && Number.isFinite(c0) && M.Square && M.Square.getLnC) ? M.Square.getLnC(l0, c0) : null;
        if (lnc && typeof lnc.explodeCherry3x3 === 'function') {
          lnc.explodeCherry3x3(1800, false);
          rec.cherry = true;
          try { if (state.paired && wsOpen()) sendFrame({ t: 'powerupFx', kind: 'cherry', by: 'guest', l: l0, c: c0, ts: Date.now() }); } catch (e2) { /* ignore */ }
        }
      } catch (e2) { pushWarn('host cherry intent fx: ' + (e2 && e2.message || e2)); }
    }
    rec.index = Number(pf.index) | 0; rec.pushed = !!pf.mousePushed;
    rec.ok = !rec.err && (!!pf.mousePushed || (Number(pf.countDown) || 0) > 0);
    if (!rec.ok && !rec.err) rec.err = 'powerup down ignored';
    return;
  }
  if (act === 'move') {
    if (!powerSync.guestActive && !powerSync.guestOwned) { rec.err = 'no guest power'; return; }
    // Only a pressed guest pointer drives the host's synthetic mouse. Idle keepalive moves
    // (or a lingering selection) must never pull the host's own cursor around.
    if (powerSync.guestActive) { setMousePowerState(m); try { hostProcessTossLine(pf); } catch (e) { /* ignore */ } }
    rec.ok = true; return;
  }
  if (act === 'up') {
    if (!powerSync.guestActive) { rec.ok = true; return; }
    setMousePowerState(m);
    try { pf.onMouseUp({ preventSwallow: false, getButton: () => 0 }); } catch (e) { rec.err = String(e && e.message || e); }
    powerSync.guestActive = false; powerSync.guestPushed = false;
    // All native PowerUp update paths are gated by mousePushed; once the guest lifts the
    // button the host's own mouse is free again while the countdown/visuals finish.
    co._hostGuestPowerActive = false;
    rec.index = Number(pf.index) | 0; rec.ok = !rec.err;
    return;
  }
  rec.err = 'bad powerup action';
}
// Round 27: death visual hooks. Host records native Zombie.playAsh (fire/ray/electric kills)
// so the guest can replay the exact native ZombieAshParticle prefab (charred silhouette,
// electric Shock animation + shockRGB) before removing its mirror zombie.
function guestPlayZombieAsh(z, fx) {
  try {
    if (!z || !z.node || !z.node.isValid) return false;
    const prefab = z.zombieAshParticle_ || z.zombieAshParticle;
    if (!prefab) return false;
    const cc = getCC();
    const inst = cc.instantiate(prefab);
    const layer = (z.node.parent) || cc.find('Canvas/LawnCommon');
    if (!layer || !inst) { try { inst && inst.destroy(); } catch (e) { /* ignore */ } return false; }
    inst.parent = layer;
    try { inst.setSiblingIndex && inst.setSiblingIndex(z.node.getSiblingIndex()); } catch (e) { /* ignore */ }
    let ash = null;
    try { const cs = inst.components || inst._components || []; ash = cs.find(c => c && typeof c.playAsh === 'function') || null; } catch (e) { ash = null; }
    if (!ash) { try { inst.destroy(); } catch (e) { /* ignore */ } return false; }
    const ch = ash.characterComponent || (M.Character && inst.getComponent(M.Character));
    if (ch) {
      try {
        ch.worldPosition = new cc.Vec3(z.worldPositionX, z.worldPositionY, 0);
        ch.height = z.height || 0; ch.depth = z.depth || 0; ch.scale = z.scale != null ? z.scale : 1;
        try { ch.judgeInLnC && ch.judgeInLnC(); } catch (e) { /* ignore */ }
      } catch (e) { /* ignore */ }
    }
    try { ash.height = z.height || 0; ash.TotalRGB = fx && fx.electric ? (Number(fx.rgb) || 0) : 0; ash.HighRed = 0; } catch (e) { /* ignore */ }
    try { ash.playAsh(); } catch (e) { /* ignore */ }
    if (fx && fx.electric) {
      try { const db = ash.db; if (db && db.playAnimation) db.playAnimation('Shock', 2); } catch (e) { /* ignore */ }
      try { ash.TotalRGB = Number(fx.rgb) || 0; } catch (e) { /* ignore */ }
    }
    pushLog('deathfx', 'guest ash ' + (fx && fx.electric ? 'electric' : 'ash') + ' type=' + (fx && fx.type || ''));
    return true;
  } catch (e) { return false; }
}
// Round 34: generic host->guest FX event layer for visual-only prefabs created through
// NodePools.instantiatePooly. We only capture prefabs that are fields of the native
// Particles.particleRes resource set (plantBurnt/plantHeat/plantEvolve/plantWaterWave/
// zombieWaterWave/empEffect/ground fire/...), never gameplay entities. Each spawn is sampled
// after the caller has parented/positioned it, then sent with a prefab field + parent descriptor
// (lane layer / entity node / scene path); lifecycle ends are polled while the host node is live.
const FX_SKIP_FIELDS = new Set(['deadPlant', 'foodLight', 'zombieIceTrap', 'PFLightning', 'mintEffect', 'icebloom_block', 'spudow', 'spudowPrimal', 'explosion', 'cherryExplosion', 'mowerSpawn', 'graveSpawn', 'dirtSpawn']);
function hostFxParentDesc(parent) {
  try {
    if (!parent || !parent.isValid) return null;
    for (let l = 0; l < 5; l++) {
      let lane = null; try { lane = M.Square.getLane(l); } catch (e0) { lane = null; }
      if (!lane) continue;
      for (const f of ['prjLayer', 'tombLayer', 'tileLiquidLayer', 'foodPlantLayer', 'plantPoint', 'zombieLayer', 'particleLowerPoint', 'tileLayer', 'blackholesLayer']) {
        try { if (lane[f] === parent) return { k: 'lane', l, f }; } catch (e0) { /* ignore */ }
      }
    }
    try {
      const cm = getCm();
      const zpool = [...(cm?.zombiePool || []), ...(cm?.hypnoZombiePool || [])];
      for (const [pool, kind] of [[cm?.plantPool || [], 'p'], [zpool, 'z']]) {
        for (const ent of pool) {
          if (!ent) continue;
          if (ent.node === parent) return { k: 'ent', t: kind, id: ent.__netId, f: 'node' };
          if (ent.db && ent.db.node === parent) return { k: 'ent', t: kind, id: ent.__netId, f: 'dbnode' };
        }
      }
    } catch (e0) { /* ignore */ }
    const names = []; let n = parent; let guard = 0;
    while (n && guard++ < 16) {
      let sc = null; try { sc = getCC().director.getScene(); } catch (e0) { sc = null; }
      if (sc && n === sc) break;
      names.push(String(n.name || '')); n = n.parent;
    }
    names.reverse();
    return names.length ? { k: 'path', names } : null;
  } catch (e) { return null; }
}
function hostFxAnimOf(node) {
  try {
    const cs = node.components || node._components || [];
    for (const c of cs) {
      if (!c) continue;
      let arm = null;
      try {
        if (c.db && c.db.armature) arm = c.db.armature();
        else if (c.armature && typeof c.armature === 'function') arm = c.armature();
      } catch (e0) { arm = null; }
      const an = arm && arm.animation; const st = an && an.lastAnimationState;
      if (st && st.name) {
        const name = String(st.name);
        let loop = false;
        try { loop = !(Number(st.totalTime) > 0) || /^(Idle|Walk|Loop)/i.test(name); } catch (e0) { loop = false; }
        return { anim: name, loop };
      }
    }
  } catch (e) { /* ignore */ }
  return null;
}
function flushHostFxPending() {
  try {
    const arr = state.hostFxPending; state.hostFxPending = null;
    if (!arr || !arr.length || ROLE !== 'host') return;
    state.hostFx = state.hostFx || []; state.hostFxLive = state.hostFxLive || new Map();
    for (const it of arr) {
      const node = it && it.node; if (!node || node.isValid === false || !node.parent) continue;
      let wp = null, ws = null, rot = 0;
      try { wp = node.worldPosition || node.position; ws = node.worldScale || node.scale; rot = Number((node.eulerAngles && node.eulerAngles.z) || node.angle) || 0; } catch (e0) { /* ignore */ }
      if (!wp) continue;
      const id = ++netSeq;
      const ev = { id, f: it.hit.f, i: it.hit.i || 0, u: String(it.prefab.uuid || it.prefab._uuid || ''), nm: String(it.prefab.name || ''), x: round1(wp.x), y: round1(wp.y), z: round1(wp.z), sx: round2(ws ? ws.x : 1), sy: round2(ws ? ws.y : 1), sz: round2(ws ? ws.z : 1), rot: round2(rot), parent: hostFxParentDesc(node.parent), anim: hostFxAnimOf(node), ts: Date.now() };
      state.hostFx.push(ev); if (state.hostFx.length > 48) state.hostFx.shift();
      state.hostFxLive.set(id, { node, id });
      if (state.hostFxLive.size > 96) { const first = state.hostFxLive.keys().next().value; state.hostFxLive.delete(first); }
      pushLog('fx', 'host fx id=' + id + ' f=' + ev.f + ' at ' + ev.x + ',' + ev.y);
    }
  } catch (e) { pushWarn('flushHostFxPending: ' + (e && e.message || e)); }
}
function hostPruneFx() {
  try {
    if (ROLE !== 'host' || !state.hostFxLive) return;
    state.hostFxEnds = state.hostFxEnds || [];
    for (const [id, it] of [...state.hostFxLive]) {
      const n = it && it.node;
      if (n && n.isValid !== false && n.activeInHierarchy) continue;
      state.hostFxLive.delete(id); state.hostFxEnds.push({ id, ts: Date.now() });
    }
    if (state.hostFxEnds.length > 48) state.hostFxEnds = state.hostFxEnds.slice(-48);
  } catch (e) { /* ignore */ }
}
// Round 34: remember the native Gum prefab uuid used by Zombie.gumOn on the host, so the guest
// can instantiate the same Gum visual entity (Gum stages follow health via its native setter).
function walkDropComponents(n, fn) {
  try {
    if (!n || !n.isValid) return;
    const comps = n._components || n.components || [];
    for (const c of comps) { if (c) { try { fn(c); } catch (e0) { /* ignore */ } } }
    const kids = n.children || [];
    for (const ch of kids) walkDropComponents(ch, fn);
  } catch (e) { /* ignore */ }
}
function hostDropAlpha(n) {
  try {
    let min = 1;
    walkDropComponents(n, (c) => {
      // Cocos 3 uses a standalone UIOpacity component; DragonBones ArmatureDisplay and Sprite
      // expose their tint through a Color. Never pass cc.UIOpacity/Sprite to getComponents*
      // (some builds do not export them and getComponent logs error 3804 every snapshot).
      const cls = String((c && (c.__classname__ || (c.constructor && c.constructor.name))) || '');
      if (/UIOpacity/i.test(cls) && c.opacity != null) { min = Math.min(min, Number(c.opacity) / 255); }
      // Only the drop's own DragonBones renderer tint is authoritative; unrelated helper
      // components (Particles/etc.) can carry an unused color alpha=0 and would hide the drop.
      const col = c && c.color;
      if (col && typeof col === 'object' && col.a != null && (/ArmatureDisplay/i.test(cls) || (typeof c.armature === 'function'))) min = Math.min(min, Number(col.a) / 255);
    });
    return Math.round(Math.max(0, Math.min(1, min)) * 100) / 100;
  } catch (e) { return 1; }
}
function hostPartDropsSnapshot() {
  try {
    if (ROLE !== 'host' || !state.hostDropsLive) return [];
    const out = []; const now = Date.now();
    for (const [id, it] of [...state.hostDropsLive]) {
      const n = it && it.node;
      if (!n || n.isValid === false || !n.parent || n.activeInHierarchy === false || (now - (it.ts || 0) > 20000)) {
        state.hostDropsLive.delete(id); continue;
      }
      const wp = n.worldPosition || n.position || { x: 0, y: 0, z: 0 };
      const ws = n.worldScale || n.scale || { x: 1, y: 1, z: 1 };
      out.push({ id, k: it.kind, u: it.uuid || '', n: String(it.name || '').slice(0, 48), x: round1(wp.x), y: round1(wp.y), z: round1(wp.z || 0), rot: round2(Number(n.angle) || 0), sx: round2(Number(ws.x) || 1), sy: round2(Number(ws.y) || 1), parent: hostFxParentDesc(n.parent), a: hostDropAlpha(n) });
      if (out.length >= 32) break;
    }
    return out;
  } catch (e) { return []; }
}
function installGumHook() {
  try {
    const ZP = M.Zombie && M.Zombie.prototype;
    if (!ZP || ZP.__coopGumHook || typeof ZP.gumOn !== 'function') return;
    const orig = ZP.gumOn;
    ZP.gumOn = function (prefab, baseHp, mult) {
      try {
        if (ROLE === 'host' && prefab) {
          state.hostGumPrefabUuid = String(prefab.uuid || prefab._uuid || '');
          state.hostGumBase = Number(baseHp) || 1000; state.hostGumMult = Number(mult) || 1;
          pushLog('gum', 'host gumOn prefab=' + (prefab.name || '?') + ' uuid=' + state.hostGumPrefabUuid.slice(0, 16) + ' base=' + state.hostGumBase + ' mult=' + state.hostGumMult);
        }
      } catch (e) { /* ignore */ }
      return orig.apply(this, arguments);
    };
    ZP.__coopGumHook = true; pushLog('patch', 'gum prefab hook installed');
  } catch (e) { /* ignore */ }
}
function installFxHooks() {
  try {
    if (ROLE !== 'host' || !M.NodePools || typeof M.NodePools.instantiatePooly !== 'function' || M.NodePools.__coopFxHook) return;
    // Particles.onLoad assigns particleRes later (when the battle scene loads), so build the
    // prefab->field map lazily on the first instantiatePooly call instead of at boot.
    let map = null;
    const ensureMap = () => {
      if (map) return map;
      const pr = M.Particle && M.Particle.particleRes; if (!pr) return null;
      map = new Map();
      for (const f of Object.keys(pr)) {
        let v = null; try { v = pr[f]; } catch (e0) { v = null; }
        if (Array.isArray(v)) { v.forEach((pf, i) => { if (pf && typeof pf === 'object' && !map.has(pf)) map.set(pf, { f, i }); }); }
        else if (v && typeof v === 'object') { if (!map.has(v)) map.set(v, { f }); }
      }
      pushLog('patch', 'generic FX prefab map ready (' + map.size + ' entries)');
      return map;
    };
    const orig = M.NodePools.instantiatePooly;
    M.NodePools.instantiatePooly = function (prefab) {
      const node = orig.apply(this, arguments);
      try {
        if (ROLE === 'host' && node && node.isValid !== false && sceneName() === 'inGameScene' && prefab) {
          const mp = ensureMap(); const hit = mp && mp.get(prefab);
          if (hit) {
            if (!FX_SKIP_FIELDS.has(hit.f) && !node.__coopMirror) {
            state.hostFxPending = state.hostFxPending || [];
            state.hostFxPending.push({ node, hit, prefab, ts: Date.now() });
            if (!state.hostFxFlushScheduled) {
              state.hostFxFlushScheduled = true;
              setTimeout(() => { try { state.hostFxFlushScheduled = false; flushHostFxPending(); } catch (e0) { /* ignore */ } }, 0);
            }
            }
          }
        }
      } catch (e0) { /* ignore */ }
      return node;
    };
    M.NodePools.__coopFxHook = true;
    pushLog('patch', 'generic FX hook installed (lazy particleRes map)');
  } catch (e) { pushWarn('installFxHooks: ' + (e && e.message || e)); }
}
function guestResolveFxParent(desc) {
  try {
    if (!desc) return null;
    if (desc.k === 'lane') {
      const lane = M.Square.getLane(Number(desc.l) | 0); if (!lane) return null;
      return lane[desc.f] || lane.prjLayer || lane.node || null;
    }
    if (desc.k === 'ent') {
      const m = desc.t === 'p' ? mirror.plants.get(desc.id) : mirror.zombies.get(desc.id);
      const ent = m && m.entity; if (!ent) return null;
      return desc.f === 'dbnode' ? (ent.db && ent.db.node) || ent.node : ent.node;
    }
    if (desc.k === 'path' && Array.isArray(desc.names)) {
      let node = getCC().director.getScene();
      for (const nm of desc.names) { if (!node || !node.getChildByName) return null; node = node.getChildByName(String(nm)); if (!node) return null; }
      return node;
    }
  } catch (e) { /* ignore */ }
  return null;
}
function guestApplyFxEvents(events, ends) {
  try {
    if (ROLE !== 'guest' || sceneName() !== 'inGameScene') return;
    if (!co._fxNodes) co._fxNodes = new Map();
    if (!co._fxSeen) co._fxSeen = new Set();
    for (const en of (Array.isArray(ends) ? ends : [])) {
      if (!en || en.id == null) continue;
      const node = co._fxNodes.get(en.id); co._fxNodes.delete(en.id);
      if (node && node.isValid) { try { node.destroy(); } catch (e0) { /* ignore */ } pushLog('fx', 'guest fx end id=' + en.id); }
    }
    for (const ev of (Array.isArray(events) ? events : [])) {
      if (!ev || ev.id == null || co._fxSeen.has(ev.id)) continue;
      co._fxSeen.add(ev.id); if (co._fxSeen.size > 600) { const first = co._fxSeen.values().next().value; co._fxSeen.delete(first); }
      if (co._fxNodes.size >= 120) { pushLog('fx', 'guest fx cap skip id=' + ev.id); continue; }
      let prefab = null;
      try {
        const pr = M.Particle && M.Particle.particleRes;
        if (ev.f && pr) { prefab = pr[ev.f]; if (Array.isArray(prefab)) prefab = prefab[Number(ev.i) || 0]; }
      } catch (e0) { prefab = null; }
      if (!prefab && ev.u) { try { prefab = getCC().assetManager.assets.get(ev.u) || null; } catch (e0) { prefab = null; } }
      if (!prefab) { pushLog('fx', 'guest fx missing prefab f=' + ev.f + ' id=' + ev.id); continue; }
      const parent = guestResolveFxParent(ev.parent);
      if (!parent) { pushLog('fx', 'guest fx missing parent f=' + ev.f + ' k=' + (ev.parent && ev.parent.k) + ' id=' + ev.id); continue; }
      let node = null;
      try {
        node = getCC().instantiate(prefab);
        try { for (const c of (node.components || node._components || [])) { if (c && Array.isArray(c.soundEvents)) c.soundEvents = []; } } catch (e0) { /* ignore */ }
        node.parent = parent;
        const ccx = getCC();
        try { node.setWorldPosition(new ccx.Vec3(Number(ev.x) || 0, Number(ev.y) || 0, Number(ev.z) || 0)); } catch (e0) { /* ignore */ }
        try { node.setWorldScale(new ccx.Vec3(Number(ev.sx) || 1, Number(ev.sy) || 1, Number(ev.sz) || 1)); } catch (e0) { /* ignore */ }
        try { if (ev.rot) node.setWorldRotationFromEuler(0, 0, Number(ev.rot)); } catch (e0) { try { node.angle = Number(ev.rot) || 0; } catch (e2) { /* ignore */ } }
        if (ev.anim && ev.anim.anim) {
          try {
            for (const c of (node.components || node._components || [])) {
              if (!c || typeof c.playAnimation !== 'function') continue;
              try { c.playAnimation(String(ev.anim.anim), ev.anim.loop ? 1 / 0 : 1); break; } catch (e0) { /* ignore */ }
            }
          } catch (e0) { /* ignore */ }
        }
        co._fxNodes.set(ev.id, node);
        pushLog('fx', 'guest fx spawn id=' + ev.id + ' f=' + ev.f + ' parent=' + (ev.parent && ev.parent.k));
      } catch (e) { pushWarn('guest fx spawn: ' + (e && e.message || e)); try { if (node && node.isValid) node.destroy(); } catch (e0) { /* ignore */ } }
    }
  } catch (e) { /* ignore */ }
}
function installPlantFxHooks() {
  try {
    const SP = M.SunflowerPlant && M.SunflowerPlant.prototype;
    if (SP && !SP.__coopProduceHook && typeof SP._produce === 'function') {
      const origProd = SP._produce;
      SP._produce = function () {
        try {
          if (ROLE === 'host') {
            if (!this.__netId) this.__netId = ++netSeq;
            state.hostProduceFx = state.hostProduceFx || [];
            state.hostProduceFx.push({ id: this.__netId, type: String(this.Plant_Type || ''), l: this.lIndex | 0, c: this.cIndex | 0, ts: Date.now(), seq: ++netSeq });
            if (state.hostProduceFx.length > 20) state.hostProduceFx.shift();
          }
        } catch (e) { /* ignore */ }
        return origProd.apply(this, arguments);
      };
      SP.__coopProduceHook = true;
      pushLog('patch', 'SunflowerPlant._produce FX hook installed');
    }
    // Round 32: host-authoritative plant death sequence. Native Plant.die() removes the plant
    // from the pool immediately but keeps its node until the death clip COMPLETE (or destroys it
    // right away when deathAnm is empty). Snapshot the exact death clip + host clip speed and a
    // separate "done" event (fired when native playDeathParticle/node.destroy runs).
    const PP = M.Plant && M.Plant.prototype;
    if (PP && typeof PP.die === 'function' && !PP.__coopPlantDeathHook) {
      const origDie = PP.die;
      PP.die = function () {
        try {
          if (ROLE === 'host' && !this.dead && !this.__coopMirror) {
            if (!this.__netId) this.__netId = ++netSeq;
            const anim = String(this.deathAnm || '');
            let speed = 1;
            try { speed = Number(this.anmControl && this.anmControl.timeScale) || 1; } catch (e0) { speed = 1; }
            state.hostPlantDeaths = state.hostPlantDeaths || [];
            state.hostPlantDeaths.push({ id: this.__netId, type: String(this.Plant_Type || ''), anim: anim.slice(0, 32), speed: Math.round(speed * 1000) / 1000,
              l: this.lIndex | 0, c: this.cIndex | 0, x: round1(this.worldPositionX), y: round1(this.worldPositionY), immediate: !anim, ts: Date.now(), seq: ++netSeq });
            if (state.hostPlantDeaths.length > 24) state.hostPlantDeaths.shift();
            pushLog('plantdeath', 'host plant die id=' + this.__netId + ' type=' + this.Plant_Type + ' anim=' + anim + ' speed=' + speed + ' immediate=' + !anim);
          }
        } catch (e0) { /* ignore */ }
        return origDie.apply(this, arguments);
      };
      PP.__coopPlantDeathHook = true;
      pushLog('patch', 'Plant.die death-anim hook installed');
    }
    if (PP && typeof PP.playDeathParticle === 'function' && !PP.__coopPlantDeathDoneHook) {
      const origParticle = PP.playDeathParticle;
      PP.playDeathParticle = function () {
        try {
          if (ROLE === 'host' && !this.__coopMirror) {
            if (!this.__netId) this.__netId = ++netSeq;
            state.hostPlantDeathDone = state.hostPlantDeathDone || [];
            state.hostPlantDeathDone.push({ id: this.__netId, ts: Date.now(), seq: ++netSeq });
            if (state.hostPlantDeathDone.length > 24) state.hostPlantDeathDone.shift();
            pushLog('plantdeath', 'host plant death done id=' + this.__netId);
          }
        } catch (e0) { /* ignore */ }
        return origParticle.apply(this, arguments);
      };
      PP.__coopPlantDeathDoneHook = true;
      pushLog('patch', 'Plant.playDeathParticle done hook installed');
    }
  } catch (e) { /* ignore */ }
}
// Round 33: record the ACTUAL start of a zombie's death clip (Zombie.playDie does not play it:
// normal deaths wait for the current Walk/Idle LOOP_COMPLETE -> judgeDeath, heavy hits call
// judgeDeath immediately, some subclasses call body.playAnimation directly). Guest mirrors
// must not start Death early; they wait for this event.
function hostRecordDeathStart(z, anim, fade, speed) {
  try {
    if (!z || z.__coopMirror) return;
    const now = Date.now();
    if (z.__coopDeathStartAt && now - z.__coopDeathStartAt < 400) return;
    z.__coopDeathStartAt = now;
    if (!z.__netId) z.__netId = ++netSeq;
    state.hostDeathStarts = state.hostDeathStarts || [];
    state.hostDeathStarts.push({ id: z.__netId, anim: String(anim || 'Death').slice(0, 32), fade: round2(Number(fade) || 0), speed: round2(Number(speed) || 1), l: z.lIndex | 0, x: round1(z.worldPositionX), y: round1(z.worldPositionY), ts: now, seq: ++netSeq });
    if (state.hostDeathStarts.length > 24) state.hostDeathStarts.shift();
    pushLog('deathfx', 'host death start id=' + z.__netId + ' anim=' + anim + ' fade=' + fade + ' speed=' + speed);
  } catch (e) { /* ignore */ }
}
function installDeathFxHooks() {
  try {
    // Round 33: host BodyGrouper.playAnimation catches every real Death/Shock/Explode clip start
    // (judgeDeath, heavy-hit judgeDeath, special subclass direct plays) and records it.
    const BG = M.BodyGrouper && M.BodyGrouper.prototype;
    if (BG && typeof BG.playAnimation === 'function' && !BG.__coopDeathStartHook) {
      const origPlay = BG.playAnimation;
      BG.playAnimation = function (name, times, fadeIn, progress) {
        try {
          if (ROLE === 'host') {
            const z = this.zombie;
            if (z && !z.__coopMirror && z.dead && this === z.body && String(name) === String(this.DeathAnm || 'Death')) {
              // Native characterUpdate sets dead zombies' db.timeScale to 1 on the next frame;
              // never copy walk/eat timeScale into the death clip.
              hostRecordDeathStart(z, name, fadeIn, 1);
            }
          }
        } catch (e0) { /* ignore */ }
        return origPlay.apply(this, arguments);
      };
      BG.__coopDeathStartHook = true;
      pushLog('patch', 'BodyGrouper death-start hook installed');
    }
    const ZP = M.Zombie && M.Zombie.prototype;
    if (ZP && typeof ZP.judgeDeath === 'function' && !ZP.__coopJudgeDeathHook) {
      const origJudge = ZP.judgeDeath;
      ZP.judgeDeath = function (fade) {
        try {
          if (ROLE === 'host' && !this.__coopMirror && this.dead && this.body && this.body.currentAnimationName !== this.body.DeathAnm && (!this.judgeDeathNow || this.judgeDeathNow())) {
            hostRecordDeathStart(this, this.body.DeathAnm || 'Death', arguments.length > 0 ? fade : this.deathAnmFadeInTime, 1);
          }
        } catch (e0) { /* ignore */ }
        return origJudge.apply(this, arguments);
      };
      ZP.__coopJudgeDeathHook = true;
      pushLog('patch', 'Zombie.judgeDeath death-start hook installed');
    }
    // Round 35: host dropped head/arm/armor are native commonShot nodes with their own
    // physics. Record every Zombie.drop node and broadcast its live transform each snapshot,
    // so the guest mirrors the real flight/landing instead of spawning a frozen commonShot
    // (native guest drop physics does not run while the guest simulation is frozen).
    if (ZP && typeof ZP.drop === 'function' && !ZP.__coopDropPartHook) {
      const origPartDrop = ZP.drop;
      ZP.drop = function (prefab, height, pos, dir, parent, dirScale) {
        const ret = origPartDrop.apply(this, arguments);
        try {
          if (ROLE === 'host' && !this.__coopMirror && ret && ret.node && ret.node.isValid) {
            let pf = prefab || null;
            if (!pf) { try { pf = ret.node._prefab && ret.node._prefab.asset; } catch (e0) { pf = null; } }
            let kind = 'armor';
            try {
              if (pf && this.zombieHead && pf === this.zombieHead) kind = 'head';
              else if (pf && this.zombieArm && pf === this.zombieArm) kind = 'arm';
              else if (ret.node.name && /head/i.test(String(ret.node.name))) kind = 'head';
              else if (ret.node.name && /arm/i.test(String(ret.node.name))) kind = 'arm';
            } catch (e0) { /* ignore */ }
            const id = ++netSeq;
            const uuid = String((pf && (pf.uuid || pf._uuid)) || '');
            const nm = String((pf && (pf.name || '')) || ret.node.name || '');
            try { ret.node.__coopDropId = id; } catch (e0) { /* ignore */ }
            const owner = Number(this.__netId) || 0;
            state.hostDropsLive = state.hostDropsLive || new Map();
            state.hostDropsLive.set(id, { node: ret.node, id, kind, uuid, name: nm, owner, ts: Date.now(), parent: hostFxParentDesc(ret.node.parent) });
            if (state.hostDropsLive.size > 64) { const first = state.hostDropsLive.keys().next().value; state.hostDropsLive.delete(first); }
            // Round 36: fast drops (e.g. a Gargantuar head flying off-screen) can be destroyed
            // before the 12Hz partDrops snapshot ever includes them. Record the birth event with
            // its initial transform/prefab so the guest can show it immediately and fade it.
            try {
              const wp0 = ret.node.worldPosition || ret.node.position || { x: 0, y: 0, z: 0 };
              const ws0 = ret.node.worldScale || ret.node.scale || { x: 1, y: 1, z: 1 };
              state.hostPartSpawns = state.hostPartSpawns || [];
              state.hostPartSpawns.push({ id, k: kind, owner, u: uuid, n: String(nm || '').slice(0, 48), x: round1(wp0.x), y: round1(wp0.y), z: round1(wp0.z || 0), rot: round2(Number(ret.node.angle) || 0), sx: round2(Number(ws0.x) || 1), sy: round2(Number(ws0.y) || 1), parent: hostFxParentDesc(ret.node.parent), ts: Date.now() });
              if (state.hostPartSpawns.length > 24) state.hostPartSpawns.shift();
            } catch (e0) { /* ignore */ }
            pushLog('deathfx', 'host drop part id=' + id + ' kind=' + kind + ' name=' + nm + ' uuid=' + uuid.slice(0, 12));
          } else if (ROLE === 'guest' && ret && ret.node && ret.node.isValid) {
            // Round 37: keep the native drop node created by the guest's own Zombie.dropHead/
            // breakArm/throwArmor (same NodePools prefab + zombieDrop setup as the host) instead
            // of instantiating a bare prefab. The host snapshot drives its transforms; the frozen
            // guest never runs its physics.
            let kind = 'armor';
            try {
              if (prefab && this.zombieHead && prefab === this.zombieHead) kind = 'head';
              else if (prefab && this.zombieArm && prefab === this.zombieArm) kind = 'arm';
              else if (ret.node.name && /head/i.test(String(ret.node.name))) kind = 'head';
              else if (ret.node.name && /arm/i.test(String(ret.node.name))) kind = 'arm';
            } catch (e0) { /* ignore */ }
            co._guestNativeParts = co._guestNativeParts || [];
            co._guestNativeParts.push({ node: ret.node, owner: Number(this.__netId) || 0, kind, ts: Date.now() });
            if (co._guestNativeParts.length > 24) { const old = co._guestNativeParts.shift(); try { if (old && old.node && old.node.isValid) old.node.destroy(); } catch (e0) { /* ignore */ } }
            pushLog('deathfx', 'guest native drop captured owner=' + (Number(this.__netId) || 0) + ' kind=' + kind);
          }
        } catch (e0) { /* ignore */ }
        return ret;
      };
      ZP.__coopDropPartHook = true;
      pushLog('patch', 'Zombie.drop part hook installed');
    }
    if (ZP && !ZP.__coopAshHook && typeof ZP.playAsh === 'function') {
      const origAsh = ZP.playAsh;
      ZP.playAsh = function (electric, rgb) {
        try {
          if (ROLE === 'host') {
            if (!this.__netId) this.__netId = ++netSeq;
            const rec = { id: this.__netId, type: String(this.Zombie_Type || ''), x: round1(this.worldPositionX), y: round1(this.worldPositionY), ht: round1(this.height || 0), scale: round1(this.scale != null ? this.scale : 1), electric: !!electric, rgb: Number(rgb) || 0, ts: Date.now(), seq: ++netSeq };
            state.hostAshFx = state.hostAshFx || [];
            state.hostAshFx.push(rec);
            if (state.hostAshFx.length > 30) state.hostAshFx.shift();
            let r = null;
            try { this.__coopSkipDeathAnim = true; r = origAsh.apply(this, arguments); }
            finally { try { delete this.__coopSkipDeathAnim; } catch (e) { /* ignore */ } }
            pushLog('deathfx', 'host ash ' + (electric ? 'electric' : 'ash') + ' id=' + rec.id + ' type=' + rec.type);
            return r;
          }
        } catch (e) { /* ignore */ }
        return origAsh.apply(this, arguments);
      };
      ZP.__coopAshHook = true;
    }
  } catch (e) { /* ignore */ }
  // Generic guard: when any zombie dies, drop its armor child nodes on guest mirrors right away
  // (native host throws/destroys armors in throwAllArmors; dying snapshots don't carry them).
  try {
    const ZP = M.Zombie && M.Zombie.prototype;
    if (ZP && !ZP.__coopArmorDeathHook && typeof ZP.playDie === 'function') {
      const origDie = ZP.playDie;
      ZP.playDie = function () {
        try {
          if (ROLE === 'host' && !this.__coopSkipDeathAnim && !this.dead) {
            if (!this.__netId) this.__netId = ++netSeq;
            let anim = 'Death';
            try { anim = String((this.body && this.body.DeathAnm) || 'Death'); } catch (e) { anim = 'Death'; }
            const dieNow = Date.now();
            const dropHeadArg = (arguments.length < 5 || arguments[4] !== false) && !!this.haveHead;
            if (!this.__coopDeathRecAt || dieNow - this.__coopDeathRecAt > 3000) {
              this.__coopDeathRecAt = dieNow;
              state.hostDeathAnims = state.hostDeathAnims || [];
              state.hostDeathAnims.push({ id: this.__netId, type: String(this.Zombie_Type || ''), anim: String(anim).slice(0, 32), head: !!dropHeadArg, dir: Number(arguments[1]) || 0, silent: (!!arguments[0] || !!this.blew), l: this.lIndex | 0, x: round1(this.worldPositionX), y: round1(this.worldPositionY), ts: dieNow, seq: ++netSeq });
              if (state.hostDeathAnims.length > 24) state.hostDeathAnims.shift();
            }
          }
          if (ROLE === 'guest' && this.__coopMirror) {
            try { if (Array.isArray(this.armors)) { for (const a of this.armors.concat()) { if (a && a.node && a.node.isValid) { try { a.node.destroy(); } catch (e) { /* ignore */ } } } } this.armors = []; } catch (e) { /* ignore */ }
          }
        } catch (e) { /* ignore */ }
        return origDie.apply(this, arguments);
      };
      ZP.__coopArmorDeathHook = true;
    }
    // Round 32: native dropHead/breakArm spawn separate head/arm prefabs with physics and hide
    // the body slots. Record them on the host so the guest can run the same drop on its mirror.
    if (ZP && typeof ZP.dropHead === 'function' && !ZP.__coopHeadDropHook) {
      const origDropHead = ZP.dropHead;
      ZP.dropHead = function (dir) {
        try {
          if (ROLE === 'host' && !this.__coopMirror && this.haveHead && this.zombieHead) {
            if (!this.__netId) this.__netId = ++netSeq;
            state.hostHeadDrops = state.hostHeadDrops || [];
            state.hostHeadDrops.push({ id: this.__netId, type: String(this.Zombie_Type || ''), dir: Number(dir) || 0, l: this.lIndex | 0, x: round1(this.worldPositionX), y: round1(this.worldPositionY), ts: Date.now(), seq: ++netSeq });
            if (state.hostHeadDrops.length > 24) state.hostHeadDrops.shift();
            pushLog('deathfx', 'host dropHead id=' + this.__netId);
          }
        } catch (e) { /* ignore */ }
        return origDropHead.apply(this, arguments);
      };
      ZP.__coopHeadDropHook = true;
      pushLog('patch', 'Zombie.dropHead hook installed');
    }
    if (ZP && typeof ZP.breakArm === 'function' && !ZP.__coopArmDropHook) {
      const origBreakArm = ZP.breakArm;
      ZP.breakArm = function (dir) {
        try {
          if (ROLE === 'host' && !this.__coopMirror && this.haveArm && this.zombieArm) {
            if (!this.__netId) this.__netId = ++netSeq;
            state.hostArmDrops = state.hostArmDrops || [];
            state.hostArmDrops.push({ id: this.__netId, type: String(this.Zombie_Type || ''), dir: Number(dir) || 0, l: this.lIndex | 0, x: round1(this.worldPositionX), y: round1(this.worldPositionY), ts: Date.now(), seq: ++netSeq });
            if (state.hostArmDrops.length > 24) state.hostArmDrops.shift();
            pushLog('deathfx', 'host breakArm id=' + this.__netId);
          }
        } catch (e) { /* ignore */ }
        return origBreakArm.apply(this, arguments);
      };
      ZP.__coopArmDropHook = true;
      pushLog('patch', 'Zombie.breakArm hook installed');
    }
    // Round 33: dropped armor (cone/bucket/helmet) is a native physics entity via throwArmor ->
    // drop(armorDROP). Record each throw so guest can replay the same flying armor (also on death).
    if (ZP && typeof ZP.throwArmor === 'function' && !ZP.__coopThrowArmorHook) {
      const origThrowArmor = ZP.throwArmor;
      ZP.throwArmor = function (armor, dir) {
        try {
          if (ROLE === 'host' && !this.__coopMirror && armor) {
            if (!this.__netId) this.__netId = ++netSeq;
            let aid = null; try { aid = armorAliasOf(armor.ID != null ? armor.ID : (armor.Zombie_Armor_Type != null ? armor.Zombie_Armor_Type : null)); } catch (e0) { aid = null; }
            state.hostArmorDrops = state.hostArmorDrops || [];
            state.hostArmorDrops.push({ id: this.__netId, armorId: aid, dir: (dir == null ? null : (Number(dir) || 0)), l: this.lIndex | 0, x: round1(this.worldPositionX), y: round1(this.worldPositionY), ts: Date.now(), seq: ++netSeq });
            if (state.hostArmorDrops.length > 24) state.hostArmorDrops.shift();
            pushLog('deathfx', 'host throwArmor id=' + this.__netId + ' armor=' + aid);
          }
        } catch (e0) { /* ignore */ }
        return origThrowArmor.apply(this, arguments);
      };
      ZP.__coopThrowArmorHook = true;
      pushLog('patch', 'Zombie.throwArmor hook installed');
    }
    // Round 30: reset per-zombie death record when a pooled zombie is enabled again.
    if (ZP && typeof ZP.characterOnEnable === 'function' && !ZP.__coopDeathResetHook) {
      const origZEn = ZP.characterOnEnable;
      ZP.characterOnEnable = function () { try { if (!this.__coopMirror) { this.__coopDeathRecAt = 0; this.__coopDeathPlayed = false; this.__netId = 0; } } catch (e) { /* ignore */ } return origZEn.apply(this, arguments); };
      ZP.__coopDeathResetHook = true;
    }
  } catch (e) { /* ignore */ }
}
// Round 28: mirror the native plant explosion particles (potato mine spudow, primal spudow,
// cherry/jalapeno explosion). The host's LnC.explode* methods spawn a particle in lane.prjLayer;
// the guest mirrors the same particle at the same cell so potato mine / cherry explosions have
// their native visual+size instead of silently disappearing.
function guestPlayExplosionFx(fx) {
  try {
    if (!fx || ROLE !== 'guest' || !M.Particle) return false;
    const lane = M.Square && M.Square.getLane ? M.Square.getLane(Number(fx.l) | 0) : null;
    const layer = lane && lane.prjLayer; if (!layer) return false;
    const P = M.Particle;
    let prefab = null;
    if (fx.kind === 'cherry') prefab = P.explosion ? P.explosion(fx.cherry !== false) : null;
    else if (fx.kind === 'spudowPrimal') prefab = P.spudowPrimal ? P.spudowPrimal() : null;
    else prefab = P.spudow ? P.spudow() : null;
    if (!prefab) return false;
    try {
      for (const e of mirror.plants.values()) {
        const ent = e.entity; if (!ent || !ent.node || !ent.node.isValid) continue;
        const d = e.data || {};
        if (Number(d.l) !== Number(fx.l) || Number(d.c) !== Number(fx.c)) continue;
        if (!/potato|squash/i.test(String(ent.Plant_Type || ''))) continue;
        if (!ent.__coopPlantDying) {
          // Fallback only when the host Plant.die event was missed: use the host explosion's
          // plantAnim (recorded from host deathAnm), never the guest's mutated local deathAnm.
          const an = String(fx.plantAnim || 'Charging');
          ent.__coopPlantDying = true; ent.__coopPlantDeathAnim = an;
          ent.__coopHoldUntil = Date.now() + 1800; ent.__coopHoldAnimUntil = ent.__coopHoldUntil;
          try { if (ent.db && typeof ent.db.playAnimation === 'function') ent.db.playAnimation(an, 1); } catch (e2) { /* ignore */ }
          ent.__coopAnim = an; ent.__coopHostAnimActive = false;
          pushLog('explosionfx', 'guest plant fallback death animation ' + an);
        }
      }
    } catch (e2) { /* ignore */ }
    const cc = getCC();
    const node = cc.instantiate(prefab);
    node.parent = layer;
    try { node.worldPosition = new cc.Vec3(Number(fx.x) || 0, Number(fx.y) || 0, 0); } catch (e) { /* ignore */ }
    if (fx.kind === 'cherry') { try { node.scale = new cc.Vec3(0.7, 0.7, 0.7); } catch (e) { /* ignore */ } }
    pushLog('explosionfx', 'guest explosion ' + fx.kind + ' l=' + fx.l + ' c=' + fx.c);
    return true;
  } catch (e) { return false; }
}
function installExplosionFxHooks() {
  try {
    const LP = M.LnC && M.LnC.prototype;
    if (!LP || LP.__coopExplosionHook) return;
    const wrap = (name, kind) => {
      const orig = LP[name]; if (typeof orig !== 'function') return;
      LP[name] = function () {
        if (ROLE === 'host') {
          try {
            let x = 0, y = 0;
            try { const wp = this.plantPoint && this.plantPoint.worldPosition || this.node && this.node.worldPosition; if (wp) { x = round1(wp.x); y = round1(wp.y); } } catch (e) { /* ignore */ }
            let cherry = false;
            try { cherry = kind === 'cherry' ? !!arguments[1] : false; } catch (e2) { cherry = false; }
            let plantAnim = '';
            try { const pds = state.hostPlantDeaths || []; for (let i = pds.length - 1; i >= 0; i--) { if (Number(pds[i].l) === (this.lIndex | 0) && Number(pds[i].c) === (this.cIndex | 0) && Date.now() - pds[i].ts < 2500) { plantAnim = String(pds[i].anim || ''); break; } } } catch (e2) { plantAnim = ''; }
            state.hostExplosions = state.hostExplosions || [];
            state.hostExplosions.push({ kind, cherry, plantAnim, l: this.lIndex | 0, c: this.cIndex | 0, x, y, ts: Date.now(), seq: ++netSeq });
            if (state.hostExplosions.length > 24) state.hostExplosions.shift();
          } catch (e) { /* ignore */ }
        }
        const ret = orig.apply(this, arguments);
        try { if (ROLE === 'host') { /* particle already spawned natively on host */ } } catch (e) { /* ignore */ }
        return ret;
      };
    };
    wrap('explodeSqudow1x1', 'spudow');
    wrap('explodeSpudow3x3', 'spudowPrimal');
    wrap('explodeCherry3x3', 'cherry');
    LP.__coopExplosionHook = true;
    pushLog('patch', 'explosion FX mirror hooks installed');
  } catch (e) { /* ignore */ }
}
function installPowerupPatches() {
  // Capture the real projectile type for EVERY projectile (plants, lobbed, powerups). The
  // old shootOnePea-only hook left lobbed projectiles (e.g. powerup_snow) untyped, so the
  // guest re-created them as plain peas and never saw the host's powerup snow projectile.
  try {
    const PFN = M.PrjFunctions;
    if (PFN && typeof PFN.getProjectile === 'function' && !PFN.__coopGetPrjType) {
      const origGet = PFN.getProjectile;
      PFN.getProjectile = async function (type) {
        const ent = await origGet.apply(this, arguments);
        try {
          if (ent && typeof ent === 'object') {
            ent.__coopPrjType = type;
            // Round 27: pooled projectiles are reused for each new shot; clear the old coop id so
            // every shot gets a fresh netId. Without this, a fast new shot could reuse the id
            // while the guest still had the old mirror, teleporting/sliding it across the lawn.
            ent.__netId = 0;
            ent.__coopPrjMint = false;
            ent.__coopVx = 0; ent.__coopVy = 0; ent.__coopLastSnapAt = 0;
          }
        } catch (e) { /* ignore */ }
        return ent;
      };
      PFN.__coopGetPrjType = true;
      pushLog('patch', 'PrjFunctions.getProjectile type-capture installed');
    }
  } catch (e) { /* ignore */ }
  // Round 27: every pooled projectile gets a fresh netId on (re)enable, regardless of which
  // native shooting path fetched it from the pool. Without this a later shot reused the previous
  // id and the guest retargeted the old mirror (teleporting from its last x to the new shot's x).
  try {
    const CSP = M.commonShot && M.commonShot.prototype;
    if (CSP && !CSP.__coopShotIdReset && typeof CSP.characterOnEnable === 'function') {
      const origShotEnable = CSP.characterOnEnable;
      CSP.characterOnEnable = function () {
        try { this.__netId = 0; this.__coopPrjMint = false; this.__coopVx = 0; this.__coopVy = 0; this.__coopLastSnapAt = 0; } catch (e) { /* ignore */ }
        return origShotEnable.apply(this, arguments);
      };
      CSP.__coopShotIdReset = true;
      pushLog('patch', 'commonShot.characterOnEnable fresh netId hook installed');
    }
  } catch (e) { /* ignore */ }
  const PF = M.PowerupFingers && M.PowerupFingers.prototype;
  if (PF && !PF.__coopPowerPatch) {
    const btns = [['powerUpFlame', 0], ['powerUpSnow', 1], ['powerUpToss', 2], ['powerUpZap', 3], ['powerUpCherry', 4]];
    for (const [fn, idx] of btns) {
      const orig = PF[fn]; if (typeof orig !== 'function') continue;
      PF[fn] = function () {
        const w = window.__coop || {};
        if (ROLE === 'guest' && w.frozen && guestBattleActive() && !co._applyingPower) {
          const pf = powerupComp();
          const want = pf && (Number(pf.index) | 0) === idx ? -1 : idx;
          sendIntent('powerup', { action: 'select', index: want });
          pushLog('powerup', 'guest button ' + fn + ' -> select ' + want);
          // Optimistic local selection so an immediate click on the lawn is routed to the
          // powerup handler and forwarded to the host without waiting for the round-trip.
          try {
            w._powerBy = 'guest'; w._powerIndex = want; w._powerPushed = false;
            w._powerRemoteActive = false; co._remotePowerActive = false;
            if (pf && !(Number(pf.countDown) > 0 || pf.waiting)) {
              const ui0 = uiComp(); co._applyingPower = true;
              try {
                if (want >= 0) { pf.tryChangingIndex(want, pf.getObjdataByIndex ? pf.getObjdataByIndex(want) : null, false); pf.index = want; if (ui0) { if (Number(ui0.index) !== -5) { try { M.UI.prototype.tryChangingIndex.call(ui0, -5); } catch (e) { /* ignore */ } } if (Number(ui0.index) !== -5) ui0.index = -5; } }
                else { pf.tryChangingIndex(-1, null, false); pf.index = -1; if (ui0 && Number(ui0.index) === -5) { try { M.UI.prototype.tryChangingIndex.call(ui0, -1); } catch (e) { /* ignore */ } if (Number(ui0.index) === -5) ui0.index = -1; } }
              } finally { co._applyingPower = false; }
              try { broadcastCursorHeld(); } catch (e) { /* ignore */ }
            }
          } catch (e) { /* ignore */ }
          return;
        }
        return orig.apply(this, arguments);
      };
    }
    const guestPointerInPowerPanel = () => {
      try {
        const I = M.Mouse; if (!I || !I.position) return false;
        for (const n of (PF.AllModes || [])) {
          if (!n || !n.active) continue;
          const ut = n.getComponent && n.getComponent(cc.UITransform);
          if (!ut) continue;
          // Native onMouseDown uses Rectangle.createRectangleUITransform(node.transform).judgeInRecP(Mouse.position)
          // (the PowerUpSlots node's own UITransform covers the whole screen, so it cannot be used directly).
          const rect = M.Rectangle && M.Rectangle.createRectangleUITransform ? M.Rectangle.createRectangleUITransform(ut) : null;
          if (rect && rect.judgeInRecP && rect.judgeInRecP(I.position)) return true;
        }
        const p = I.position;
        return !!(p && p.y < 86 && p.x < 430);
      } catch (e) { return false; }
    };
    const origDown = PF.onMouseDown, origUp = PF.onMouseUp;
    if (typeof origDown === 'function') {
      PF.onMouseDown = function (e) {
        const w = window.__coop || {};
        if (ROLE === 'guest' && w.frozen && guestBattleActive() && !co._applyingPower && !w._powerRemoteActive) {
          try { if (e) e.preventSwallow = true; } catch (e2) { /* ignore */ }
          // The same mouse-down that clicks a powerup button also reaches UIInGame.onMouseDown
          // (because UI.index flips to -5 immediately). Do not forward that button press as a
          // lawn powerup down event; only lawn pointer events should become intents.
          if (guestPointerInPowerPanel()) { pushLog('powerup', 'guest down ignored (on power panel)'); return; }
          const st = powerMouseState();
          try { co._guestPowerLastW = { x: Number(st.wx) || 0, y: Number(st.wy) || 0 }; } catch (e2) { co._guestPowerLastW = null; }
          sendIntent('powerup', Object.assign({ action: 'down' }, st));
          w._powerPushed = true;
          pushLog('powerup', 'guest power down');
          return;
        }
        const r = origDown.apply(this, arguments);
        try {
          if (ROLE === 'host' || state.frozen) { const I = M.Mouse; pushLog('powerup', ROLE + ' native down idx=' + this.index + ' pushed=' + this.mousePushed + ' cd=' + round2(this.countDown) + ' ui=' + (uiComp() ? uiComp().index : null) + ' inLnC=' + (I && I.mouseInLnC ? 1 : 0) + ' pos=' + (I ? Math.round(I.position.x) + ',' + Math.round(I.position.y) : '?')); }
        } catch (e3) { /* ignore */ }
        return r;
      };
    }
    if (typeof origUp === 'function') {
      PF.onMouseUp = function (e) {
        const w = window.__coop || {};
        if (ROLE === 'guest' && w.frozen && guestBattleActive() && !co._applyingPower && (w._powerPushed || w._powerIndex >= 0) && !w._powerRemoteActive) {
          if (guestPointerInPowerPanel()) { pushLog('powerup', 'guest up ignored (on power panel)'); return; }
          const st = powerMouseState();
          sendIntent('powerup', Object.assign({ action: 'up' }, st));
          w._powerPushed = false; co._guestPowerLastW = null;
          pushLog('powerup', 'guest power up');
          return;
        }
        const r = origUp.apply(this, arguments);
        try { if (ROLE === 'host' || state.frozen) pushLog('powerup', ROLE + ' native up idx=' + this.index + ' pushed=' + this.mousePushed + ' cd=' + round2(this.countDown)); } catch (e3) { /* ignore */ }
        return r;
      };
    }
    if (typeof PF.powerUpStart === 'function' && !PF.__coopPowerStartLog) {
      const origStart = PF.powerUpStart;
      PF.powerUpStart = function () {
        const r = origStart.apply(this, arguments);
        try { pushLog('powerup', ROLE + ' powerUpStart idx=' + this.index + ' cd=' + round2(this.countDown) + ' total=' + round2(this.totalTime)); } catch (e3) { /* ignore */ }
        return r;
      };
      PF.__coopPowerStartLog = true;
    }
    PF.__coopPowerPatch = true;
    pushLog('patch', 'PowerupFingers guest sync patch installed');
  }
  // Mouse guards: while the other player controls a powerup, freeze the local native mouse state
  // (the owner of the session feeds Mouse through synthetic coordinates).
  const MP = M.Mouse && M.Mouse.prototype;
  if (MP && !MP.__coopPowerMouseGuard) {
    const om = MP.onMouseMove, ol = MP.lateUpdate, od = MP.onMouseDown, ou = MP.onMouseUp;
    MP.onMouseMove = function () {
      const w = window.__coop || {};
      if (ROLE === 'guest' && w._powerRemoteActive) return;
      if (ROLE === 'host' && co._hostGuestPowerActive) return;
      let r; try { r = om.apply(this, arguments); } catch (eM) { try { pushWarn('Mouse.onMouseMove: ' + (eM && eM.message || eM)); } catch (e3) {} return undefined; }
      // Event-driven pointer move while the guest owns a powerup: send immediately on the
      // native mouse event instead of waiting for rAF (a background/throttled guest tab must
      // still be able to drag Toss/Flamethrower/aim). Throttled to ~12ms.
      try {
        if (ROLE === 'guest' && w.frozen && guestBattleActive() && w._powerBy === 'guest') {
          const pf = powerupComp();
          if (pf && Number(pf.index) >= 0 && (pf.mousePushed || w._powerPushed)) {
            const nowM = Date.now();
            if (nowM - (co._powerMoveAt || 0) >= 12) {
              co._powerMoveAt = nowM;
              const st = powerMouseState();
              try {
                const I = M.Mouse; const org = I && I.positionOrg, wp = I && I.position;
                const offx = (wp && org) ? (wp.x - org.x) : 0, offy = (wp && org) ? (wp.y - org.y) : 0;
                const a = I && I.oldMousePos, b = I && I._position;
                if (a && b) {
                  st.l0x = round2(a.x); st.l0y = round2(a.y); st.l1x = round2(b.x); st.l1y = round2(b.y);
                  st.l0wx = round2(a.x + offx); st.l0wy = round2(a.y + offy); st.l1wx = round2(b.x + offx); st.l1wy = round2(b.y + offy);
                }
              } catch (e2) { /* ignore */ }
              sendIntent('powerup', Object.assign({ action: 'move' }, st));
            }
          }
        }
      } catch (e) { /* ignore */ }
      return r;
    };
    MP.lateUpdate = function () {
      const w = window.__coop || {};
      if (ROLE === 'guest' && w._powerRemoteActive) return;
      if (ROLE === 'host' && co._hostGuestPowerActive) return;
      try { return ol.apply(this, arguments); } catch (eL) { try { if (!co._mouseLateWarnAt || Date.now() - co._mouseLateWarnAt > 1000) { co._mouseLateWarnAt = Date.now(); pushWarn('Mouse.lateUpdate: ' + (eL && eL.message || eL)); } } catch (e3) {} return undefined; }
    };
    MP.onMouseDown = function () {
      const w = window.__coop || {};
      if (ROLE === 'guest' && w._powerRemoteActive) return;
      if (ROLE === 'host' && co._hostGuestPowerActive) return;
      try { return od.apply(this, arguments); } catch (eD) { try { pushWarn('Mouse.onMouseDown: ' + (eD && eD.message || eD)); } catch (e3) {} return undefined; }
    };
    MP.onMouseUp = function () {
      const w = window.__coop || {};
      if (ROLE === 'guest' && w._powerRemoteActive) return;
      if (ROLE === 'host' && co._hostGuestPowerActive) return;
      try { return ou.apply(this, arguments); } catch (eU) { try { pushWarn('Mouse.onMouseUp: ' + (eU && eU.message || eU)); } catch (e3) {} return undefined; }
    };
    MP.__coopPowerMouseGuard = true;
  }
  // Guest visual-only guard: native powerup visuals call dealDamage on mirrored zombies.
  // The host is authoritative for health/death; guest mirrors get the real result from snapshots.
  const CP = M.Character && M.Character.prototype;
  if (CP && !CP.__coopPowerDamageGuard && typeof CP.dealDamage === 'function') {
    const odmg = CP.dealDamage;
    CP.dealDamage = function () {
      const w = window.__coop || {};
      if (ROLE === 'guest' && w.frozen && this && this.__coopMirror) {
        try { this.hurting = Math.max(Number(this.hurting) || 0, 1); } catch (e) { /* ignore */ }
        return this.health;
      }
      return odmg.apply(this, arguments);
    };
    CP.__coopPowerDamageGuard = true;
    pushLog('patch', 'guest powerup damage guard installed (visual-only)');
  }
  // pointer up outside the canvas (native UI.onMouseUp may not fire)
  try {
    window.addEventListener('mouseup', () => {
      const w = window.__coop || {};
      if (ROLE === 'guest' && state.frozen && w._powerPushed && !w._powerRemoteActive) {
        const st = powerMouseState();
        sendIntent('powerup', Object.assign({ action: 'up' }, st));
        w._powerPushed = false; co._guestPowerLastW = null;
        pushLog('powerup', 'guest power up (window fallback)');
      }
    });
  } catch (e) { /* ignore */ }
  if (!window.__coopPowerLoops) {
    window.__coopPowerLoops = true;
    rAFEvery(33, () => { try { if (ROLE === 'host') hostPowerBroadcastTick(false); else guestPowerTick(); } catch (e) { /* ignore */ } });
  }
}

function installInputPatches() {
  const uiProto = M.UI && M.UI.prototype;
  if (uiProto && !uiProto.__coopPatch) {
    const orig = uiProto.tryChangingIndex;
    uiProto.tryChangingIndex = function (i, t) {
      const w = window.__coop;
      if (w && w.role === 'guest' && w.frozen && !w._applyingUi && !w._applyingPower && guestBattleActive()) {
        // Round 6/9: per-player selection. Keep the highlight local to the guest
        // (visual only; guest LnC.onMouseDown never places locally) and send the
        // chosen slot/tool to the host so the host records it for this player.
        // Only forward a real, currently selectable card/tool: forwarding a click on a
        // cooling/locked/unaffordable card (or a UI-internal deselect -1) made the
        // host's guest-selection bounce to "card not selectable"/-1, so the guest's
        // next cell click was rejected ("P2 can't plant").
        if (this.__coopToggling) return orig.call(this, i, t);
        const idx = Number(i) | 0;
        // Round 30: mobile browsers can synthesize duplicate down/up pairs (touch bridge + compat
        // mouse); two selects of the same slot within 90ms would toggle the card right back off.
        const tapNow = Date.now();
        if (w._guestTapIdx === idx && tapNow - (w._guestTapAt || 0) < 90) { try { pushLog('input', 'guest duplicate tap ignored idx=' + idx); } catch (e) { /* ignore */ } return; }
        w._guestTapIdx = idx; w._guestTapAt = tapNow;
        // Round 17: native UI.tryChangingIndex toggles the currently selected card/tool by
        // recursively calling tryChangingIndex(-1). Sending only the original index kept
        // hostGuestSel at the old slot, so the next snapshot re-selected the card and the
        // cursor could not be cancelled (same-card click / right click / Esc deselect).
        let sendIdx = idx;
        if (idx >= 0 && idx <= 9) {
          let sel = true, cf = null;
          try { cf = this.cards && this.cards.CFs ? this.cards.CFs[idx] : null; if (cf && cf.ca && cf.ca.getSelectable) sel = !!cf.ca.getSelectable(); } catch (e) { /* ignore */ }
          if (!sel) {
            try {
              const why = (cf && cf.ca && cf.ca.cooling) ? '卡片冷却中（与队友共享冷却）'
                : ((cf && cf.ca && cf.ca.affordable === false) ? '阳光不足（与队友共享阳光）' : '该卡片暂时不可用');
              showToast(why, 1300);
            } catch (e) { /* ignore */ }
            return;
          }
          if (idx !== 8 && idx !== 9 && (Number(this.index) | 0) === idx) sendIdx = -1;
        } else if (idx === -2 || idx === -3) {
          if ((Number(this.index) | 0) === idx) sendIdx = -1;
        }
        try {
          const seqSel = w.sendIntent('select', { index: sendIdx });
          if (seqSel) co._guestPendSel = { at: Date.now(), want: sendIdx, seq: seqSel };
        } catch (e) { /* ignore */ }
        this.__coopToggling = true;
        try { return orig.call(this, i, t); } finally { this.__coopToggling = false; try { broadcastCursorHeld(); } catch (e) { /* ignore */ } }
      }
      const r = orig.call(this, i, t);
      try { broadcastCursorHeld(); } catch (e) { /* ignore */ }
      return r;
    };
    uiProto.__coopPatch = true;
  }
  const lncProto = M.LnC && M.LnC.prototype;
  if (lncProto && !lncProto.__coopPatch) {
    const orig = lncProto.onMouseDown;
    lncProto.onMouseDown = function (e, flag) {
      const w = window.__coop;
      if (w && w.role === 'guest' && w.frozen && guestBattleActive()) {
        let btn = -1;
        try { btn = e && e.getButton ? e.getButton() : -1; } catch { btn = -1; }
        if (btn === 0 && typeof this.isInLawn === 'function' && this.isInLawn()) {
          try { e.preventSwallow = true; } catch { /* ignore */ }
          // Round 20: clear the held card/tool preview locally at click time (native behavior);
          // the host still validates the placement and only then consumes hostGuestSel.
          let hadSel = false;
          try {
            const uiC = uiComp();
            if (uiC) {
              const selIdx = Number(uiC.index) | 0;
              if (selIdx >= -3 && selIdx <= 9 && selIdx !== -1 && selIdx !== -4 && selIdx !== -5) {
                hadSel = true;
                co._guestPendCell = { at: Date.now(), sel: selIdx, type: (uiC.currentCF && uiC.currentCF.Type) || null, l: this.lIndex, c: this.cIndex };
                co._applyingUi = true;
                try { M.UI.prototype.tryChangingIndex.call(uiC, -1); } catch (e2) { /* ignore */ }
                if ((Number(uiC.index) | 0) !== -1) { try { uiC.index = -1; } catch (e2) { /* ignore */ } }
                co._applyingUi = false;
              }
            }
          } catch (e2) { co._applyingUi = false; }
          w.sendIntent('cell', { l: this.lIndex, c: this.cIndex, hadSel });
        }
        return;
      }
      return orig.call(this, e, flag);
    };
    lncProto.__coopPatch = true;
  }
  const sunProto = M.sun && M.sun.prototype;
  if (sunProto && !sunProto.__coopSunIdReset) {
    // Pooled sun objects are reused; a stale __netId made a newly spawned sun collide with an
    // old mirror id (new suns were mistaken for already-collected ones). Clear it on every enable.
    const origSunEnable = sunProto.characterOnEnable;
    if (origSunEnable) {
      sunProto.characterOnEnable = function () {
        try { this.__netId = 0; this.__coopFly = false; this.__coopLocalFly = false; } catch (e) { /* ignore */ }
        return origSunEnable.apply(this, arguments);
      };
      sunProto.__coopSunIdReset = true;
    }
  }
  if (sunProto && !sunProto.__coopSunHook) {
    const origSunGo = sunProto.specialGoToUI;
    if (origSunGo) {
      sunProto.specialGoToUI = function () {
        try {
          const w = window.__coop;
          if (w && w.role === 'host' && this && this.__netId != null) {
            sendFrame({ t: 'sunCollected', id: this.__netId, ts: Date.now() });
          }
        } catch (e) { /* ignore */ }
        return origSunGo.apply(this, arguments);
      };
      sunProto.__coopSunHook = true;
    }
  }
  const dropProto = M.dropping && M.dropping.prototype;
  if (dropProto && !dropProto.__coopPatch) {
    const orig = dropProto.collect;
    dropProto.collect = function () {
      const w = window.__coop;
      if (w && w.role === 'guest' && w.frozen) {
        if (this.__coopFly) return; // host is already flying this sun to the counter
        if (this.__netId != null) {
          const dt = this.DroppingType || 'sun';
          if (dt === 'sun') {
            if (!this.__coopIntentSent || Date.now() - (this.__coopIntentAt || 0) > 700) {
              this.__coopIntentSent = true; this.__coopIntentAt = Date.now();
              w.sendIntent('collectSun', { id: this.__netId });
              // Round 29: wait for host confirmation before playing the local flight.
            }
          } else {
            if (!this.__coopIntentSent || Date.now() - (this.__coopIntentAt || 0) > 700) {
              this.__coopIntentSent = true; this.__coopIntentAt = Date.now();
              w.sendIntent('collectDrop', { id: this.__netId, dropKind: dt, gold: !!this.__coopDropGold });
            }
          }
        }
        return;
      }
      return orig.call(this);
    };
    dropProto.__coopPatch = true;
  }
  if (uiProto && !uiProto.__coopSpeedPatch && typeof uiProto.speedUp === 'function') {
    const origSpeed = uiProto.speedUp;
    uiProto.speedUp = function (t) {
      const w = window.__coop || {};
      if (w.role === 'guest' && w.frozen && !w._applyingSpeed && guestBattleActive() && (arguments.length === 0 || arguments[0] === true || arguments[0] === undefined)) {
        // Round 20: base the toggle on the last requested target (not the possibly stale
        // snapshot/export value), so several rapid clicks map one-to-one onto host toggles.
        const nowS = Date.now();
        const pending = w._speedDesired != null && nowS < (w._speedPendingUntil || 0);
        const base = pending ? !!w._speedDesired : ((Number(M.UIExports?.gamingSpeed) || 1) > 1.01);
        const want = !base;
        w._speedDesired = want; w._speedPendingUntil = nowS + 1100;
        w.sendIntent('speed', { on: want });
        return undefined;
      }
      return origSpeed.apply(this, arguments);
    };
    uiProto.__coopSpeedPatch = true;
  }
  // Round 21b: 金手指 add buttons (SunCount + button, PlantFoodCount + button).
  // The guest is frozen, so its local native handler only changed its own counter and the
  // next host snapshot reverted it. Forward the click to the host instead, and let the
  // host broadcast a cheatFx control frame so both sides play the native sound/visual.
  const sunClsProto = M.SunCount && M.SunCount.prototype;
  if (sunClsProto && !sunClsProto.__coopCheatPatch && typeof sunClsProto.onAddDown === 'function') {
    const origSunBtn = sunClsProto.onAddDown;
    sunClsProto.onAddDown = function (e) {
      try {
        const w = window.__coop || {};
        if (w.role === 'guest' && w.frozen && guestBattleActive()) {
          try { if (e) e.preventSwallow = true; } catch (e2) { /* ignore */ }
          let btn = 0; try { btn = e && e.getButton ? e.getButton() : 0; } catch (e2) { btn = 0; }
          if (btn === 0 || btn === 2) {
            const delta = btn === 2 ? -1000 : 1000;
            w.sendIntent('cheat', { cheat: 'sun', delta });
            pushLog('cheat', 'guest click sun add -> host delta=' + delta);
          }
          return;
        }
        const before = Number(this.CurrentValue) || 0;
        const res = origSunBtn.apply(this, arguments);
        if (w.role === 'host' && state.paired && wsOpen()) {
          const after = Number(this.CurrentValue) || 0;
          let btn = 0; try { btn = e && e.getButton ? e.getButton() : 0; } catch (e2) { btn = 0; }
          if (btn === 0 && after > before) sendFrame({ t: 'cheatFx', kind: 'sun', delta: after - before, ts: Date.now() });
        }
        return res;
      } catch (err) {
        pushWarn('sun cheat wrapper: ' + (err && err.message || err));
        return undefined;
      }
    };
    sunClsProto.__coopCheatPatch = true;
  }
  const pfClsProto = M.PlantFoodCount && M.PlantFoodCount.prototype;
  if (pfClsProto && !pfClsProto.__coopCheatPatch && typeof pfClsProto.onAddMouseDown === 'function') {
    const origPfBtn = pfClsProto.onAddMouseDown;
    pfClsProto.onAddMouseDown = function (e) {
      try {
        const w = window.__coop || {};
        if (w.role === 'guest' && w.frozen && guestBattleActive()) {
          try { if (e) e.preventSwallow = true; } catch (e2) { /* ignore */ }
          let btn = 0; try { btn = e && e.getButton ? e.getButton() : 0; } catch (e2) { btn = 0; }
          if (btn === 0) {
            w.sendIntent('cheat', { cheat: 'plantfood', delta: 1 });
            pushLog('cheat', 'guest click plantfood add -> host');
          }
          return;
        }
        const before = Number(this.plantFoodNum) || 0;
        const res = origPfBtn.apply(this, arguments);
        if (w.role === 'host' && state.paired && wsOpen()) {
          const after = Number(this.plantFoodNum) || 0;
          if (after > before) sendFrame({ t: 'cheatFx', kind: 'plantfood', delta: after - before, ts: Date.now() });
        }
        return res;
      } catch (err) {
        pushWarn('plantfood cheat wrapper: ' + (err && err.message || err));
        return undefined;
      }
    };
    pfClsProto.__coopCheatPatch = true;
  }
  installConveyorPatches();
  pushLog('patch', 'input patches installed');
}

// Guest PauseScreen restart: never restart locally; forward {kind:'restart'} to the host.
// `restart` opens the in-game confirm window when LevelPlay.gaming is true (which then calls
// restartSure) or calls restartSure directly; the confirm button handler resolves
// `pauseScreen.restartSure` on the component instance, so patching the prototype covers both.
// (The host keeps the original implementation; host restarts restart the whole session.)
function installPauseSync() {
  const uiProto = M.UI && M.UI.prototype;
  if (!uiProto || uiProto.__coopPauseSync) return;
  const orig = uiProto.pauseMenu;
  uiProto.pauseMenu = function () {
    try {
      const w = window.__coop;
      if (w && !w._applyingPause && lc() && lc().gameStarted) {
        const before = !!this.paused;
        const r = orig.apply(this, arguments);
        const after = !!this.paused;
        if (after !== before) {
          if (ROLE === 'guest') {
            // Clear the guest's held card/tool on both sides when opening pause (the game
            // itself calls tryChangingIndex(-1) locally), and tell the host to pause/resume.
            try { sendIntent('select', { index: -1 }); } catch (e) { /* ignore */ }
            sendIntent('pause', { on: after });
            pushLog('pause', 'guest pauseMenu -> paused=' + after);
          } else {
            pushLog('pause', 'host pauseMenu -> paused=' + after);
          }
        }
        return r;
      }
    } catch (e) { /* ignore */ }
    return orig.apply(this, arguments);
  };
  uiProto.__coopPauseSync = true;
  const P = M.PauseScreen;
  if (P && P.prototype && !P.prototype.__coopExitPatch) {
    const origExit = P.prototype.exitSure;
    P.prototype.exitSure = function () {
      try {
        const w = window.__coop;
        if (w && w.role === 'guest' && lc() && lc().gameStarted) { pushLog('pause', 'guest PauseScreen.exitSure -> returnToLobby'); returnToLobby(); return; }
      } catch (e) { /* ignore */ }
      return origExit.apply(this, arguments);
    };
    P.prototype.__coopExitPatch = true;
  }
  pushLog('patch', 'pause sync (pauseMenu wrapper + guest exit) installed');
}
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
  if (!window.__coopSmoothRaf) { window.__coopSmoothRaf = true; const step = () => { try { smoothProjectileMirrors(); } catch (e) { /* ignore */ } try { smoothPartDropMirrors(); } catch (e) { /* ignore */ } window.requestAnimationFrame(step); }; window.requestAnimationFrame(step); }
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
  // Tag coins with silver/gold so the snapshot can mirror the exact look & value.
  const helper = M.sunflower;
  if (helper && !helper.__coopDropTagged && typeof helper.dropOneCoin === 'function') {
    const origCoin = helper.dropOneCoin;
    helper.dropOneCoin = function (pos, gold) {
      const r = origCoin.apply(this, arguments);
      try { if (r) r.__coopDropGold = !!gold; } catch { /* ignore */ }
      return r;
    };
    helper.__coopDropTagged = true;
    pushLog('patch', 'sunflower.dropOneCoin gold tagging installed');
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
// Programmatic starts (auto-start / guest mirror-finalize) call letsRock() directly and skip
// the tappable Let's Rock button handler; the game re-activates Cards.gameStartButton in its
// own gameStart() flow, leaving the purple "一起摇滚吧!" button on top of gameplay. Re-hide it
// while a started level is running (the scene watcher calls this periodically).
function hideStartButtonWhilePlaying() {
  try {
    const c = lc();
    if (!c || !c.gameStarted) return;
    const cd = cardsComp();
    if (cd && cd.gameStartButton && cd.gameStartButton.node && cd.gameStartButton.node.activeInHierarchy) {
      cd.gameStartButton.node.active = false;
    }
  } catch { /* ignore */ }
}
function clearGameplayOverlays() {
  try {
    const c = lc();
    if (c) {
      try { if (c.levelObjectiveShower && c.levelObjectiveShower.node) c.levelObjectiveShower.node.active = false; } catch { /* ignore */ }
      try { if (c.levelDescriptionLabel && c.levelDescriptionLabel.node) c.levelDescriptionLabel.node.active = false; } catch { /* ignore */ }
      try { if (c.levelNameLabel && c.levelNameLabel.node) c.levelNameLabel.node.active = false; } catch { /* ignore */ }
      try { c.levelDescriptionCD = 0; } catch { /* ignore */ }
      try { if (c.isIntroNarrating) c.isIntroNarrating = false; } catch { /* ignore */ }
      // Programmatic starts (auto-start / guest mirror-finalize) call letsRock() directly and
      // bypass the game's Let's Rock button handler, which is what normally hides the chooser
      // button row; hide the leftover "一起摇滚吧!" button + seed-chooser card row once started.
      if (c.gameStarted) hideStartButtonWhilePlaying();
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
  // Let the world map finish its own world-switch tween/loadWM before leaving it; tearing
  // down mid-switch leaves async loadWM callbacks touching a destroyed WMSlot (uncaught
  // "Cannot read properties of null (reading 'node')" in auto-start).
  try {
    await waitUntil(() => { try { const wm = M.WorldMapScene && M.WorldMapScene.component; return !!(wm && wm.currentWM) && !(wm.isBusy && wm.isBusy()); } catch (e) { return false; } }, 10000, 'world map ready', 150);
  } catch (e) { /* ignore */ }
  await sleep(1200);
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
  await skipIntroNarrative(3000);
  await sleep(200);
  let first = true;
  const chooserLoopStart = Date.now();
  // Some levels have no seed chooser (chooseCardMode=false: preset plants / conveyor / special
  // levels such as lostcity5): the game auto-starts after the intro & objective screen.
  const chooserMode = () => !!(M.LevelPlay && M.LevelPlay.chooseCardMode);
  await waitUntil(async () => {
    const c = lc(); const cd = cardsComp();
    if (!c || !cd) return false;
    // The level definition must be parsed before judging chooser mode (chooseCardMode starts as
    // false and flips inside readLevelJson's module processing).
    const initialized = !!c.levelNameString;
    if (!initialized) return false;
    try {
      // The level's intro narrative (Crazy Dave / NPC flow) can start slightly AFTER
      // hostLevelCycle begins. Keep skipping it every tick until the chooser is ready;
      // otherwise the host waits on a narrative nobody advances (45s timeout).
      const nc0 = M.NPCNs && M.NPCNs.npc_controller;
      if (nc0 && typeof nc0.HasFlow === 'function' && nc0.HasFlow()) {
        const len = (nc0.CurrentFlow || []).length;
        nc0.CurrentFlowStep = len; nc0.RunFlow();
        state.introSkipped = true;
        pushLog('intro', 'skipped narrative flow in chooser wait (steps=' + len + ')');
      } else if (c.isIntroNarrating && Date.now() - chooserLoopStart > 1600 && !(M.NPCNs && M.NPCNs.npc_controller && M.NPCNs.npc_controller.HasFlow && M.NPCNs.npc_controller.HasFlow())) {
        c.isIntroNarrating = false;
        try { c.judgeMoveCamera(); } catch { /* ignore */ }
      }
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
      // No seed chooser (conveyor / preset levels): the game either already ran its own
      // judgeMoveCamera (description label set) or we ran it above (first === false).
      const moved = !first || !!(c.levelDescriptionLabel && c.levelDescriptionLabel.string);
      return !narrating && !objActive && moved && (cd.maxSlotCount || 0) === 0;
    }
    const chooserShown = (() => { try { const sc = cd.seedChooser; return !!(cd.shown && sc && sc.node && sc.node.worldPosition && sc.node.worldPosition.y > -500); } catch (e) { return false; } })();
    if (cd.maxSlotCount > 0 && cd.laid === true && (cd.CUs || []).length >= cd.maxSlotCount && chooserShown) return true;
    // Slot race: laid toggled true before all slot UIs were created (or Cards.start reset it).
    if (cd.maxSlotCount > 0 && (cd.CUs || []).length < cd.maxSlotCount) { ensureCardSlots(); }
    return cd.maxSlotCount > 0 && cd.laid === true && (cd.CUs || []).length >= cd.maxSlotCount && chooserShown;
  }, 45000, 'seed chooser ready (maxSlotCount>0 && laid && shown)', 250);
  if (chooserMode()) ensureCardSlots();
  try { const cd2 = cardsComp(); pushLog('chooser', 'ready mode=' + chooserMode() + ' max=' + (cd2?.maxSlotCount) + ' laid=' + (cd2?.laid) + ' cus=' + ((cd2?.CUs || []).length) + ' seed=' + !!cd2?.seedChooser); } catch { /* ignore */ }
  // Wait (briefly) for the objective screen fade tween to finish so its mouseBlocker is gone.
  try {
    await waitUntil(() => { const c = lc(); return !c || !c.levelObjectiveShower || !c.levelObjectiveShower.node || !c.levelObjectiveShower.node.active; }, 6000, 'objective screen faded', 120);
  } catch (e) { pushLog('WARN', 'objective screen still active: ' + (e.message || e)); }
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
function animTimeOf(e) {
  try {
    const db = e && e.db;
    const arm = db && typeof db.armature === 'function' ? db.armature() : null;
    const anim = arm && arm.animation;
    const name = anim && anim.lastAnimationName;
    let st = anim && (anim.lastAnimationState || (name && anim.getState && anim.getState(name)));
    if (!st && anim && name && Array.isArray(anim._animationStates)) st = anim._animationStates.find(s => s && s.name === name);
    const t = st && st.currentTime;
    return Number.isFinite(t) ? round2(t) : 0;
  } catch { return 0; }
}
function armorAliasOf(v) { try { const en = M.ArmorEnum; if (en && en[v] != null) return en[v]; } catch (e) { /* ignore */ } return v; }
function dedupeLaneMowers() {
  try {
    if (sceneName() !== 'inGameScene') return;
    for (let l = 0; l < 5; l++) {
      let lane = null; try { lane = M.Square.getLane(l); } catch (e) { lane = null; }
      const layer = lane && lane.prjLayer; if (!layer) continue;
      const ms = [];
      for (const n of ((layer.children) || [])) {
        if (!n || !n.isValid || !n.activeInHierarchy) continue;
        let c = null; try { c = M.LawnMower && n.getComponent ? n.getComponent(M.LawnMower) : null; } catch (e) { c = null; }
        if (c) ms.push({ c, n });
      }
      if (ms.length <= 1) continue;
      // Native spawnMowers() is called at level init and again at Let's Rock; its async
      // spawnMower() guard races when coop fast-start overlaps the entry sleep, creating two
      // mower nodes in the same lane. Keep the lane.mower reference (or the launched/moving
      // one) and destroy extra idle duplicates so only one mower animates.
      let keep = (lane.mower && ms.find(x => x.c === lane.mower)) || null;
      if (!keep) keep = ms.find(x => x.c.switching || x.c.__coopMowerLaunching || (x.c.linearVelocity && Math.abs(Number(x.c.linearVelocity.x) || 0) > 0.01)) || null;
      if (!keep) keep = ms[0];
      for (const x of ms) {
        if (x === keep) continue;
        try { x.n.destroy(); } catch (e) { /* ignore */ }
        pushLog('mower', 'dedupe extra mower lane=' + l + ' drop=' + String(x.n.uuid || '').slice(-5));
      }
      if (lane.mower && lane.mower !== keep.c) { try { lane.mower = keep.c; } catch (e) { /* ignore */ } }
      guardMowerSoundEvents(keep.c);
    }
  } catch (e) { /* ignore */ }
}
function hostFindMower(lane) {
  try {
    if (!lane) return { mw: null, launched: false };
    let mw = null;
    try { if (lane.mower && lane.mower.node && lane.mower.node.isValid) mw = lane.mower; } catch (e) { mw = null; }
    if (mw) return { mw, launched: !!mw.switching };
    // Native LawnMower.launch() clears lane.mower immediately, but its node stays in
    // lane.prjLayer while it plays "Trans" -> "Attack" and drives off screen. Scan for it
    // so snapshots keep reporting the launched mower's position/animation until it fades.
    try {
      const layer = lane.prjLayer || lane.node;
      const kids = (layer && layer.children) || [];
      for (const n of kids) {
        if (!n || !n.isValid || !n.activeInHierarchy) continue;
        let c = null;
        try { c = M.LawnMower && n.getComponent ? n.getComponent(M.LawnMower) : null; } catch (e) { c = null; }
        if (!c) { try { c = (n.components || []).find(x => x && x.db && typeof x.launch === 'function' && x.xMax !== undefined) || null; } catch (e) { c = null; } }
        if (c && c.node && c.node.isValid) return { mw: c, launched: true };
      }
    } catch (e) { /* ignore */ }
  } catch (e) { /* ignore */ }
  return { mw: null, launched: false };
}
// Round 33: generic DragonBones slot display state. Many native plants/zombies keep their
// visible state in slot display indexes (PeaPod heads, Chomper mouth, Cactus light/stab, Bowling
// Bulb loaded balls, Chard Guard hands, Grimrose pins, Iceweed spikes, MirrorNut charge,
// MurkadamiaNut shield/jelly, InFiNut shield, EscapeRoot weapon, all armor slots, zombie head/arm
// slots, costumes...). Sending the compact index array mirrors ALL of them without per-class code.
function hostSlotState(e) {
  try {
    if (!e) return null;
    const cands = [e.anmControl && e.anmControl.db, e.body && e.body.db, e.db];
    for (const db of cands) {
      if (!db || !db.armature) continue;
      const arm = db.armature && db.armature(); const ss = arm && arm.getSlots ? arm.getSlots() : null;
      if (!ss || !ss.length) continue;
      const out = [];
      for (const sl of ss) {
        let v = 0;
        try { v = (sl._displayIndex != null ? sl._displayIndex : sl.displayIndex); } catch (e0) { v = 0; }
        out.push(Number.isFinite(Number(v)) ? (Number(v) | 0) : 0);
      }
      return out;
    }
  } catch (e) { /* ignore */ }
  return null;
}
function guestApplySlotState(ent, arr) {
  try {
    if (!ent || !Array.isArray(arr) || !arr.length) return false;
    const cands = [ent.anmControl && ent.anmControl.db, ent.body && ent.body.db, ent.db];
    for (const db of cands) {
      if (!db || !db.armature) continue;
      const arm = db.armature && db.armature(); const ss = arm && arm.getSlots ? arm.getSlots() : null;
      if (!ss || ss.length !== arr.length) continue;
      let changed = 0;
      for (let i = 0; i < ss.length; i++) {
        const want = arr[i] | 0; const sl = ss[i];
        let cur = null;
        try { cur = (sl._displayIndex != null ? sl._displayIndex : sl.displayIndex); } catch (e0) { cur = null; }
        if (Number(cur) === want) continue;
        try { if (typeof sl._setDisplayIndex === 'function') sl._setDisplayIndex(want); else sl.displayIndex = want; changed++; } catch (e0) { try { sl.displayIndex = want; changed++; } catch (e2) { /* ignore */ } }
      }
      if (changed) ent.__coopSlotsAt = Date.now();
      return true;
    }
  } catch (e) { /* ignore */ }
  return false;
}
// Round 34: generic child-armature state. DragonBones slots can own a child armature whose own
// animation/slots carry visible state (ModernNewspaper paper/hit/burn, EscapeRoot weapon attack,
// etc.). Snapshot each top-level slot's childArmature animation name/time/timeScale + slot display
// indexes; the guest replays the same child armature state without any per-class code.
function hostChildState(e) {
  const out = [];
  try {
    if (!e) return null;
    const cands = [e.anmControl && e.anmControl.db, e.body && e.body.db, e.db];
    for (const db of cands) {
      if (!db || !db.armature) continue;
      const arm = db.armature && db.armature(); const ss = arm && arm.getSlots ? arm.getSlots() : null;
      if (!ss || !ss.length) continue;
      for (let i = 0; i < ss.length; i++) {
        const sl = ss[i]; let ca = null;
        try { ca = sl && sl.childArmature; } catch (e0) { ca = null; }
        if (!ca) continue;
        const rec = { i, n: String(sl.name || ''), d: (() => { try { const v = sl._displayIndex != null ? sl._displayIndex : sl.displayIndex; return Number.isFinite(Number(v)) ? (Number(v) | 0) : 0; } catch (e0) { return 0; } })() };
        try {
          const css = ca.getSlots ? ca.getSlots() : null;
          if (css && css.length) rec.slots = css.map(x => { try { const v = x._displayIndex != null ? x._displayIndex : x.displayIndex; return Number.isFinite(Number(v)) ? (Number(v) | 0) : 0; } catch (e0) { return 0; } });
        } catch (e0) { /* ignore */ }
        try {
          const an = ca.animation;
          const st = an && an.lastAnimationState;
          if (st) { rec.a = String(st.name || ''); rec.t = Math.round((Number(st.currentTime) || 0) * 100) / 100; }
          if (an && Number.isFinite(Number(an.timeScale))) rec.ts = Math.round(Number(an.timeScale) * 1000) / 1000;
        } catch (e0) { /* ignore */ }
        out.push(rec);
      }
      break;
    }
  } catch (e) { /* ignore */ }
  return out.length ? out : null;
}
function guestApplyChildState(ent, arr) {
  try {
    if (!ent || !Array.isArray(arr) || !arr.length) return false;
    const cands = [ent.anmControl && ent.anmControl.db, ent.body && ent.body.db, ent.db];
    for (const db of cands) {
      if (!db || !db.armature) continue;
      const arm = db.armature && db.armature(); const ss = arm && arm.getSlots ? arm.getSlots() : null;
      if (!ss || !ss.length) continue;
      let touched = 0;
      for (const rec of arr) {
        let sl = null;
        try { sl = (rec.n && ss.find(x => x && x.name === rec.n)) || (rec.i != null ? ss[rec.i | 0] : null); } catch (e0) { sl = null; }
        if (!sl) continue;
        let ca = null; try { ca = sl.childArmature; } catch (e0) { ca = null; }
        if (!ca) continue;
        try { if (Array.isArray(rec.slots) && ca.getSlots) { const css = ca.getSlots(); if (css && css.length === rec.slots.length) { for (let k = 0; k < css.length; k++) { const want = rec.slots[k] | 0; let cur = null; try { cur = css[k]._displayIndex != null ? css[k]._displayIndex : css[k].displayIndex; } catch (e0) { cur = null; } if (Number(cur) === want) continue; try { if (typeof css[k]._setDisplayIndex === 'function') css[k]._setDisplayIndex(want); else css[k].displayIndex = want; } catch (e0) { /* ignore */ } } } } } catch (e0) { /* ignore */ }
        try {
          const an = ca.animation; if (!an) continue;
          let st = null; try { st = an.lastAnimationState || null; } catch (e0) { st = null; }
          const wantA = rec.a ? String(rec.a) : '';
          const curA = st && st.name != null ? String(st.name) : '';
          if (wantA) {
            if (curA !== wantA) {
              try { an.play(wantA, 1 / 0); } catch (e0) { try { an.gotoAndPlayByTime(wantA, Number(rec.t) || 0, 1); } catch (e2) { /* ignore */ } }
              st = null; try { st = an.getState ? an.getState(wantA) : an.lastAnimationState; } catch (e0) { st = null; } touched++;
              pushLog('anim', 'guest child anim slot=' + rec.n + ' -> ' + wantA + ' id=' + (ent.__netId || '?'));
            }
            if (st && rec.t != null) {
              const curT = Number(st.currentTime) || 0; const wantT = Number(rec.t) || 0;
              if (Math.abs(curT - wantT) > 300) { try { st.currentTime = wantT; } catch (e0) { try { an.gotoAndPlayByTime(wantA, wantT, 1); } catch (e2) { /* ignore */ } } }
            }
          }
          if (rec.ts != null) { try { if (Number(an.timeScale) !== Number(rec.ts)) an.timeScale = Number(rec.ts); } catch (e0) { /* ignore */ } }
        } catch (e0) { /* ignore */ }
      }
      if (touched) ent.__coopChildAt = Date.now();
      return true;
    }
  } catch (e) { /* ignore */ }
  return false;
}
// Round 33: grid tiles (GoldLeaf goldtile / TileTurnip powertile / ice/freeze tiles etc.) are
// independent GridItem entities not present in plantPool, so snapshot them per lane/cell and let
// the guest re-create the same tile entities through native LnC.SpawnTile(type, {}, false).
function hostTilesSnapshot() {
  const out = [];
  try {
    for (let l = 0; l < 5; l++) for (let c = 0; c < 9; c++) {
      let lnc = null; try { lnc = M.Square.getLnC(l, c); } catch (e) { lnc = null; }
      const arr = lnc && lnc.tilesInSquare; if (!arr || !arr.length) continue;
      for (const t of arr) {
        try {
          if (!t || t.dead || !t.node || !t.node.isValid || t.inLnC !== lnc) continue;
          const type = String(t.Tile_Type || ''); if (!type) continue;
          out.push({ l, c, type });
        } catch (e) { /* ignore */ }
      }
    }
  } catch (e) { /* ignore */ }
  return out;
}
function guestApplyTiles(tiles) {
  if (ROLE !== 'guest' || !Array.isArray(tiles)) return false;
  try {
    if (sceneName() !== 'inGameScene') return false;
    const plan = [];
    for (let l = 0; l < 5; l++) for (let c = 0; c < 9; c++) {
      let lnc = null; try { lnc = M.Square.getLnC(l, c); } catch (e) { lnc = null; }
      const arr = (lnc && Array.isArray(lnc.tilesInSquare) ? lnc.tilesInSquare : []).filter(t => t && t.node && t.node.isValid);
      const cur = arr.map(t => String(t.Tile_Type || '')).sort().join('|');
      const want = tiles.filter(t => t && Number(t.l) === l && Number(t.c) === c).map(t => String(t.type || '')).filter(Boolean).sort();
      const wantSig = want.join('|');
      if (cur === wantSig) { lnc.__coopTilesSig = wantSig; continue; }
      if (lnc && typeof lnc.SpawnTile === 'function') plan.push({ lnc, l, c, want, wantSig });
    }
    if (!plan.length) return false;
    if (co.__coopTilesBusy) { co.__coopTilesPending = tiles; return true; }
    co.__coopTilesBusy = true;
    (async () => {
      try {
        for (const p of plan) {
          const arr = Array.isArray(p.lnc.tilesInSquare) ? p.lnc.tilesInSquare.slice() : [];
          for (const t of arr) { try { t.inLnC = null; if (t.node && t.node.isValid) t.node.destroy(); } catch (e) { /* ignore */ } }
          if (Array.isArray(p.lnc.tilesInSquare)) p.lnc.tilesInSquare.length = 0;
          for (const tp of p.want) { try { await p.lnc.SpawnTile(tp, {}, false); } catch (e) { /* ignore */ } }
          try { p.lnc.__coopTilesSig = p.wantSig; } catch (e) { /* ignore */ }
        }
        pushLog('tiles', 'guest tiles applied n=' + plan.reduce((n, p) => n + p.want.length, 0));
      } catch (e) { /* ignore */ } finally {
        co.__coopTilesBusy = false;
        if (co.__coopTilesPending) { const next = co.__coopTilesPending; co.__coopTilesPending = null; try { guestApplyTiles(next); } catch (e) { /* ignore */ } }
      }
    })();
    return true;
  } catch (e) { pushWarn('guest tiles error: ' + (e && e.message || e)); return false; }
}
function buildSnapshot() {
  const c = lc();
  if (!c) return null;
  const ui = uiComp(), sunC = sunComp(), pfC = pfComp(), cards = cardsComp(), cm = getCm();
  const chooserMode = !!(M.LevelPlay && M.LevelPlay.chooseCardMode);
  const plants = [];
  const seenP = new Set();
  for (const p of (cm?.plantPool || [])) {
    if (!p || p.dead || seenP.has(p)) continue;
    seenP.add(p);
    if (!p.__netId) p.__netId = ++netSeq;
    plants.push({ id: p.__netId, type: p.Plant_Type, l: p.lIndex, c: p.cIndex, hp: Math.round(p.health), dead: !!p.dead,
      x: round1(p.worldPositionX), y: round1(p.worldPositionY), anim: animNameOf(p), animT: animTimeOf(p), food: !!p.fooding,
      foodable: !!p.foodable, foodT: round2(p.anmControl ? p.anmControl.timeScale : 1),
      armorStage: (p.armorStage != null ? Number(p.armorStage) : null), armorHealth: (p.armorHealth != null ? Math.round(p.armorHealth) : null),
      armorToughness: (p.armorToughness != null ? Math.round(p.armorToughness) : null), hurtStage: (p.hurtStage != null ? Number(p.hurtStage) : null),
      grown: (p.grown != null ? !!p.grown : null), activated: (p.activated != null ? !!p.activated : null),
      growthCountdown: (p.growthCountdown_ != null ? round2(p.growthCountdown_) : null), deathAnm: String(p.deathAnm || ''),
      headCount: (p.headCount != null ? Number(p.headCount) : null), upgraded: (p.upgraded != null ? !!p.upgraded : null),
      inMouth: (p.inMouthAmount != null ? Number(p.inMouthAmount) : null), leftBounce: (p.leftBounceTime != null ? Number(p.leftBounceTime) : null),
      spikeLeft: (p.spikeLeft != null ? Number(p.spikeLeft) : null), pinLeft: (p.leftPinCount != null ? Number(p.leftPinCount) : null),
      cos: (p.anmControl && p.anmControl.currentCos != null ? Number(p.anmControl.currentCos) : null), slots: hostSlotState(p), children: hostChildState(p),
      // Round 33: generic plant visual/material fields consumed by native Plant.shouldMaterial /
      // shouldColor (damage flash, Plantern hidden, invincibility glitter, cooldown scale, holo,
      // HighRed, evolution glow, fooded/chidden/resting states) + host body color.
      hurt: round2(p.hurting || 0), plantern: round2(p.PlanternHidden || 0), glitter: round2(p.countDownInvincibleGlitter || 0),
      addColor: (() => { try { const c = p.addColor; if (c && typeof c === 'object' && c.r != null) return [Math.round(c.r), Math.round(c.g), Math.round(c.b), Math.round(c.a)]; } catch (e) { /* ignore */ } return [0, 0, 0, 255]; })(), cdScale: round2(Number(p._cdScaleByPlantCD) || 0), holo: round2(Number(p.extraHolo) || 0),
      highRedCD: round2(p.highRedCD || 0), evolve: round2(p.evolvableCD || 0), chill: !!(p.plantInLnC && (p.plantInLnC.PlantChilling || p.plantInLnC.iceblock)),
      fooded: !!p.fooded, chidden: !!p.chidden, resting: !!p.resting, showType: (p.showPlantType != null ? Number(p.showPlantType) : null),
      mint: !!p._MintBoosted, shield: !!(p.mirror_shield_psd && Number(p.mirror_shield_cd) > 0),
      lifeCD: round2(p.LifeCD || 0), baseCol: (() => { try { const part = p.anmControl && p.anmControl.bodyPartsDB && p.anmControl.bodyPartsDB[0]; const c = part && part.color; if (c) return [Math.round(c.r), Math.round(c.g), Math.round(c.b), Math.round(c.a)]; } catch (e) { /* ignore */ } return null; })(),
      // Round 35: actual per-ArmatureDisplay colors (part.color). Never read part.db.color:
      // DragonBones bodyPartsDB entries have no .db; writing part.db.color did nothing while
      // skipping shouldColor left plants black. Also host addColor is a Color (vec4 uniform).
      partCols: (() => { try { const parts = (p.anmControl && p.anmControl.bodyPartsDB) || []; return parts.map(part => { const c = part && part.color; return c ? [Math.round(c.r), Math.round(c.g), Math.round(c.b), Math.round(c.a)] : null; }); } catch (e) { /* ignore */ } return null; })() });
  }
  const zombies = [];
  const seenZ = new Set();
  const aliveZIds = new Set();
  const zPool = [...(cm?.zombiePool || []), ...(cm?.hypnoZombiePool || [])];
  for (const z of zPool) {
    if (!z || z.dead || seenZ.has(z)) continue;
    seenZ.add(z);
    if (!z.__netId) z.__netId = ++netSeq;
    aliveZIds.add(z.__netId);
    let l = z.lIndex;
    if (!(l >= 0 && l <= 4)) { l = z.inLane?.LaneIndex ?? z.spawnLane?.LaneIndex ?? 0; }
    if (!(l >= 0 && l <= 4)) l = 0;
    const armors = Array.isArray(z.armors) ? z.armors.map(a => Math.round(a && a.health != null ? a.health : 0)) : [];
    const armorFull = Array.isArray(z.armors) ? z.armors.map(a => ({ id: a ? armorAliasOf(a.ID != null ? a.ID : (a.Zombie_Armor_Type != null ? a.Zombie_Armor_Type : null)) : null, stage: a && a.stage != null ? a.stage : null, hp: Math.round(a && a.health != null ? a.health : 0), toughness: Math.round(a && a.toughness != null ? a.toughness : 0), hurt: round2(a && a.hurting != null ? a.hurting : 0) })) : [];
    zombies.push({ id: z.__netId, type: z.Zombie_Type, l, c: z.cIndex, x: round1(z.worldPositionX), y: round1(z.worldPositionY),
      ht: round1(z.height || 0), hp: Math.round(z.health), armor: armors, armors: armorFull, dead: !!z.dead, rev: !!z.reversed, hyp: !!z.hypnotized,
      freeze: round2(z.freeze || 0), chill: round2(z.chill || 0),
      head: !!z.haveHead, arm: !!z.haveArm, pf: !!z.havePlantfood, sun: !!(Number(z.haveSun) > 0), green: !!z.chilibeanPoisoning,
      stun: round2(z.stunned || 0), butter: round2(z.butterStun || 0), scale: round2(Number(z.scale) || 1),
      perfume: !!(Number(z.perfume) > 0), dark: !!(Number(z.darkmatter) > 0), poisoned: !!z.poisoned,
      warn: round2(z.warningCD || 0), oldest: round2(z.oldestCD || 0),
      pSpeed: round2(Number(z.potionSpeedLevel) || 0), pTough: round2(Number(z.potionToughnessLevel) || 0), invis: !!z.potionInvisible,
      glitter: round2(Number(z.glittering) || 0), spore: !!z.CarriedSporeShroom, tele: !!z.teleporting,
      ice: !!z.iceblock, iceBloom: !!z.icebloom_block, stuck: !!z.displayedStuck, silent: false,
      iceId: (() => { try { if (z.iceblock) { if (z.iceblock.__netId == null) z.iceblock.__netId = ++netSeq; return z.iceblock.__netId; } } catch (e) { /* ignore */ } return null; })(),
      iceHp: (() => { try { if (z.iceblock && z.iceblock.health != null) return Math.round(z.iceblock.health); } catch (e) { /* ignore */ } return null; })(),
      teleColor: round2(Number(z.teleport_Color) || 0), totalRgb: round2(Number(z.TotalRGB) || 0),
      chiliStun: round2(Number(z.chiliStun) || 0), honey: !!(z._stickyrice || z.stickyriced), gum: !!(z._gum || z.gummed),
      gumUuid: (z._gum ? String(state.hostGumPrefabUuid || '') : ''), gumBase: round1(state.hostGumBase || 1000), gumMult: round2(state.hostGumMult || 1),
      gumHp: (z._gum && z._gum.health != null ? round1(z._gum.health) : null), gumTough: (z._gum && z._gum.toughness != null ? round1(z._gum.toughness) : null),
      col: (() => { try { const ccx = getCC(); const c = z.body && z.body.db && z.body.db.color; if (c) return [Math.round(c.r), Math.round(c.g), Math.round(c.b), Math.round(c.a)]; } catch (e) { /* ignore */ } return null; })(),
      slots: hostSlotState(z), children: hostChildState(z),
      anim: animNameOf(z), animT: animTimeOf(z), eat: !!z.isEating, hurt: round2(z.hurting || 0) });
  }
  const suns = [];
  // Round 27: include suns that are still dropping in the sky (before the native code adds
  // them to Droppings.sunPool only after judgeInLawn). hostAllDrops() scans the Dropping layer
  // nodes, so guest mirrors appear at the same time as on the host (~2s earlier for sky suns).
  const sunSeen = new Set();
  try {
    const allDrops = hostAllDrops();
    for (const d of allDrops) {
      if (!d || d.kind !== 'sun') continue;
      const s = (getDroppingsController()?.sunPool || []).find(x => x && x.__netId === d.id) || null;
      sunSeen.add(d.id);
      suns.push({ id: d.id, v: d.value, x: d.x, y: d.y, h: d.h || 0, mode: (s && s.mode) || 'Normal', fly: false, absorbing: !!(s && s.absorber) });
    }
    // Collected/flying suns stay in sunPool until their flight ends; keep sending them with
    // fly=true so the guest can play the sunCollected flight (and doesn't drop the mirror early).
    for (const s of (getDroppingsController()?.sunPool || [])) {
      if (!s || !s.node || !s.node.isValid) continue;
      if (!s.__netId) s.__netId = ++netSeq;
      if (sunSeen.has(s.__netId)) continue;
      suns.push({ id: s.__netId, v: s.value, x: round1(s.worldPositionX), y: round1(s.worldPositionY), h: round1(s.height || 0), mode: s.mode || 'Normal', fly: !!s.collected, absorbing: !!s.absorber });
    }
  } catch (e) { /* ignore */ }
  if (!suns.length) {
    for (const s of (getDroppingsController()?.sunPool || [])) {
      if (!s || !s.node || !s.node.isValid) continue;
      if (!s.__netId) s.__netId = ++netSeq;
      suns.push({ id: s.__netId, v: s.value, x: round1(s.worldPositionX), y: round1(s.worldPositionY), h: round1(s.height || 0), mode: s.mode || 'Normal', fly: !!s.collected, absorbing: !!s.absorber });
    }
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
        rot: round1(rot), anim: animNameOf(p) || 'Idle',
      });
      if (projectiles.length >= 60) break;
    }
  } catch { /* ignore */ }
  try { dedupeLaneMowers(); } catch (e) { /* ignore */ }
  const mowers = [];
  for (let l = 0; l < 5; l++) {
    let mw = null, launched = false;
    try { const hit = hostFindMower(M.Square?.getLane(l)); mw = hit.mw; launched = hit.launched; } catch { mw = null; launched = false; }
    mowers.push({ l, has: !!mw, x: mw ? round1(mw.worldPositionX) : null, st: mw ? ((launched || mw.switching) ? 'launch' : 'idle') : 'gone' });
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
  // After the level starts the game empties Cards.CFs (seed bank moves to CUs), so a late
  // guest joining a running battle used to receive chosen=[] -> paired with gameStarted it
  // mirrored 0 cards and could not play cards. Keep broadcasting the cards captured at start.
  const chosen = chooserMode
    ? ((cards?.CFs || []).length
        ? (cards.CFs || []).map(cf => cf.isImitater ? 'imitater' : cf.Type)
        : (c.gameStarted && Array.isArray(state.startCards) ? state.startCards.slice() : []))
    : [];
  let prog = 0; try { prog = round2(Number(c.levelProgressPercentage) || 0); } catch { /* ignore */ }
  // Round 22: bottom-right level progress bar / wave flags / challenge countdown / side-mode bars.
  // These are driven by host-only wave updates and tweens, so the guest must mirror their state.
  let progActive = false, progFlags = -1, progWaves = 0, cdActive = false, cdPct = 0, bghActive = false, bghPct = 0, bossActive = false, bossPct = 0;
  try { progActive = !!(c.levelProgressBar && c.levelProgressBar.node && c.levelProgressBar.node.active); } catch { /* ignore */ }
  try { progFlags = Array.isArray(c.waveFlags) ? c.waveFlags.length : -1; } catch { /* ignore */ }
  try { progWaves = Number(c.waveManagerProps && c.waveManagerProps.Waves && c.waveManagerProps.Waves.length) || 0; } catch { /* ignore */ }
  try { cdActive = !!(c.countDownProgressBar && c.countDownProgressBar.node && c.countDownProgressBar.node.active); cdPct = round2(Number(c.countDownProgressBar && c.countDownProgressBar.progress) || 0); } catch { /* ignore */ }
  try { bghActive = !!(c.beghouledProgressBar && c.beghouledProgressBar.node && c.beghouledProgressBar.node.active); bghPct = round2(Number(c.beghouledProgressBar && c.beghouledProgressBar.progress) || 0); } catch { /* ignore */ }
  try { bossActive = !!(c.bossHealthProgressBar && c.bossHealthProgressBar.node && c.bossHealthProgressBar.node.active); bossPct = round2(Number(c.bossHealthProgress) || 0); } catch { /* ignore */ }
  // Round 5: dying zombies (dead but still animating in lane zombieLayers), conveyor, drops, graves.
  let dyingZombies = []; try { dyingZombies = hostDyingZombies(aliveZIds); } catch { dyingZombies = []; }
  // Round 27: transient native ash/electric death visuals (Zombie.playAsh destroys the zombie
  // node immediately, so dyingZombies can't carry them). The guest replays the native
  // ZombieAshParticle prefab from the same mirror zombie.
  let ashFx = []; try { ashFx = (state.hostAshFx || []).slice(-12); } catch { ashFx = []; }
  let explosions = []; try { explosions = (state.hostExplosions || []).slice(-12); } catch { explosions = []; }
  let deathAnims = []; try { deathAnims = (state.hostDeathAnims || []).slice(-12); } catch { deathAnims = []; }
  let produceFx = []; try { produceFx = (state.hostProduceFx || []).slice(-12); } catch { produceFx = []; }
  let plantDeaths = []; try { plantDeaths = (state.hostPlantDeaths || []).slice(-16); } catch { plantDeaths = []; }
  let plantDeathDone = []; try { plantDeathDone = (state.hostPlantDeathDone || []).slice(-16); } catch { plantDeathDone = []; }
  let headDrops = []; try { headDrops = (state.hostHeadDrops || []).slice(-12); } catch { headDrops = []; }
  let deathStarts = []; try { deathStarts = (state.hostDeathStarts || []).slice(-16); } catch { deathStarts = []; }
  let armorDrops = []; try { armorDrops = (state.hostArmorDrops || []).slice(-16); } catch { armorDrops = []; }
  let armDrops = []; try { armDrops = (state.hostArmDrops || []).slice(-12); } catch { armDrops = []; }
  let conveyor = null; try { if (c.gameStarted || !chooserMode) conveyor = hostConveyorSnapshot(); } catch { conveyor = null; }
  let drops = []; try { drops = hostAllDrops().filter(d => d.kind !== 'sun').map(d => ({ id: d.id, kind: d.kind, value: d.value, gold: d.gold, x: d.x, y: d.y, h: d.h })); } catch { drops = []; }
  let graves = []; try { graves = hostTombs(); } catch { graves = []; }
  let tiles = []; try { tiles = hostTilesSnapshot(); } catch { tiles = []; }
  let fx = [], fxEnds = [];
  try { hostPruneFx(); const nowFx = Date.now(); fx = (state.hostFx || []).filter(e => nowFx - e.ts < 2500); fxEnds = (state.hostFxEnds || []).filter(e => nowFx - e.ts < 2500); } catch { /* ignore */ }
  let partDrops = []; try { partDrops = hostPartDropsSnapshot(); } catch { partDrops = []; }
  let partSpawns = []; try { const nowPS = Date.now(); partSpawns = (state.hostPartSpawns || []).filter(e => e && nowPS - e.ts < 3000).slice(-16); } catch { partSpawns = []; }
  const snap = {
    t: 'snapshot', seq: ++snapSeq,
    levelId: CURRENT_LEVEL, levelEpoch: sceneState.hostLevelEpoch,
    phase: c.gameStarted ? 'playing' : (chooserMode ? 'choosing' : 'starting'),
    gt: round2(c.gamedTime), wave: c.currentWave, waves: c.waveManagerProps?.Waves?.length ?? 0,
    started: !!c.gameStarted, won: !!c.gameWon, lost: !!c.gameLost, over: !!c.gameOver,
    sun: sunC?.CurrentValue ?? 0, sunTarget: round1(sunC?.TargetValue ?? sunC?.CurrentValue ?? 0), sunShown: round1(sunC?.ShownValue ?? sunC?.CurrentValue ?? 0), pf: pfC?.plantFoodNum ?? 0, ui: ui?.index ?? -1,
    plants, zombies, suns, projectiles, mowers, cards: cardList, prog, progActive, progFlags, progWaves, cdActive, cdPct, bghActive, bghPct, bossActive, bossPct,
    chosen, chooser: chooserMode ? { max: cards?.maxSlotCount || 0, laid: !!cards?.laid, picked: (cards?.CFs || []).length, avail: (cards?.seedChooser?.CFs || []).map(cf => cf.Type) } : null,
    // Round 9: the host is the authority for the guest's own card/tool selection
    // (hostGuestSel). Mirrored to the guest so its local UI highlight/held card follows
    // what the guest holds, independent of the host's own ui.index.
    // While a powerup (金手指) is selected/running, the guest's UI must stay in powerup mode
    // (UI.index=-5). Otherwise gsel=-1 from the card selection store makes applyCardsAndUi
    // call tryChangingIndex(-1) every snapshot, which kills the guest's powerup click routing.
    gsel: (() => { try { const p = powerupComp(); if (p && ((Number(p.index) | 0) >= 0 || (Number(p.countDown) || 0) > 0)) return -5; } catch (e) { /* ignore */ } return hostGuestSel.index; })(),
    hostIntentSeq: hostIntentState.lastSeq || 0,
    gconv: (() => { try { const p = powerupComp(); if (p && ((Number(p.index) | 0) >= 0 || (Number(p.countDown) || 0) > 0)) return null; } catch (e) { /* ignore */ } return hostGuestSel.conveyorType || null; })(),
    gdeck: (deckState.guestDeck || []).map(d => d.type), gcards: guestCardsView(), gready: !!deckState.guestReady,
    paused: !!uiComp()?.paused,
    gs: (() => { try { return Number(M.UIExports?.gamingSpeed) || 1; } catch { return 1; } })(),
    lawn: M.FrontYard?.CurrentLawnID ?? null,
    dyingZombies, ashFx, explosions, deathAnims, deathStarts, armorDrops, produceFx, plantDeaths, plantDeathDone, headDrops, armDrops, partDrops, partSpawns, conveyor, drops, graves, tiles, fx, fxEnds,
  };
  snap.hash = computeSnapHash(snap);
  state.lastHash = snap.hash;
  state.chosenCards = chosen;
  if (chosen.length) state.startCards = chosen.slice();
  state.chooser = snap.chooser;
  return snap;
}
const hostVictoryState = { at: 0, lc: null, autoDone: false, movingDone: false, overlay: null, collectedOnce: false, collectAt: 0, forceExitAt: 0, log: [] };
function hostVictoryPrizesAll() {
  const out = [];
  try {
    const root = getCC().director.getScene();
    const seen = new Set();
    const walk = (n) => {
      if (!n || seen.has(n)) return; seen.add(n);
      try {
        const comps = n.components || [];
        for (const c of comps) {
          if (c && typeof c.collect === 'function' && typeof c.collectToWP === 'function' && !out.includes(c)) out.push(c);
        }
      } catch (e) { /* ignore */ }
      try { for (const ch of (n.children || [])) walk(ch); } catch (e) { /* ignore */ }
    };
    walk(root);
  } catch (e) { /* ignore */ }
  return out;
}
function hideHostVictoryOverlay() {
  try { if (hostVictoryState.overlay && hostVictoryState.overlay.parentNode) hostVictoryState.overlay.parentNode.removeChild(hostVictoryState.overlay); } catch (e) { /* ignore */ }
  hostVictoryState.overlay = null;
}
function showHostVictoryOverlay() {
  if (hostVictoryState.overlay) return;
  try {
    const wrap = document.createElement('div');
    wrap.id = 'pvz2-host-victory';
    wrap.style.cssText = 'position:' + (shellMode ? 'absolute' : 'fixed') + ';left:50%;top:14px;transform:translateX(-50%);z-index:99996;display:flex;flex-direction:column;align-items:center;gap:6px;padding:10px 20px 12px;border-radius:12px;background:rgba(18,26,38,.94);border:1px solid #ffd23b;box-shadow:0 8px 28px rgba(0,0,0,.55);color:#fff;font-family:system-ui,"Microsoft YaHei",sans-serif;pointer-events:auto;';
    const title = document.createElement('div');
    title.textContent = '胜利！';
    title.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffe66d;';
    const sub = document.createElement('div');
    sub.textContent = '奖励已移到草坪中央；点击领取奖励并继续（约 3 秒后自动领取）';
    sub.style.cssText = 'font-size:12px;color:#c9d4e6;';
    const btn = document.createElement('button');
    btn.id = 'pvz2-host-victory-btn';
    btn.textContent = '领取奖励并继续';
    btn.style.cssText = 'padding:7px 18px;border:0;border-radius:8px;background:#ffd23b;color:#453000;font-weight:700;font-size:14px;cursor:pointer;';
    btn.addEventListener('click', (ev) => { try { ev.stopPropagation(); ev.preventDefault(); } catch (e) { /* ignore */ } hostCollectVictoryPrizes('button'); });
    wrap.appendChild(title); wrap.appendChild(sub); wrap.appendChild(btn);
    appendStageChild(wrap);
    hostVictoryState.overlay = wrap;
  } catch (e) { pushWarn('showHostVictoryOverlay: ' + (e.message || e)); }
}
function hostEnsureVictoryPrizes() {
  try {
    const vis = getCC().view.getVisibleSize();
    const all = hostVictoryPrizesAll();
    let tx = null, ty = null;
    try { const q = M.Square.getSquareWorldPosition(2, 5); tx = q.x; ty = q.y; } catch (e) { /* ignore */ }
    let moved = 0;
    for (const p of all) {
      if (!p || !p.node || !p.node.isValid || p.__coopCollecting || p.collected) continue;
      let wp = null; try { wp = p.node.worldPosition; } catch (e) { wp = null; }
      if (!wp) continue;
      const off = !Number.isFinite(wp.x) || !Number.isFinite(wp.y) || wp.x < 90 || wp.x > vis.width - 90 || wp.y < 50 || wp.y > vis.height - 40;
      if (off && tx != null) {
        try { if (p.stopLeap) p.stopLeap(); } catch (e) { /* ignore */ }
        try { p.node.setWorldPosition(tx, ty, 0); } catch (e) { /* ignore */ }
        try { p.worldPositionX = tx; p.worldPositionY = ty; p.height = 0; } catch (e) { /* ignore */ }
        try { p.node.active = true; } catch (e) { /* ignore */ }
        moved++;
        const msg = 'relocated offscreen victory prize ' + JSON.stringify({ from: { x: Math.round(wp.x), y: Math.round(wp.y) }, to: { x: Math.round(tx), y: Math.round(ty) } });
        if (hostVictoryState.log.indexOf(msg) < 0) { hostVictoryState.log.push(msg); pushLog('victory', msg); }
      }
    }
    return { total: all.length, moved };
  } catch (e) { return { total: 0, moved: 0 }; }
}
function hostCollectVictoryPrizes(reason) {
  try {
    const c = lc(); if (!c || !c.gameWon) return false;
    const all = hostVictoryPrizesAll();
    const pending = all.filter(p => p && p.node && p.node.isValid && p.node.activeInHierarchy && !p.collected && !p.__coopCollecting);
    if (pending.length) {
      hostVictoryState.collectedOnce = true;
      if (!hostVictoryState.collectAt) hostVictoryState.collectAt = Date.now();
      pushLog('victory', 'collect native victory prize(s) count=' + pending.length + ' reason=' + (reason || 'auto'));
      for (const p of pending) {
        try { p.__coopCollecting = true; p.stopLeap && p.stopLeap(); } catch (e) { /* ignore */ }
        try { p.collect(); } catch (e) { pushWarn('prize.collect: ' + (e.message || e)); }
        try { p.playCollectSounds && p.playCollectSounds(); } catch (e) { /* ignore */ }
      }
      return true;
    }
    // A native collect tween is already running (e.g. the host mouse crossed the reward):
    // let it finish; forcing the exit now would skip the native collect animation.
    const tweening = all.some(p => p && p.collectTween && ((typeof p.collectTween.length === 'number' && p.collectTween.length > 0) || (p.collectTween.__running))) || all.some(p => p && p.collected);
    if (tweening) { if (!hostVictoryState.collectAt) hostVictoryState.collectAt = Date.now(); return true; }
    if (hostVictoryState.collectedOnce) return true;
    // No prize entity exists at all (reward spawn failed or no reward): use the same native
    // exit route that UI.victoryExitTween would trigger after a prize tween.
    const ui = uiComp();
    if (ui) {
      pushLog('victory', 'no prize entity present -> forcing native exitNextTick (reason=' + (reason || 'auto') + ')');
      try { ui.exitNextTick = true; ui.nextLevel = true; } catch (e) { /* ignore */ }
      return true;
    }
  } catch (e) { pushWarn('hostCollectVictoryPrizes: ' + (e.message || e)); }
  return false;
}
function hostVictoryTick() {
  try {
    const c = lc();
    if (ROLE !== 'host' || sceneName() !== 'inGameScene' || !c) {
      if (hostVictoryState.at) { hideHostVictoryOverlay(); hostVictoryState.at = 0; hostVictoryState.lc = null; hostVictoryState.autoDone = false; hostVictoryState.collectedOnce = false; hostVictoryState.collectAt = 0; hostVictoryState.forceExitAt = 0; }
      return;
    }
    if (c !== hostVictoryState.lc) {
      if (hostVictoryState.lc !== null) { hideHostVictoryOverlay(); hostVictoryState.at = 0; hostVictoryState.autoDone = false; hostVictoryState.collectedOnce = false; hostVictoryState.collectAt = 0; hostVictoryState.forceExitAt = 0; }
      hostVictoryState.lc = c;
    }
    if (!c.gameWon || c.gameLost) { if (hostVictoryState.at) { hideHostVictoryOverlay(); hostVictoryState.at = 0; hostVictoryState.autoDone = false; hostVictoryState.collectedOnce = false; hostVictoryState.collectAt = 0; hostVictoryState.forceExitAt = 0; } return; }
    const now = Date.now();
    if (!hostVictoryState.at) {
      hostVictoryState.at = now;
      captureHostAward();
      const info = hostEnsureVictoryPrizes();
      showHostVictoryOverlay();
      pushLog('victory', 'host won; prizes=' + JSON.stringify(info) + ' prizeSpawnWP=' + (c.prizeSpawnWP ? JSON.stringify({ x: Math.round(c.prizeSpawnWP.x), y: Math.round(c.prizeSpawnWP.y) }) : 'null'));
    }
    // Keep moving any late-spawned offscreen prize into the lawn for the first 8s.
    if (now - hostVictoryState.at < 8000) hostEnsureVictoryPrizes();
    // Auto-collect after 3s, and retry every 1.5s until the award scene starts so a prize
    // that spawns late (or a first collect that fails) can never leave the host stuck.
    if (now - hostVictoryState.at > 3000 && (!hostVictoryState.autoDone || now - (hostVictoryState.lastAutoAt || 0) > 1500)) {
      hostVictoryState.autoDone = true; hostVictoryState.lastAutoAt = now; hostCollectVictoryPrizes('auto');
    }
    // Hard safety net: if a native collect tween stalls/never fires its fade-end (or a prize
    // refuses to collect after auto-claim), force the same native exit route instead of leaving
    // host + guest frozen on the victory screen forever.
    if (hostVictoryState.collectAt && now - hostVictoryState.collectAt > 5000 && !hostVictoryState.forceExitAt) {
      hostVictoryState.forceExitAt = now;
      try {
        const uiV = uiComp();
        if (uiV && !uiV.exitNextTick) { pushLog('victory', 'collect tween overdue >5s -> forcing native exitNextTick'); uiV.exitNextTick = true; uiV.nextLevel = true; }
      } catch (e) { /* ignore */ }
    }
  } catch (e) { /* ignore */ }
}

function hostTickSnapshot(force) {
  if (ROLE !== 'host') return;
  try { captureHostAward(); } catch (e) { /* ignore */ }
  try { hostVictoryTick(); } catch (e) { /* ignore */ }
  if (!wsOpen() || !state.paired) return;
  if (state.awaitingNewLc) return; // level is reloading/switching
  if (state.hostStartRequested) { try { hostMaybeStartRequestedAuto(); } catch (e) { /* ignore */ } }
  if (!state.hostStarted && !state.hostChoosing) return;
  if (connState.hostPaused && !force) return; // paused while guest offline; resume pushes a fresh snapshot
  try {
    const cNow = lc();
    if (!cNow || sceneName() !== 'inGameScene') return;
    if (cNow !== hostLastLc && hostLastLc && state.hostStarted) return; // old levelController while new scene loads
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
    try { normalizeLawnGhosts(); } catch (e) { /* ignore */ }
    const snap = buildSnapshot();
    if (!snap) return;
    // Perf (Round 24): once animT (unused by the guest since Round 20) is gone, a quiet battle
    // produces identical snapshots except for monotonically increasing seq / gamedTime / hash.
    // Compare with those three neutralised, skip duplicates and send a 500ms heartbeat instead
    // (keeps snapshot-age / late joiners healthy) — idle traffic drops by ~80%.
    const keepSeq = snap.seq, keepGt = snap.gt, keepHash = snap.hash;
    snap.seq = 0; snap.gt = 0; snap.hash = '';
    const snapSig = JSON.stringify(snap);
    snap.seq = keepSeq; snap.gt = keepGt; snap.hash = keepHash;
    const nowSnap = Date.now();
    // When nothing gameplay-related exists yet (no plants/zombies/dying/projectiles/drops, no
    // flying sun, no conveyor, not in chooser), limit UI-only updates (e.g. card cooldowns)
    // to 4Hz; once the board is quiet and byte-identical the 500ms heartbeat below takes over.
    const quietBoard = !(snap.plants.length || snap.zombies.length || (snap.dyingZombies && snap.dyingZombies.length) || snap.projectiles.length || (snap.drops && snap.drops.length) || (snap.suns || []).some(x => x && (x.fly || Math.abs(Number(x.h) || 0) > 0.5)) || snap.conveyor || snap.phase === 'choosing');
    if (!force && quietBoard && nowSnap - (hostSnapLastSentAt || 0) < 250) return;
    if (!force && snapSig === hostSnapLastSig && nowSnap - (hostSnapLastSentAt || 0) < 500) return;
    const snapJson = JSON.stringify(snap);
    if (!sendJsonRaw(snapJson)) return;
    hostSnapLastSig = snapSig; hostSnapLastSentAt = nowSnap;
    state.snapshots++; state.seq = snap.seq; state.snapAt = nowSnap;
    state.snapshotDetail = snap; co.lastSnapshot = snap;
  } catch (e) { pushWarn('snapshot: ' + (e.message || e)); }
}
let hostSnapLastSig = '', hostSnapLastSentAt = 0;
function startHostSnapshots() {
  if (hostSnapshotTimer) return;
  hostSnapshotTimer = { raf: true };
  rAFEvery(SNAPSHOT_MS, () => { try { hostTickSnapshot(); } catch (e) { /* ignore */ } });
  pushLog('host', 'snapshot timer started @' + SNAPSHOT_MS + 'ms (rAF-driven)');
}
function onHostData(m) {
  if (m.t === 'intent') { Promise.resolve(handleIntent(m)).catch((e) => pushWarn('intent handler: ' + (e && e.message || e))); return; }
  if (m.t === 'guestDeck') { handleGuestDeck(m); return; }
  if (m.t === 'guestReady') {
    const max = Number(cardsComp()?.maxSlotCount) || 0;
    const deckLen = (deckState.guestDeck || []).length;
    pushLog('deck', 'guest pressed Let\'s Rock (ready) ' + JSON.stringify(m.cards || []) + ' hostDeck=' + deckLen + '/' + max);
    if (state.paired && (max <= 0 || deckLen < max)) {
      // The guest thinks it is ready but the host did not receive a complete deck (lost card
      // click, partial deck report, or the chooser was not interactive yet). Reject explicitly
      // and tell the guest the exact counts instead of leaving both sides waiting silently.
      deckState.guestReady = false;
      showToast('队友已点准备，但主机只收到卡组 ' + deckLen + '/' + (max || '?') + '，等待队友补选并重新确认…', 3000);
      pushLog('deck', 'guestReady rejected on host: deck ' + deckLen + '/' + (max || '?'));
      try { sendFrame({ t: 'guestReadyState', ok: false, got: deckLen, need: max, reason: 'incomplete-deck' }); } catch (e) { /* ignore */ }
      return;
    }
    deckState.guestReady = true;
    showToast('队友已选好卡，可以点击「一起摇滚吧！」', 2400);
    try { sendFrame({ t: 'guestReadyState', ok: true, got: deckLen, need: max, reason: 'ready' }); } catch (e) { /* ignore */ }
    // If the host already began the level (guest pressed ready late), re-broadcast the start
    // and scene so the guest's chooser finalize path runs even if it missed the first start.
    try { if (state.hostStarted && hostStartInfo) { sendHostStart(true); sendSceneBroadcast(true); } } catch (e) { /* ignore */ }
    try { hostMaybeStartRequestedAuto(); } catch (e) { /* ignore */ }
    return;
  }
  if (m.t === 'hello' || m.t === 'status' || m.t === 'scene-ack') {
    if (m.name) connState.peerName = String(m.name).slice(0, 24);
    if (m.t === 'scene-ack') state.guestSceneAck = { scene: m.scene, worldWM: m.worldWM, levelId: m.levelId, levelEpoch: m.levelEpoch, seq: m.seq, at: Date.now() };
    else pushLog('host', m.t + ' from guest ' + JSON.stringify(m).slice(0, 140));
    if ((state.hostStarted || state.hostChoosing) && hostStartInfo) {
      sendHostStart(true);
      sendSceneBroadcast(true);
      if (state.hostEnded) sendFrame({ t: 'ended', result: state.hostEnded, gt: round2(lc()?.gamedTime ?? 0), ts: Date.now() });
      if (m.t === 'hello') sendResync('guest-hello');
    } else if (m.t === 'hello' || m.t === 'status') {
      sendSceneBroadcast(true);
      if (m.t === 'hello') sendResync('guest-hello-menu');
    }
    return;
  }
  if (m.t === 'guest-ready') {
    pushLog('host', 'guest-ready');
    if (state.hostStarted && hostStartInfo) { sendHostStart(true); hostTickSnapshot(true); }
    return;
  }
  if (m.t === 'resync-req') {
    pushLog('host', 'guest resync-req: ' + (m.reason || ''));
    sendResync('guest-req:' + (m.reason || ''));
    return;
  }
}
// Round 6: execute the guest player's cell/tool action on the host without
// touching the host player's own UI selection. The host's UI state is restored
// before the next frame so the host's held card / hand preview is untouched.
async function hostApplyGuestCell(l, col, rec, giArg) {
  const ui = uiComp(); if (!ui) { if (rec) rec.err = 'no ui'; return false; }
  const lnc = M.Square.getLnC(l, col); if (!lnc) { if (rec) rec.err = 'no lnc'; return false; }
  const gi = (giArg != null ? (Number(giArg) | 0) : hostGuestSel.index);
  try { if (rec) rec.water = !!(M.SquareType && lnc.squareType === M.SquareType.water); } catch (e) { /* ignore */ }
  if (!(gi >= -5 && gi <= 9) || gi === -4 || gi === -5) { if (rec) rec.err = 'no tool selected'; return false; }
  // Round 10: independent guest deck — spawn the guest's own card type directly (the host's
  // seed bank may hold a different deck), pay shared sun and start the guest card cooldown.
  if (deckState.guestDeck && deckState.guestDeck.length > 0 && gi >= 0 && gi <= 9 && gi !== 8) {
    const gd = deckState.guestDeck[gi];
    if (!gd) { if (rec) rec.err = 'no guest deck slot'; return false; }
    const now = Date.now();
    const cdLeft = (deckState.guestCooldownUntil[gi] || 0) - now;
    const sunNow = Number(sunComp()?.CurrentValue) || 0;
    const cost = Number(gd.suncost) || 0;
    if (cdLeft > 0) { if (rec) rec.err = 'guest card cooling'; return false; }
    if (sunNow < cost) { if (rec) rec.err = 'not enough sun'; return false; }
    const cellBefore = (() => { try { return (lnc.getAllPlants ? lnc.getAllPlants() : []).slice(); } catch (e) { return []; } })();
    let spawnErr = null;
    try {
      if (typeof lnc.SpawnPlantByType !== 'function') throw new Error('SpawnPlantByType missing');
      // Round 17: pass n=true so the native SpawnPlant runs putPlantAvailable()
      // (occupied cell / lawn feature checks) instead of short-circuiting on !n and
      // spawning a second plant on top of an existing one. Args mirror native UI planting.
      const sp0 = lnc.SpawnPlantByType(gd.type, true, true, false, true, false, true);
      if (sp0 && typeof sp0.then === 'function') await sp0;
    } catch (e) { spawnErr = String(e && e.message || e); }
    await sleep(120);
    let placed = false;
    try { const cellAfter = lnc.getAllPlants ? lnc.getAllPlants() : []; placed = cellAfter.some(p => p && !cellBefore.includes(p)); } catch (e) { placed = false; }
    if (!placed) { if (rec) rec.err = spawnErr || 'placement rejected'; return false; }
    try { const sc = sunComp(); if (sc && typeof sc.setSunCount === 'function') sc.setSunCount(Math.max(0, (Number(sc.CurrentValue) || 0) - cost)); } catch (e) { /* ignore */ }
    deckState.guestCooldownUntil[gi] = Date.now() + Math.max(0, Number(gd.cooldown) || 0) * 1000;
    if (rec) { rec.action = 'plant'; rec.sound = rec.water ? 'plantWater' : 'plant'; rec.type = gd.type; }
    hostGuestSel.index = -1; hostGuestSel.conveyorType = null;
    return true;
  }
  const prev = { index: ui.index, currentCF: ui.currentCF || null, currentFreeCF: ui.currentFreeCF || null, willCostSun: ui.willCostSun };
  let guestCF = null, conv = null;
  if (gi === 8) {
    const cv = getConveyor();
    const type = hostGuestSel.conveyorType;
    const cards = cv && (cv.getCards ? cv.getCards() : []);
    conv = type ? cards.find(c => c && ((c.Type === type) || (c.ca && c.ca.Type === type))) : null;
    guestCF = conv || ui.currentFreeCF || null;
    if (!guestCF) { if (rec) rec.err = 'no conveyor card ' + (type || ''); return false; }
  } else if (gi >= 0 && gi <= 7) {
    guestCF = (ui.cards && ui.cards.CFs) ? ui.cards.CFs[gi] : null;
    if (!guestCF) { if (rec) rec.err = 'no card slot ' + gi; return false; }
    let selectable = true;
    try { if (guestCF.ca && typeof guestCF.ca.getSelectable === 'function') selectable = !!guestCF.ca.getSelectable(); } catch { selectable = true; }
    if (!selectable) { if (rec) rec.err = 'card not selectable'; return false; }
  }
  const cellBefore = (() => { try { return (lnc.getAllPlants ? lnc.getAllPlants() : []).slice(); } catch { return []; } })();
  const pfBefore = Number(pfComp()?.plantFoodNum) || 0;
  let placeErr = null;
  try {
    try {
      ui.index = -1; ui.currentCF = guestCF || null; ui.currentFreeCF = (gi === 8 ? guestCF : prev.currentFreeCF);
      if (guestCF) ui.willCostSun = Number(guestCF.SUNCOST) || 0;
      if (gi >= 0 && gi <= 9) ui.index = gi; else ui.index = gi;
    } catch { /* ignore */ }
    try {
      if (gi >= 0 && gi <= 9) lnc.PlaceUIPlant();
      else if (gi === -2) lnc.removePlant();
      else if (gi === -3) lnc.plantfood();
    } catch (e) { placeErr = String(e && e.message || e); }
  } finally {
    // Restore the host player's own selection/held-card preview immediately.
    try {
      ui.index = -1;
      ui.currentCF = prev.currentCF;
      ui.currentFreeCF = prev.currentFreeCF;
      try { ui.willCostSun = prev.willCostSun; } catch { /* ignore */ }
      if (prev.index >= -5 && prev.index <= 9) ui.index = prev.index;
      if (prev.index >= 0 && prev.index <= 9 && prev.currentCF) {
        try { const p = ui.plantInHand ? ui.plantInHand(prev.currentCF) : null; if (p && p.catch) p.catch(() => {}); } catch { /* ignore */ }
      } else if (prev.index === 8 && prev.currentFreeCF) {
        try { const p = ui.plantInHand ? ui.plantInHand(prev.currentFreeCF) : null; if (p && p.catch) p.catch(() => {}); } catch { /* ignore */ }
      } else if (prev.index === -1 || prev.index === 0) {
        try { ui.plantInHand && ui.plantInHand(null, false); } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
  }
  await sleep(gi === -2 ? 100 : 480);
  let ok = false;
  try {
    const cellAfter = lnc.getAllPlants ? lnc.getAllPlants() : [];
    if (gi >= 0 && gi <= 9) ok = cellAfter.some(p => p && !cellBefore.includes(p));
    else if (gi === -2) ok = cellAfter.length < cellBefore.length;
    else if (gi === -3) ok = (Number(pfComp()?.plantFoodNum) || 0) < pfBefore || cellAfter.some(p => p && (p.fooding || p.food > 0 || p.plantFoodNum > 0 || p.PF > 0));
  } catch { ok = false; }
  if (!ok) { if (rec) rec.err = placeErr || (rec.err || 'placement rejected'); return false; }
  // Round 20: every successful card/tool action (including shovel -2 / plant food -3)
  // consumes the guest's held selection on the host too; otherwise gsel kept re-arming the
  // shovel/card in the guest's hand after use.
  if (rec) { rec.action = gi === -2 ? 'shovel' : (gi === -3 ? 'plantfood' : 'conveyor'); rec.sound = gi === -2 ? (rec.water ? 'shovelWater' : 'shovel') : (gi === -3 ? 'plantfood' : 'plant'); }
  hostGuestSel.index = -1; hostGuestSel.conveyorType = null;
  return true;
}
async function handleIntent(m) {
  const seq = Number(m.seq) || 0;
  if (seq <= hostIntentState.lastSeq) return; // ordered + dedupe
  hostIntentState.lastSeq = seq;
  const now = Date.now();
  if (now - hostIntentState.windowStart > 1000) { hostIntentState.windowStart = now; hostIntentState.count = 0; }
  hostIntentState.count++;
  const kind = String(m.kind || '');
  const rec = { at: now, seq, kind, ok: false };
  co.intents.push(rec); if (co.intents.length > 120) co.intents.shift();
  if (hostIntentState.count > 90) { rec.err = 'rate-limit'; pushWarn('intent rate limited'); return; }
  try {
    if (kind === 'click') {
      // Guest menu click forwarding: dispatch synthetic mouse events on the host's canvas.
      rec.ok = hostHandleClickIntent(m);
      if (rec.ok) state.intentsApplied++;
      return; // do not spam the intent log for every mouse move
    }
    if (kind === 'resync') {
      rec.ok = true; state.intentsApplied++;
      pushLog('intent', JSON.stringify({ seq, kind, ok: true, reason: m.reason || '' }));
      sendResync('guest-intent:' + (m.reason || ''));
      return;
    }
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
    if (kind === 'pause') {
      // Guest asks to pause/resume the shared game (host UI pause is authoritative).
      const wantP = !!m.on; const uiP = uiComp();
      if (!uiP || !lc() || !lc().gameStarted) { rec.err = 'not in battle'; pushLog('intent', JSON.stringify(rec)); return; }
      if (!!uiP.paused !== wantP) {
        co._applyingPause = true;
        try { M.UI.prototype.pauseMenu.call(uiP); } catch (e) { /* ignore */ }
        co._applyingPause = false;
        if (!!uiP.paused !== wantP) { try { uiP.paused = wantP; if (uiP.pauseScreen && uiP.pauseScreen.node) uiP.pauseScreen.node.active = wantP; } catch (e) { /* ignore */ } }
      }
      rec.on = wantP; rec.ok = !!uiP.paused === wantP; rec.hostPaused = !!uiP.paused;
      if (rec.ok) state.intentsApplied++;
      pushLog('intent', JSON.stringify(rec));
      return;
    }
    if (kind === 'speed') {
      const uiS = uiComp(); const exS = M.UIExports;
      if (!uiS || !exS || !lc() || !lc().gameStarted) { rec.err = 'not in battle'; pushLog('intent', JSON.stringify(rec)); return; }
      if (uiS.paused) { rec.err = 'paused'; pushLog('intent', JSON.stringify(rec)); return; }
      const want = !!m.on;
      let curS = Number(exS.gamingSpeed) || 1;
      if ((curS > 1.01) !== want) {
        co._applyingSpeed = true;
        try { M.UI.prototype.speedUp.call(uiS, true); } catch (e) { rec.err = String(e.message || e); }
        co._applyingSpeed = false;
        curS = Number(M.UIExports?.gamingSpeed) || 1;
      }
      rec.on = want; rec.gs = curS; rec.ok = (curS > 1.01) === want;
      if (rec.ok) state.intentsApplied++;
      pushLog('intent', JSON.stringify(rec));
      return;
    }
    if (kind === 'cheat') {
      // Round 21b: guest 金手指 clicks -> execute the host's native add buttons so host
      // plays real sounds/visuals and sends sun/pf through the normal snapshot.
      const ck = String(m.cheat || '');
      const uiS = uiComp();
      if (uiS && uiS.paused) { rec.err = 'paused'; pushLog('intent', JSON.stringify(rec)); return; }
      const sc = sunComp(), pfc = pfComp();
      try {
        if (ck === 'sun') {
          if (!sc || typeof sc.onAddDown !== 'function') rec.err = 'no sun ui';
          else {
            const delta = Number(m.delta) || 1000;
            const fake = { preventSwallow: false, getButton: () => (delta < 0 ? 2 : 0) };
            const b4 = Number(sc.CurrentValue) || 0;
            sc.onAddDown(fake);
            const af = Number(sc.CurrentValue) || 0;
            rec.cheat = 'sun'; rec.delta = af - b4; rec.sun = af;
            rec.ok = af !== b4;
            if (!rec.ok) rec.err = 'sun unchanged';
          }
        } else if (ck === 'plantfood') {
          if (!pfc || typeof pfc.onAddMouseDown !== 'function') rec.err = 'no plantfood ui';
          else {
            const fake = { preventSwallow: false, getButton: () => 0 };
            const b4 = Number(pfc.plantFoodNum) || 0;
            pfc.onAddMouseDown(fake);
            const af = Number(pfc.plantFoodNum) || 0;
            rec.cheat = 'plantfood'; rec.delta = af - b4; rec.pf = af;
            rec.ok = af > b4;
            if (!rec.ok) rec.err = 'plantfood unchanged';
          }
        } else rec.err = 'bad cheat';
      } catch (e) { rec.err = String(e && e.message || e); }
      if (rec.ok) state.intentsApplied++;
      pushLog('intent', JSON.stringify(rec));
      sendFrame({ t: 'intentResult', seq, kind: 'cheat', ok: !!rec.ok, cheat: ck, err: rec.err || null, sun: rec.sun, pf: rec.pf, delta: rec.delta });
      return;
    }
    if (kind === 'powerup') {
      const act = String(m.action || '');
      hostPowerIntent(act, m, rec);
      if (rec.ok) state.intentsApplied++;
      try { hostPowerBroadcastTick(true); } catch (e) { /* ignore */ }
      if (act !== 'move') {
        pushLog('intent', JSON.stringify(rec));
        sendFrame({ t: 'intentResult', seq, kind: 'powerup', ok: !!rec.ok, err: rec.err || null, action: act, index: rec.index != null ? rec.index : null });
      }
      return;
    }
    if (kind === 'selectConveyor') {
      // Round 6: remember the guest's conveyor pick without touching the host's
      // own conveyor/UI selection; the host validates & places it on the cell intent.
      const type = String(m.type || '');
      rec.type = type;
      hostGuestSel.index = 8; hostGuestSel.conveyorType = type || null;
      rec.ok = !!type;
      if (!type) rec.err = 'empty conveyor type';
      else state.intentsApplied++;
      pushLog('intent', JSON.stringify({ seq, kind, ok: rec.ok, type, err: rec.err }));
      return;
    }
    if (kind === 'collectDrop') {
      const id = Number(m.id);
      rec.id = id; rec.dropKind = m.kind || null;
      if (hostCollectDrop(id)) { rec.ok = true; state.intentsApplied++; } else { rec.err = 'drop not collectable'; }
      if (!rec.ok) pushLog('intent', JSON.stringify(rec));
      return;
    }
    if (kind === 'select') {
      // Round 6/9: remember the guest slot/tool only; the host's own UI selection
      // is never modified by the guest. Validate card slots against the host's
      // authoritative seed bank / cooldowns; an invalid pick clears the guest
      // selection instead of leaving a poison index behind.
      const idx = Number(m.index) | 0;
      if (idx < -5 || idx > 9) { rec.err = 'bad index'; return; }
      rec.index = idx;
      if (idx >= 0 && idx <= 9 && idx !== 8) {
        let sel0 = true, valErr = 'card not selectable';
        if (deckState.guestDeck && deckState.guestDeck.length > 0) {
          const gd0 = deckState.guestDeck[idx];
          const cdLeft0 = (deckState.guestCooldownUntil[idx] || 0) - Date.now();
          const sun0 = Number(sunComp()?.CurrentValue) || 0;
          sel0 = !!gd0 && cdLeft0 <= 0 && sun0 >= (Number(gd0.suncost) || 0);
          valErr = !gd0 ? 'no guest deck slot' : (cdLeft0 > 0 ? 'guest card cooling' : 'not enough sun');
        } else {
          const ui0 = uiComp(); const cf0 = ui0 && ui0.cards && ui0.cards.CFs ? ui0.cards.CFs[idx] : null;
          sel0 = !!cf0;
          try { if (cf0 && cf0.ca && cf0.ca.getSelectable) sel0 = !!cf0.ca.getSelectable(); } catch (e) { sel0 = true; }
        }
        if (!sel0) {
          hostGuestSel.index = -1; hostGuestSel.conveyorType = null;
          rec.err = valErr; rec.ok = false;
          pushLog('intent', JSON.stringify(rec));
          return;
        }
      }
      hostGuestSel.index = idx; hostGuestSel.conveyorType = null;
      rec.ok = true; state.intentsApplied++;
    } else if (kind === 'cell') {
      const l = Number(m.l) | 0, col = Number(m.c) | 0;
      if (l < 0 || l > 4 || col < 0 || col > 8) { rec.err = 'bad cell'; return; }
      rec.l = l; rec.c = col;
      const lnc = M.Square.getLnC(l, col);
      if (!lnc) { rec.err = 'no lnc'; return; }
      const idx = hostGuestSel.index; const prevConvSel = hostGuestSel.conveyorType || null;
      rec.index = idx;
      hostGuestSel.index = -1; hostGuestSel.conveyorType = null; // consume immediately; restore if the action is rejected
      rec.ok = await hostApplyGuestCell(l, col, rec, idx);
      if (!rec.ok) { hostGuestSel.index = idx; hostGuestSel.conveyorType = prevConvSel; }
      if (rec.ok) state.intentsApplied++;
      try { sendFrame({ t: 'intentResult', seq, kind: 'cell', ok: !!rec.ok, err: rec.err || null, action: rec.action || null, sound: rec.sound || null, type: rec.type || null, l, c: col }); } catch (e) { /* ignore */ }
    } else if (kind === 'collectSun') {
      const id = Number(m.id);
      rec.id = id;
      const pool = getDroppingsController()?.sunPool || [];
      const s = pool.find(x => x && x.__netId === id);
      if (s && s.collectable && s.collectable()) { s.collect(); rec.ok = true; state.intentsApplied++; }
      else if (hostCollectDrop(id)) { rec.ok = true; state.intentsApplied++; }
      else {
        let exists = false;
        try { if (s) exists = true; else { const layer = droppingLayerNode(); for (const nd of (layer && layer.children) || []) { const c = dropCompOfNode(nd); if (c && c.__netId === id && !c.collected) { exists = true; break; } } } } catch (e) { exists = false; }
        rec.err = exists ? 'sun not ready' : 'sun not found';
      }
      try { sendFrame({ t: 'intentResult', seq, kind: 'collectSun', ok: !!rec.ok, err: rec.err || null, id }); } catch (e) { /* ignore */ }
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
  // Round 30: push an immediate snapshot after guest selection/placement/sun so phones do not
  // wait for the next 83ms snapshot tick (plus WAN RTT) before seeing the selection/plant.
  if (ROLE === 'host' && (kind === 'select' || kind === 'cell' || kind === 'collectSun')) {
    try { hostTickSnapshot(true); } catch (e) { /* ignore */ }
  }
}

// Track level instances so restarts / level switches (new inGameScene + new LevelPlay) are noticed.
let hostLastLc = null, guestLastLc = null, watcherTimer = null, watcherBusy = false;
let hostCycleRunning = false;

// Host level flow (round 4): the host plays the game's native seed chooser (no auto-pick /
// auto-letsRock). We wait for the chooser to be ready, broadcast a choosing session (new ts),
// stream snapshots with the chosen cards, and watch for the host's native gameStarted.
async function hostLevelCycle(c0) {
  if (hostCycleRunning) return;
  hostCycleRunning = true;
  try {
    hostLastLc = c0;
    state.hostStarted = false; state.hostChoosing = false;
    state.hostEnded = null; state.hostEndedSentAt = 0; state.ended = null;
    state.hostStartRequested = false; state.hostAward = null;
    deckState.guestReady = false; deckState.guestDeck = []; deckState.guestSig = ''; deckState.sentSig = '';
    state.awaitingNewLc = false;
    if (state.pendingLevelId) { CURRENT_LEVEL = state.pendingLevelId; state.pendingLevelId = null; }
    else {
      // Use the level id the game actually loaded (Play -> forceLevel / worldmap node may differ from URL hint).
      try {
        const ids = M.LevelPlay && M.LevelPlay.thisLevelsID;
        if (Array.isArray(ids) && ids.length && ids[0]) CURRENT_LEVEL = String(ids[0]);
        else if (M.LevelPlay && M.LevelPlay.levelData && M.LevelPlay.levelData[0] && M.LevelPlay.levelData[0].levelID) CURRENT_LEVEL = String(M.LevelPlay.levelData[0].levelID);
      } catch { /* ignore */ }
    }
    co.levelId = CURRENT_LEVEL; state.levelId = CURRENT_LEVEL; state.currentLevelId = CURRENT_LEVEL; renderLevelPanel();
    enforceDefaultChinese();
    setPhase('level');
    await sleep(2000);
    await waitChooserReady();
    if (lc() !== c0 || sceneName() !== 'inGameScene') return;
    const chooserMode = !!(M.LevelPlay && M.LevelPlay.chooseCardMode);
    const ts = Date.now();
    state.chosenCards = []; state.chooser = null;
    hostStartInfo = {
      t: 'start', levelId: CURRENT_LEVEL, cards: [], choosing: chooserMode, noChooser: !chooserMode,
      lawn: M.FrontYard?.CurrentLawnID ?? null, sun: sunComp()?.CurrentValue ?? 0, pf: pfComp()?.plantFoodNum ?? 0,
      hostName: NAMES[0] || 'Host', ts,
    };
    state.startInfo = hostStartInfo; state.hostStartTs = ts; state.startCards = [];
    state.hostChoosing = chooserMode;
    pushLog('start', 'host session level=' + CURRENT_LEVEL + ' ts=' + ts + ' chooserMode=' + chooserMode + ' epoch=' + sceneState.hostLevelEpoch);
    sendHostStart(false); sendHostStart(false); sendHostStart(false);
    startHostSnapshots();
    if (!chooserMode) { try { if (lc() && !lc().rocked) lc().letsRock(); } catch { /* ignore */ } }
    setPhase(chooserMode ? 'choosing' : 'starting');
    sendSceneBroadcast(true);
    if (chooserMode) {
      // Host picks cards & presses Let's Rock natively; wait for gameStarted (or a new level instance).
      await waitUntil(() => !lc() || lc() !== c0 || sceneName() !== 'inGameScene' || lc().gameStarted === true, 20 * 60 * 1000, 'host gameStarted (native chooser)', 150);
    } else {
      await waitUntil(() => !lc() || lc() !== c0 || sceneName() !== 'inGameScene' || lc().gameStarted === true, 60000, 'host no-chooser auto gameStarted', 120);
    }
    if (lc() !== c0 || sceneName() !== 'inGameScene') { pushLog('host', 'level instance replaced before gameStarted; cycle ends'); return; }
    state.hostChoosing = false; state.hostStarted = true; hostLastLc = lc();
    clearGameplayOverlays();
    setPhase('started');
    pushLog('host', 'gameStarted level=' + CURRENT_LEVEL + ' ts=' + ts + '; snapshots live');
    if (state.paired) sendHostStart(true);
    triggerHostSave('level-started');
    sendSceneBroadcast(true);
  } catch (e) {
    pushWarn('hostLevelCycle: ' + (e.message || e));
    setPhase('error');
  } finally { hostCycleRunning = false; }
}
async function hostBoot() {
  // Wait for the game's main menu (round 4: no auto GoToWorldmap / goToLevel any more).
  await waitUntil(() => sceneName() === 'mainScene', 180000, 'host mainScene', 200);
  bootReport('main', 82, '主菜单已加载，正在同步房间存档…');
  enforceDefaultChinese();
  const got = await waitInitialRoomSave(2500);
  roomSaveBoot.received = true;
  const legacyFreeRoomSave = !!(got && roomSaveBoot.data && (roomSaveBoot.data.free === true || Number(roomSaveBoot.data.saveSchema || 0) < SAVE_SCHEMA));
  if (got && roomSaveBoot.data && legacyFreeRoomSave) {
    const normalized = normalizeLegacyRoomSaveData(roomSaveBoot.data);
    pushLog('save', 'host boot: legacy free room save rev=' + roomSaveBoot.rev + ' -> migrating to normal progression' + (normalized ? ' (kept profile, reset unlocks)' : ' (fresh baseline)'));
  }
  if (got && roomSaveBoot.data && !legacyFreeRoomSave) {
    pushLog('save', 'host boot: existing room save rev=' + roomSaveBoot.rev + ' -> applying');
    await applyRoomSaveToGame(roomSaveBoot.data, roomSaveBoot.rev, { refresh: false });
    // Reload the main menu so its start() logic (features/forceLevel) reads the applied save.
    try {
      await waitTweenOk();
      await M.KeyListener.GoToMain();
      await waitUntil(() => sceneName() === 'mainScene', 20000, 'mainScene after save load', 150);
      await sleep(250);
    } catch (e) { pushWarn('host boot save reload: ' + (e.message || e)); }
    saveState.bootPhase = false;
    try { saveState.lastPP = localStorage.getItem(SAVE_KEY) || saveState.lastPP; } catch { /* ignore */ }
    if (roomSaveBoot.rev > (saveState.ackRev || 0)) saveState.ackRev = roomSaveBoot.rev;
    scheduleHostSave('boot-loaded'); // if mainScene.start rewrote time/version, sync the normalized blob
  } else {
    pushLog('save', 'host boot: ' + (legacyFreeRoomSave ? 'legacy free save -> creating normal progression save' : 'no room save -> creating normal progression save'));
    await loadCatalog().catch(() => {});
    if (!state.manualLang) ensureSettingsChinese();
    // Normal progression only: use the host's existing normal save if present;
    // create the game's fresh "New Player" default when there is none, and
    // replace the legacy forced-free save once. A legacy room save was already
    // normalized into localStorage above and must not be overwritten here.
    if (!(legacyFreeRoomSave && localPPArr().length)) normalizeLocalSaveSchema();
    try {
      await waitTweenOk();
      await M.KeyListener.GoToMain();
      await waitUntil(() => sceneName() === 'mainScene', 20000, 'mainScene after normal save', 150);
      await sleep(250);
    } catch (e) { pushWarn('host boot refresh: ' + (e.message || e)); }
    if (legacyFreeRoomSave) {
      // Keep the room-save revision so the server accepts the replacement blob
      // (rev bumps by one) instead of treating it as a new room.
      saveState.ackRev = Math.max(saveState.ackRev || 0, roomSaveBoot.rev || 0);
      saveState.rev = Math.max(saveState.rev || 0, roomSaveBoot.rev || 0);
    } else {
      roomSaveBoot.rev = 0;
    }
    roomSaveBoot.data = buildHostSaveData();
    saveState.lastPP = roomSaveBoot.data.pp; saveState.dirty = true;
    saveState.bootPhase = false;
    await sleep(150);
    if (state.paired) flushHostSave(legacyFreeRoomSave ? 'boot-migrated-normal-save' : 'boot-normal-save'); else scheduleHostSave('boot-normal-save-later');
  }
  if (!watcherTimer) startSceneWatcher();
  bootReport('sync', 96, '房间存档已同步，正在进入主菜单…');
  setPhase('menu'); state.hostStarted = false; state.hostChoosing = false;
  state.ready = true; co.ready = true; mainMenuReady = true;
  bootReadySignal(); updateHud();
  pushLog('host', 'boot ready at main menu (save=' + (got ? 'loaded rev=' + saveState.ackRev : 'created') + ')');
  sendSceneBroadcast(true);
  if (AUTO_START) setTimeout(() => { void hostAutoStart(); }, 500);
}

let hostAutoStartBusy = false;
async function hostAutoStart() {
  if (ROLE !== 'host' || !AUTO_START || hostAutoStartBusy) return;
  hostAutoStartBusy = true;
  const t0 = Date.now();
  try {
    pushLog('auto', 'auto-start: skip main menu/world map, enter level=' + CURRENT_LEVEL);
    state.autoStarting = true;
    try { await enterLevel(); }
    catch (e) { pushWarn('auto-start enterLevel: ' + (e.message || e)); }
    let picked = false, rocked = false;
    while (Date.now() - t0 < 150000) {
      const c = lc(); const cd = cardsComp();
      if (c && c.gameStarted) { pushLog('auto', 'auto-start: host gameStarted after ' + Math.round((Date.now() - t0) / 100) / 10 + 's'); break; }
      // Round 10: chooser levels are picked by BOTH players natively (same or different decks).
      // Enter the chooser directly, do not auto-pick/auto-rock; the host chooses cards and
      // clicks the native Let's Rock button when ready (guest may also press it to signal ready).
      if (c && cd && sceneName() === 'inGameScene' && !c.gameStarted && state.phase === 'chooser'
          && (M.LevelPlay && M.LevelPlay.chooseCardMode) && cd.maxSlotCount > 0 && cd.laid && Date.now() - t0 > 1200) {
        state.autoStarting = false; hostAutoStartBusy = false;
        try { showToast('请双方各自选择卡组，选好后由房主点击「一起摇滚吧！」', 3200); } catch (e) { /* ignore */ }
        pushLog('auto', 'auto-start: chooser open (waiting for both players to pick cards & host Let\'s Rock)');
        return;
      }
      // Only pick/rock after hostLevelCycle's own waitChooserReady finished (phase 'chooser',
      // chooser entrance + objective fade twens done); rocking earlier leaves the seed
      // chooser screen stuck on top even though gameStarted becomes true.
      if (c && cd && sceneName() === 'inGameScene' && state.phase === 'chooser' && (M.LevelPlay && M.LevelPlay.chooseCardMode) && cd.maxSlotCount > 0 && cd.laid) {
        if (!picked) {
          const seedList = (cd.seedChooser && cd.seedChooser.CFs || []).map(x => x.Type).filter(Boolean);
          for (const tp of seedList) {
            if ((cd.CFs || []).length >= cd.maxSlotCount) break;
            try { cd.addCardByPlantTypeFromSeedbank(tp); } catch (e) { /* ignore */ }
            await sleep(280);
          }
          const startable0 = !!(cd.GameStartable && cd.GameStartable());
          pushLog('auto', 'auto-start: picked cards=' + ((cd.CFs || []).map(x => x.Type).join('|')) + ' startable=' + startable0);
          if (startable0) { picked = true; await sleep(350); }
        }
        if (picked && !rocked) {
          if (cd.GameStartable && cd.GameStartable()) {
            try { c.letsRock(); rocked = true; pushLog('auto', 'auto-start: letsRock'); }
            catch (e) { pushWarn('auto-start letsRock: ' + (e.message || e)); }
          }
        }
      } else if (c && c.gameStarted === false && sceneName() !== 'inGameScene' && Date.now() - t0 > 8000 && !state.awaitingNewLc && !hostCycleRunning) {
        // enterLevel gave up early (transition race): try once more through the world map.
        pushLog('auto', 'auto-start: retrying level entry');
        try { await enterLevel(); } catch (e) { /* ignore */ }
        await sleep(1500);
      }
      await sleep(300);
    }
  } catch (e) { pushWarn('auto-start: ' + (e && e.message || e)); }
  finally { state.autoStarting = false; hostAutoStartBusy = false; }
}

function hostNewLcWatchdog(oldLc, targetLevel) {
  setTimeout(() => {
    if (!state.awaitingNewLc) return;
    if (lc() === oldLc && sceneName() === 'inGameScene' && !hostCycleRunning) {
      pushLog('WARN', 'host level transition produced no new levelController; fallback direct goToLevel(' + targetLevel + ')');
      (async () => {
        try {
          await waitTweenOk(2500);
          if (M.KeyListener && M.KeyListener.restartRelease) M.KeyListener.restartRelease();
          if (M.KeyListener) await M.KeyListener.goToLevel([targetLevel], [], false, false);
        } catch (e) { pushLog('WARN', 'host transition fallback failed: ' + (e && e.message || e)); }
      })();
    }
  }, 1500);
  setTimeout(() => {
    if (state.awaitingNewLc && !hostCycleRunning) {
      state.awaitingNewLc = false; state.hostStarted = false; state.ready = false; co.ready = false;
      state.transitionError = 'host level transition timed out';
      setError(state.transitionError);
      pushLog('WARN', state.transitionError);
    }
  }, 40000);
}
function hostRestart(reason) {
  if (ROLE !== 'host') return false;
  const c = lc(); const ui = uiComp();
  if (!c || !ui || sceneName() !== 'inGameScene') { pushWarn('host restart ignored: not in level'); return false; }
  // Round 16: hostLevelCycle keeps hostCycleRunning=true while waiting in the native chooser
  // (until gameStarted). Restart/switch from the chooser (HUD 重开本关 / 选关 before Let's Rock)
  // must still work; cancelling the pending chooser wait is safe because the cycle ends when
  // the levelController instance is replaced.
  const inChooser = !c.gameStarted && !!state.hostChoosing;
  if (state.awaitingNewLc || (hostCycleRunning && !inChooser)) { pushWarn('host restart ignored: transition already running'); return false; }
  const oldLc = c;
  try { abortHostGuestPower('restart'); } catch (e) { /* ignore */ }
  state.pendingLevelId = CURRENT_LEVEL;
  state.awaitingNewLc = true; state.hostStarted = false; state.hostChoosing = false;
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
  const c = lc(); const ui = uiComp();
  const inChooser = !!(c && !c.gameStarted && state.hostChoosing);
  if (state.awaitingNewLc || (hostCycleRunning && !inChooser)) { pushWarn('host switch ignored: transition already running'); return false; }
  if (!c || sceneName() !== 'inGameScene') {
    // Host quick level panel from a menu scene: go through worldMapScene (LevelJsonAssets.cp) then goToLevel.
    state.pendingLevelId = id; state.switchCount = (state.switchCount || 0) + 1;
    pushLog('host', 'menu switch level -> ' + id + ' (' + (reason || '') + ') via worldmap');
    (async () => {
      try {
        const K = M.KeyListener; if (!K) throw new Error('KeyListener missing');
        if (!(M.LevelJsonAssets && M.LevelJsonAssets.cp) || sceneName() === 'mainScene' || sceneName() === 'storeScene' || sceneName() === 'awardScene') {
          await waitTweenOk();
          if (sceneName() !== 'worldMapScene') { await K.GoToWorldmap(); await waitUntil(() => sceneName() === 'worldMapScene', 20000, 'worldMapScene', 150); }
          await waitUntil(() => !!(M.LevelJsonAssets && M.LevelJsonAssets.cp), 12000, 'cp', 150).catch(() => {});
          await sleep(500);
        }
        await waitTweenOk();
        await K.goToLevel([id], [], true, false);
        sendSceneBroadcast(true);
      } catch (e) { pushWarn('host menu switch failed: ' + (e.message || e)); }
    })();
    return true;
  }
  const oldLc = c;
  try { abortHostGuestPower('switch-level'); } catch (e) { /* ignore */ }
  state.pendingLevelId = id;
  state.awaitingNewLc = true; state.hostStarted = false; state.hostChoosing = false;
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

// Round-4 watcher: language + heartbeat/connection + host save poll + scene broadcast /
// guest scene follow + host/guest level-instance flows + guest integrity watchdog.
let guestLevelSyncBusy = false;
// Round 27: warm the current world's map prefab while the guest is still in battle, so leaving
// the match does not strand the guest on the world-map loading flower for several seconds.
const WORLD_MAP_RES = { egypt: 'Egypt', pirate: 'Pirate', cowboy: 'Cowboy', kongfu: 'Kongfu', future: 'Future', dark: 'Dark', beach: 'Beach', iceage: 'Iceage', lostcity: 'LostCity', sky: 'Sky', dino: 'Dino', modern: 'Modern', eighties: 'Eighties' };
function preloadCurrentWorldMap() {
  try {
    if (ROLE !== 'guest' || !state.ready || !guestBattleActive || !guestBattleActive()) return;
    const lvl = String(CURRENT_LEVEL || '').toLowerCase();
    const m = /^([a-z]+)/.exec(lvl); const res = m && WORLD_MAP_RES[m[1]]; if (!res) return;
    const path = 'worldmaps/' + res + 'WORLDMAP';
    if (co._wmPreloadPath === path) return;
    const cc = getCC(); if (!cc || !cc.resources || typeof cc.resources.preload !== 'function') return;
    co._wmPreloadPath = path;
    try { cc.resources.preload(path, cc.Prefab, (err) => { try { if (err) pushWarn('worldmap preload failed: ' + (err.message || err)); else pushLog('scene', 'worldmap prefab preloaded: ' + path); } catch (e) { /* ignore */ } }); } catch (e) { /* ignore */ }
  } catch (e) { /* ignore */ }
}
async function sceneWatcherTick() {
  try {
    // Round 5: default Chinese was applied at boot; a later change is treated as the player's
    // manual choice (persisted per browser) and is never forced back.
    if (mainMenuReady && !state.manualLang && M.MultiLanguage && M.MultiLanguage.currentLanguage !== 1) {
      state.manualLang = true; state.langForced = false;
      try { localStorage.setItem(LANG_MANUAL_KEY, '1'); } catch { /* ignore */ }
      pushLog('lang', 'manual language change detected -> respecting lang=' + M.MultiLanguage.currentLanguage);
      updateHud();
    }
    if (ROLE === 'guest') { try { dedupeLaneMowers(); } catch (e) { /* ignore */ } }
    sendPingTick();
    updateConnectionState();
    hostSavePollTick();
    hideStartButtonWhilePlaying();
    const sc = sceneName();
    // Round 10: guest publishes its independent chooser deck as it picks cards.
    if (ROLE === 'guest' && sc === 'inGameScene') {
      try { preloadCurrentWorldMap(); } catch (e) { /* ignore */ }
      try {
        const c0 = lc(); const cd0 = cardsComp();
        if (c0 && cd0 && !c0.gameStarted && !deckState.guestReady && !co._guestTransitioning && !state.guestStarting) {
          const list = guestDeckListFromCards(cd0);
          const sig = list.map(x => x.type).join('|');
          if (sig !== deckState.sentSig) {
            deckState.sentSig = sig; deckState.guestDeck = list; deckState.guestSig = sig;
            sendFrame({ t: 'guestDeck', cards: list, ready: list.length >= (Number(cd0.maxSlotCount) || 0), max: Number(cd0.maxSlotCount) || 0 });
            pushLog('deck', 'guest deck -> [' + sig + ']');
          }
        }
      } catch (e) { /* ignore */ }
    }
    if (ROLE === 'host') {
      sendSceneBroadcast(false);
      if (sc === 'inGameScene') {
        hostMaybeNewLevel();
        // Round 29: auto-start via LevelPlay.letsRock can leave the native seed-chooser panel up
        // after gameStarted (host stuck on "卷心菜投手 / 一起摇滚吧" while the guest is already in
        // battle). Once the host is started, force the chooser panel closed via native pullSeedBank
        // and, if still active after the tween, deactivate it.
        try {
          const cUi = lc(); const cardsUi = cardsComp();
          if (cUi && cUi.gameStarted && cardsUi) {
            if (cardsUi.gameStartButton && cardsUi.gameStartButton.node) cardsUi.gameStartButton.node.active = false;
            const scNode = cardsUi.seedChooser && cardsUi.seedChooser.node;
            if (scNode && scNode.activeInHierarchy) {
              if (!co._chooserCloseAt) co._chooserCloseAt = Date.now();
              const held = Date.now() - co._chooserCloseAt;
              if (held > 500) { try { if (typeof cardsUi.pullSeedBank === 'function') cardsUi.pullSeedBank(true); } catch (e) { /* ignore */ } }
              if (held > 1500) { try { scNode.active = false; } catch (e) { /* ignore */ } }
            } else co._chooserCloseAt = 0;
          }
        } catch (e) { /* ignore */ }
      } else if (state.hostStarted || state.hostChoosing || hostLastLc) {
        // Host left the level (worldmap / award / store / main)
        pushLog('scene', 'host scene changed to ' + sc + ' -> end in-game session state');
        state.hostStarted = false; state.hostChoosing = false; hostLastLc = null; state.hostEnded = null; state.hostEndedSentAt = 0;
        if (connState.hostPaused) { setHostPaused(false, 'left level'); }
        hideOfflineOverlay();
        triggerHostSave('scene-' + sc);
        sendSceneBroadcast(true);
      }
    } else if (!watcherBusy) {
      const info = sceneState.hostInfo;
      if (info && info.scene && info.scene !== 'splashScene' && info.scene !== 'preSplashScene' && !sceneState.applying && Date.now() >= (sceneState.nextFollowAt || 0)) {
        if (!guestSceneMatches(info)) {
          watcherBusy = true;
          try { await guestFollowHostScene(info); } finally { watcherBusy = false; }
        } else if (sc === 'inGameScene') {
          const c = lc();
          if (c && guestLastLc && c !== guestLastLc && !guestLevelSyncBusy) {
            guestLevelSyncBusy = true;
            try { await guestOnNewLevelInstance(c); } finally { guestLevelSyncBusy = false; }
          } else if (c && !guestLastLc && !guestLevelSyncBusy) {
            guestLevelSyncBusy = true;
            try { await guestOnNewLevelInstance(c); } finally { guestLevelSyncBusy = false; }
          } else {
            guestCheckMirrorIntegrity();
          }
        } else {
          // Watchdog: host already started (pending started snapshot arrived) but guest is
          // still in its chooser and no finalize is running -> retry guestFinalizeStart.
          try {
            if (ROLE === 'guest' && sc === 'inGameScene' && !state.guestGameStarted && !guestStartBusy && pendingSnapshot && pendingSnapshot.started && lc() && !lc().gameStarted) {
              if (Date.now() - (co._lastGuestFinalizeTryAt || 0) > 3500) {
                co._lastGuestFinalizeTryAt = Date.now();
                pushLog('guest', 'chooser finalize watchdog retry');
                void guestFinalizeStart(pendingSnapshot);
              }
            }
          } catch (e) { /* ignore */ }
          guestCheckMirrorIntegrity();
        }
      } else if (sc !== 'inGameScene') {
        // menus: no in-game integrity check needed
      } else if (sc === 'inGameScene') {
        const c = lc();
        if (c && !guestLastLc && !guestLevelSyncBusy) {
          guestLevelSyncBusy = true;
          try { await guestOnNewLevelInstance(c); } finally { guestLevelSyncBusy = false; }
        }
      }
    }
  } catch (e) { /* ignore */ }
}
function startSceneWatcher() {
  if (watcherTimer) return;
  watcherTimer = { raf: true };
  rAFEvery(250, () => { try { sceneWatcherTick(); } catch (e) { /* ignore */ } });
  pushLog('scene', 'watcher started');
}
function triggerHostSave(reason) {
  if (ROLE !== 'host') return;
  saveState.dirty = true;
  if (state.paired && wsOpen()) flushHostSave(reason);
  else scheduleHostSave(reason);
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
// Round 4: zombie/sun position targets are written here and smoothed at 60Hz between 12.5Hz
// snapshots in smoothProjectileMirrors(); big jumps (spawn / teleport) snap immediately.
function updateCharacterPosSmooth(e, x, y, ht, snapLimit) {
  try { e.__coopTx = x; e.__coopTy = y; if (ht != null) e.__coopTz = ht; } catch { /* ignore */ }
  try {
    if (!e.node || !e.node.isValid) return;
    const lim = Number(snapLimit) > 0 ? Number(snapLimit) : 160;
    const dx = Math.abs((e.worldPositionX ?? x) - x), dy = Math.abs((e.worldPositionY ?? y) - y);
    if (dx > lim || dy > lim) {
      e.worldPositionX = x; e.worldPositionY = y; if (ht != null) e.height = ht;
    }
  } catch { /* ignore */ }
}
function applyAnim(e, animName) {
  if (!animName || !e || !e.db) return;
  if (e.__coopAnim === animName) return;
  e.__coopAnim = animName;
  // Round 27: DragonBones' infinite playTimes is -1; passing Infinity left pooled projectile
  // animations (pea Idle) playing once and freezing on the last frame.
  try { if (typeof e.db.playAnimation === 'function') e.db.playAnimation(animName, -1); } catch { /* ignore */ }
}
function releaseLocalFlySun(e) {
  if (!e) return;
  // A guest local-fly sun already ran the native goToUI -> shrink -> onFadeEnd path, which
  // returns its node to NodePools. Destroying it again here corrupted the pool so the NEXT
  // mirror sun spawn (produceSun) failed with "Cannot read properties of null (reading 'length')"
  // -> all later suns missing on the guest. Only clear our mirror flags & pool slot.
  try { if (M.droppings && e.DroppingType === 'sun') M.droppings.deleteSun(e); } catch { /* ignore */ }
  try { e.__coopMirror = false; e.__coopLocalFly = false; e.__coopMirrorKind = null; } catch (e2) { /* ignore */ }
}
function destroyMirror(e) {
  if (!e) return;
  if (e.__coopLocalFly) { releaseLocalFlySun(e); return; }
  try {
    if (e.__coopMirrorKind === 'projectile' && !e.__coopPopped && sceneName() === 'inGameScene' && state.frozen && e.node && e.node.isValid) {
      e.__coopPopped = true;
      try { pushLog('mirror', 'projectile pop id=' + (e.__netId != null ? e.__netId : '?') + ' type=' + (e.__coopPrjType || '')); } catch (e2) { /* ignore */ }
      try { if (typeof e.playParticle === 'function') e.playParticle(); } catch (e2) { try { pushWarn('projectile pop particle: ' + (e2 && e2.message || e2)); } catch (e3) { /* ignore */ } }
      try { if (typeof e.playPopSound === 'function') e.playPopSound(); } catch (e2) { /* ignore */ }
    }
  } catch (e2) { /* ignore */ }
  // Round 28: a guest mirror plant destroyed mid plant-food had its body reparented to the
  // lane's foodPlantLayer plus a foodLight particle; destroying only the plant node left those
  // orphan visuals behind. Finish the native food end/cleanup first when applicable.
  try {
    if (e.__coopMirrorKind === 'plant' || e.__coopFooding) {
      // Round 32: pure-visual teardown (never native foodEnd on a mirror).
      if (e.__coopFooding) { try { guestPlantFoodVisualEnd(e); } catch (e2) { /* ignore */ } }
      e.__coopFooding = false;
      if (e.foodLightParticle && e.foodLightParticle.isValid !== false) { try { e.foodLightParticle.destroy(); } catch (e2) { /* ignore */ } }
      try { if (e.__coopMintNode && e.__coopMintNode.isValid) e.__coopMintNode.destroy(); } catch (e2) { /* ignore */ }
      try { if (e.__coopShieldNode && e.__coopShieldNode.isValid) e.__coopShieldNode.destroy(); } catch (e2) { /* ignore */ }
      e.__coopMintNode = null; e.__coopMintOn = false; e._MintParCHA = undefined;
      e.__coopShieldNode = null; e.mirror_shield_psd = undefined;
      try { if (e.body && e.node && e.node.isValid) e.body.setParent(e.node, true); } catch (e2) { /* ignore */ }
    }
  } catch (e2) { /* ignore */ }
  try {
    if (e.__coopMirrorKind === 'zombie') {
      const ib = e.icebloom_block || null;
      if (ib) { e.icebloom_block = null; try { if (ib.node && ib.node.isValid) ib.node.destroy(); } catch (e2) { /* ignore */ } }
      try { if (e.__coopIceBloomNode && e.__coopIceBloomNode.isValid) e.__coopIceBloomNode.destroy(); } catch (e2) { /* ignore */ }
      e.__coopIceBloomNode = null;
    }
  } catch (e2) { /* ignore */ }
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
  // Round 19: guest mirror plants must not run native animation EVENT scripts (sunflower
  // _produce/produceSun threw setParent errors & spawned local suns, other plants could
  // spawn duplicate projectiles/sounds). Keep the animation playback visual-only.
  silenceMirrorDb(ent);
  try { ent.unscheduleAllCallbacks?.(); } catch { /* ignore */ }
  updatePlantMirror(ent, p);
  try {
    const pend = co._pendingPlantDeaths && co._pendingPlantDeaths.get(p.id);
    if (pend) { co._pendingPlantDeaths.delete(p.id); guestPlayPlantDeathAnim(ent, pend); }
  } catch (e) { /* ignore */ }
  return ent;
}
// Round 4: animation name + progress sync (dragonBones gotoAndPlayByTime) for plants/zombies.
// Local frame-event side effects on the frozen guest are contained by the dummy-shot guard
// (PrjFunctions.shootOnePea) and the frozen Character.update guard.
function applyAnimEx(e, animName, animT) {
  if (!animName || !e || !e.db) return;
  // Round 32: plant death sequence is driven by host Plant.die + death-done events; snapshot
  // animation names must not interrupt the one-shot death clip.
  if (e.__coopPlantDying) return;
  // Round 30: once a mirror zombie's Death has been played, never restart Death from later
  // dying snapshots or native judgeDeath re-asserting the clip.
  if (e.__coopHostDead && e.__coopDeathPlayed && /^Death/i.test(String(animName || ''))) return;
  try {
    // Round 20: play each changed animation and let DragonBones advance it continuously
    // (no 12Hz host-time seeks that snapped guest animations back/forth).
    // Round 28: use the host's animation playhead progress to distinguish a loop that is still
    // advancing (Walk/Idle) from a one-shot clip that finished and holds its final pose
    // (PotatoMine "Grow", Shoot...). Without this, Grow/Charging etc. were replayed forever and
    // the buried/emerged potato mine flickered on the guest.
    const nowA = Date.now();
    if (e.__coopHoldAnimUntil && nowA < e.__coopHoldAnimUntil && animName !== e.__coopAnim) return;
    const prevT = e.__coopHostAnimT;
    const hasT = Number.isFinite(animT);
    const progressed = hasT && (prevT == null || Math.abs(animT - prevT) > 0.012);
    e.__coopHostAnimT = hasT ? animT : prevT;
    const nameChanged = e.__coopAnim !== animName;
    // Round 28: guest native animation controllers can finish a one-shot (Food/Shoot/Grow) and
    // switch to an idle/random clip on their own. Re-assert the host's authoritative clip when
    // the actual DragonBones name drifted, otherwise plant food only visibly played its first
    // pass (or first frames) while the host kept the Food clip running.
    let actualName = null;
    try {
      const db = e.db; const ar = db && (typeof db.armature === 'function' ? db.armature() : null); const an = ar && ar.animation;
      actualName = an ? (an.lastAnimationName || (an.lastAnimation && an.lastAnimation.name) || null) : null;
    } catch (e2) { actualName = null; }
    const oneShotHere = /^(Shoot|Plant|AbsorbStart|Death|Die|Grow|Activate|Charging|Explode|Spawn|Spawn_[A-Za-z0-9_]+|Produce[A-Za-z0-9_]*)\b/i.test(String(animName));
    // Round 31: never drift-restart a one-shot clip (Shoot/Grow/Death/...): native auto-switches
    // to Idle after one pass, and re-asserting the one-shot every snapshot restarted frame 0 ->
    // shooting/growing stutter. Only looping clips (Food/Walk/Idle/Random/...) are re-asserted.
    // Also suppress repeated drift restarts for the same actual->host alias pair for 900ms, so a
    // naming alias reported by DragonBones cannot turn into a 12Hz restart loop.
    let drifted = !!(actualName && actualName !== animName) && !oneShotHere;
    if (drifted) {
      const pair = String(actualName) + '>' + String(animName);
      if (e.__coopDriftPair === pair && nowA - (e.__coopDriftAt || 0) < 900) drifted = false;
      else { e.__coopDriftPair = pair; e.__coopDriftAt = nowA; }
    }
    e.__coopAnimSeenAt = nowA;
    if (nameChanged || drifted) e.__coopAnimLastSnapAt = nowA;
    else if (!hasT || progressed) e.__coopAnimLastSnapAt = nowA;
    e.__coopHostAnimActive = hasT ? (nameChanged || drifted || progressed) : true;
    if (nameChanged || drifted) {
      e.__coopAnim = animName;
      if (e.__coopAnimTimer) { clearTimeout(e.__coopAnimTimer); e.__coopAnimTimer = null; }
      // Round 28: play known looping clips infinitely on the mirror. Previously they played one
      // pass then waited for the next snapshot/maintain tick to replay, leaving an 80–250ms frozen
      // gap every loop (visible stutter on plant food Food loop, Idle/Random/Walk/Eat).
      const loopClip = /^(Walk(?:_[A-Za-z0-9_]+)?|Idle[A-Za-z0-9_]*|Random[A-Za-z0-9_]*|Rand[A-Za-z0-9_]*|Eat(?:_[A-Za-z0-9_]+)?|Food|Attack|Absorbing|Fly|Flying|Swim|Move|Run)\b/i.test(animName);
      try { e.db.playAnimation(animName, loopClip ? -1 : 1); } catch { /* ignore */ }
      e.__coopAnimLoop = loopClip;
      e.__coopAnimAt = nowA;
      e.__coopAnimEndedAt = 0;
      e.__coopAnimReplayAt = 0;
    }
  } catch { /* ignore */ }
}
function maintainMirrorAnim(ent) {
  if (!ent || !ent.db || !ent.__coopAnim) return;
  if (ent.__coopPlantDying) return;
  try {
    const clip = String(ent.__coopAnim || '');
    // Perf (Round 24): one-shot clips hold their final pose; nothing to maintain every frame.
    const oneShotClip = /^(Shoot|Plant|AbsorbStart|Death|Die|Grow|Activate|Charging|Explode|Spawn|Spawn_[A-Za-z0-9_]+|Produce[A-Za-z0-9_]*)\b/i.test(clip);
    if (oneShotClip) return;
    // Round 28: if the host playhead is no longer advancing (final pose hold), never replay.
    if (ent.__coopHostAnimActive === false) return;
    // Perf (Round 24): this runs inside the 60fps mirror smoother for every plant/zombie.
    // Checking the DragonBones animation state at 12.5Hz is plenty (snapshots arrive at 12Hz).
    const nowCheck = Date.now();
    if (ent.__coopAnimCheckAt && nowCheck - ent.__coopAnimCheckAt < 80) return;
    ent.__coopAnimCheckAt = nowCheck;
    let arm = ent.db.armature;
    if (typeof arm === 'function') arm = arm.call(ent.db);
    const an = (arm && arm.animation) || ent.db.animation;
    if (!an) return;
    const st = (typeof an.getState === 'function' ? an.getState(ent.__coopAnim) : null) || an.lastAnimationState;
    if (!st) return;
    // DragonBones marks some states completed before they visibly end; use the actual playhead
    // reaching the clip end as the only completion signal (a one-pass state holds there).
    const dur = Number(st.totalTime || st.duration) || 0;
    const t = Number(st.currentTime) || 0;
    if (!(dur > 0 && t >= dur - 0.02)) return;
    const now = Date.now();
    if (!ent.__coopAnimEndedAt) ent.__coopAnimEndedAt = now;
    // Replay only when the host has sent a NEW snapshot after the guest animation ended that
    // still names this same animation. A looping state (Walk/Idle) does that within one
    // snapshot; a one-shot state (Shoot) receives the next state's name instead and holds
    // its final pose, so it never visibly loops back to frame 0.
    // Never auto-replay one-shot clips (Shoot/Plant/Death/...): hold the final pose until the
    // host reports the next animation. Only cyclic states are replayed when the host still
    // names the same animation after the clip ended.
    if (ent.__coopHostAnimActive !== false && (ent.__coopAnimLastSnapAt || 0) > ent.__coopAnimEndedAt) {
      try { ent.db.playAnimation(ent.__coopAnim, 1); } catch (e) { /* ignore */ }
      ent.__coopAnimReplayAt = now;
      ent.__coopAnimEndedAt = 0;
    }
  } catch (e) { /* ignore */ }
}
// Round 32: pure-visual Plant Food for guest mirrors. Never call native Plant.food()/foodEnd()
// on the guest: they run specialPlantFood/health/armor/die side effects while the DB events
// that normally finish them are silenced on mirrors. The host's snapshot drives fooding, armor
// state and the Food animation name/playhead; here we only build/tear down the native visuals.
// Round 34: persistent attached plant visuals that are stateful native components, not
// one-shot particle spawns: mint boost aura (_MintParCHA) and MirrorNut's shield (mirror_shield_psd),
// plus IcebloomBlock for zombies. They must be created/kept/destroyed with the host state.
function coopArmatureComp(node) {
  try {
    const ccx = getCC(); const AD = ccx.dragonBones && ccx.dragonBones.ArmatureDisplay;
    let c = null;
    if (AD && node && typeof node.getComponent === 'function') { try { c = node.getComponent(AD); } catch (e0) { c = null; } }
    if (!c) { try { c = node.getComponent('ArmatureDisplay'); } catch (e0) { c = null; } }
    if (!c) { try { c = node.getComponent('cc.ArmatureDisplay'); } catch (e0) { c = null; } }
    if (!c) { try { for (const x of (node.components || node._components || [])) { if (x && typeof x.playAnimation === 'function') { c = x; break; } } } catch (e0) { /* ignore */ } }
    return c || null;
  } catch (e) { return null; }
}
function guestSyncPlantMint(ent, want) {
  try {
    if (!ent || !ent.node || !ent.node.isValid) return;
    want = !!want;
    if (!!ent.__coopMintOn === want) return;
    if (want) {
      const prefab = M.Particle && M.Particle.mintEffect ? M.Particle.mintEffect() : null; if (!prefab) return;
      const ccx = getCC(); const node = ccx.instantiate(prefab);
      const layer = (ent.inLane && (ent.inLane.tombLayer || ent.inLane.prjLayer)) || ent.node.parent;
      if (layer) node.parent = layer;
      try { node.worldPosition = ent.node.worldPosition.clone(); } catch (e0) { /* ignore */ }
      const ad = coopArmatureComp(node);
      if (ad) { try { ad.playAnimation('Spawn', 1); } catch (e0) { /* ignore */ } try { ad.node = node; } catch (e0) { /* ignore */ } }
      ent._MintParCHA = ad || undefined; ent.__coopMintNode = node; ent.__coopMintOn = true;
    } else {
      const ad = ent._MintParCHA; const node = ent.__coopMintNode;
      if (ad) { try { ad.playAnimation('Die', 1); } catch (e0) { /* ignore */ } try { ad.willBeKilled = true; } catch (e0) { /* ignore */ } }
      try { if (node && node.isValid) setTimeout(() => { try { if (node.isValid) node.destroy(); } catch (e0) { /* ignore */ } }, 420); } catch (e0) { /* ignore */ }
      ent._MintParCHA = undefined; ent.__coopMintNode = null; ent.__coopMintOn = false;
    }
    pushLog('plant', 'guest mint visual=' + want + ' id=' + (ent.__netId || '?'));
  } catch (e) { pushWarn('guest mint visual: ' + (e && e.message || e)); }
}
function guestSyncPlantShield(ent, want) {
  try {
    if (!ent || !ent.node || !ent.node.isValid) return;
    want = !!want;
    if (want) {
      let node = ent.__coopShieldNode;
      if (node && node.isValid) return;
      const prefab = ent.shieldPFB || null; if (!prefab) return;
      const ccx = getCC(); node = ccx.instantiate(prefab);
      const hostNode = ent.db && ent.db.node ? ent.db.node : ent.node;
      node.parent = hostNode; try { node.scale = new ccx.Vec3(1, 1, 1); } catch (e0) { /* ignore */ }
      const ad = coopArmatureComp(node);
      if (ad) { try { ad.playAnimation('Spawn', 1 / 0); } catch (e0) { /* ignore */ } try { ad.node = node; } catch (e0) { /* ignore */ } }
      ent.mirror_shield_psd = ad || undefined; ent.__coopShieldNode = node;
      pushLog('plant', 'guest mirror shield create id=' + (ent.__netId || '?'));
    } else {
      const node = ent.__coopShieldNode;
      if (node && node.isValid) { try { node.destroy(); } catch (e0) { /* ignore */ } }
      ent.__coopShieldNode = null; ent.mirror_shield_psd = undefined;
    }
  } catch (e) { pushWarn('guest mirror shield: ' + (e && e.message || e)); }
}
function guestSyncZombieIceBloom(ent, want) {
  try {
    if (!ent || !ent.node || !ent.node.isValid) return;
    want = !!want;
    if (want && !ent.icebloom_block) {
      if (typeof ent.icebloom === 'function') { ent.icebloom(); pushLog('buff', 'guest icebloom create id=' + (ent.__netId || '?')); }
      else {
        const prefab = M.Particle && M.Particle.icebloom_block ? M.Particle.icebloom_block() : null;
        if (prefab) {
          const ccx = getCC(); const node = ccx.instantiate(prefab); node.parent = ent.node.parent;
          try { node.worldPosition = ent.shadeWorldPosition ? ent.shadeWorldPosition.toVec3() : ent.node.worldPosition; } catch (e0) { /* ignore */ }
          let comp = null; try { comp = node.getComponent('IcebloomBlock'); } catch (e0) { comp = null; }
          if (comp && typeof comp.setZombie === 'function') { comp.setZombie(ent); ent.icebloom_block = comp; ent.__coopIceBloomNode = node; }
        }
      }
    } else if (!want && ent.icebloom_block) {
      const b = ent.icebloom_block; ent.icebloom_block = null;
      try { if (typeof b.die === 'function') b.die(); else if (b.node && b.node.isValid) b.node.destroy(); } catch (e0) { /* ignore */ }
      try { if (ent.__coopIceBloomNode && ent.__coopIceBloomNode.isValid) ent.__coopIceBloomNode.destroy(); } catch (e0) { /* ignore */ }
      ent.__coopIceBloomNode = null; pushLog('buff', 'guest icebloom remove id=' + (ent.__netId || '?'));
    }
  } catch (e) { pushWarn('guest icebloom: ' + (e && e.message || e)); }
}
function guestPlantFoodVisualStart(ent) {
  try {
    if (!ent || !ent.node || !ent.node.isValid || ent.__coopFooding) return;
    ent.__coopFooding = true;
    try { ent.parentBeforeFood = ent.node.parent; } catch (e) { /* ignore */ }
    try { if (ent.SpawnAnming && ent.SpawnAnming.stop) ent.SpawnAnming.stop(); } catch (e) { /* ignore */ }
    try { if (ent.body) { ent.body.position = new cc.Vec3(0, 0, 0); ent.body.scale = new cc.Vec3(1, 1, 1); } } catch (e) { /* ignore */ }
    const ccx = getCC();
    let light = null;
    try {
      const prefab = M.Particle && M.Particle.foodLight ? M.Particle.foodLight() : null;
      if (prefab) {
        light = ccx.instantiate(prefab);
        const lower = (ent.inLnC && ent.inLnC.particleLowerPoint) || (ent.foodParent) || ent.node.parent;
        light.parent = lower; try { light.setPosition(0, 0, 0); } catch (e) { /* ignore */ }
        let ad = null;
        try { ad = coopArmatureComp(light); } catch (e) { ad = null; }
        if (ad && ad.playAnimation) ad.playAnimation('Start', 1);
        try { const s = ent.inLnC && ent.inLnC.FoodLinkTile; if (s && s.foodLightColor && ad) ad.color = s.foodLightColor; } catch (e) { /* ignore */ }
        ent.foodLightParticle = light;
      }
    } catch (e) { /* ignore */ }
    const layer = ent.foodParent || (ent.inLane && ent.inLane.foodPlantLayer) || ent.node.parent;
    try { if (ent.body && layer && ent.body.parent !== layer) ent.body.setParent(layer, true); } catch (e) { /* ignore */ }
    try { ent.fooding = true; ent.hurting = 60; } catch (e) { /* ignore */ }
    pushLog('foodfx', 'guest food visual start id=' + (ent.__netId || '?') + ' type=' + (ent.Plant_Type || ''));
  } catch (e) { pushWarn('guestPlantFoodVisualStart: ' + (e && e.message || e)); }
}
function guestPlantFoodVisualEnd(ent) {
  try {
    if (!ent || !ent.__coopFooding) return;
    ent.__coopFooding = false;
    const lp = ent.foodLightParticle;
    if (lp && lp.isValid) {
      try {
        const ccx = getCC();
        const ad = coopArmatureComp(lp);
        if (ad && ad.playAnimation) ad.playAnimation('End', 1);
      } catch (e) { /* ignore */ }
      try { setTimeout(() => { try { if (lp.isValid) lp.destroy(); } catch (e) { /* ignore */ } }, 320); } catch (e) { /* ignore */ }
    }
    try { ent.foodLightParticle = null; } catch (e) { /* ignore */ }
    try { if (ent.body && ent.node && ent.node.isValid) { ent.body.setParent(ent.node, true); ent.body.position = new cc.Vec3(0, 0, 0); } } catch (e) { /* ignore */ }
    try { ent.fooding = false; ent.hurting = 60; } catch (e) { /* ignore */ }
    pushLog('foodfx', 'guest food visual end id=' + (ent.__netId || '?') + ' type=' + (ent.Plant_Type || ''));
  } catch (e) { pushWarn('guestPlantFoodVisualEnd: ' + (e && e.message || e)); }
}
// Round 32: play the exact host death clip/speed on a plant mirror and keep it until the host
// fires its own death-complete event (PlayDeathParticle -> node.destroy on the host).
function guestPlayPlantDeathAnim(ent, fx) {
  try {
    if (!ent || !ent.node || !ent.node.isValid) return false;
    const an = String(fx && fx.anim || '');
    ent.__coopPlantDying = true;
    ent.__coopPlantDeathAnim = an;
    ent.__coopHoldUntil = Date.now() + Math.max(1500, Number(fx && fx.maxHoldMs) || 6000);
    ent.__coopHoldAnimUntil = ent.__coopHoldUntil;
    ent.__coopVx = 0; ent.__coopVy = 0;
    if (!an) return true;
    const speed = Number(fx && fx.speed) || 1;
    ent.__coopAnim = an; ent.__coopHostAnimActive = false; ent.__coopAnimLoop = false;
    let played = false;
    try {
      const ctrl = ent.anmControl;
      if (ctrl && typeof ctrl.playAnimation === 'function') {
        try { if (ctrl.db) ctrl.db.timeScale = speed; } catch (e0) { /* ignore */ }
        try { ctrl.timeScale = speed; } catch (e0) { /* ignore */ }
        ctrl.playAnimation(an, 1, 0, speed);
        played = true;
      }
    } catch (e1) { played = false; }
    if (!played) {
      try { if (ent.db) ent.db.timeScale = speed; if (ent.db && typeof ent.db.playAnimation === 'function') { ent.db.playAnimation(an, 1); played = true; } } catch (e2) { /* ignore */ }
    }
    pushLog('plantdeath', 'guest plant death anim id=' + (fx && fx.id) + ' anim=' + an + ' speed=' + speed + ' played=' + played);
    return played;
  } catch (e) { pushWarn('guestPlayPlantDeathAnim: ' + (e && e.message || e)); return false; }
}
// Round 35: dropped head / broken arm / thrown armor are host-simulated commonShot nodes.
// The host now broadcasts every live part drop transform in snapshot.partDrops; the guest
// mirrors them as plain prefab nodes that follow the host (no frozen commonShot physics, no
// floating heads/limbs left at the spawn point). Native guest drop calls below are still used
// only for their state side effects (hide head/arm, remove armor, sounds/hooks); their own
// commonShot spawn is suppressed via a temporary ent.drop no-op.
function rememberPartDropPrefab(pf) {
  try {
    if (!pf) return null;
    const id = String(pf.uuid || pf._uuid || ''); if (!id) return pf;
    if (!co._partDropPrefabs) co._partDropPrefabs = {};
    co._partDropPrefabs[id] = pf; return pf;
  } catch (e) { return pf; }
}
function guestApplyPartDropAlpha(node, a) {
  try {
    if (!node || !node.isValid || a == null || !Number.isFinite(Number(a))) return;
    const ccx = getCC(); const al = Math.max(0, Math.min(1, Number(a))); const target = Math.round(255 * al);
    walkDropComponents(node, (c) => {
      const cls = String((c && (c.__classname__ || (c.constructor && c.constructor.name))) || '');
      if (/UIOpacity/i.test(cls) && c.opacity != null) { if (Math.round(Number(c.opacity)) !== target) c.opacity = target; }
      const col = c && c.color;
      if (col && typeof col === 'object' && col.a != null && Math.round(Number(col.a)) !== target && (/ArmatureDisplay/i.test(cls) || (typeof c.armature === 'function'))) {
        try { const nc = col.clone ? col.clone() : new ccx.Color(col.r, col.g, col.b, col.a); nc.a = target; c.color = nc; } catch (e0) { /* ignore */ }
      }
    });
  } catch (e) { /* ignore */ }
}
function nowMsNow() { return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(); }
function guestApplyPartDropSample(node, smp) {
  try {
    const ccx = getCC();
    node.setWorldPosition(new ccx.Vec3(Number(smp.x) || 0, Number(smp.y) || 0, Number(smp.z) || 0));
    try { node.angle = Number(smp.rot) || 0; } catch (e0) { /* ignore */ }
    node.setWorldScale(new ccx.Vec3(Number(smp.sx) || 1, Number(smp.sy) || 1, 1));
    if (smp.a != null) guestApplyPartDropAlpha(node, smp.a);
  } catch (e) { /* ignore */ }
}
function guestCreatePartDropNode(ent) {
  if (!ent || ent.loading) return;
  ent.loading = true;
  const finish = (prefab) => {
    ent.loading = false;
    try {
      if (!prefab || !co._partDrops || co._partDrops.get(ent.id) !== ent || ent.node) return;
      const ccx = getCC(); const node = ccx.instantiate(prefab);
      let parent = null;
      try { parent = guestResolveFxParent(ent.parent); } catch (e0) { parent = null; }
      if (!parent) { try { const lane = M.Square.getLane(Number(ent.l) | 0); parent = lane && (lane.prjLayer || lane.zombieLayer); } catch (e0) { parent = null; } }
      if (!parent) { try { parent = ccx.find('Canvas/LawnCommon') || ccx.find('Canvas'); } catch (e0) { parent = null; } }
      if (!parent) { try { node.destroy(); } catch (e0) { /* ignore */ } return; }
      // Freeze every guest-side commonShot (root or nested prefab child): only host samples
      // drive this visual. String getComponent can miss inherited/subclass components, so walk
      // the node tree's components by class name as well.
      try { const cs = node.getComponent && node.getComponent('commonShot'); if (cs) { cs.enabled = false; } } catch (e0) { /* ignore */ }
      try { walkDropComponents(node, (c) => { const cls = String((c && (c.__classname__ || (c.constructor && c.constructor.name))) || ''); if (/commonShot/i.test(cls) && c.enabled) c.enabled = false; }); } catch (e0) { /* ignore */ }
      node.parent = parent;
      // Same layer fix as adopted native drops: inherit the lane layer so the camera renders it.
      try { node.layer = parent.layer; } catch (e0) { /* ignore */ }
      ent.node = node;
      const smp = ent.latest || ent.to || { x: 0, y: 0, rot: 0, sx: 1, sy: 1 };
      // A pending drop whose prefab loaded after the host node was already gone still gets a
      // full 420ms visible/fade cycle from the moment its node actually exists.
      if (ent.pendingRemove || ent.removingAt) {
        ent.pendingRemove = false; ent.removingAt = nowMsNow(); ent.removeDur = 420; ent.removeFrom = 1;
        ent.from = smp; ent.to = smp; ent._cur = smp; guestApplyPartDropSample(node, { ...smp, a: 1 });
        ent.alpha = 1; return;
      }
      ent.from = smp; ent.to = smp; ent._cur = smp;
      guestApplyPartDropSample(node, smp);
    } catch (e0) { /* ignore */ }
  };
  let pf = null;
  try { pf = (co._partDropPrefabs && ent.uuid && co._partDropPrefabs[ent.uuid]) || null; } catch (e0) { pf = null; }
  if (!pf) { try { const am = getCC().assetManager; if (am && am.assets && ent.uuid) pf = am.assets.get(ent.uuid) || null; } catch (e0) { pf = null; } }
  if (pf) { finish(pf); return; }
  if (!ent.uuid) { ent.loading = false; return; }
  try { getCC().assetManager.loadAny({ uuid: ent.uuid }, (err, asset) => { ent.loading = false; if (!err && asset) finish(asset); }); } catch (e0) { ent.loading = false; }
}
function adoptGuestNativePart(ent, d) {
  try {
    const q = co._guestNativeParts; if (!Array.isArray(q) || !q.length || !ent) return false;
    const owner = Number(d && d.owner) || 0, kind = String(d && d.k || '');
    let idx = -1;
    for (let i = 0; i < q.length; i++) {
      const it = q[i]; if (!it || !it.node || !it.node.isValid) continue;
      if (owner && Number(it.owner) !== owner) continue;
      if (kind && String(it.kind) !== kind) continue;
      idx = i; break;
    }
    if (idx < 0) return false;
    const it = q.splice(idx, 1)[0]; const node = it.node;
    try { node.active = true; } catch (e0) { /* ignore */ }
    // Round 37 root cause: a bare cc.instantiate(prefab) kept the prefab's default layer
    // (0x40000000) while the native lane drop sits on the lane's layer (e.g. 16); the camera
    // culls the wrong layer, so the drop existed/active/moved in the tree but was never drawn.
    try { if (node.parent) node.layer = node.parent.layer; } catch (e0) { /* ignore */ }
    ent.node = node;
    const smp = ent.latest || ent.from || ent.to || { x: 0, y: 0, z: 0, rot: 0, sx: 1, sy: 1, a: 1 };
    ent.from = smp; ent.to = smp; ent._cur = smp;
    guestApplyPartDropSample(node, smp);
    pushLog('deathfx', 'guest adopted native drop id=' + ent.id + ' owner=' + it.owner + ' kind=' + it.kind);
    return true;
  } catch (e) { return false; }
}
function guestApplyPartSpawns(list) {
  try {
    if (ROLE !== 'guest' || !Array.isArray(list) || !list.length) return;
    if (!co._partDrops) co._partDrops = new Map();
    if (sceneName() !== 'inGameScene') return;
    const now = nowMsNow();
    if (!co._partSpawnSeen) co._partSpawnSeen = new Set();
    for (const d of list) {
      if (!d || d.id == null) continue;
      const sk = String(d.id);
      if (co._partSpawnSeen.has(sk)) continue;
      co._partSpawnSeen.add(sk);
      if (co._partSpawnSeen.size > 600) { const first = co._partSpawnSeen.values().next().value; co._partSpawnSeen.delete(first); }
      if (co._partDrops.has(d.id)) continue;
      const smp = { x: Number(d.x) || 0, y: Number(d.y) || 0, z: Number(d.z) || 0, rot: Number(d.rot) || 0, sx: Number(d.sx) || 1, sy: Number(d.sy) || 1, a: 1 };
      const ent = { id: d.id, node: null, loading: false, latest: smp, from: smp, to: smp, _cur: smp, t0: now, dur: 80, _sampleAt: now, parent: d.parent || null, parentKey: JSON.stringify(d.parent || null), l: null, uuid: String(d.u || ''), name: String(d.n || ''), kind: d.k, alpha: 1, removingAt: 0 };
      co._partDrops.set(d.id, ent);
      try { if (ent.parent && ent.parent.k === 'lane') ent.l = ent.parent.l; } catch (e0) { /* ignore */ }
      if (!adoptGuestNativePart(ent, d)) guestCreatePartDropNode(ent);
    }
  } catch (e) { /* ignore */ }
}
function pruneGuestNativeParts() {
  try {
    const q = co._guestNativeParts; if (!Array.isArray(q) || !q.length) return;
    const now = nowMsNow();
    for (let i = q.length - 1; i >= 0; i--) {
      const it = q[i];
      if (!it || !it.node || !it.node.isValid || now - (it.ts || 0) > 2500) {
        try { if (it && it.node && it.node.isValid) it.node.destroy(); } catch (e0) { /* ignore */ }
        q.splice(i, 1);
      }
    }
  } catch (e) { /* ignore */ }
}
function guestApplyPartDrops(list) {
  try {
    if (ROLE !== 'guest') return;
    if (!co._partDrops) co._partDrops = new Map();
    pruneGuestNativeParts();
    if (sceneName() !== 'inGameScene') {
      for (const ent of co._partDrops.values()) { try { if (ent && ent.node && ent.node.isValid) ent.node.destroy(); } catch (e0) { /* ignore */ } }
      co._partDrops.clear();
      if (Array.isArray(co._guestNativeParts)) { for (const it of co._guestNativeParts) { try { if (it && it.node && it.node.isValid) it.node.destroy(); } catch (e0) { /* ignore */ } } co._guestNativeParts.length = 0; }
      return;
    }
    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    // Finish drops whose fade-out elapsed; everything else is updated or marked removing below.
    for (const [id0, e0] of [...co._partDrops]) {
      if (e0 && e0.removingAt && now - e0.removingAt >= (e0.removeDur || 420)) {
        if (!e0.node && e0.loading) { e0.removingAt = 0; e0.pendingRemove = true; continue; }
        try { if (e0.node && e0.node.isValid) e0.node.destroy(); } catch (e00) { /* ignore */ }
        co._partDrops.delete(id0);
      }
    }
    const seen = new Set();
    for (const d of (Array.isArray(list) ? list : [])) {
      if (!d || d.id == null) continue; seen.add(d.id);
      const da = d.a != null ? Math.max(0, Math.min(1, Number(d.a))) : 1;
      const smp = { x: Number(d.x) || 0, y: Number(d.y) || 0, z: Number(d.z) || 0, rot: Number(d.rot) || 0, sx: Number(d.sx) || 1, sy: Number(d.sy) || 1, a: da };
      let ent = co._partDrops.get(d.id);
      if (!ent) {
        ent = { id: d.id, node: null, loading: false, latest: smp, from: smp, to: smp, _cur: smp, t0: now, dur: 80, _sampleAt: now, parent: d.parent || null, parentKey: JSON.stringify(d.parent || null), l: null, uuid: String(d.u || ''), name: String(d.n || ''), kind: d.k, alpha: da, removingAt: 0 };
        co._partDrops.set(d.id, ent);
        // Resolve lane from parent descriptor when possible (hostFxParentDesc lane form).
        try { if (ent.parent && ent.parent.k === 'lane') ent.l = ent.parent.l; } catch (e0) { /* ignore */ }
        guestCreatePartDropNode(ent);
      } else {
        const from = ent._cur || ent.to || smp;
        ent.latest = smp; ent.from = from; ent.to = smp; ent.alpha = da; ent.removingAt = 0;
        ent.t0 = now; ent.dur = Math.max(50, Math.min(140, now - (ent._sampleAt || now) || 80)); ent._sampleAt = now;
        ent.name = String(d.n || ent.name || ''); ent.kind = d.k || ent.kind;
        const pKey = JSON.stringify(d.parent || null);
        if (pKey !== ent.parentKey) {
          ent.parentKey = pKey; ent.parent = d.parent || null;
          try { if (ent.node && ent.node.isValid) { const np = guestResolveFxParent(ent.parent); if (np && np !== ent.node.parent) ent.node.parent = np; } } catch (e0) { /* ignore */ }
        }
      }
    }
    for (const [id, ent] of [...co._partDrops]) {
      if (seen.has(id)) continue;
      if (!ent || ent.removingAt) continue;
      // Round 36: host snapshots drop a part as soon as the host node is inactive/destroyed.
      // Instead of popping the guest visual out, fade it over 420ms (and honour host alpha
      // while alive) so heads/arms/armor do not vanish abruptly; if the host itself fades
      // (partDrops.a) that value is applied directly during the live samples.
      if (!ent.node && ent.loading) { ent.pendingRemove = true; continue; }
      ent.removingAt = now; ent.removeDur = 420; ent.removeFrom = ent.alpha != null ? ent.alpha : 1;
      if (!ent.node) { try { guestCreatePartDropNode(ent); } catch (e0) { /* ignore */ } }
    }
  } catch (e) { /* ignore */ }
}
function smoothPartDropMirrors() {
  try {
    if (ROLE !== 'guest' || !co._partDrops || !co._partDrops.size) return;
    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    for (const ent of co._partDrops.values()) {
      const node = ent && ent.node; if (!node || !node.isValid) continue;
      const a = ent.from || ent.to || ent.latest; const b = ent.to || ent.from || ent.latest; if (!a || !b) continue;
      const k = ent.dur > 0 ? Math.max(0, Math.min(1, (now - (ent.t0 || 0)) / ent.dur)) : 1;
      const smp = { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: (a.z || 0) + ((b.z || 0) - (a.z || 0)) * k, rot: a.rot + (b.rot - a.rot) * k, sx: a.sx + (b.sx - a.sx) * k, sy: a.sy + (b.sy - a.sy) * k, a: ent.alpha != null ? ent.alpha : 1 };
      if (ent.removingAt) {
        const rk = Math.max(0, Math.min(1, (now - ent.removingAt) / (ent.removeDur || 420)));
        smp.a = (ent.removeFrom != null ? ent.removeFrom : 1) * (1 - rk);
        if (rk >= 1) { try { if (node.isValid) node.destroy(); } catch (e0) { /* ignore */ } try { co._partDrops.delete(ent.id); } catch (e0) { /* ignore */ } continue; }
      }
      ent._cur = smp;
      guestApplyPartDropSample(node, smp);
    }
  } catch (e) { /* ignore */ }
}
function guestDropZombieHead(ent, dir) {
  try {
    if (!ent || !ent.node || !ent.node.isValid) return false;
    if (!ent.haveHead || !ent.zombieHead) return false;
    try { rememberPartDropPrefab(ent.zombieHead); } catch (e0) { /* ignore */ }
    try { if (Array.isArray(ent.armors) && ent.armors.length) { for (const a of ent.armors.concat()) { if (a && a.node && a.node.isValid) { try { a.node.destroy(); } catch (e0) { /* ignore */ } } } } ent.armors = []; } catch (e0) { /* ignore */ }
    const origThrow = ent.throwAllArmors;
    ent.throwAllArmors = function () { };
    try {
      ent.dropHead(dir);
      try { if (ent.body && ent.body.showHead) ent.body.showHead(false); } catch (e0) { /* ignore */ }
      pushLog('deathfx', 'guest dropHead id=' + (ent.__netId || '?'));
      return true;
    } finally {
      try { delete ent.throwAllArmors; } catch (e0) { /* ignore */ } if (typeof origThrow === 'function') ent.throwAllArmors = origThrow;
    }
  } catch (e) { pushWarn('guestDropZombieHead: ' + (e && e.message || e)); return false; }
}
function guestDropZombieArm(ent, dir) {
  try {
    if (!ent || !ent.node || !ent.node.isValid) return false;
    try { if (ent.zombieArm) rememberPartDropPrefab(ent.zombieArm); } catch (e0) { /* ignore */ }
    if (!ent.haveArm || !ent.zombieArm) { try { if (ent.body && ent.body.showArm) ent.body.showArm(false); ent.haveArm = false; } catch (e0) { /* ignore */ } return false; }
    try {
      ent.breakArm(dir);
      pushLog('deathfx', 'guest breakArm id=' + (ent.__netId || '?'));
      return true;
    } catch (e) { pushWarn('guestDropZombieArm: ' + (e && e.message || e)); return false; }
  } catch (e) { pushWarn('guestDropZombieArm: ' + (e && e.message || e)); return false; }
}
function updatePlantMirror(ent, p) {
  // Round 36: use snapshot velocity + 60Hz interpolation for moving mirror plants (Potato Mine
  // Plant Food 'Flying' children, etc.) instead of teleporting them every 83ms snapshot.
  try { ent.__coopSmooth = true; captureMirrorSnapVel(ent, p.x, p.y, false); updateCharacterPosSmooth(ent, p.x, p.y, null, 520); } catch (e0) { updateCharacterPos(ent, p.x, p.y, null); }
  try { if (p.hp != null && ent.health !== p.hp) ent.health = p.hp; } catch { /* ignore */ }
  // Round 27: mirror Plant.food() visuals (food light particle, body lift/reparent, food animation).
  // Guest Plant.update is frozen, so transitions are driven by the host's snapshot `food` flag.
  try {
    const wantFood = !!p.food;
    if (wantFood && !ent.__coopFooding) guestPlantFoodVisualStart(ent);
    else if (!wantFood && ent.__coopFooding) guestPlantFoodVisualEnd(ent);
  } catch (e) { /* ignore */ }
  // Round 32: mirror host plant state that native DB events would normally apply on the guest
  // (Wall-nut Plant Food armor upgrade, hurt stage, potato mine grown/activated/countdown).
  // Each field is guarded separately: some native fields are getter-only (armorToughness) and a
  // single throw here used to abort the whole state sync (including armorStage / ArmorSlots).
  try { if (p.foodable != null) ent.foodable = !!p.foodable; } catch (e) { /* ignore */ }
  try { if (p.armorHealth != null && Number(ent.armorHealth) !== Number(p.armorHealth)) ent.armorHealth = Number(p.armorHealth); } catch (e) { /* ignore */ }
  try { if (p.hurtStage != null) ent.hurtStage = Number(p.hurtStage); } catch (e) { /* ignore */ }
  try { if (p.grown != null) ent.grown = !!p.grown; } catch (e) { /* ignore */ }
  try { if (p.activated != null) ent.activated = !!p.activated; } catch (e) { /* ignore */ }
  try { if (p.growthCountdown != null) ent.growthCountdown_ = Number(p.growthCountdown); } catch (e) { /* ignore */ }
  try {
    if (p.armorStage != null) {
      const wantStage = Number(p.armorStage);
      if (Number(ent.armorStage) !== wantStage) {
        if (typeof ent.setArmor === 'function') {
          ent.armorStage = wantStage;
          ent.setArmor(wantStage);
          pushLog('plant', 'guest armor stage=' + wantStage + ' id=' + (p.id != null ? p.id : '?'));
        } else {
          ent.armorStage = wantStage;
          pushWarn('guest mirror has no setArmor() for armorStage=' + wantStage);
        }
      }
    }
  } catch (e) { pushWarn('guest setArmor: ' + (e && e.message || e)); }
  // Round 33 extra generic state (slot-driven plant counters): apply after armor/food visuals.
  try { if (p.headCount != null && Number(ent.headCount) !== Number(p.headCount)) ent.headCount = Number(p.headCount); } catch (e) { /* ignore */ }
  try { if (p.upgraded != null && ent.upgraded !== !!p.upgraded) ent.upgraded = !!p.upgraded; } catch (e) { /* ignore */ }
  try { if (p.inMouth != null && ent.inMouthAmount !== Number(p.inMouth)) ent.inMouthAmount = Number(p.inMouth); } catch (e) { /* ignore */ }
  try { if (p.leftBounce != null && Number(ent.leftBounceTime) !== Number(p.leftBounce)) ent.leftBounceTime = Number(p.leftBounce); } catch (e) { /* ignore */ }
  try { if (p.spikeLeft != null && Number(ent.spikeLeft) !== Number(p.spikeLeft)) ent.spikeLeft = Number(p.spikeLeft); } catch (e) { /* ignore */ }
  try { if (p.pinLeft != null && Number(ent.leftPinCount) !== Number(p.pinLeft)) ent.leftPinCount = Number(p.pinLeft); } catch (e) { /* ignore */ }
  try { if (p.cos != null && ent.anmControl && ent.anmControl.currentCos !== Number(p.cos) && typeof ent.anmControl.switchCostume === 'function') ent.anmControl.switchCostume(Number(p.cos)); } catch (e) { /* ignore */ }
  // Round 33: generic plant material/color state (all plant subclasses): assign the same fields
  // Plant.shouldMaterial/shouldColor read, rebuild native material, then apply exact host body color.
  try {
    for (const [k, v] of [['hurting', p.hurt], ['PlanternHidden', p.plantern], ['countDownInvincibleGlitter', p.glitter], ['_cdScaleByPlantCD', p.cdScale], ['extraHolo', p.holo], ['highRedCD', p.highRedCD], ['evolvableCD', p.evolve], ['fooded', p.fooded], ['chidden', p.chidden], ['resting', p.resting], ['showPlantType', p.showType], ['LifeCD', p.lifeCD]]) {
      if (v !== undefined && v !== null) { try { ent[k] = v; } catch (e) { /* ignore */ } }
    }
    // Round 35: Plant.addColor is a COLOR (highLight shader vec4 uniform addColor), never a
    // scalar. Assigning 0 (Number(Color) is NaN -> 0 in the old snapshot) passed a bare number
    // to setUniform for a vec4, corrupting the uniform block and rendering every guest plant
    // as a pure black silhouette once shouldMaterial() ran. Keep it a cc.Color exactly like host.
    try {
      const ac = p.addColor; const ccx = getCC();
      if (Array.isArray(ac) && ac.length >= 3) ent.addColor = new ccx.Color(Number(ac[0]) || 0, Number(ac[1]) || 0, Number(ac[2]) || 0, ac.length > 3 ? (Number(ac[3]) || 255) : 255);
      else if (ac && typeof ac === 'object' && ac.r != null) ent.addColor = new ccx.Color(Number(ac.r) || 0, Number(ac.g) || 0, Number(ac.b) || 0, Number(ac.a) || 255);
    } catch (e) { /* ignore */ }
    let matOk = false;
    try { if (typeof ent.shouldMaterial === 'function') { ent.shouldMaterial(); matOk = true; } } catch (e) { /* ignore */ }
    try { if (typeof ent.shouldColor === 'function') { ent.shouldColor(); } } catch (e) { /* ignore */ }
    // Round 35: apply the host's real render colors (bodyPartsDB[i].color, NOT part.db.color)
    // after shouldColor(), so subclass baseColor / hurt / iceblock tints match exactly.
    try {
      const parts = (ent.anmControl && ent.anmControl.bodyPartsDB) || [];
      if (Array.isArray(p.partCols) && p.partCols.length === parts.length) {
        const ccx = getCC();
        for (let i = 0; i < parts.length; i++) {
          const pc = p.partCols[i]; const part = parts[i];
          if (part && Array.isArray(pc) && pc.length >= 3) part.color = new ccx.Color(Number(pc[0]) || 0, Number(pc[1]) || 0, Number(pc[2]) || 0, pc.length > 3 ? (Number(pc[3]) || 0) : 255);
        }
      }
    } catch (e) { /* ignore */ }
  } catch (e) { /* ignore */ }
  try { if (p.mint != null) guestSyncPlantMint(ent, p.mint); if (p.shield != null) guestSyncPlantShield(ent, p.shield); } catch (e) { /* ignore */ }
  if (!ent.__coopPlantDying) { applyAnimEx(ent, p.anim, p.animT); guestApplySlotState(ent, p.slots); guestApplyChildState(ent, p.children); }
}
async function spawnZombieMirror(z) {
  let type = z.type || 'basic';
  const l = Math.max(0, Math.min(4, z.l | 0));
  const col = Math.max(0, Math.min(8, Number.isFinite(z.c) ? z.c : 8));
  const lnc = M.Square.getLnC(l, col) || M.Square.getLnC(l, 8);
  if (!lnc) throw new Error('no LnC for lane ' + l);
  let arr = null, lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      arr = await lnc.SpawnZombieByZombieType(type, undefined, false, 0.5);
      const cand = Array.isArray(arr) ? arr[0] : arr;
      if (cand && cand.node && cand.node.isValid) break;
      lastErr = new Error('SpawnZombieByZombieType returned none for ' + type);
      arr = null;
    } catch (e) { lastErr = e; arr = null; }
    if (attempt < 2) await sleep(70 + attempt * 90);
  }
  const ent = arr ? (Array.isArray(arr) ? arr[0] : arr) : null;
  if (!ent) {
    // Round 20: never silently substitute 'basic' for a different zombie type (host mummy /
    // conehead turning into a basic zombie on the guest). Skip & retry later instead.
    throw lastErr || new Error('SpawnZombieByZombieType returned none for ' + type);
  }
  ent.__coopMirror = true; ent.__coopMirrorKind = 'zombie'; ent.__netId = z.id; ent.__coopType = type;
  try { rememberPartDropPrefab(ent.zombieHead); rememberPartDropPrefab(ent.zombieArm); for (const a0 of (ent.armors || [])) { if (a0 && a0.armorDROP) rememberPartDropPrefab(a0.armorDROP); } } catch (e0) { /* ignore */ }
  // Round 29: native CharacterManager.playZombieGroan reads z.groanSound.length / z.groanAudioNames.length;
  // SpawnZombieByZombieType on some variants left them null, throwing inside the Cocos update loop.
  try { if (!Array.isArray(ent.groanSound)) ent.groanSound = []; if (!Array.isArray(ent.groanAudioNames)) ent.groanAudioNames = []; } catch (e) { /* ignore */ }
  // Guest mirrors are visual-only: native DragonBones events such as "fall" call
  // Character.soundEventListener -> this.inLnC.getSquareType(), which throws when a mirror
  // entity has no registered lane (page errors / unstable guest). Silence animation events.
  silenceMirrorDb(ent);
  try { ent.unscheduleAllCallbacks?.(); } catch { /* ignore */ }
  // Round 17: a wave can spawn the same base Zombie_Type with StartingArmors (cone/bucket...).
  // Snapshot now carries the armor ids; recreate the missing armor visuals before syncing health.
  if (Array.isArray(z.armors) && z.armors.length && typeof ent.addArmor === 'function') {
    ent.__coopArmorSig = z.armors.map(a => String(a && a.id)).join('|');
    // Round 33: SpawnZombieByZombieType may already build StartingArmors (e.g. mummy_armor2).
    // Add only missing armor ids; previously every armor zombie mirror got a duplicate armor.
    let have = [];
    try { have = (Array.isArray(ent.armors) ? ent.armors : []).map(a => String(armorAliasOf(a && (a.ID != null ? a.ID : a.Zombie_Armor_Type)))); } catch (e0) { have = []; }
    for (const a of [...z.armors].reverse()) {
      if (a && a.id != null && have.includes(String(a.id))) continue;
      try { const p = ent.addArmor(String(a.id), true); if (p && typeof p.then === 'function') await p; } catch (e) { /* ignore */ }
    }
  }
  updateZombieMirror(ent, z);
  return ent;
}
function updateZombieMirror(ent, z) {
  try { ent.__coopHostDead = !!z.dead; } catch { /* ignore */ }
  if (z.dead) {
    try {
      if (Array.isArray(ent.armors) && ent.armors.length) {
        // Host throwAllArmors() destroyed/removed the armor on death; never leave the bucket
        // floating on a guest dying mirror.
        for (const a of ent.armors.concat()) { if (a && a.node && a.node.isValid) { try { a.node.destroy(); } catch (e) { /* ignore */ } } }
        ent.armors = [];
      }
    } catch (e) { /* ignore */ }
  }
  updateCharacterPosSmooth(ent, z.x, z.y, z.ht != null ? z.ht : 0);
  captureMirrorSnapVel(ent, z.x, z.y, !!z.dead);
  if (!z.dead) { try { if (z.hp != null && ent.health !== z.hp) ent.health = z.hp; } catch { /* ignore */ } }
  try {
    if (ent.reversed !== !!z.rev) ent.reversed = !!z.rev;
  } catch { /* ignore */ }
  try {
    if (z.hyp && ent.hypnotized !== true) ent.hypnotized = true;
    else if (!z.hyp && ent.hypnotized === true) ent.hypnotized = false;
  } catch { /* ignore */ }
  try {
    if (Array.isArray(z.armors)) {
      const want = z.armors; const cur = Array.isArray(ent.armors) ? ent.armors : [];
      const norm = (v) => String(v == null ? '' : v);
      const same = cur.length === want.length && want.every((a, i) => cur[i] && norm(armorAliasOf(cur[i].ID)) === norm(a.id));
      const sig = want.map(a => norm(a.id)).join('|');
      if (!same) {
        if (ent.__coopArmorSig !== sig && typeof ent.addArmor === 'function') {
          ent.__coopArmorSig = sig;
          // Round 28: NEVER call native ent.throwAllArmors() on a guest mirror. It spawns native
          // dropped-armor nodes (cone/bucket) in the lane that fly/fade with the host-side drop
          // tween; guest mirrors don't run that logic, so those hats stayed floating on the lawn
          // after armor broke/died. Just destroy the old mirror armor nodes and re-add wanted ones.
          try { for (const a of cur) { if (a && a.node && a.node.isValid) { try { a.node.destroy(); } catch (e) { /* ignore */ } } } } catch (e) { /* ignore */ }
          try { ent.armors = []; } catch (e) { /* ignore */ }
          for (const a of [...want].reverse()) {
            if (!a.id) continue;
            try { const p = ent.addArmor(norm(a.id), true); if (p && typeof p.catch === 'function') p.catch(() => {}); } catch (e) { /* ignore */ }
          }
        }
      } else {
        for (let i = 0; i < want.length; i++) {
          const ar = cur[i], wa = want[i]; if (!ar || wa.hp == null) continue;
          const prevHp = ar.health;
          if (ar.health !== wa.hp) ar.health = wa.hp;
          if (wa.hurt != null) ar.hurting = Number(wa.hurt) || 0;
          // Round 33: Armor.stage is derived from health and its visual is `Broken<stage>`; the
          // frozen guest never runs Armor.update/dealDamage, so refresh native display/material.
          const prevStage = ar.stage;
          if (ar.health !== prevHp) { try { if (ar.setDisplay) ar.setDisplay(); } catch (e) { /* ignore */ } }
          if (ar.stage !== prevStage) { try { if (ar.setDisplay) ar.setDisplay(); } catch (e) { /* ignore */ } }
          try { if (ar.shouldMaterial) ar.shouldMaterial(); } catch (e) { /* ignore */ }
          try { if (ar.shouldColor) ar.shouldColor(); } catch (e) { /* ignore */ }
        }
      }
    } else if (Array.isArray(z.armor) && Array.isArray(ent.armors)) {
      for (let i = 0; i < z.armor.length && i < ent.armors.length; i++) {
        if (ent.armors[i] && ent.armors[i].health !== z.armor[i]) ent.armors[i].health = z.armor[i];
      }
    }
  } catch { /* ignore */ }
  try { if (ent.correctDepth) ent.correctDepth(1000); } catch { /* ignore */ }
  // Round 5: hit reaction flash (host Zombie.hurting decays each frame; guest never updates it).
  try { if (z.hurt != null && Math.abs((ent.hurting || 0) - z.hurt) > 1) ent.hurting = z.hurt; } catch { /* ignore */ }
  // Round 23: mirror Snow powerup freeze/chill (host authoritative timers; the guest zombie
  // update doesn't run while frozen, so apply the ice trap / colour here each snapshot).
  {
    const wantF = Number(z.freeze) || 0, wantC = Number(z.chill) || 0;
    const prevF = Number(ent.freeze) || 0, prevC = Number(ent.chill) || 0;
    try { ent.freeze = wantF; ent.chill = wantC; } catch { /* ignore */ }
    // Round 34: native setFreeze/setChill call onChill/onFrozen/_onStunned on subclasses
    // (e.g. extinguish fire, interrupt mech attacks, camel team freeze). Guest writes the
    // authoritative timers directly, so replay those state transitions once per change.
    try {
      if (wantF > 0 && (prevF <= 0 || Math.abs(prevF - wantF) > 0.25)) {
        if (typeof ent.onChill === 'function') ent.onChill(wantC || wantF);
        if (typeof ent.onFrozen === 'function') ent.onFrozen(wantF);
        if (typeof ent._onStunned === 'function') ent._onStunned(wantF);
      } else if (wantC > 0 && prevC <= 0 && wantF <= 0 && typeof ent.onChill === 'function') {
        ent.onChill(wantC);
      }
    } catch (e0) { /* subclass side effect must not break sync */ }
    if (wantF > 0 && !ent.icebloom_block && !ent.icetrapDB && typeof ent.dealFreeze === 'function') {
      try { ent.dealFreeze(0); } catch { /* ignore */ }
    } else if (wantF <= 0 && ent.icetrapDB) {
      try { ent.icetrapDB.playAnimation('Die', 1); } catch { /* ignore */ }
      try { ent.icetrapDB = null; } catch { /* ignore */ }
    } else if (wantF > 0 && ent.icetrapDB && ent.icetrapDB.node) {
      try { ent.icetrapDB.node.setWorldPosition(ent.shadeWorldPosition.toVec3()); } catch { /* ignore */ }
    }
    try { if (ent.shouldColor) ent.shouldColor(); } catch { /* ignore */ }
  }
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
      if (Array.isArray(z.col) && z.col.length >= 3) {
        // Round 33: exact host body color (chili-bean green tween, hypnosis tint, iceblock alpha,
        // dead reset) — all native color effects on every zombie subclass are mirrored verbatim.
        db.color = new cc.Color(Number(z.col[0]) || 0, Number(z.col[1]) || 0, Number(z.col[2]) || 0, z.col.length > 3 ? (Number(z.col[3]) || 0) : 255);
      } else {
        const x = ent.worldPositionX ?? z.x;
        const hidden = !ent.displayed && ent.hiddenWhenTooFar && (x > 1200 || x < -200);
        if (hidden) db.color = new cc.Color(255, 255, 255, 0);
        else if (ent.coloredWhenHypnotized && ent.hypnotized) db.color = new cc.Color(150, 255, 150, 255);
        else if (ent.chilibeanPoisoning) db.color = new cc.Color(140, 235, 140, 255);
        else db.color = new cc.Color(255, 255, 255, 255);
      }
    }
  } catch { /* ignore */ }
  // Round 32: mirror head/arm visibility and Plant Food carrying state. The host's
  // body.showHead/showArm and shouldMaterial('plantfood' uniform) drive the visible head/arm
  // and green pulsing glow; guest mirrors normally never run those because they are frozen.
  try {
    if (z.head != null && ent.haveHead !== !!z.head) ent.haveHead = !!z.head;
    if (z.arm != null && ent.haveArm !== !!z.arm) ent.haveArm = !!z.arm;
    if (ent.body && ent.body.showHead && !ent.__coopZombieDying && !ent.__coopDeathPending) { try { ent.body.showHead(!!z.head); } catch (e) { /* ignore */ } }
    if (ent.body && ent.body.showArm) { try { ent.body.showArm(!!z.arm); } catch (e) { /* ignore */ } }
    if (z.pf != null) ent.havePlantfood = !!z.pf;
    if (z.sun != null) ent.haveSun = z.sun ? Math.max(1, Number(ent.haveSun) || 1) : 0;
    if (z.green != null) ent.chilibeanPoisoning = !!z.green;
    if (z.stun != null) ent.stunned = Number(z.stun) || 0;
    if (z.butter != null) ent.butterStun = Number(z.butter) || 0;
    if (z.scale != null) ent.scale = Number(z.scale) || 1;
    // Round 33: generic visual/buff fields consumed by native Zombie.shouldMaterial / shouldColor
    // and Armor.shouldMaterial. They cover every zombie subclass (perfume, darkmatter, poison,
    // potion speed/toughness/invisibility, warning glow, oldest, glittering, spore shroom,
    // teleport color, chili/honey/gum, butter face) without per-zombie code.
    // Write backing fields directly: native setters for perfume/potionSpeedLevel/
    // potionToughnessLevel spawn particles or scale tweens, and `poisoned` is getter-only.
    for (const [k, v] of [['_perfume', z.perfume ? 1 : 0], ['darkmatter', z.dark], ['warningCD', z.warn], ['oldestCD', z.oldest], ['_potionSpeedLevel', z.pSpeed], ['_potionToughnessLevel', z.pTough], ['potionInvisible', z.invis], ['glittering', z.glitter], ['CarriedSporeShroom', z.spore], ['teleporting', z.tele], ['teleport_Color', z.teleColor], ['TotalRGB', z.totalRgb], ['chiliStun', z.chiliStun], ['displayedStuck', z.stuck]]) {
      if (v !== undefined && v !== null) { try { ent[k] = v; } catch (e) { /* getter-only or absent */ } }
    }
    try {
      if (z.poisoned != null) ent._poison_stacked = z.poisoned ? [{ isValid: () => true }] : [];
    } catch (e) { /* ignore */ }
    try {
      if (z.ice != null) {
        if (z.ice) {
          let tomb = null;
          try { if (z.iceId != null) { const te = mirror.tombs.get(z.iceId); tomb = te && te.entity && te.entity.node && te.entity.node.isValid ? te.entity : null; } } catch (e0) { tomb = null; }
          if (tomb) {
            if (ent._iceblock !== tomb) { try { ent.iceblock = tomb; } catch (e0) { ent._iceblock = tomb; } }
            try { if (z.iceHp != null && tomb.health != null && Number(tomb.health) !== Number(z.iceHp)) tomb.health = Number(z.iceHp); } catch (e0) { /* ignore */ }
          } else if (!ent._iceblock) {
            ent._iceblock = { dead: false, isIce: true };
          }
        } else if (ent._iceblock) {
          try { ent.iceblock = null; } catch (e0) { try { ent._iceblock = null; } catch (e2) { /* ignore */ } }
        }
      }
    } catch (e) { /* ignore */ }
    if (z.butter != null) { try { ent.butterStun = Number(z.butter) || 0; if (ent.butterFace && ent.butterFace.node) ent.butterFace.node.active = ent.butterStun > 0; } catch (e) { /* ignore */ } }
    if (z.green != null) ent.chilibeanPoisoning = !!z.green;
    // Round 34: after the generic field loop (never let it overwrite the component with a bool).
    if (z.iceBloom != null) { try { guestSyncZombieIceBloom(ent, z.iceBloom); } catch (e) { /* ignore */ } }
    try { if (ent.icebloom_block && ent.icebloom_block.zombie && typeof ent.icebloom_block.characterUpdate === 'function') ent.icebloom_block.characterUpdate(0); } catch (e) { /* ignore */ }
    // Round 34: Gum is an independent Character entity (_gum); recreate it with the same prefab
    // uuid + base/mult and follow native health stages/position without running host logic.
    try {
      if (z.gum != null) {
        if (z.gum) {
          let g = ent._gum || null;
          if (!g && typeof ent.gumOn === 'function') {
            let prefab = co._gumPrefab || null;
            const uuid = z.gumUuid || co._gumUuid || '';
            if (!prefab) { try { if (uuid) prefab = getCC().assetManager.assets.get(uuid) || null; } catch (e0) { prefab = null; } }
            if (prefab) {
              co._gumPrefab = prefab; co._gumUuid = uuid;
              try { ent.gumOn(prefab, Number(z.gumBase) || 1000, Number(z.gumMult) || 1); g = ent._gum || null; pushLog('gum', 'guest gum create id=' + (ent.__netId || '?')); } catch (e0) { pushWarn('guest gum create: ' + (e0 && e0.message || e0)); }
            } else if (uuid && !co._gumLoading && !ent.__coopGumLoadTried) {
              ent.__coopGumLoadTried = true; co._gumLoading = true;
              try { getCC().assetManager.loadAny({ uuid }, (err, asset) => { co._gumLoading = false; if (!err && asset) { co._gumPrefab = asset; co._gumUuid = uuid; try { if (!ent._gum && ent.node && ent.node.isValid) { ent.gumOn(asset, Number(z.gumBase) || 1000, Number(z.gumMult) || 1); pushLog('gum', 'guest gum create(async) id=' + (ent.__netId || '?')); } } catch (e0) { /* ignore */ } } else { pushLog('gum', 'guest gum load failed uuid=' + uuid.slice(0, 16)); } }); } catch (e0) { co._gumLoading = false; }
            }
          }
          if (g) {
            try { if (z.gumHp != null && Math.abs(Number(g.health) - Number(z.gumHp)) > 1) g.health = Number(z.gumHp); } catch (e0) { /* ignore */ }
            try { if (typeof g.characterUpdate === 'function') g.characterUpdate(0); } catch (e0) { /* ignore */ }
          }
        } else if (ent._gum) {
          const g = ent._gum; const gn = g && g.node;
          try { if (typeof g.die === 'function') g.die(); } catch (e0) { /* ignore */ }
          try { if (gn && gn.isValid) setTimeout(() => { try { if (gn.isValid) gn.destroy(); } catch (e0) { /* ignore */ } }, 500); } catch (e0) { /* ignore */ }
          ent._gum = null; pushLog('gum', 'guest gum remove id=' + (ent.__netId || '?'));
        }
      }
    } catch (e) { /* ignore */ }
  } catch (e) { /* ignore */ }
  // Round 32: guest Character.update is frozen, so drive native plantFoodPar (PFLightning
  // particle every 3-6s) using the host's authoritative havePlantfood flag.
  try {
    if (z.pf && !z.dead && typeof ent.plantFoodPar === 'function') {
      const nowP = Date.now(); const dtP = ent.__coopPfParAt ? Math.min(0.6, (nowP - ent.__coopPfParAt) / 1000) : 0.2; ent.__coopPfParAt = nowP;
      ent.plantFoodPar(dtP);
    }
  } catch (e) { /* ignore */ }
  if (!ent.__coopZombieDying) { applyAnimEx(ent, z.anim, z.animT); if (Array.isArray(z.slots)) { guestApplySlotState(ent, z.slots); } guestApplyChildState(ent, z.children); }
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
  // Round 36: pooled suns keep per-instance shadows/flags from a previous local collect
  // (specialGoToUI/specialUICall stubs, __coopLocalFly, collected, intent). A reused mirror
  // otherwise stayed invisible/unclickable or skipped updates, making suns collectable on only
  // one side. Reset every instance flag and restore the prototype methods on each spawn.
  try {
    ent.collected = false; ent.__coopLocalFly = false; ent.__coopFly = false; ent.__coopIntentSent = false; ent.__coopIntentAt = 0; ent.__coopMode = s.mode || 'Normal';
    delete ent.specialGoToUI; delete ent.specialUICall;
  } catch (e0) { /* ignore */ }
  silenceMirrorDb(ent);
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
    if (ent.__coopLocalFly) return;
    ent.__coopSmooth = true;
    ent.__coopTx = s.x; ent.__coopTy = s.y; ent.__coopTz = s.h || 0;
    const dx = Math.abs((ent.worldPositionX ?? s.x) - s.x), dy = Math.abs((ent.worldPositionY ?? s.y) - s.y);
    if (dx > 160 || dy > 160) { ent.worldPositionX = s.x; ent.worldPositionY = s.y; ent.height = s.h || 0; }
    if (ent.value !== s.v) ent.value = s.v;
    if (ent.mode !== (s.mode || 'Normal')) {
      ent.mode = s.mode || 'Normal'; ent.__coopMode = ent.mode;
      try { ent.db?.playAnimation(ent.mode === 'Red' ? 'N-R' : ent.mode === 'Blue' ? 'N-B' : 'Normal', 1 / 0); } catch { /* ignore */ }
    }
    ent.__coopFly = !!s.fly; ent.__coopAbsorbing = !!s.absorbing;
    // allow a re-click if the host did not collect it in a while
    if (!ent.__coopFly && ent.__coopIntentSent && Date.now() - (ent.__coopIntentAt || 0) > 600) ent.__coopIntentSent = false;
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
  silenceMirrorDb(ent);
  try { ent.unscheduleAllCallbacks?.(); } catch { /* ignore */ }
  ent.__coopTx = p.x; ent.__coopTy = p.y; ent.__coopTz = p.ht || 0;
  updateProjectileMirror(ent, p);
  return ent;
}
// Round 27: derive per-entity snapshot velocity so the guest can extrapolate mirrors smoothly
// between the 12Hz snapshots (constant glide for peas, smooth arcs for Toss/Snow throws)
// instead of the sawtooth "jump then freeze" produced by exponential-only smoothing.
function captureMirrorSnapVel(ent, x, y, dead) {
  try {
    if (!ent) return;
    if (dead) { ent.__coopVx = 0; ent.__coopVy = 0; ent.__coopLastSnapAt = performance.now(); ent.__coopLastSnapX = x; ent.__coopLastSnapY = y; return; }
    const now = performance.now();
    const prevAt = ent.__coopLastSnapAt || 0;
    const px = ent.__coopLastSnapX, py = ent.__coopLastSnapY;
    if (prevAt && now > prevAt) {
      const dt = (now - prevAt) / 1000;
      if (dt > 0.015 && dt < 0.9 && px != null && py != null) {
        const nvx = (x - px) / dt, nvy = (y - py) / dt;
        if (Math.hypot(nvx, nvy) < 3500) {
          ent.__coopVx = (Number(ent.__coopVx) || 0) * 0.25 + nvx * 0.75;
          ent.__coopVy = (Number(ent.__coopVy) || 0) * 0.25 + nvy * 0.75;
        }
      }
    }
    ent.__coopLastSnapAt = now; ent.__coopLastSnapX = x; ent.__coopLastSnapY = y;
  } catch (e) { /* ignore */ }
}
function predictedPositionStep(ent, tx, ty, tz, dt, alpha, kind) {
  try {
    if (!ent || tx == null || ty == null) return false;
    const vx = Number(ent.__coopVx) || 0, vy = Number(ent.__coopVy) || 0;
    const speed = Math.hypot(vx, vy);
    if (speed < 0.02 || dt <= 0 || dt > 0.08) return false;
    const x = ent.worldPositionX ?? tx, y = ent.worldPositionY ?? ty, h = ent.height ?? tz;
    const lim = kind === 'plant' ? 520 : 160;
    if (Math.abs(tx - x) > lim || Math.abs(ty - y) > lim) return false;
    const a = Math.min(0.6, dt * alpha);
    let nx = x + vx * dt; let ny = y + vy * dt;
    nx += (tx - nx) * a; ny += (ty - ny) * a;
    // Do not extrapolate past the fresh host target along the travel direction by more than a frame.
    try { ent.worldPositionX = nx; ent.worldPositionY = ny; } catch (e) { return false; }
    if (tz != null) { const hh = h + ((tz - h) * a); try { ent.height = hh; } catch (e) { /* ignore */ } }
    return true;
  } catch (e) { return false; }
}
function updateProjectileMirror(ent, p) {
  captureMirrorSnapVel(ent, p.x, p.y, false);
  ent.__coopTx = p.x; ent.__coopTy = p.y; ent.__coopTz = p.ht || 0;
  try {
    if (ent.node && typeof p.rot === 'number' && Math.abs((ent.node.angle || 0) - p.rot) > 0.5) ent.node.angle = p.rot;
  } catch { /* ignore */ }
  applyAnim(ent, p.anim);
  // Teleport/snap for big gaps (first frame, host lag); small deltas are smoothed in smoothProjectileMirrors().
  const dx = Math.abs((ent.worldPositionX ?? 0) - p.x), dy = Math.abs((ent.worldPositionY ?? 0) - p.y);
  if (dx > 120 || dy > 120) {
    try { ent.worldPositionX = p.x; ent.worldPositionY = p.y; ent.height = p.ht || 0; } catch { /* ignore */ }
    try { ent.__coopVx = 0; ent.__coopVy = 0; } catch { /* ignore */ }
  }
}
// 60Hz-ish smoothing between 12.5Hz snapshots so mirror peas glide instead of stepping ~25px.
function smoothProjectileMirrors() {
  if (ROLE !== 'guest' || !state.frozen) return;
  // Hidden guest tabs keep simulating via the worker rAF, but nobody can see interpolation.
  // Snap entity positions straight to the latest host targets (no per-frame animation state
  // polling or DOM work) so the background tab burns much less CPU and is already in sync
  // the instant the player switches back.
  if (document.hidden) {
    for (const kind of ['plants', 'zombies', 'suns', 'drops']) {
      for (const e of mirror[kind].values()) {
        const ent = e && e.entity; if (!ent || e.removed || !ent.node || !ent.node.isValid) continue;
        if (ent.__coopLocalFly || ent.collected) continue;
        const tx = ent.__coopTx, ty = ent.__coopTy, tz = ent.__coopTz || 0;
        if (tx == null || ty == null) continue;
        try { ent.worldPositionX = tx; ent.worldPositionY = ty; ent.height = tz; } catch (err) { /* ignore */ }
      }
    }
    try {
      if (co._mowerRefs) for (const mw of Object.values(co._mowerRefs)) {
        if (!mw || !mw.node || !mw.node.isValid || mw.__coopMowerTx == null) continue;
        mw.worldPositionX = mw.__coopMowerTx;
      }
    } catch (e) { /* ignore */ }
    smoothGuestProgress();
    return;
  }
  const nowMs = performance.now();
  const frameDt = Math.min(0.06, Math.max(0, (nowMs - (co._lastSmoothAt || nowMs)) / 1000));
  co._lastSmoothAt = nowMs;
  const step = (ent, k, doJudge) => {
    if (!ent || !ent.node || !ent.node.isValid) return;
    const tx = ent.__coopTx, ty = ent.__coopTy, tz = ent.__coopTz || 0;
    if (tx == null || ty == null) return;
    try {
      if (doJudge === 'zombie' && ent.__coopHostDead) return; // dying zombie stays at its death spot
      const x = ent.worldPositionX ?? tx, y = ent.worldPositionY ?? ty, h = ent.height ?? tz;
      let moved = false;
      if (Math.abs(tx - x) > 0.05) { ent.worldPositionX = x + (tx - x) * k; moved = true; }
      if (Math.abs(ty - y) > 0.05) { ent.worldPositionY = y + (ty - y) * k; moved = true; }
      if (Math.abs(tz - h) > 0.05) ent.height = h + (tz - h) * k;
      if (moved && doJudge && doJudge !== 'zombie' && ent.judgeInLnC) { const now = Date.now(); if (now - (ent.__coopJudgeAt || 0) > 180) { ent.__coopJudgeAt = now; try { ent.judgeInLnC(); } catch { /* ignore */ } } }
      if (moved && doJudge === 'zombie' && ent.judgeInLnC) { const now = Date.now(); if (now - (ent.__coopJudgeAt || 0) > 180) { ent.__coopJudgeAt = now; try { ent.judgeInLnC(); } catch { /* ignore */ } } }
    } catch { /* ignore */ }
  };
  for (const e of mirror.projectiles.values()) {
    const ent = e.entity; if (!ent || e.removed) continue;
    const tx = ent.__coopTx, ty = ent.__coopTy, tz = ent.__coopTz || 0;
    if (!predictedPositionStep(ent, tx, ty, tz, frameDt, 7, 'projectile')) step(ent, 0.45, false);
  }
  for (const e of mirror.plants.values()) {
    const ent = e.entity; if (!ent || e.removed || !ent.node || !ent.node.isValid) continue;
    const ptx = ent.__coopTx, pty = ent.__coopTy, ptz = ent.__coopTz || 0;
    if (ent.__coopSmooth === true && ptx != null && pty != null) {
      if (!predictedPositionStep(ent, ptx, pty, ptz, frameDt, 10, 'plant')) step(ent, 0.34, false);
    }
    maintainMirrorAnim(ent);
  }
  const zSmoothK = co._powerAnyActive ? 0.5 : 0.22;
  for (const e of mirror.zombies.values()) {
    const ent = e.entity; if (!ent || e.removed) continue;
    const tx = ent.__coopTx, ty = ent.__coopTy, tz = ent.__coopTz || 0;
    if (!ent.__coopHostDead && predictedPositionStep(ent, tx, ty, tz, frameDt, 9, 'zombie')) {
      const nowJ = Date.now(); if (ent.judgeInLnC && nowJ - (ent.__coopJudgeAt || 0) > 180) { ent.__coopJudgeAt = nowJ; try { ent.judgeInLnC(); } catch (err) { /* ignore */ } }
    } else step(ent, zSmoothK, 'zombie');
    maintainMirrorAnim(ent);
  }
  // Round 20: a sun/drop that is playing the native collect flight has been reparented to the
  // counter UI and tweened by its own node.position; writing its world position toward the
  // last host snapshot here dragged it back to the guest's click point (reverse replay).
  for (const e of mirror.suns.values()) { const ent = e.entity; if (!ent || e.removed) continue; if (ent.__coopLocalFly || ent.collected) continue; step(ent, 0.25, false); }
  for (const e of mirror.drops.values()) { const ent = e.entity; if (!ent || e.removed) continue; if (ent.__coopLocalFly || ent.collected) continue; step(ent, 0.25, false); }
  // Round 25: launched guest mowers are moved by the host snapshot stream (guest Character.update
  // is frozen); smooth x between 12Hz snapshots like zombies/projectiles.
  try {
    if (co._mowerRefs) for (const mw of Object.values(co._mowerRefs)) {
      if (!mw || !mw.node || !mw.node.isValid || mw.__coopMowerTx == null) continue;
      const mx = mw.worldPositionX ?? mw.__coopMowerTx, tx = mw.__coopMowerTx;
      if (Math.abs(tx - mx) > 0.05) mw.worldPositionX = mx + (tx - mx) * 0.35;
    }
  } catch (e) { /* ignore */ }
  smoothGuestProgress();
}

function reconcileList(map, list, spawn, update, opts) {
  const keepDead = !!(opts && opts.keepDead);
  const seen = new Set();
  for (const item of (list || [])) {
    if (!item) continue;
    if (item.dead && !keepDead) continue;
    if (item.id == null) continue;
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
        noteMirrorError('mirror spawn ' + (item.type || ('#' + item.id)) + ' failed: ' + (err && err.message || err));
      });
    } else {
      e.data = item;
      if (e.entity) { try { update(e.entity, item); } catch { /* ignore */ } }
      else if (e.failed && !e.pending && Date.now() >= (e.retryAt || 0)) {
        // Retry a failed mirror spawn on a later snapshot (bounded backoff) instead of leaving
        // the zombie/plant permanently absent or using a wrong-type fallback entity.
        e.failed = false; e.pending = true; e.retryAt = Date.now() + 600;
        Promise.resolve().then(() => spawn(item)).then((ent) => {
          e.pending = false;
          if (!ent) { e.failed = true; return; }
          if (e.removed) { destroyMirror(ent); return; }
          e.entity = ent;
          try { update(ent, e.data || item); } catch { /* ignore */ }
        }).catch((err) => {
          e.pending = false; e.failed = true;
          noteMirrorError('mirror retry ' + (item.type || ('#' + item.id)) + ' failed: ' + (err && err.message || err));
        });
      }
    }
  }
  for (const [id, e] of [...map]) {
    if (!seen.has(id)) {
      const deadEnt = e.entity;
      if (deadEnt && deadEnt.__coopLocalFly && deadEnt.node && deadEnt.node.isValid) {
        // Guest already started the native 1s collect flight locally; keep the map entry
        // (updateSunMirror ignores it) so debug/mirrorInfo still sees it until the tween ends.
        if (!e.__coopFlyPending) {
          e.__coopFlyPending = true;
          pushLog('mirror', 'local-flying sun kept in map id=' + id);
          setTimeout(() => { try { if (map.get(id) === e) map.delete(id); } catch (e2) { /* ignore */ } try { releaseLocalFlySun(deadEnt); } catch (e2) { /* ignore */ } pushLog('mirror', 'local-flying sun flight ended id=' + id); }, 1300);
        }
        continue;
      }
      if (deadEnt && deadEnt.__coopHoldUntil && Date.now() < deadEnt.__coopHoldUntil) {
        // Round 29: keep the mirror long enough to play the native death/plant-explosion clip.
        if (!e.__coopHoldTimer) {
          const wait = Math.max(50, deadEnt.__coopHoldUntil - Date.now());
          e.__coopHoldTimer = setTimeout(() => { try { if (map.get(id) === e) { e.removed = true; map.delete(id); destroyMirror(deadEnt); } } catch (e2) { /* ignore */ } }, wait);
        }
        continue;
      }
      if (deadEnt && deadEnt.__coopMirrorKind === 'sun') pushLog('mirror', 'sun mirror removed id=' + id + ' localFly=' + !!deadEnt.__coopLocalFly + ' isValid=' + !!(deadEnt.node && deadEnt.node.isValid));
      e.removed = true; map.delete(id);
      if (deadEnt) destroyMirror(deadEnt);
    }
  }
}
function guestFindMower(lane) {
  try {
    if (lane && lane.mower && lane.mower.node && lane.mower.node.isValid) return lane.mower;
  } catch (e) { /* ignore */ }
  try {
    const layer = lane && lane.prjLayer;
    for (const n of ((layer && layer.children) || [])) {
      if (!n || !n.isValid || !n.activeInHierarchy) continue;
      let c = null;
      try { c = M.LawnMower && n.getComponent ? n.getComponent(M.LawnMower) : null; } catch (e) { c = null; }
      if (c && c.node && c.node.isValid) return c;
    }
  } catch (e) { /* ignore */ }
  return null;
}
async function playGuestMowerSound(mw) {
  try {
    const sndName = mw && mw.attackSoundTauri;
    if (!sndName) return;
    if (!guestSoundMod) guestSoundMod = await imp('SoundRescourses');
    const snd = guestSoundMod && (guestSoundMod.sounds || guestSoundMod.default || guestSoundMod.SoundRescourses);
    if (snd && typeof snd.playOneShotTauri === 'function') snd.playOneShotTauri(sndName, 1, 0.1);
  } catch (e) { /* ignore */ }
}
function guestLaunchMower(l, mw) {
  try {
    if (!mw || mw.__coopMowerLaunching) return;
    guardMowerSoundEvents(mw);
    mw.__coopMowerLaunching = true;
    // Mirror native LawnMower.launch() visuals only: clear lane.mower, play the native
    // "Trans" animation (its animationListener fires "switchingFalse" and switches to the
    // looping "Attack" clip), then the host snapshot stream drives x until the node fades.
    try { if (mw.inLane) mw.inLane.mower = null; } catch (e) { /* ignore */ }
    try { mw.switching = true; } catch (e) { /* ignore */ }
    try { mw.linearVelocity = new cc.Vec2(0, 0); mw.bodyLinearVelocity = 0; } catch (e) { /* ignore */ }
    try { mw.db && mw.db.playAnimation('Trans', 1 / 0); } catch (e) { /* ignore */ }
    try { void playGuestMowerSound(mw); } catch (e) { /* ignore */ }
    pushLog('mower', 'guest mirror launch lane=' + l + ' anim=Trans');
  } catch (e) { /* ignore */ }
}
function reconcileMowers(list) {
  if (!Array.isArray(list) || ROLE !== 'guest') return;
  if (!co._mowerRefs) co._mowerRefs = {};
  if (!co._mowerEverHad) co._mowerEverHad = {};
  for (const m of list) {
    let lane = null;
    try { lane = M.Square.getLane(m.l); } catch (e) { lane = null; }
    let mw = co._mowerRefs[m.l] || null;
    if (mw && (!mw.node || !mw.node.isValid)) mw = null;
    if (!mw) mw = guestFindMower(lane);
    if (m.has) {
      if (!mw && lane && state.adoptedEpoch > 0 && co._mowerEverHad[m.l] && lane.spawnMower && !state.mowerRespawn[m.l]) {
        // After adopting a NEW host session (host refresh), the guest's own mower may already be
        // gone while the fresh host still has one on this lane: respawn it once. Requiring that
        // this lane HAD a mower before prevents spawning a duplicate at normal battle start
        // (two mowers used to overlap; launching one left the other idle, hiding the animation).
        state.mowerRespawn[m.l] = true;
        const lcC = lc();
        const type = lcC?.mowerProps?.[0]?.MowerType;
        Promise.resolve(lane.spawnMower(type)).then((nw) => {
          if (nw) {
            co._mowerRefs[m.l] = nw;
            if (m.x != null) { try { nw.worldPositionX = m.x; } catch (e) { /* ignore */ } }
          }
        }).catch(() => { /* ignore */ }).finally(() => {
          setTimeout(() => { state.mowerRespawn[m.l] = false; }, 2500);
        });
        continue;
      }
      if (!mw) continue;
      guardMowerSoundEvents(mw);
      co._mowerRefs[m.l] = mw; co._mowerEverHad[m.l] = true;
      if (m.st === 'launch') {
        mw.__coopMowerGone = 0;
        if (!mw.__coopMowerLaunching) guestLaunchMower(m.l, mw);
        if (m.x != null) { try { mw.__coopMowerTx = m.x; } catch (e) { /* ignore */ } }
        try { if (lane && lane.mower === mw) lane.mower = null; } catch (e) { /* ignore */ }
      } else {
        try { mw.__coopMowerTx = null; } catch (e) { /* ignore */ }
        if (m.x != null) {
          try { if (Math.abs((mw.worldPositionX ?? 0) - m.x) > 0.5) mw.worldPositionX = m.x; } catch (e) { /* ignore */ }
        }
      }
    } else {
      if (mw && mw.node) {
        if (mw.__coopMowerLaunching) {
          // Host's launched mower has finished fading (2 consecutive gone snapshots avoid a
          // transient scan miss hiding it early on the guest).
          mw.__coopMowerGone = (mw.__coopMowerGone || 0) + 1;
          if (mw.__coopMowerGone >= 2) {
            try { mw.node.active = false; mw.node.destroy(); } catch (e) { /* ignore */ }
            delete co._mowerRefs[m.l];
            pushLog('mower', 'guest mirror mower removed lane=' + m.l);
          }
          continue;
        }
        try { if (lane && lane.mower === mw) lane.mower = null; if (mw.node) mw.node.destroy(); } catch (e) { /* ignore */ }
      }
      delete co._mowerRefs[m.l];
    }
  }
  // Lanes that disappeared from the snapshot list: leave their mower alone only if it is still
  // referenced; the next level's guestOnNewLevelInstance clears co._mowerRefs.
}
function applyCardsAndUi(snap) {
  const cards = cardsComp(); const ui = uiComp();
  if (cards) {
    // Round 10: guest mirrors its OWN deck's card cooldowns/affordability (gcards from host);
    // the host's own card list (snap.cards) no longer drives the guest's seed bank.
    const list = (ROLE === 'guest' && Array.isArray(snap.gcards) && snap.gcards.length) ? snap.gcards : (snap.cards || []);
    for (let i = 0; i < list.length && i < (cards.CFs?.length || 0); i++) {
      const cf = cards.CFs[i], c = list[i] || {};
      try {
        if (cf && cf.ca) {
          cf.ca.affordable = c.aff != null ? !!c.aff : !!c.affordable;
          cf.ca.cooling = c.cooling != null ? !!c.cooling : ((c.cd || 0) > 0);
        }
      } catch { /* ignore */ }
      const cu = cards.cardsUIUpper?.[i];
      if (cu && typeof c.cd === 'number') {
        if (Math.abs((cu.CD ?? 0) - c.cd) > 0.05) cu.CD = c.cd;
        if (cu.Cooldown < c.cd) cu.Cooldown = Math.max(c.cd, 1);
      }
    }
  }
  if (ui && (ROLE === 'guest' ? typeof snap.gsel === 'number' : typeof snap.ui === 'number')) {
    const target = (ROLE === 'guest' ? snap.gsel : snap.ui) | 0;
    let skipUi = false;
    if (ROLE === 'guest' && co._guestPendCell) {
      const pc = co._guestPendCell;
      if (Date.now() - pc.at > 1500) co._guestPendCell = null;
      else if (target === pc.sel) skipUi = true; // stale snapshot built before host handled the cell intent
    }
    if (ROLE === 'guest' && co._guestPendSel) {
      // Round 30: mobile/WAN select intents take a round trip. Do not let a snapshot built before
      // the host handled the select clear/toggle the optimistic local card choice for up to 1s;
      // snapshots carrying the requested target confirm and clear the pending window.
      const ps = co._guestPendSel;
      const acked = ps.seq != null && Number(snap.hostIntentSeq || 0) >= Number(ps.seq);
      if (Date.now() - ps.at > 1500 || acked) co._guestPendSel = null;
      else if (target === ps.want) co._guestPendSel = null;
      else skipUi = true;
    }
    if (!skipUi && ui.index !== target) {
      co._applyingUi = true;
      try { M.UI.prototype.tryChangingIndex.call(ui, target); } catch { /* ignore */ }
      if (ui.index !== target) { try { ui.index = target; } catch { /* ignore */ } }
      co._applyingUi = false;
    }
  }
}
function guestApplyHostSpeed(snap) {
  try {
    if (ROLE !== 'guest' || typeof snap.gs !== 'number') return;
    const ui = uiComp(); if (!ui || !guestBattleActive()) return;
    // Round 20: while one of our own speed intents is still in flight, do not toggle the
    // guest toward the previous host speed (that produced double toggles/oscillation and
    // could stall the guest's animation timeline during rapid clicks). Wait for the ack
    // snapshot or let the pending window expire.
    if (co._speedDesired != null) {
      if (Date.now() > (co._speedPendingUntil || 0)) co._speedDesired = null;
      else if ((snap.gs > 1.01) === !!co._speedDesired) co._speedDesired = null;
      else return;
    }
    const cur = Number(M.UIExports?.gamingSpeed) || 1;
    if (Math.abs(cur - snap.gs) < 0.01) return;
    co._applyingSpeed = true;
    try {
      // Native speedUp toggles 1 <-> 1.5; one call is enough for any valid host target.
      M.UI.prototype.speedUp.call(ui, false);
      const after = Number(M.UIExports?.gamingSpeed) || 1;
      if (Math.abs(after - snap.gs) > 0.01) pushWarn('speed follow mismatch target=' + snap.gs + ' after=' + after);
      else pushLog('speed', 'guest followed host speed=' + after);
    } catch (e) { pushWarn('speed follow: ' + (e && e.message || e)); }
    finally { co._applyingSpeed = false; }
  } catch (e) { /* ignore */ }
}
function playGuestSunCollectVisual(ent) {
  try {
    if (!ent || ROLE !== 'guest' || !ent.node || !ent.node.isValid || ent.collected || ent.__coopLocalFly) { pushLog('sun', 'local collect visual skipped'); return false; }
    // Pooled mirror suns may have been created before SunCount.icon was active, leaving ent.ui
    // undefined; fall back to the current SunCount icon node so the native 1s flight still plays.
    let target = ent.ui;
    if (!target || !target.parent) {
      try { const sc = sunComp(); const ic = sc && sc.icon && sc.icon.node; if (ic && ic.parent) { target = ic; ent.ui = ic; } } catch (e) { /* ignore */ }
    }
    if (!target || !target.parent) { pushLog('sun', 'local collect visual skipped: no target'); return false; }
    ent.__coopLocalFly = true;
    // Suppress sun-specific side effects (deleteSun/SunAdd) so only the visual flight plays
    // locally; the host remains authoritative for the counter and spawn/remove lifecycle.
    try { ent.specialGoToUI = function () { try { this.absorber = null; } catch (e) { /* ignore */ } }; } catch (e) { /* ignore */ }
    try { ent.specialUICall = function () { }; } catch (e) { /* ignore */ }
    try { ent.goToUI(target); pushLog('sun', 'local collect visual start id=' + ent.__netId + ' ui=' + (target && target.name) + ' collected=' + !!ent.collected); } catch (e) { pushLog('sun', 'local collect visual err: ' + (e && e.message || e)); }
    return true;
  } catch (e) { return false; }
}
function applyGuestSunValues(sun, target, shown) {
  try {
    const sc = sunComp(); if (!sc || typeof sun !== 'number') return;
    sc.CurrentValue = sun;
    const t = (typeof target === 'number' && isFinite(target)) ? target : sun;
    sc.TargetValue = t;
    // Round 19: do not snap ShownValue to every 12.5Hz snapshot (visible stair-stepping).
    // Set logical CurrentValue/TargetValue and let native SunCount.update() lerp ShownValue
    // smoothly on the guest, exactly like the host does. Snap only on a large discontinuity
    // (new level/resync) or when an explicit target-equal shown is passed for reset.
    if (typeof shown === 'number' && isFinite(shown)) {
      if (Math.abs((Number(sc.ShownValue) || 0) - t) > 150 || Math.abs(shown - t) < 0.01) {
        sc.ShownValue = shown;
        try { if (sc.ValueLabel) sc.ValueLabel.string = String(Math.round(shown)); } catch (e) { /* ignore */ }
      }
    } else if (!Number.isFinite(Number(sc.ShownValue)) || Math.abs((Number(sc.ShownValue) || 0) - t) > 150) {
      sc.ShownValue = t;
      try { if (sc.ValueLabel) sc.ValueLabel.string = String(Math.round(t)); } catch (e) { /* ignore */ }
    }
  } catch (e) { /* ignore */ }
}
function applyGuestProgressBars(snap) {
  try {
    if (ROLE !== 'guest' || !snap || snap.started !== true) return;
    const c = lc(); if (!c || !c.gameStarted) return;
    const bar = c.levelProgressBar;
    if (bar && bar.node) {
      const wantActive = !!snap.progActive;
      if (bar.node.active !== wantActive) bar.node.active = wantActive;
      const p = Math.max(0, Math.min(1, Number(snap.prog) || 0));
      co._progTarget = p; // smoothed in smoothGuestProgress() every rAF
      // Wave flags: the host removes one front flag for each huge wave; hide the same number
      // on the guest while keeping the remaining native flag nodes at their original positions.
      try {
        const wm = c.waveManagerProps || {}; const interval = Number(wm.FlagWaveInterval) || 1;
        const total = Number(snap.progWaves) || Number(wm.Waves && wm.Waves.length) || 0;
        const initial = Math.max(1, Math.floor(total / interval));
        const flags = Array.isArray(c.waveFlags) ? c.waveFlags : [];
        const remain = Number.isFinite(Number(snap.progFlags)) ? Math.max(0, Number(snap.progFlags)) : flags.length;
        if (flags.length) {
          const hideN = Math.max(0, Math.min(flags.length, initial - remain));
          for (let i = 0; i < flags.length; i++) {
            try { if (flags[i] && flags[i].node) flags[i].node.active = i >= hideN; } catch (e) { /* ignore */ }
          }
        }
      } catch (e) { /* ignore */ }
    }
    const cd = c.countDownProgressBar;
    if (cd && cd.node && snap.cdActive != null) {
      if (cd.node.active !== !!snap.cdActive) cd.node.active = !!snap.cdActive;
      if (snap.cdActive && typeof snap.cdPct === 'number') { try { cd.progress = Math.max(0, Math.min(1, snap.cdPct)); } catch (e) { /* ignore */ } }
    }
    const bgh = c.beghouledProgressBar;
    if (bgh && bgh.node && snap.bghActive != null) {
      if (bgh.node.active !== !!snap.bghActive) bgh.node.active = !!snap.bghActive;
      if (snap.bghActive && typeof snap.bghPct === 'number') { try { bgh.progress = Math.max(0, Math.min(1, snap.bghPct)); } catch (e) { /* ignore */ } }
    }
    if (c.bossHealthProgressBar && c.bossHealthProgressBar.node && snap.bossActive != null) {
      if (c.bossHealthProgressBar.node.active !== !!snap.bossActive) c.bossHealthProgressBar.node.active = !!snap.bossActive;
      if (snap.bossActive && typeof snap.bossPct === 'number') {
        try { c.bossHealthProgress = Math.max(0, Math.min(1, snap.bossPct)); } catch (e) { try { c.bossHealthProgressBar.progress = snap.bossPct; } catch (e2) { /* ignore */ } }
      }
    }
  } catch (e) { try { pushWarn('apply progress bars: ' + (e.message || e)); } catch (e2) { /* ignore */ } }
}
function smoothGuestProgress() {
  try {
    if (ROLE !== 'guest') return;
    const c = lc(); if (!c || !c.gameStarted) return;
    const target = co._progTarget;
    if (typeof target !== 'number' || !Number.isFinite(target)) return;
    const cur = Number(c.levelProgressPercentage) || 0;
    if (Math.abs(target - cur) > 0.002) {
      const next = cur + (target - cur) * 0.12;
      if (Math.abs(next - target) < 0.002) c.levelProgressPercentage = target;
      else c.levelProgressPercentage = next;
    }
  } catch (e) { /* ignore */ }
}
function applySnapshot(snap) {
  if (ROLE !== 'guest') return;
  if (!snap || typeof snap !== 'object') return;
  // Ignore snapshots for another level/epoch or out-of-order duplicates (resync snapshots carry fresh seqs).
  if (snap.levelId && String(snap.levelId) !== CURRENT_LEVEL) return;
  if (snap.levelEpoch != null && Number(snap.levelEpoch) !== sceneState.guestLevelEpoch) return;
  if (snap.seq && state.seq && snap.seq <= state.seq) return;
  state.seq = snap.seq; state.snapshots++; state.snapAt = Date.now();
  state.snapshot = snap; co.snapshot = snap; co.lastSnapshot = snap;
  state.lastHash = snap.hash || computeSnapHash(snap);
  try {
    applyGuestSunValues(snap.sun, snap.sunTarget, null);
    const pfC = pfComp(); if (pfC && typeof snap.pf === 'number' && pfC.plantFoodNum !== snap.pf && pfC.setPlantFoodNum) pfC.setPlantFoodNum(snap.pf);
    applyGuestProgressBars(snap);
  } catch (e) { pushWarn('apply sun/pf/prog: ' + (e.message || e)); }
  try { state.chosenCards = Array.isArray(snap.chosen) ? snap.chosen.slice() : state.chosenCards; state.chooser = snap.chooser || state.chooser; } catch { /* ignore */ }
  applyCardsAndUi(snap);
  reconcileList(mirror.suns, snap.suns, spawnSunMirror, updateSunMirror);
  // Round 5: alive zombies + dying (host-dead, still animating) zombies share one __netId namespace.
  // Round 27: replay native ash/electric death visuals using the still-present mirror zombie,
  // before reconcileList removes it (host destroyed its node at playAsh time).
  try {
    if (!co._deathAnimSeen) co._deathAnimSeen = new Set();
    for (const fx of (Array.isArray(snap.deathAnims) ? snap.deathAnims : [])) {
      if (!fx || fx.id == null) continue;
      const dk = 'd|' + fx.id + '|' + String(fx.ts || fx.seq || '');
      if (co._deathAnimSeen.has(dk)) continue;
      if (!co._deathHandledIds) co._deathHandledIds = new Map();
      const dPrev = co._deathHandledIds.get(fx.id);
      if (dPrev && Date.now() - dPrev < 2500) continue; // Round 30: host may emit multiple death records for one zombie
      const e = mirror.zombies.get(fx.id); const z = e && e.entity;
      if (z && z.node && z.node.isValid) {
        if (z.__coopDeathPlayed || z.__coopDeathPending) continue;
        co._deathAnimSeen.add(dk);
        if (co._deathAnimSeen.size > 300) { const first = co._deathAnimSeen.values().next().value; co._deathAnimSeen.delete(first); }
        co._deathHandledIds.set(fx.id, Date.now());
        if (fx.silent) {
          // Silent removal (mower/dropSea/blow, playDie t=true): native does not play Death and
          // destroys/loses the zombie immediately; guest must not keep a standing ghost 4.5s.
          z.__coopHostDead = true; z.__coopZombieDying = true; z.__coopDeathPlayed = true; z.__coopDeathPending = false;
          z.__coopVx = 0; z.__coopVy = 0; z.__coopHoldUntil = Date.now() + 250; z.__coopHoldAnimUntil = 0;
          pushLog('deathfx', 'guest silent death remove id=' + fx.id);
          continue;
        }
        // Round 33: playDie is only the "dead + head hide/drop" event; the Death clip starts later
        // (waiting for LOOP_COMPLETE/judgeDeath, or immediately on heavy hits). Keep the mirror
        // alive and keep mirroring the host's current animation until the deathStarts event.
        z.__coopHostDead = true; z.__coopDeathPending = true;
        z.__coopHoldUntil = Date.now() + 4500; z.__coopHoldAnimUntil = 0;
        z.__coopVx = 0; z.__coopVy = 0;
        z.__coopTx = z.worldPositionX; z.__coopTy = z.worldPositionY;
        try { if (fx.head !== false && z.body && z.body.showHead) z.body.showHead(false); } catch (e2) { /* ignore */ }
        pushLog('deathfx', 'guest death queued id=' + fx.id + ' pending host Death clip anim=' + (fx.anim || 'Death') + ' headHide=' + (fx.head !== false));
      }
    }
    // Round 33: actual host death clip starts (BodyGrouper.playAnimation / judgeDeath).
    if (!co._deathStartSeen) co._deathStartSeen = new Set();
    for (const fx of (Array.isArray(snap.deathStarts) ? snap.deathStarts : [])) {
      if (!fx || fx.id == null) continue;
      const dsk = 'ds|' + fx.id + '|' + String(fx.ts || fx.seq || '');
      if (co._deathStartSeen.has(dsk)) continue;
      const se = mirror.zombies.get(fx.id); const sz = se && se.entity;
      if (!sz || !sz.node || !sz.node.isValid || sz.__coopDeathPlayed) continue; // don't mark seen while mirror is still spawning; retry next snapshot
      co._deathStartSeen.add(dsk);
      if (co._deathStartSeen.size > 300) { const first = co._deathStartSeen.values().next().value; co._deathStartSeen.delete(first); }
      sz.__coopDeathPlayed = true; sz.__coopDeathPending = false; sz.__coopHostDead = true; sz.__coopZombieDying = true;
      const san = String(fx.anim || (sz.body && sz.body.DeathAnm) || 'Death');
      let sdur = 1400;
      try { const arm = sz.db.armature && sz.db.armature(); const st = arm && arm.animation && arm.animation.getState ? arm.animation.getState(san) : null; if (st && Number(st.totalTime) > 0) sdur = Math.max(1000, Number(st.totalTime) * 1000 + 600); } catch (e2) { sdur = 1400; }
      sz.__coopHoldUntil = Date.now() + sdur; sz.__coopHoldAnimUntil = sz.__coopHoldUntil;
      sz.__coopVx = 0; sz.__coopVy = 0; sz.__coopTx = sz.worldPositionX; sz.__coopTy = sz.worldPositionY;
      let splayed = false;
      try {
        if (sz.body && typeof sz.body.playAnimation === 'function') {
          try { if (sz.body.db) sz.body.db.timeScale = Number(fx.speed) || 1; } catch (e2) { /* ignore */ }
          sz.body.playAnimation(san, 1, Math.max(0, Number(fx.fade) || 0)); splayed = true;
        }
      } catch (e2) { splayed = false; }
      if (!splayed) { try { if (sz.db) sz.db.timeScale = Number(fx.speed) || 1; if (sz.db && sz.db.playAnimation) sz.db.playAnimation(san, 1); } catch (e2) { /* ignore */ } }
      sz.__coopAnim = san; sz.__coopHostAnimActive = false;
      pushLog('deathfx', 'guest death start id=' + fx.id + ' anim=' + san + ' fade=' + fx.fade + ' speed=' + fx.speed + ' hold=' + sdur);
    }
    if (!co._produceSeen) co._produceSeen = new Set();
    for (const fx of (Array.isArray(snap.produceFx) ? snap.produceFx : [])) {
      if (!fx) continue;
      const pk = 'p|' + String(fx.id || '') + '|' + String(fx.ts || fx.seq || '');
      if (co._produceSeen.has(pk)) continue;
      co._produceSeen.add(pk);
      if (co._produceSeen.size > 300) { const first = co._produceSeen.values().next().value; co._produceSeen.delete(first); }
      let pe = mirror.plants.get(fx.id); let ent = pe && pe.entity;
      if (!ent) { for (const e2 of mirror.plants.values()) { const x = e2.entity; if (!x || !x.node) continue; const d = e2.data || {}; if (Number(d.l) === Number(fx.l) && Number(d.c) === Number(fx.c) && (!fx.type || String(x.Plant_Type || '') === fx.type)) { ent = x; break; } } }
      if (ent && ent.node && ent.node.isValid) {
        const foodNow = !!ent.__coopFooding || !!(ent.fooding) || !!(Array.isArray(snap.plants) && snap.plants.some(pl => pl && pl.id === fx.id && pl.food));
        if (foodNow || ent.__coopPlantDying) {
          // Round 32: during Plant Food the native Food clip owns its Produce frame; forcing a
          // separate Produce clip here cut the Food animation short (Wall-nut/Sunflower).
          pushLog('producefx', 'guest produce skipped during food id=' + fx.id);
        } else {
          // Round 36: snapshot applyAnimEx may already have started this Produce this tick.
          // Never restart the same one-shot from frame 0; that doubled the visible Produce clip
          // and the old 520ms hold then rejected Idle, causing a visible stall between loops.
          let actualP = null;
          try { const ar = ent.db && ent.db.armature && ent.db.armature(); const an = ar && ar.animation; actualP = an ? (an.lastAnimationName || (an.lastAnimation && an.lastAnimation.name) || null) : null; } catch (e2) { actualP = null; }
          const sameProduce = ent.__coopAnim === 'Produce' && actualP === 'Produce';
          if (!sameProduce) {
            try { if (ent.db && typeof ent.db.playAnimation === 'function') ent.db.playAnimation('Produce', 1); } catch (e2) { /* ignore */ }
            ent.__coopAnim = 'Produce'; ent.__coopAnimAt = Date.now(); ent.__coopAnimEndedAt = 0; ent.__coopAnimReplayAt = 0;
            pushLog('producefx', 'guest produce animation id=' + fx.id);
          } else {
            pushLog('producefx', 'guest produce already playing id=' + fx.id);
          }
          ent.__coopHoldAnimUntil = 0;
          ent.__coopHostAnimActive = false;
        }
      }
    }
    if (!co._expSeen) co._expSeen = new Set();
    for (const ex of (Array.isArray(snap.explosions) ? snap.explosions : [])) {
      if (!ex) continue;
      const ekey = String(ex.seq || ex.ts || '') + '|' + ex.kind + '|' + ex.l + '|' + ex.c;
      if (co._expSeen.has(ekey)) continue;
      co._expSeen.add(ekey);
      if (co._expSeen.size > 200) { const first = co._expSeen.values().next().value; co._expSeen.delete(first); }
      guestPlayExplosionFx(ex);
    }
  } catch (e) { /* ignore */ }
  try {
    if (!co._ashSeen) co._ashSeen = new Set();
    const ashList = Array.isArray(snap.ashFx) ? snap.ashFx : [];
    for (const fx of ashList) {
      if (!fx || fx.id == null) continue;
      const dkey = String(fx.id) + '|' + String(fx.ts || fx.seq || '');
      if (co._ashSeen.has(dkey)) continue;
      co._ashSeen.add(dkey);
      if (co._ashSeen.size > 300) { const first = co._ashSeen.values().next().value; co._ashSeen.delete(first); }
      const e = mirror.zombies.get(fx.id); const z = e && e.entity;
      if (z && z.node && z.node.isValid) guestPlayZombieAsh(z, fx);
    }
  } catch (e) { /* ignore */ }
  // Round 32: host-driven plant death sequences, plant death done, and zombie head/arm drops.
  try {
    if (!co._plantDeathSeen) co._plantDeathSeen = new Set();
    for (const fx of (Array.isArray(snap.plantDeaths) ? snap.plantDeaths : [])) {
      if (!fx || fx.id == null) continue;
      const dkey = 'pd|' + fx.id + '|' + String(fx.ts || fx.seq || '');
      if (co._plantDeathSeen.has(dkey)) continue;
      co._plantDeathSeen.add(dkey);
      if (co._plantDeathSeen.size > 500) { const first = co._plantDeathSeen.values().next().value; co._plantDeathSeen.delete(first); }
      const pe = mirror.plants.get(fx.id); const ent = pe && pe.entity;
      if (ent && ent.node && ent.node.isValid) {
        if (!ent.__coopPlantDying) guestPlayPlantDeathAnim(ent, fx);
      } else {
        if (!co._pendingPlantDeaths) co._pendingPlantDeaths = new Map();
        co._pendingPlantDeaths.set(fx.id, fx);
      }
    }
    if (!co._plantDeathDoneSeen) co._plantDeathDoneSeen = new Set();
    for (const fx of (Array.isArray(snap.plantDeathDone) ? snap.plantDeathDone : [])) {
      if (!fx || fx.id == null) continue;
      const dkey = 'pdd|' + fx.id + '|' + String(fx.ts || fx.seq || '');
      if (co._plantDeathDoneSeen.has(dkey)) continue;
      co._plantDeathDoneSeen.add(dkey);
      if (co._plantDeathDoneSeen.size > 500) { const first = co._plantDeathDoneSeen.values().next().value; co._plantDeathDoneSeen.delete(first); }
      const pe = mirror.plants.get(fx.id); const ent = pe && pe.entity;
      if (ent) {
        // Mirror the host's playDeathParticle + node.destroy at the exact moment its death clip
        // completes (PlayDeathParticle is called right before node.destroy in native Plant.die).
        try { if (typeof ent.playDeathParticle === 'function') ent.playDeathParticle(); } catch (e0) { /* ignore */ }
        try { if (pe.__coopHoldTimer) { clearTimeout(pe.__coopHoldTimer); pe.__coopHoldTimer = null; } } catch (e0) { /* ignore */ }
        try { pe.removed = true; mirror.plants.delete(fx.id); destroyMirror(ent); } catch (e0) { /* ignore */ }
        pushLog('plantdeath', 'guest plant death done id=' + fx.id);
      }
    }
    if (!co._armorDropSeen) co._armorDropSeen = new Set();
    for (const fx of (Array.isArray(snap.armorDrops) ? snap.armorDrops : [])) {
      if (!fx || fx.id == null) continue;
      const dkey = 'adrop|' + fx.id + '|' + String(fx.seq || fx.ts || '');
      if (co._armorDropSeen.has(dkey)) continue;
      const ze = mirror.zombies.get(fx.id); const z = ze && ze.entity;
      if (!z || !z.node || !z.node.isValid) continue;
      co._armorDropSeen.add(dkey);
      if (co._armorDropSeen.size > 300) { const first = co._armorDropSeen.values().next().value; co._armorDropSeen.delete(first); }
      let arm = null; try { if (fx.armorId != null && Array.isArray(z.armors)) arm = z.armors.find(a => a && armorAliasOf(a.ID != null ? a.ID : a.Zombie_Armor_Type) === fx.armorId) || z.armors[0] || null; } catch (e0) { arm = null; }
      if (arm) {
        try { if (typeof z.throwArmor === 'function') z.throwArmor(arm, fx.dir == null ? null : (Number(fx.dir) || 0)); } catch (e0) { /* ignore */ }
        try { if (arm.node && arm.node.isValid) arm.node.destroy(); } catch (e0) { /* ignore */ }
        try { const idx = z.armors.indexOf(arm); if (idx >= 0) z.armors.splice(idx, 1); } catch (e0) { /* ignore */ }
        pushLog('deathfx', 'guest armor drop id=' + fx.id + ' armor=' + (fx.armorId != null ? fx.armorId : '?'));
      }
    }
    if (!co._headDropSeen) co._headDropSeen = new Set();
    for (const fx of (Array.isArray(snap.headDrops) ? snap.headDrops : [])) {
      if (!fx || fx.id == null) continue;
      const dkey = 'hd|' + fx.id + '|' + String(fx.ts || fx.seq || '');
      if (co._headDropSeen.has(dkey)) continue;
      co._headDropSeen.add(dkey);
      if (co._headDropSeen.size > 300) { const first = co._headDropSeen.values().next().value; co._headDropSeen.delete(first); }
      const ze = mirror.zombies.get(fx.id); const z = ze && ze.entity;
      if (z && z.node && z.node.isValid && !z.__coopMirrorHeadDropped) {
        z.__coopMirrorHeadDropped = true;
        guestDropZombieHead(z, Number(fx.dir) || 0);
      }
    }
    if (!co._armDropSeen) co._armDropSeen = new Set();
    for (const fx of (Array.isArray(snap.armDrops) ? snap.armDrops : [])) {
      if (!fx || fx.id == null) continue;
      const dkey = 'ad|' + fx.id + '|' + String(fx.ts || fx.seq || '');
      if (co._armDropSeen.has(dkey)) continue;
      co._armDropSeen.add(dkey);
      if (co._armDropSeen.size > 300) { const first = co._armDropSeen.values().next().value; co._armDropSeen.delete(first); }
      const ze = mirror.zombies.get(fx.id); const z = ze && ze.entity;
      if (z && z.node && z.node.isValid && !z.__coopMirrorArmDropped) {
        z.__coopMirrorArmDropped = true;
        guestDropZombieArm(z, Number(fx.dir) || 0);
      }
    }
  } catch (e) { /* ignore */ }
  // Round 29: plant reconcile must run AFTER explosion/death FX marking so the mirror plant
  // exists long enough to hold its native pre-explosion body animation.
  reconcileList(mirror.plants, snap.plants, spawnPlantMirror, updatePlantMirror);
  const zList = [...(snap.zombies || [])];
  for (const dz of (snap.dyingZombies || [])) {
    if (!dz || dz.id == null || zList.some(x => x && x.id === dz.id)) continue;
    // Round 30: once a death FX was played and the held mirror was released, do not respawn
    // the same dying zombie from the host's still-animating dying list (that replayed Death).
    const dh = co._deathHandledIds && co._deathHandledIds.get(dz.id);
    if (dh && Date.now() - dh < 8000) continue;
    zList.push({ ...dz, dead: true, dying: true });
  }
  reconcileList(mirror.zombies, zList, spawnZombieMirror, updateZombieMirror, { keepDead: true });
  if (co._deathHandledIds && co._deathHandledIds.size) {
    const still = new Set(); for (const z2 of zList) if (z2 && z2.id != null) still.add(z2.id);
    // Round 30: do NOT delete handled ids just because they left zList; the host dying list may
    // still reference them, and deleting here let the same dying id respawn and replay its death.
    co._deathHandledIds.forEach((dt, did) => { if (Date.now() - dt > 8000) co._deathHandledIds.delete(did); });
  }
  reconcileList(mirror.projectiles, snap.projectiles, spawnProjectileMirror, updateProjectileMirror);
  reconcileList(mirror.drops, (snap.drops || []).map(d => ({ ...d, type: d.kind })), spawnDropMirror, updateDropMirror);
  reconcileMowers(snap.mowers);
  // Conveyor & tombstones are async reconciles; run at most one at a time and immediately retry with latest snapshot.
  try {
    if (snap.conveyor && !co._conveyorSyncBusy) {
      co._conveyorSyncBusy = true;
      Promise.resolve(guestReconcileConveyor(snap.conveyor)).catch((e) => noteMirrorError('conveyor sync: ' + (e && e.message || e))).finally(() => { co._conveyorSyncBusy = false; });
    }
    if (Array.isArray(snap.graves) && !co._tombSyncBusy) {
      co._tombSyncBusy = true;
      Promise.resolve(guestReconcileTombs(snap.graves)).catch((e) => noteMirrorError('tomb sync: ' + (e && e.message || e))).finally(() => { co._tombSyncBusy = false; });
    }
  } catch { /* ignore */ }
  // Round 12: host-authoritative pause state. Guest local pause screen follows the host:
  // switching to it opens/closes the local pause menu; when the host resumes (or cancels
  // its pause) the guest pause screen closes automatically.
  try {
    const uiP = uiComp();
    if (uiP && typeof snap.paused === 'boolean' && state.guestGameStarted && !state.ended) {
      const wantP = !!snap.paused, curP = !!uiP.paused;
      if (wantP) guestResetPowerLocal('host-paused');
      if (curP !== wantP) {
        co._applyingPause = true;
        try { M.UI.prototype.pauseMenu.call(uiP); } catch (e) { /* ignore */ }
        co._applyingPause = false;
        if (!!uiP.paused !== wantP) {
          try { uiP.paused = wantP; if (uiP.pauseScreen && uiP.pauseScreen.node) uiP.pauseScreen.node.active = wantP; } catch (e) { /* ignore */ }
        }
        pushLog('pause', 'guest followed host pause=' + wantP);
      }
    }
  } catch (e) { /* ignore */ }
  guestApplyHostSpeed(snap);
  state.snapshotDetail = snap;
  if (!state.ended && (snap.won || snap.lost)) {
    finishGuestGame(snap.won ? 'win' : 'lose', snap);
  }
  // Round 33: grid tile entities (GoldLeaf/TileTurnip/ice tiles) tied to the snapshot.
  try { if (Array.isArray(snap.tiles)) guestApplyTiles(snap.tiles); } catch (e) { /* ignore */ }
  // Round 34: generic one-shot/attached visual FX events (ParticleRes prefabs) + lifecycle ends.
  try { if (Array.isArray(snap.fx) || Array.isArray(snap.fxEnds)) guestApplyFxEvents(snap.fx, snap.fxEnds); } catch (e) { /* ignore */ }
  try { if (Array.isArray(snap.partSpawns)) guestApplyPartSpawns(snap.partSpawns); } catch (e) { /* ignore */ }
  try { if (Array.isArray(snap.partDrops)) guestApplyPartDrops(snap.partDrops); } catch (e) { /* ignore */ }
}

let guestSoundMod = null;
async function playGuestActionSound(kind) {
  try {
    if (!kind) return false;
    if (!guestSoundMod) guestSoundMod = await imp('SoundRescourses');
    const snd = guestSoundMod && (guestSoundMod.sounds || guestSoundMod.default || guestSoundMod.SoundRescourses);
    if (!snd) { pushWarn('sound: SoundRescourses.sounds missing'); return false; }
    if (kind === 'plant' && typeof snd.playPlantOnFloor === 'function') snd.playPlantOnFloor();
    else if (kind === 'plantWater' && typeof snd.playPlantOnWater === 'function') snd.playPlantOnWater();
    else if (kind === 'shovel' && typeof snd.playShovelDig === 'function') snd.playShovelDig();
    else if (kind === 'shovelWater' && typeof snd.playShovelDigWater === 'function') snd.playShovelDigWater();
    else if (kind === 'plantfood' && typeof snd.playPlantFood === 'function') snd.playPlantFood();
    else if (typeof snd.playOneShotTauri === 'function') snd.playOneShotTauri('Game_Plant', 1, 0.1);
    pushLog('sound', 'guest action sound ' + kind);
    return true;
  } catch (e) { pushWarn('guest sound ' + kind + ': ' + (e && e.message || e)); return false; }
}
async function playGuestCheatFx(kind, delta) {
  try {
    if (!guestSoundMod) guestSoundMod = await imp('SoundRescourses');
    const snd = guestSoundMod && (guestSoundMod.sounds || guestSoundMod.default || guestSoundMod.SoundRescourses);
    const d = Number(delta);
    if (kind === 'sun') {
      if (!(d > 0)) return true; // right-click subtract: native host is silent, only counter syncs
      const sc = sunComp();
      if (snd) {
        if (typeof snd.playCheatAdd === 'function') snd.playCheatAdd();
        if (sc && sc.addSound && typeof snd.playArray === 'function') snd.playArray(sc.addSound, 1, 0);
      }
      pushLog('cheat', 'guest fx sun add');
      return true;
    }
    if (kind === 'plantfood') {
      if (!(d > 0)) return true;
      const pf = pfComp();
      if (snd) {
        if (typeof snd.playOneShotTauri === 'function') snd.playOneShotTauri('Game_PlantFoodCollect', 1, 0.1);
        if (typeof snd.playCheatAdd === 'function') snd.playCheatAdd();
      }
      try {
        if (pf && pf.collectLight && pf.collectLight.playAnimation) {
          pf.collectLight.playAnimation('IconCollecting', 1);
          pf.busyCollecting = true;
        }
      } catch (e2) { /* ignore */ }
      pushLog('cheat', 'guest fx plantfood add');
      return true;
    }
    return false;
  } catch (e) { pushWarn('guest cheat fx ' + kind + ': ' + (e && e.message || e)); return false; }
}
function playGuestPowerFx(m) {
  if (ROLE !== 'guest' || !m) return;
  try {
    if (m.kind === 'cherry') {
      const l = Number(m.l), c = Number(m.c);
      let lnc = null;
      try { if (Number.isFinite(l) && Number.isFinite(c) && M.Square && M.Square.getLnC) lnc = M.Square.getLnC(l, c); } catch (e) { /* ignore */ }
      if (lnc && typeof lnc.explodeCherry3x3 === 'function') {
        // Damage 0: purely visual on the guest (mirror zombies are also guarded from local damage).
        lnc.explodeCherry3x3(0, false);
        pushLog('powerup', 'guest cherry fx at ' + l + ',' + c);
      }
    }
  } catch (e) { pushWarn('guest powerup fx ' + (m && m.kind) + ': ' + (e && e.message || e)); }
}
function onGuestIntentResult(m) {
  try {
    if (!m || m.kind === 'cheat') { if (m && m.kind === 'cheat' && !m.ok) pushLog('cheat', 'guest cheat rejected: ' + (m.err || 'unknown')); return; }
    if (m.kind === 'collectSun') {
      const e = mirror.suns.get(Number(m.id));
      if (m.ok) { if (e && e.entity && !e.entity.__coopLocalFly) playGuestSunCollectVisual(e.entity); }
      else if (e && e.entity) { try { e.entity.__coopIntentSent = false; } catch (e2) { /* ignore */ } }
      return;
    }
    if (m.kind !== 'cell') return;
    const pc = co._guestPendCell; co._guestPendCell = null;
    if (!m.ok) {
      // The host rejected the placement: put the guest's held card/tool back (the host
      // restored gsel, so the next snapshot does the same; do it immediately for snappy UI).
      if (pc && pc.sel >= -3 && pc.sel <= 9) {
        try {
          const ui = uiComp(); co._applyingUi = true;
          if (ui && (Number(ui.index) | 0) !== pc.sel) M.UI.prototype.tryChangingIndex.call(ui, pc.sel);
          co._applyingUi = false;
        } catch (e) { co._applyingUi = false; }
      }
      pushLog('intent', 'guest cell rejected: ' + (m.err || 'unknown'));
      return;
    }
    if (m.sound) void playGuestActionSound(m.sound);
  } catch (e) { /* ignore */ }
}
function onGuestData(m) {
  if (m.t === 'intentResult') { onGuestIntentResult(m); return; }
  if (m.t === 'cheatFx') {
    void playGuestCheatFx(String(m.kind || ''), m.delta);
    return;
  }
  if (m.t === 'powerupState') { applyGuestPowerState(m); return; }
  if (m.t === 'powerupFx') { playGuestPowerFx(m); return; }
  if (m.t === 'sunCollected') {
    // Host (or its native hover auto-collect) started collecting a sun: play the same ~1s
    // native flight on the guest mirror. Counter/target still come from host snapshots.
    try {
      const id = Number(m.id);
      const e = mirror.suns.get(id);
      if (e && e.entity) playGuestSunCollectVisual(e.entity);
    } catch (err) { /* ignore */ }
    return;
  }
  if (m.t === 'guestReadyState') {
    deckState.guestReady = !!m.ok;
    state.guestReadyAck = { ok: !!m.ok, got: Number(m.got) || 0, need: Number(m.need) || 0, reason: m.reason || null, at: Date.now() };
    if (!m.ok) {
      state.guestChooserReady = false;
      showToast('主机只收到你的卡组 ' + (Number(m.got) || 0) + '/' + (Number(m.need) || 0) + '，请补选后重新点击「一起摇滚吧」', 3200);
      pushLog('deck', 'host rejected guest ready: got=' + m.got + ' need=' + m.need + (m.reason ? ' ' + m.reason : ''));
    } else {
      state.guestChooserReady = true;
      showToast('主机已确认你的准备（' + (Number(m.got) || 0) + '/' + (Number(m.need) || 0) + '），等待房主开始…', 2600);
      pushLog('deck', 'host acknowledged guest ready ' + m.got + '/' + m.need);
    }
    updateHud();
    return;
  }
  if (m.t === 'snapshot') {
    if (state.frozen && state.guestGameStarted) { applySnapshot(m); return; }
    pendingSnapshot = m;
    maybeMirrorChooserSnapshot(m);
    return;
  }
  if (m.t === 'ended') {
    guestResetPowerLocal('host-ended');
    if (!state.ended) {
      if (state.frozen && state.guestGameStarted) finishGuestGame(m.result === 'lose' ? 'lose' : 'win', m);
      else { pendingEnded = m.result === 'lose' ? 'lose' : 'win'; }
    }
    return;
  }
  if (m.t === 'start') {
    const mTs = m.ts != null ? m.ts : null;
    const prevTs = state.hostStartTs;
    const isNewSession = mTs != null && prevTs != null && mTs !== prevTs;
    pendingStart = m;
    if (mTs != null) state.hostStartTs = mTs;
    state.startInfo = { levelId: m.levelId || CURRENT_LEVEL, cards: m.cards || [], lawn: m.lawn ?? null, hostName: m.hostName || null, ts: mTs, choosing: !!m.choosing, noChooser: !!m.noChooser };
    if (m.hostName) connState.peerName = String(m.hostName).slice(0, 24);
    pushLog('guest', 'start level=' + (m.levelId || '') + ' choosing=' + !!m.choosing + ' noChooser=' + !!m.noChooser + ' cards=' + JSON.stringify(m.cards || []) + ' resync=' + !!m.resync + ' ts=' + m.ts);
    if (state.guestGameStarted || co._guestTransitioning || state.phase === 'transition') {
      if (!isNewSession) return; // resync of the current session
      if (m.levelId && String(m.levelId) !== CURRENT_LEVEL) { CURRENT_LEVEL = String(m.levelId); co.levelId = CURRENT_LEVEL; state.currentLevelId = CURRENT_LEVEL; }
      const oldEpoch = sceneState.guestLevelEpoch;
      const info = sceneState.hostInfo;
      const sceneWillFollow = !!(info && info.scene === 'inGameScene' && (Number(info.levelEpoch) || 0) !== oldEpoch);
      if (sceneWillFollow) {
        // The host's scene frame carries the new level epoch; the scene watcher re-enters the
        // level via gotoNextLevel. Fallback: if that has not happened after ~1.2s, drive it here.
        setTimeout(() => {
          if (state.guestGameStarted && sceneState.guestLevelEpoch === oldEpoch && !sceneState.applying && pendingStart && pendingStart.ts === mTs) void guestBeginTransition(m);
        }, 1200);
      } else {
        void guestBeginTransition(m);
      }
      return;
    }
    // Not in a running match yet: if we are at the chooser/starting phase for this level, the
    // snapshots drive chooser mirroring; for no-chooser levels just wait for auto gameStarted.
    if (m.noChooser && lc() && sceneName() === 'inGameScene' && state.phase !== 'menu' && !guestStartBusy) {
      void guestFinalizeNoChooser(m);
    }
    return;
  }
  if (m.t === 'hello' || m.t === 'guest-ready' || m.t === 'status' || m.t === 'guest-ended') return;
}
let pendingEnded = null;
let guestStartBusy = false;
// Mirror the host's chosen cards during the native seed chooser phase (guest never picks locally).
function mirrorGuestChosenCards(types) {
  try {
    const cards = cardsComp(); const c = lc(); if (!cards || !c) return;
    if (c.rocked || c.gameStarted) return;
    const target = Array.isArray(types) ? types.slice() : [];
    const cur = (cards.CFs || []).map(cf => cf.isImitater ? 'imitater' : cf.Type);
    if (cur.length === target.length && cur.every((t, i) => t === target[i])) return;
    ensureCardSlots();
    try { cards.spliceAllCards(); } catch { /* ignore */ }
    ensureCardSlots();
    for (const t of target) {
      if ((cards.CFs || []).length >= (cards.maxSlotCount || target.length)) break;
      try { cards.addCardByPlantTypeFromSeedbank(t); } catch (e) { noteMirrorError('guest mirror card ' + t + ': ' + (e.message || e)); }
    }
    state.chosenCards = (cards.CFs || []).map(cf => cf.Type);
    pushLog('guest', 'mirrored chosen cards=' + JSON.stringify(state.chosenCards));
  } catch (e) { noteMirrorError('mirrorGuestChosenCards: ' + (e.message || e)); }
}
// A snapshot arrived while the guest is not frozen (chooser phase): mirror the chosen cards,
// and finalize as soon as the host's snapshot says gameStarted=true.
function maybeMirrorChooserSnapshot(snap) {
  try {
    if (ROLE !== 'guest' || !snap || state.guestGameStarted) return;
    if (sceneName() !== 'inGameScene' || !lc() || !cardsComp()) return;
    if (snap.levelId && String(snap.levelId) !== CURRENT_LEVEL) return;
    if (snap.levelEpoch != null && Number(snap.levelEpoch) !== sceneState.guestLevelEpoch) {
      // Host already started this level but the guest's local epoch counter is behind (late
      // join / quick host refresh / reused room): adopt the host epoch while the guest is
      // still in its chooser, otherwise every started snapshot would be dropped forever and
      // the guest would stay on SeedChooser (准备中) while the host plays on.
      if (snap.started && snap.levelId && String(snap.levelId) === CURRENT_LEVEL && lc() && !lc().gameStarted) {
        sceneState.guestLevelEpoch = Number(snap.levelEpoch);
        pushLog('guest', 'adopted host levelEpoch=' + sceneState.guestLevelEpoch + ' from started snapshot');
      } else return;
    }
    if ((state.phase === 'menu' || state.phase === 'transition') && !(snap.started && lc() && !lc().gameStarted)) return;
    if (snap.phase === 'choosing' || (snap.chooser && !snap.started)) {
      // Round 10: both players pick their own decks; only update chooser metadata, never
      // overwrite the guest's locally chosen cards with the host's list.
      state.chooser = snap.chooser || null;
      if (state.phase !== 'choosing') setPhase('choosing');
      // If the guest's local chooser is not laid out yet, make sure slots exist so it can pick.
      try { ensureCardSlots(); } catch (e) { /* ignore */ }
    }
    if (snap.started && !state.guestStarting) {
      // Decide from the HOST's start metadata / snapshot, not our own chooseCardMode: a late
      // guest's level data may not be parsed yet (chooseCardMode still false), which used to
      // send a chooser level down the no-chooser path -> 45s timeout & stuck SeedChooser.
      const st = pendingStart || state.startInfo || {};
      const hostChooser = st.choosing === true || st.noChooser === false ||
        !!(snap.chooser && Number(snap.chooser.max) > 0) || !!(M.LevelPlay && M.LevelPlay.chooseCardMode);
      const chooserMode = hostChooser && !(st.noChooser === true);
      if (chooserMode) void guestFinalizeStart(snap); else void guestFinalizeNoChooser(pendingStart || {});
    }
  } catch (e) { pushWarn('maybeMirrorChooserSnapshot: ' + (e.message || e)); }
}
async function guestFinalizeStart(snap) {
  if (ROLE !== 'guest' || guestStartBusy || state.guestGameStarted) return;
  const c = lc(), cards = cardsComp();
  if (!c || !cards || sceneName() !== 'inGameScene') return;
  if (snap && snap.levelId && String(snap.levelId) !== CURRENT_LEVEL) return;
  guestStartBusy = true;
  try {
    co._guestHoldSim = false; state.guestHoldSim = false; // host already gameStarted: unfreeze our own start sequence
    state.guestStarting = true; setPhase('starting'); setFrozen(false);
    // Round 13: whether the host started a chooser level must come from the host's start
    // metadata, NOT from our not-yet-parsed local LevelPlay.chooseCardMode. When the host
    // pressed Let's Rock before our local chooser mode was parsed, chooseCardMode could
    // still be false here -> we treated it as a no-chooser level, skipped the deck top-up
    // and let the guest start with an EMPTY seed bank (no cards). Wait until the local
    // chooser mode/maxSlotCount is actually parsed & laid, then fill the deck.
    let hostStartMeta = null;
    try { hostStartMeta = pendingStart || state.startInfo || null; } catch (e) { hostStartMeta = null; }
    const wantsChooser = !!(hostStartMeta && (hostStartMeta.choosing === true || hostStartMeta.noChooser === false)) ||
      (!(hostStartMeta && hostStartMeta.noChooser === true) && !!(M.LevelPlay && M.LevelPlay.chooseCardMode));
    pushLog('guest', 'guestFinalizeStart wantsChooser=' + wantsChooser + ' localChooseCardMode=' + !!(M.LevelPlay && M.LevelPlay.chooseCardMode));
    try {
      await waitUntil(() => {
        try {
          const c0 = lc(); const cd0 = cardsComp();
          if (!c0 || !cd0 || sceneName() !== 'inGameScene' || !c0.levelNameString) return false;
          ensureCardSlots();
          if (!wantsChooser) return true;
          // Chooser level: wait for the local LevelPlay chooser mode + slot count to be
          // parsed. Never fall back to "no chooser" just because chooseCardMode is still false.
          const sc0 = cd0.seedChooser;
          const shown0 = !!(cd0.shown && sc0 && sc0.node && sc0.node.worldPosition && sc0.node.worldPosition.y > -500);
          return !!(M.LevelPlay && M.LevelPlay.chooseCardMode) && Number(cd0.maxSlotCount) > 0 && cd0.laid === true && shown0;
        } catch (e) { return false; }
      }, wantsChooser ? 35000 : 15000, 'guest local chooser ready (late join)', 120);
    } catch (e) { pushWarn('guestFinalizeStart local chooser: ' + (e.message || e)); }
    // Round 10: the guest keeps its OWN chooser deck (picked locally, same or different cards
    // from the host's). Only if the host started before the guest finished picking, top up
    // the remaining slots from the guest's own available seed list.
    ensureCardSlots();
    try {
      const cd0 = cardsComp();
      const max0 = Number(cd0?.maxSlotCount) || 0;
      if (cd0 && max0 > 0 && (cd0.CFs || []).length < max0) {
        const avail = (cd0.seedChooser?.CFs || []).map(x => x.Type).filter(Boolean);
        const cur = new Set((cd0.CFs || []).map(cf => cf.Type));
        const fallback = ['sunflower', 'peashooter', 'wallnut', 'potatomine'];
        for (const tp of [...avail, ...fallback]) {
          if ((cd0.CFs || []).length >= max0) break;
          if (cur.has(tp)) continue;
          try { const before = (cd0.CFs || []).length; cd0.addCardByPlantTypeFromSeedbank(tp); if ((cd0.CFs || []).length > before) cur.add(tp); } catch (e) { /* ignore */ }
          await sleep(140);
        }
      }
    } catch (e) { pushWarn('guest chooser top-up: ' + (e.message || e)); }
    // Publish the final guest deck to the host (needed for guest card cooldowns/spawning).
    try {
      const finalCards = cardsComp();
      const list = guestDeckListFromCards(finalCards);
      if (list.length) {
        deckState.guestDeck = list; deckState.guestSig = list.map(x => x.type).join('|');
        sendFrame({ t: 'guestDeck', cards: list, ready: true, max: Number(finalCards?.maxSlotCount) || 0 });
      } else if (wantsChooser) {
        pushWarn('guestFinalizeStart: guest deck still empty before letsRock (CFs=' + ((finalCards?.CFs || []).length) + ', max=' + (finalCards?.maxSlotCount || 0) + ')');
      }
    } catch (e) { /* ignore */ }
    await sleep(140);
    ensureCardSlots();
    co._guestLetsRock = true;
    let started = false;
    for (let attempt = 0; attempt < 3 && !started; attempt++) {
      try {
        if (attempt > 0) {
          // Previous Let's Rock didn't lead to gameStarted (e.g. chooser tween/detail state
          // on the guest): make sure the deck is full, clear the game's 'rocked' flag and
          // retry; host snapshots keep arriving so the state cannot stay stuck.
          ensureCardSlots();
          const cd1 = cardsComp(); const max1 = Number(cd1?.maxSlotCount) || 0;
          if (cd1 && max1 > 0 && (cd1.CFs || []).length < max1) {
            const cur1 = new Set((cd1.CFs || []).map(cf => cf.Type));
            for (const tp of ['sunflower', 'peashooter', 'wallnut', 'potatomine']) { if ((cd1.CFs || []).length >= max1) break; if (cur1.has(tp)) continue; try { cd1.addCardByPlantTypeFromSeedbank(tp); cur1.add(tp); } catch (e) { /* ignore */ } await sleep(120); }
          }
          try { c.rocked = false; } catch (e) { /* ignore */ }
          pushLog('guest', 'guestFinalizeStart retry letsRock #' + attempt);
        }
        if (!c.rocked) {
          // Round 16: guest mirrors a host that already pressed Let's Rock -> skip the native
          // camera pan-in and Ready/Set/Plant warnings so the guest does not sit on the chooser
          // ("开始页面") for ~4s while the host is already playing.
          try { if (c.levelIntroProps) c.levelIntroProps.PanMoveLeftTime = 0.02; } catch (e) { /* ignore */ }
          try { c.alreadyReadySetPlant = true; } catch (e) { /* ignore */ }
          c.letsRock();
        }
      } catch (e) { pushWarn('guest letsRock[' + attempt + ']: ' + (e.message || e)); }
      try { await waitUntil(() => lc()?.gameStarted === true, attempt === 0 ? 15000 : 12000, 'guest gameStarted#' + attempt, 80); started = true; } catch (e) { pushWarn('guest gameStarted attempt ' + attempt + ': ' + (e.message || e)); }
    }
    if (!started) throw new Error('guest gameStarted timeout after retries');
    guestOnGameStarted();
  } catch (e) { pushWarn('guestFinalizeStart: ' + (e.message || e)); }
  finally { co._guestLetsRock = false; state.guestStarting = false; guestStartBusy = false; }
}
async function guestFinalizeNoChooser(m) {
  if (ROLE !== 'guest' || guestStartBusy || state.guestGameStarted) return;
  if (sceneName() !== 'inGameScene' || !lc()) return;
  guestStartBusy = true;
  try {
    co._guestHoldSim = false; state.guestHoldSim = false; // host already gameStarted: let our auto gameStart run
    state.guestStarting = true; setPhase('starting'); setFrozen(false);
    await waitUntil(() => lc()?.gameStarted === true, 45000, 'guest no-chooser gameStarted', 100);
    guestOnGameStarted();
  } catch (e) { pushWarn('guestFinalizeNoChooser: ' + (e.message || e)); }
  finally { co._guestLetsRock = false; state.guestStarting = false; guestStartBusy = false; }
}
function guestOnGameStarted() {
  co._guestLetsRock = false;
  try {
    co._guestHoldSim = false; state.guestHoldSim = false;
    setFrozen(true);
    state.guestGameStarted = true; state.guestStartedTs = state.hostStartTs;
    clearGameplayOverlays();
    guestLastLc = lc();
    state.startCards = (cardsComp()?.CFs || []).map(cf => cf.Type);
    state.hostChoosingStage = null;
    setPhase('frozen');
    sendFrame({ t: 'guest-ready', seat: 1, room: ROOM, levelId: CURRENT_LEVEL, frozen: true });
    if (pendingSnapshot) { const s = pendingSnapshot; pendingSnapshot = null; applySnapshot(s); }
    if (pendingEnded) { const pe = pendingEnded; pendingEnded = null; finishGuestGame(pe); }
    state.ready = true; co.ready = true;
    pushLog('guest', 'gameStarted -> frozen & ready; cards=' + JSON.stringify(state.startCards));
    updateHud();
  } catch (e) { pushWarn('guestOnGameStarted: ' + (e.message || e)); }
}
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
    applyGuestSunValues(m.sun, (typeof m.sunTarget === 'number' ? m.sunTarget : m.sun), (typeof m.sunShown === 'number' ? m.sunShown : m.sun));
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
    co._guestLetsRock = false;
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
  state.guestGameStarted = false; state.guestStarting = false; guestStartBusy = false;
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
  co._guestLetsRock = false;
  guestLastLc = c;
  // Round 5: hold the guest's own level/Character simulation while the host is choosing.
  co._guestHoldSim = true; state.guestHoldSim = true;
  pushLog('guest', 'new level instance detected: level=' + CURRENT_LEVEL + ' epoch=' + sceneState.guestLevelEpoch + ' -> reset & wait chooser');
  setFrozen(false);
  state.guestGameStarted = false; state.guestStarting = false; guestStartBusy = false;
  deckState.guestReady = false; deckState.sentSig = ''; deckState.guestDeck = []; deckState.guestSig = '';
  state.snapshots = 0; state.snapAt = 0; state.seq = 0; state.snapshot = null; co.snapshot = null; co.lastSnapshot = null;
  state.hostChoosingStage = null; state.chooser = null; state.chosenCards = [];
  pendingSnapshot = null; pendingEnded = null; state.hostEnded = null;
  guestResetPowerLocal('new-level');
  co._mowerRefs = {}; co._mowerEverHad = {};
  resetGuestEnded(); hideEndOverlay();
  clearMirrors();
  state.phase = 'level';
  await sleep(1800);
  await waitChooserReady();
  co._guestTransitioning = false;
  const chooserMode = !!(M.LevelPlay && M.LevelPlay.chooseCardMode);
  renderLevelPanel();
  sendFrame({ t: 'status', seat: 1, phase: 'chooser', levelId: CURRENT_LEVEL, scene: sceneName() });
  pushLog('guest', 'chooser ready level=' + CURRENT_LEVEL + ' chooserMode=' + chooserMode + ' pendingStart=' + !!pendingStart + ' ts=' + (pendingStart && pendingStart.ts));
  if (chooserMode) {
    state.hostChoosingStage = 'choosing';
    setPhase('choosing');
    // Re-apply a snapshot that arrived while we were loading (host may already have picked cards / started).
    if (pendingSnapshot) { const s = pendingSnapshot; pendingSnapshot = null; maybeMirrorChooserSnapshot(s); }
  } else {
    state.hostChoosingStage = 'starting';
    setPhase('starting');
    if (pendingSnapshot) { const s = pendingSnapshot; pendingSnapshot = null; maybeMirrorChooserSnapshot(s); }
    if (pendingStart && pendingStart.noChooser) void guestFinalizeNoChooser(pendingStart);
    else if (pendingSnapshot && pendingSnapshot.started) void guestFinalizeNoChooser(pendingStart || {});
  }
  updateHud();
}

// Destroy every mirrored entity and reset the guest's mirror tables. Used when a NEW host
// session (host page refresh) takes over: the old host's __netId namespace is void.
function clearMirrors(keepHolds) {
  const nowH = Date.now();
  for (const map of [mirror.plants, mirror.zombies, mirror.suns, mirror.projectiles, mirror.drops, mirror.tombs]) {
    for (const [id, e] of [...map]) {
      const ent = e.entity;
      // Round 32: resync must not destroy a plant/zombie death animation that is still
      // playing under a host-event hold (it is intentionally absent from the snapshot lists).
      if (keepHolds && ent && ((ent.__coopHoldUntil && nowH < ent.__coopHoldUntil) || (ent.__coopHoldAnimUntil && nowH < ent.__coopHoldAnimUntil))) continue;
      e.removed = true;
      if (ent) destroyMirror(ent);
    }
    for (const [id, e] of [...map]) {
      const ent = e.entity;
      if (keepHolds && ent && ((ent.__coopHoldUntil && nowH < ent.__coopHoldUntil) || (ent.__coopHoldAnimUntil && nowH < ent.__coopHoldAnimUntil))) continue;
      map.delete(id);
    }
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
    applyGuestSunValues(m.sun, (typeof m.sunTarget === 'number' ? m.sunTarget : m.sun), (typeof m.sunShown === 'number' ? m.sunShown : m.sun));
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
async function guestBoot() {
  await waitUntil(() => sceneName() === 'mainScene', 180000, 'guest mainScene', 200);
  bootReport('main', 82, '主菜单已加载，正在同步房间存档…');
  enforceDefaultChinese();
  await loadCatalog().catch(() => {});
  const got = await waitInitialRoomSave(2500);
  roomSaveBoot.received = true;
  if (got && roomSaveBoot.data) {
    pushLog('save', 'guest boot: room save rev=' + roomSaveBoot.rev + ' -> applying');
    await applyRoomSaveToGame(roomSaveBoot.data, roomSaveBoot.rev, { refresh: true });
  } else {
    pushWarn('guest boot: no room save yet (will apply when host saves)');
  }
  startSceneWatcher();
  bootReport('sync', 96, '房间存档已同步，正在进入主菜单…');
  setPhase('menu'); state.ready = true; co.ready = true; mainMenuReady = true;
  bootReadySignal(); updateHud();
  sendFrame({ t: 'status', seat: 1, phase: 'menu', levelId: CURRENT_LEVEL, scene: sceneName(), name: NAME });
  pushLog('guest', 'boot ready at main menu (save=' + (got ? 'rev=' + saveState.appliedRev : 'none') + ')');
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
// Engine race guard: WorldMap.showPlant()/unlock() are async and continue after the world map
// scene was torn down (fast guest scene following) where this.islandNode is already null.
// Catch those benign late rejections so they never surface as uncaught page errors.
function installWorldMapGuard() {
  const W = M.WorldMap;
  if (!W || !W.prototype || W.prototype.__coopAsyncGuard) return;
  let wrapped = 0;
  for (const fn of Object.getOwnPropertyNames(W.prototype)) {
    if (fn === 'constructor' || fn.startsWith('__coop')) continue;
    const desc = Object.getOwnPropertyDescriptor(W.prototype, fn);
    if (!desc || typeof desc.value !== 'function') continue;
    const orig = desc.value;
    W.prototype[fn] = function () {
      try {
        const r = orig.apply(this, arguments);
        if (r && typeof r.then === 'function') {
          // Swallow the rejection in a resolved promise so callers awaiting it don't throw either.
          return Promise.resolve(r).catch((e) => {
            const m = String(e && e.message || e);
            if (/Cannot read properties of null|is not a scene|addRef|undefined \(reading/.test(m)) {
              state.warnings.push('worldmap ' + fn + ' late rejection ignored: ' + m); if (state.warnings.length > 40) state.warnings.shift();
              return undefined;
            }
            throw e;
          });
        }
        return r;
      } catch (e) {
        const m = String(e && e.message || e);
        if (/Cannot read properties of null|is not a scene|addRef|undefined \(reading/.test(m)) {
          state.warnings.push('worldmap ' + fn + ' sync race ignored: ' + m); if (state.warnings.length > 40) state.warnings.shift();
          return undefined;
        }
        throw e;
      }
    };
    wrapped++;
  }
  W.prototype.__coopAsyncGuard = true;
  pushLog('patch', 'WorldMap async guard installed (' + wrapped + ' methods)');
}
// Engine race guard: levelController.showZombies()/readLevelJson()/showDinosaurs() are async
// and keep awaiting (zombie display animations) after a fast scene switch; the destroyed
// component's fields (zombieDisplayer/node) become null. Swallow those late rejections.
// Same engine teardown race for the world map scene component (worldMapScene.ts): its
// switchWM()/loadWM() chain calls this.setEpicButton()/KeyShower after awaits; if the scene is
// torn down mid-await the component fields are null. Swallow the late rejection.
function installWorldMapSceneGuard() {
  const S = M.WorldMapScene;
  if (!S || !S.prototype || S.prototype.__coopAsyncGuard) return;
  let wrapped = 0;
  for (const fn of Object.getOwnPropertyNames(S.prototype)) {
    if (fn === 'constructor' || fn.startsWith('__coop')) continue;
    const desc = Object.getOwnPropertyDescriptor(S.prototype, fn);
    if (!desc || typeof desc.value !== 'function') continue;
    const orig = desc.value;
    S.prototype[fn] = function () {
      try {
        const r = orig.apply(this, arguments);
        if (r && typeof r.then === 'function') {
          return Promise.resolve(r).catch((e) => {
            const m = String(e && e.message || e);
            if (/Cannot read properties of null|undefined \(reading|is not a scene|addRef/.test(m)) {
              state.warnings.push('worldMapScene.' + fn + ' late rejection ignored: ' + m); if (state.warnings.length > 40) state.warnings.shift();
              return undefined;
            }
            throw e;
          });
        }
        return r;
      } catch (e) {
        const m = String(e && e.message || e);
        if (/Cannot read properties of null|undefined \(reading|is not a scene|addRef/.test(m)) {
          state.warnings.push('worldMapScene.' + fn + ' race ignored: ' + m); if (state.warnings.length > 40) state.warnings.shift();
          return undefined;
        }
        throw e;
      }
    };
    wrapped++;
  }
  S.prototype.__coopAsyncGuard = true;
  pushLog('patch', 'WorldMapScene async guard installed (' + wrapped + ' methods)');
}
function installLevelAsyncGuard() {
  const LP = M.LevelPlay;
  if (!LP || !LP.prototype || LP.prototype.__coopAsyncGuard) return;
  let wrapped = 0;
  for (const fn of ['showZombies', 'readLevelJson', 'showDinosaurs']) {
    const orig = LP.prototype[fn];
    if (typeof orig !== 'function') continue;
    LP.prototype[fn] = function () {
      try {
        const r = orig.apply(this, arguments);
        if (r && typeof r.then === 'function') {
          return Promise.resolve(r).catch((e) => {
            const m = String(e && e.message || e);
            if (/Cannot read properties of null|undefined \(reading|is not a scene|addRef/.test(m)) {
              state.warnings.push('levelController.' + fn + ' late rejection ignored: ' + m); if (state.warnings.length > 40) state.warnings.shift();
              return undefined;
            }
            throw e;
          });
        }
        return r;
      } catch (e) {
        const m = String(e && e.message || e);
        if (/Cannot read properties of null|undefined \(reading|is not a scene|addRef/.test(m)) {
          state.warnings.push('levelController.' + fn + ' race ignored: ' + m); if (state.warnings.length > 40) state.warnings.shift();
          return undefined;
        }
        throw e;
      }
    };
    wrapped++;
  }
  LP.prototype.__coopAsyncGuard = true;
  pushLog('patch', 'LevelPlay async guard installed (' + wrapped + ' methods)');
}
// Round 5: conveyor prototypes (guest frozen -> no local drain; guest chooseCard -> selectConveyor intent)
function installConveyorPatches() {
  const C = M.Conveyor;
  if (!C || !C.prototype || C.prototype.__coopPatch) return;
  const origUpdate = C.prototype.update;
  if (typeof origUpdate === 'function') {
    C.prototype.update = function (dt) {
      const w = window.__coop;
      if (w && w.role === 'guest' && (w.frozen || w._guestHoldSim)) return;
      return origUpdate.call(this, dt);
    };
  }
  const origChoose = C.prototype.chooseCard;
  if (typeof origChoose === 'function') {
    C.prototype.chooseCard = function (card, ca) {
      const w = window.__coop;
      if (w && w.role === 'guest' && (w.frozen || w._guestHoldSim) && !w._applyingConveyor) {
        try { w.sendIntent('selectConveyor', { type: (card && (card.Type || (card.ca && card.ca.Type))) || null, index: 8 }); } catch { /* ignore */ }
        // local highlight only: guest conveyor is frozen and placement is host-side
        return origChoose.apply(this, arguments);
      }
      return origChoose.apply(this, arguments);
    };
  }
  C.prototype.__coopPatch = true;
  pushLog('patch', 'Conveyor update freeze + guest chooseCard intercept installed');
}
// Round 5: also guard the remaining async engine classes that can outlive a torn-down scene
// during rapid restart / level switch / noChooser transitions. Only benign teardown errors
// (null/undefined reads, asset-not-a-scene, addRef) are swallowed and recorded in state().warnings.
function recordGuardEvent(label, fn, kind, m) {
  const msg = label + '.' + fn + ' ' + kind + ' ignored: ' + m;
  state.guardEvents = (state.guardEvents || 0) + 1;
  // state().warnings whitelist covers the worldmap/worldMapScene/levelController teardown guards.
  if (/^(worldmap|worldMapScene|levelController)\b/.test(label)) {
    state.warnings.push(msg); if (state.warnings.length > 40) state.warnings.shift();
  }
  pushLog('guard', msg);
}
function installGenericAsyncGuard(cls, label) {
  if (!cls || !cls.prototype || cls.prototype.__coopGenericGuard) return;
  let wrapped = 0;
  for (const fn of Object.getOwnPropertyNames(cls.prototype)) {
    if (fn === 'constructor' || fn.startsWith('__coop')) continue;
    const desc = Object.getOwnPropertyDescriptor(cls.prototype, fn);
    if (!desc || typeof desc.value !== 'function') continue;
    const orig = desc.value;
    cls.prototype[fn] = function () {
      try {
        const r = orig.apply(this, arguments);
        if (r && typeof r.then === 'function') {
          return Promise.resolve(r).catch((e) => {
            const m = String(e && e.message || e);
            if (/Cannot read properties of null|undefined \(reading|is not a scene|addRef/.test(m)) {
              recordGuardEvent(label, fn, 'late rejection', m);
              return undefined;
            }
            throw e;
          });
        }
        return r;
      } catch (e) {
        const m = String(e && e.message || e);
        if (/Cannot read properties of null|undefined \(reading|is not a scene|addRef/.test(m)) {
          recordGuardEvent(label, fn, 'race', m);
          return undefined;
        }
        throw e;
      }
    };
    wrapped++;
  }
  cls.prototype.__coopGenericGuard = true;
  pushLog('patch', label + ' async guard installed (' + wrapped + ' methods)');
}
function installExtraAsyncGuards() {
  installGenericAsyncGuard(M.Cards, 'Cards');
  installGenericAsyncGuard(M.Store, 'Store');
  installGenericAsyncGuard(M.AwardScene, 'AwardScene');
  installGenericAsyncGuard(M.Conveyor, 'Conveyor');
  installGenericAsyncGuard(M.levelController, 'levelController');
}
function installStoreTabPatch() {
  const S = M.Store;
  if (!S || !S.prototype || S.prototype.__coopTabPatch) return;
  const map = { switchToPlants: 'Plants', switchToUpgrades: 'Upgrades', switchToCoin: 'Coin', switchToGem: 'Gem', switchToZen: 'Zen', switchToCostume: 'Costume' };
  for (const [fn, tab] of Object.entries(map)) {
    const orig = S.prototype[fn];
    if (typeof orig !== 'function') continue;
    S.prototype[fn] = function () { try { this.__coopTab = tab; } catch { /* ignore */ } return orig.apply(this, arguments); };
  }
  S.prototype.__coopTabPatch = true;
  pushLog('patch', 'Store tab patch installed');
}
function onDataMessage(m) {
  if (!m || typeof m !== 'object') return;
  if (m.t === 'ping') { handlePing(m); return; }
  if (m.t === 'pong') { handlePong(m); return; }
  if (m.t === 'cursor') { onRemoteCursor(m); return; }
  if (m.t === 'hello' || m.t === 'status') { if (m.name) connState.peerName = String(m.name).slice(0, 24); }
  if (m.t === 'scene') {
    if (ROLE === 'guest') {
      sceneState.hostInfo = m;
      if (m.hostName) connState.peerName = String(m.hostName).slice(0, 24);
      // While the host is still on its own splash screen, never follow: chasing it
      // (or retrying a failed follow every 250ms) burns CPU and lags a shared browser.
      if (m.scene === 'splashScene' || m.scene === 'preSplashScene') return;
      if (mainMenuReady && !sceneState.applying && Date.now() >= (sceneState.nextFollowAt || 0) && !guestSceneMatches(m)) void guestFollowHostScene(m);
      else if (m.scene === 'worldMapScene') guestApplyWorldMapX(m);
      else if (m.scene === 'storeScene') guestApplyStoreScroll(m);
      else if (m.scene === 'mainScene') guestApplyMainPanels(m);
      else if (m.scene === 'almanacScene' && sceneName() === 'almanacScene') guestApplyAlmanac(m);
    } else { onHostData(m); }
    return;
  }
  if (m.t === 'resync') {
    if (ROLE === 'guest') void guestApplyResync(m);
    return;
  }
  if (m.t === 'guest-ended' || m.t === 'hello' || m.t === 'status') { /* handled above / logged on host */ }
  if (ROLE === 'host') onHostData(m); else onGuestData(m);
}

// Round 21b: battle freeze detection/recovery. The guest screenshot showed live HUD + black canvas;
// cc.director can stop advancing without any thrown error, so watch director.getTotalFrames(),
// record page errors / WebGL context loss, show a clear overlay, and let the guest self-recover
// (reload back into the same room/seat) once per 45s; the host gets a manual reload button.
const freezeWatch = { frames: -1, at: 0, stalled: false, overlay: null, ctxLost: false, timer: null, pausedAt: 0, cooldownUntil: 0, autoResumeAt: 0 };
function removeFreezeOverlay() {
  try { if (freezeWatch.overlay && freezeWatch.overlay.parentNode) freezeWatch.overlay.parentNode.removeChild(freezeWatch.overlay); } catch (e) { /* ignore */ }
  freezeWatch.overlay = null;
  if (freezeWatch.timer) { clearTimeout(freezeWatch.timer); freezeWatch.timer = null; }
}
function showFreezeOverlay(diag) {
  if (freezeWatch.overlay) return;
  try {
    const wrap = document.createElement('div');
    wrap.id = 'pz-coop-freeze';
    wrap.style.cssText = 'position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;background:rgba(8,12,20,.72);color:#fff;font-family:system-ui,"Microsoft YaHei",sans-serif;';
    const card = document.createElement('div');
    card.style.cssText = 'max-width:560px;padding:22px 26px;border-radius:12px;background:#111a2b;border:1px solid #f0a020;box-shadow:0 12px 40px rgba(0,0,0,.5);';
    const h = document.createElement('div');
    h.textContent = '游戏画面可能卡住';
    h.style.cssText = 'font-size:20px;font-weight:700;margin-bottom:10px;color:#ffcf66;';
    const d = document.createElement('div');
    d.textContent = diag + '（已尝试自动恢复；可点击「继续等待」关闭提示，或点击「重新加载」手动恢复到同一房间）';
    d.style.cssText = 'font-size:13px;line-height:1.7;color:#c9d4e6;white-space:pre-wrap;word-break:break-all;margin-bottom:16px;';
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:10px;flex-wrap:wrap;';
    const btn = document.createElement('button');
    btn.id = 'pz-coop-freeze-reload';
    btn.textContent = '重新加载';
    btn.style.cssText = 'padding:9px 22px;border:0;border-radius:8px;background:#f0a020;color:#1a1200;font-weight:700;font-size:15px;cursor:pointer;';
    btn.addEventListener('click', () => {
      try { sessionStorage.setItem('pvz2_freeze_manual_reload_at', String(Date.now())); } catch (e) { /* ignore */ }
      try { location.reload(); } catch (e) { location.href = location.href; }
    });
    const wait = document.createElement('button');
    wait.id = 'pz-coop-freeze-wait';
    wait.textContent = '继续等待';
    wait.style.cssText = 'padding:9px 22px;border:1px solid #8aa0c0;border-radius:8px;background:transparent;color:#dbe6f7;font-weight:600;font-size:15px;cursor:pointer;';
    wait.addEventListener('click', () => {
      freezeWatch.stalled = false; freezeWatch.at = 0; freezeWatch.pausedAt = 0; freezeWatch.cooldownUntil = Date.now() + 20000;
      removeFreezeOverlay();
      try { sendFrame({ t: 'resync-req', reason: 'freeze-wait' }); } catch (e) { /* ignore */ }
    });
    row.appendChild(btn); row.appendChild(wait);
    card.appendChild(h); card.appendChild(d); card.appendChild(row);
    wrap.appendChild(card);
    (document.getElementById('pz-stage') || document.body).appendChild(wrap);
    freezeWatch.overlay = wrap;
  } catch (e) { /* ignore */ }
}
function freezeWatchTick() {
  try {
    const now = Date.now();
    const focused = (() => { try { return typeof document.hasFocus === 'function' ? document.hasFocus() : true; } catch (e) { return true; } })();
    // Round 28: still detect visible-but-unfocused windows. Two side-by-side browser windows mean
    // the guest is normally unfocused while the player watches it; with the old focus gate a real
    // frozen guest never got the diagnostic/reload overlay at all. We only show a manual panel
    // here (no automatic reload while unfocused), so occluded-window rAF throttling can't cause
    // an unexpected restart.
    if (document.visibilityState !== 'visible' || !state.ready || state.ended || sceneName() !== 'inGameScene' || now < (freezeWatch.cooldownUntil || 0)) {
      if (!freezeWatch.stalled && !freezeWatch.overlay) { freezeWatch.at = 0; freezeWatch.pausedAt = 0; }
      return;
    }
    const c = lc(); const ui = uiComp();
    if (!c || !c.gameStarted || c.gameWon || c.gameLost || c.gameOver || !ui || ui.paused || co._guestTransitioning || sceneState.applying) {
      freezeWatch.at = 0; freezeWatch.pausedAt = 0; return;
    }
    let ft = -1, enginePaused = false, glLost = false, gamePaused = false;
    try {
      const cc = getCC(); const dir = cc && cc.director;
      if (dir) {
        if (typeof dir.getTotalFrames === 'function') ft = Number(dir.getTotalFrames());
        if (!Number.isFinite(ft) || ft <= 0) ft = Number(dir._totalFrames || 0);
        if (typeof dir.isPaused === 'function') enginePaused = !!dir.isPaused();
        const dev = dir.root && dir.root.device; const gl = dev && (dev.gl || dev._gl);
        if (gl && typeof gl.isContextLost === 'function' && gl.isContextLost()) glLost = true;
      }
      if (cc && cc.game && typeof cc.game.isPaused === 'function') gamePaused = !!cc.game.isPaused();
    } catch (e) { /* ignore */ }
    if (glLost) freezeWatch.ctxLost = true;
    // First try to recover in place instead of reloading: Cocos can be left paused by a
    // focus/window event while the native pause menu is not shown.
    if ((enginePaused || gamePaused) && !glLost) {
      if (!freezeWatch.pausedAt) freezeWatch.pausedAt = now;
      if (now - freezeWatch.pausedAt > 1200 && now - (freezeWatch.autoResumeAt || 0) > 1500) {
        freezeWatch.autoResumeAt = now;
        try { const cc = getCC(); if (gamePaused && cc && cc.game && typeof cc.game.resume === 'function') cc.game.resume(); if (enginePaused && cc && cc.director && typeof cc.director.resume === 'function') cc.director.resume(); pushLog('freeze', 'auto resume attempted (enginePaused=' + enginePaused + ' gamePaused=' + gamePaused + ')'); } catch (e) { /* ignore */ }
      }
    } else {
      freezeWatch.pausedAt = 0;
    }
    const enginePausedLong = !!(freezeWatch.pausedAt && now - freezeWatch.pausedAt > 6500);
    const pausedFor = freezeWatch.pausedAt ? now - freezeWatch.pausedAt : 0;
    if (!Number.isFinite(ft) || ft < 0) return;
    if (ft !== freezeWatch.frames) {
      freezeWatch.frames = ft;
      freezeWatch.at = now;
      if (freezeWatch.stalled) {
        freezeWatch.stalled = false;
        removeFreezeOverlay();
        pushLog('freeze', 'frames recovered at ' + ft);
      }
      if (!enginePausedLong && !freezeWatch.ctxLost) return;
    } else if (!freezeWatch.at) freezeWatch.at = now;
    const stallMs = now - freezeWatch.at;
    if (freezeWatch.stalled) return;
    if (freezeWatch.ctxLost || enginePausedLong || stallMs > 6500) {
      freezeWatch.stalled = true;
      const err = state.lastPageError ? '；最近错误：' + String(state.lastPageError).slice(0, 180) : '';
      const rej = state.lastRejection ? '；最近拒绝：' + String(state.lastRejection).slice(0, 120) : '';
      const diag = (freezeWatch.ctxLost ? 'WebGL 上下文丢失' : enginePausedLong ? '游戏引擎持续暂停未恢复 ' + (pausedFor / 1000).toFixed(1) + ' 秒' : '游戏主循环 ' + (stallMs / 1000).toFixed(1) + ' 秒没有推进（帧 ' + ft + '）') + '；focus=' + focused + ' vis=' + document.visibilityState + err + rej;
      state.lastFreeze = { at: now, diag, frames: ft, role: ROLE };
      pushWarn('freeze detected (manual recovery only): ' + diag);
      try { sessionStorage.setItem('pvz2_last_freeze', diag); } catch (e) { /* ignore */ }
      showFreezeOverlay(diag);
      if (ROLE === 'host' && state.paired && wsOpen()) {
        try { sendFrame({ t: 'peerDiag', seat: 0, kind: 'freeze', msg: diag.slice(0, 240) }); } catch (e) { /* ignore */ }
      }
    }
  } catch (e) { /* never break the watchdog loop */ }
}
function installFreezeWatchdog() {
  try {
    if (!window.__coopFreezeFocusHook) {
      window.__coopFreezeFocusHook = true;
      window.addEventListener('focus', () => {
        try {
          if (!state.ready || sceneName() !== 'inGameScene' || state.ended) return;
          const c = lc(), ui = uiComp();
          if (!c || !c.gameStarted || c.gameWon || c.gameLost || (ui && ui.paused)) return;
          if (cc.game && cc.game.isPaused && cc.game.isPaused()) cc.game.resume();
          if (cc.director && cc.director.isPaused && cc.director.isPaused()) cc.director.resume();
          pushLog('freeze', 'window focus: ensured engine resumed');
        } catch (e) { /* ignore */ }
      });
    }
  } catch (e) { /* ignore */ }
  if (window.__coopFreezeWatchInstalled) return;
  window.__coopFreezeWatchInstalled = true;
  try {
    window.addEventListener('error', (ev) => {
      try {
        const msg = ev && (ev.message || (ev.error && ev.error.message) || '');
        if (!msg) return;
        state.lastPageError = String(msg).slice(0, 300) + (ev.filename ? ' @' + String(ev.filename).split('/').pop() + ':' + ev.lineno : '');
        pushWarn('page error: ' + state.lastPageError);
      } catch (e) { /* ignore */ }
    }, true);
    window.addEventListener('unhandledrejection', (ev) => {
      try {
        const r = ev && ev.reason; const msg = String(r && (r.stack || r.message) || r || '');
        if (!msg || /fullscreen|requestFullscreen|exitFullscreen/i.test(msg)) return;
        state.lastRejection = msg.slice(0, 240);
        pushWarn('page rejection: ' + state.lastRejection);
      } catch (e) { /* ignore */ }
    });
    const cv = document.getElementById('GameCanvas') || document.querySelector('canvas');
    if (cv) {
      cv.addEventListener('webglcontextlost', () => {
        freezeWatch.ctxLost = true;
        try { pushWarn('webglcontextlost on game canvas'); } catch (e) { /* ignore */ }
      }, false);
      cv.addEventListener('webglcontextrestored', () => {
        freezeWatch.ctxLost = false;
        freezeWatch.at = 0;
        try { pushLog('freeze', 'webglcontextrestored'); } catch (e) { /* ignore */ }
      }, false);
    }
    rAFEvery(400, () => { freezeWatch._rafAt = Date.now(); freezeWatchTick(); });
    // Backup heartbeat only when the rAF chain itself has stopped (otherwise duplicate work).
    try { setInterval(() => { try { if (Date.now() - (freezeWatch._rafAt || 0) > 1200) freezeWatchTick(); } catch (e) { /* ignore */ } }, 1000); } catch (e) { /* ignore */ }
  } catch (e) { /* ignore */ }
}

async function main() {
  hudInit();
  cursorInit();
  installTouchBridge();
  bootReport('coop', 8, '正在启动游戏客户端…');
  loadCatalog().catch(() => {});
  pushLog('boot', `role=${ROLE} seat=${SEAT} room=${ROOM} level=${LEVEL_PARAM}(${LEVEL_ID}) names=${NAMES.join('|')}`);
  connectWS();
  // Close the "About This Update" dialog whenever it shows up; it would block real mouse clicks.
  rAFEvery(400, () => { if (sceneName() === 'mainScene' || sceneName() === 'splashScene') dismissDialogs(); });
  rAFEvery(500, sendPingTick);
  // Wait for the game bundle, then load + patch modules while the scenes are still loading.
  try {
    bootReport('coop', 14, '正在等待游戏引擎脚本…');
    await waitUntil(() => !!window.cc && window.cc.director && window.System && window.System.has && window.System.has('chunks:///_virtual/KeyListener.ts'), 120000, 'game modules registered (pre-boot)', 250);
    bootReport('coop', 26, '游戏脚本已就绪，正在加载联机模块…');
    // Set Chinese as early as possible (MultiLanguage module is registered in the same bundle),
    // then persist it so splashScene/settings keep reading ZH on later reloads.
    try { if (window.System.has('chunks:///_virtual/MultiLanguage.ts')) { const ml = await imp('MultiLanguage'); if (ml.MultiLanguage) { M.MultiLanguage = ml.MultiLanguage; M.LanguageEnum = ml.LanguageEnum; let manualEarly = false; try { manualEarly = localStorage.getItem(LANG_MANUAL_KEY) === '1'; } catch { /* ignore */ } if (!manualEarly) forceChinese(false); } } } catch { /* ignore */ }
    ccRef = window.cc;
    setPhase('modules');
    await loadModules();
    await applyDefaultVolume50();
    await applyCoopRuntimeSettings();
    installGuards();
    installInputPatches();
    installPowerupPatches();
    try { installDeathFxHooks(); } catch (e) { /* ignore */ }
  try { installExplosionFxHooks(); } catch (e) { /* ignore */ }
  try { installPlantFxHooks(); } catch (e) { /* ignore */ }
    try { installFxHooks(); } catch (e) { /* ignore */ }
    try { installGumHook(); } catch (e) { /* ignore */ }
    installFreezeWatchdog();
    installPauseRestartPatch();
    installPauseSync();
    installProjectileTagging();
    installMiscHooks();
    installSaveHooks();
    installStoreTabPatch();
    installWorldMapGuard();
    installWorldMapSceneGuard();
    installLevelAsyncGuard();
    installExtraAsyncGuards();
    installAwardHooks();
    installConveyorPatches();
    installLanguageHooks();
    installMenuClickForwarding();
    ensureBootLanguage();
    CURRENT_LEVEL = await resolveLevelId();
    co.levelId = CURRENT_LEVEL; state.levelId = CURRENT_LEVEL; state.currentLevelId = CURRENT_LEVEL;
    pushLog('boot', 'resolved level=' + CURRENT_LEVEL + ' lang=' + (M.MultiLanguage ? M.MultiLanguage.currentLanguage : 'n/a'));
    bootReport('coop', 40, '联机模块已就绪，正在进入主菜单…');
    // Round 4: both seats start at the main menu; the host plays the native menus and the guest follows.
    if (ROLE === 'host') await hostBoot(); else await guestBoot();
    startSceneWatcher();
  } catch (e) {
    setError('boot failed: ' + (e && e.message || e) + (e && e.stack ? ' | ' + String(e.stack).split('\n').slice(0, 3).join(' ') : ''));
    state.phase = 'error';
    pushLog('ERR', state.error);
  }
}

// Round-4 page lifecycle hooks: flush host save on unload, hide cursor / request resync on visibility changes.
try {
  window.addEventListener('pagehide', () => { try { flushHostSaveSync('pagehide'); } catch { /* ignore */ } });
  window.addEventListener('beforeunload', () => { try { flushHostSaveSync('beforeunload'); } catch { /* ignore */ } });
  document.addEventListener('visibilitychange', () => {
    try {
      if (document.hidden) {
        if (cursor.local.vis) { cursor.local.vis = false; cursor.pending = null; sendCursorFrame(false); }
      } else {
        connState.lastPingAt = 0; sendPingTick();
        if (ROLE === 'guest' && state.paired && Date.now() - (connState.lastPeerAt || 0) > PEER_UNSTABLE_MS) {
          try { sendFrame({ t: 'resync-req', reason: 'visible' }); } catch { /* ignore */ }
        }
      }
    } catch { /* ignore */ }
  }, true);
} catch { /* ignore */ }

main().catch((e) => {
  setError('main crash: ' + (e && e.message || e));
});
