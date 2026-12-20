// Round 21: boot progress + loading protection for the PvZ2 page shell.
// Inlined into <head> before the engine scripts by provision-pvz2-gardendless.mjs.
// It reports a real progress bar (resource arrivals + coop milestones), captures
// script/asset failures, and turns stalls into one automatic retry followed by an
// actionable error panel (重新加载 / 返回房间) instead of an endless loading curtain.
(function () {
  'use strict';
  try {
    if (window.__pvz2Boot) return;
    var q = new URLSearchParams(location.search);
    var num = function (k, d) { var v = Number(q.get(k)); return isFinite(v) && v > 0 ? v : d; };
    var STALL_MS = num('bootstall', 20000);
    var TOTAL_MS = num('boottimeout', 75000);
    var AUTO_RETRY = q.get('bootauto') !== '0';
    var start = Date.now();
    var s = {
      version: 'r21-1', start: start, stage: 'page', pct: 0, lastAt: start, isReady: false,
      failed: false, stalled: false, error: null, headline: '', detail: '', events: [],
      resources: { done: 0, failed: 0, errors: [] }, autoRetried: false, autoReloadPending: false,
      reloadScheduled: false, offline: false, lastRejection: ''
    };
    window.__pvz2Boot = s;
    // Fullscreen promises reject routinely in embedded browsers (user gesture rules,
    // the browser exiting fullscreen at the same moment, etc.). The game's bridge in
    // tmpPatch.js does not attach a catch, so these surfaced as unhandled rejections.
    // Attach a no-op catch to the original promise (callers still receive it) and
    // never let a fullscreen rejection abort boot.
    function quietFullscreen(obj, names) {
      if (!obj) return;
      for (var i = 0; i < names.length; i++) {
        (function (name) {
          var orig;
          try { orig = obj[name]; } catch (e) { return; }
          if (typeof orig !== 'function' || orig.__pvz2Quiet) return;
          var wrapped = function () {
            var p = orig.apply(this, arguments);
            if (p && typeof p.catch === 'function') { try { p.catch(function () {}); } catch (e) { /* ignore */ } }
            return p;
          };
          wrapped.__pvz2Quiet = true;
          try { obj[name] = wrapped; } catch (e) { /* ignore */ }
        })(names[i]);
      }
    }
    try {
      quietFullscreen(window.Document && Document.prototype, ['exitFullscreen', 'webkitExitFullscreen', 'webkitCancelFullScreen', 'mozCancelFullScreen', 'msExitFullscreen']);
      quietFullscreen(window.Element && Element.prototype, ['requestFullscreen', 'webkitRequestFullscreen', 'mozRequestFullScreen', 'msRequestFullscreen']);
    } catch (e) { /* ignore */ }
    function el(id) { return document.getElementById(id); }
    function log(msg) { try { console.log('[pvz2-boot]', msg); } catch (e) { /* ignore */ } }
    function pushEvt(kind, msg) {
      s.events.push({ t: Math.round((Date.now() - start) / 100) / 10, kind: kind, msg: String(msg).slice(0, 300) });
      if (s.events.length > 40) s.events.shift();
    }
    function paint() {
      var load = el('pz-loading'); if (!load) return;
      // Bind once as soon as the loading panel exists (not on the 500ms watchdog tick),
      // so a retry click right after a fast error is never lost.
      if (!s._bound) {
        var rb0 = el('pz-loading-retry');
        if (rb0) {
          s._bound = true;
          rb0.addEventListener('click', function () { reloadFresh('manual retry'); });
          var bb0 = el('pz-loading-back');
          if (bb0) bb0.addEventListener('click', function () {
            try { location.href = '/?room=' + encodeURIComponent(q.get('room') || '') + '&game=pvz2-gardendless'; }
            catch (e) { location.href = '/'; }
          });
        }
      }
      var pct = Math.max(0, Math.min(100, Math.round(s.pct)));
      var fill = el('pz-loading-fill'); if (fill) fill.style.width = pct + '%';
      var rail = el('pz-loading-rail'); if (rail) { rail.setAttribute('aria-valuenow', String(pct)); rail.setAttribute('aria-valuetext', pct + '%，' + (s.headline || '正在加载游戏')); }
      var pn = el('pz-loading-percent'); if (pn) pn.textContent = pct + '%';
      var lt = el('pz-loading-text'); if (lt) lt.textContent = s.headline || '正在加载游戏…';
      var ld = el('pz-loading-detail'); if (ld) ld.textContent = s.detail || '';
      var le = el('pz-loading-elapsed');
      if (le) {
        var sec = Math.max(0, Math.round((Date.now() - start) / 1000));
        le.textContent = s.failed ? '' : ('已用 ' + sec + ' 秒' + (s.resources.done ? ' · 已接收 ' + s.resources.done + ' 个文件' : '') + (s.offline ? ' · 网络已断开' : ''));
      }
      load.setAttribute('data-failed', s.failed ? 'true' : 'false');
      load.setAttribute('data-stalled', s.stalled ? 'true' : 'false');
      var retry = el('pz-loading-retry');
      if (retry) retry.textContent = s.autoReloadPending ? '正在自动重试…' : '重新加载';
      var back = el('pz-loading-back'); if (back) back.textContent = '返回房间';
    }
    var paintQueued = false;
    function queuePaint() {
      if (paintQueued) return;
      paintQueued = true;
      setTimeout(function () { paintQueued = false; paint(); }, 80);
    }
    function freshUrl() {
      try { var u = new URL(location.href); u.searchParams.set('_bootretry', String(Date.now())); return u.toString(); }
      catch (e) { return location.href; }
    }
    function reloadFresh(reason) {
      if (s.reloadScheduled) return;
      s.reloadScheduled = true;
      pushEvt('reload', reason || 'manual');
      log('reload: ' + (reason || 'manual'));
      try { location.replace(freshUrl()); } catch (e) { try { location.reload(); } catch (e2) { /* ignore */ } }
    }
    function retryKey() { return 'pvz2_boot_auto:' + (q.get('room') || '') + ':' + (q.get('seat') || ''); }
    function canAutoRetry() {
      if (!AUTO_RETRY) return false;
      try { var last = Number(sessionStorage.getItem(retryKey()) || 0); return !last || Date.now() - last > 90000; }
      catch (e) { return false; }
    }
    function autoRetry(reason) {
      if (s.isReady || s.reloadScheduled) return false;
      if (!canAutoRetry()) return false;
      try { sessionStorage.setItem(retryKey(), String(Date.now())); } catch (e) { /* ignore */ }
      s.autoRetried = true; s.autoReloadPending = true;
      pushEvt('auto-retry', reason);
      try { console.warn('[pvz2-boot] auto retry: ' + reason); } catch (e) { /* ignore */ }
      setTimeout(function () { if (!s.isReady) reloadFresh('auto: ' + reason); }, 1500);
      return true;
    }
    var HEADLINES = {
      page: '正在启动游戏客户端…', coop: '正在初始化联机模块…', assets: '正在加载游戏资源…',
      main: '正在进入主菜单…', sync: '正在同步房间与存档…', ready: '准备就绪'
    };
    s.report = function (stage, pct, detail) {
      if (s.isReady) return;
      var p = Number(pct);
      if (isFinite(p)) s.pct = Math.max(s.pct, Math.min(99, p));
      if (stage) s.stage = stage;
      s.headline = HEADLINES[stage] || '正在启动游戏…';
      if (detail) s.detail = detail;
      s.lastAt = Date.now();
      pushEvt('stage', s.stage + ' ' + Math.round(s.pct) + '% ' + (detail || ''));
      paint();
    };
    s.ready = function () {
      if (s.isReady) return;
      s.isReady = true; s.failed = false; s.stalled = false; s.autoReloadPending = false; s.pct = 100;
      s.headline = '加载完成'; s.detail = '';
      pushEvt('ready', '100%');
      if (s._timer) { try { clearInterval(s._timer); } catch (e) { /* ignore */ } }
      paint();
      var load = el('pz-loading');
      if (load) { load.classList.add('hide'); load.setAttribute('data-failed', 'false'); load.setAttribute('data-stalled', 'false'); }
      log('ready at ' + Math.round((Date.now() - start) / 100) / 10 + 's; resources=' + s.resources.done);
    };
    s.fail = function (message, opts) {
      if (s.isReady) return;
      opts = opts || {};
      var msg = String(message || '加载失败').slice(0, 500);
      s.error = msg; s.failed = true; s.lastAt = Date.now();
      s.headline = '加载遇到问题';
      pushEvt('fail', msg);
      log('FAIL ' + msg);
      var auto = false;
      if (opts.auto !== false) auto = autoRetry(msg);
      s.detail = msg + (auto ? '（正在自动重试…）' : '（请点击“重新加载”；若反复失败，请返回房间重新进入）');
      paint();
    };
    s.failResource = function (url, status) {
      var u = String(url || '').replace(/^https?:\/\/[^/]+/, '');
      var rec = { url: u.slice(0, 180), status: status, at: Math.round((Date.now() - start) / 100) / 10 };
      s.resources.failed++; s.resources.errors.push(rec);
      if (s.resources.errors.length > 8) s.resources.errors.shift();
      pushEvt('resource-error', u + ' status=' + status);
      try { console.warn('[pvz2-boot] resource error', u, status); } catch (e) { /* ignore */ }
    };
    function bumpResource() {
      s.resources.done++;
      if (s.failed) { queuePaint(); return; }
      // While the bundle loads, real asset arrivals drive progress from 8% up to ~70%,
      // even after coop.js has already reported its early milestones (coop 14/26/40%).
      if (s.stage !== 'main' && s.stage !== 'sync' && s.stage !== 'ready') {
        s.lastAt = Date.now();
        var pct = 8 + Math.round(62 * (1 - Math.exp(-s.resources.done / 170)));
        if (pct > s.pct) {
          s.stage = 'assets'; s.pct = Math.min(72, pct);
          s.headline = '正在加载游戏资源…';
          s.detail = '已接收 ' + s.resources.done + ' 个文件' + (s.offline ? ' · 网络已断开' : '') + '，请稍候…';
        } else if (s.stage === 'assets') {
          s.detail = '已接收 ' + s.resources.done + ' 个文件' + (s.offline ? ' · 网络已断开' : '') + '，请稍候…';
        }
      }
      queuePaint();
    }
    // Resource timing counts scripts, images, audio, fonts and media; XHR/fetch are
    // counted in their wrappers below so nothing is double-counted.
    try {
      if (window.PerformanceObserver) {
        var po = new PerformanceObserver(function (list) {
          var es = list.getEntries();
          for (var i = 0; i < es.length; i++) {
            var it = es[i].initiatorType || '';
            if (it === 'xmlhttprequest' || it === 'fetch' || it === 'beacon') continue;
            var n = String(es[i].name || '');
            if (n.indexOf('/pvz2-gardendless/') < 0 && n.indexOf('/assets/') < 0) continue;
            if (/\/pvz2-gardendless\/index\.html/.test(n)) continue;
            bumpResource();
          }
        });
        po.observe({ type: 'resource', buffered: true });
      }
    } catch (e) { /* ignore */ }
    // Track resource request failures (XHR status/network errors, fetch response.ok).
    try {
      var XO = XMLHttpRequest.prototype.open, XS = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.open = function (m, u) { try { this.__pvzBootUrl = String(u || ''); } catch (e) { /* ignore */ } return XO.apply(this, arguments); };
      XMLHttpRequest.prototype.send = function () {
        var x = this;
        try {
          x.addEventListener('loadend', function () {
            var st = 0; try { st = x.status; } catch (e) { /* ignore */ }
            if (st === 0 || st >= 400) s.failResource(x.__pvzBootUrl, st || 'network');
            else bumpResource();
          });
        } catch (e) { /* ignore */ }
        return XS.apply(this, arguments);
      };
      var OF = window.fetch;
      if (typeof OF === 'function') {
        window.fetch = function (input, init) {
          var url = ''; try { url = typeof input === 'string' ? input : (input && input.url) || ''; } catch (e) { /* ignore */ }
          return OF.apply(this, arguments).then(function (res) {
            try {
              if (res && !res.ok) s.failResource(url, res.status);
              else bumpResource();
            } catch (e) { /* ignore */ }
            return res;
          }, function (err) {
            try { s.failResource(url, 'network ' + (err && err.message || err)); } catch (e) { /* ignore */ }
            throw err;
          });
        };
      }
    } catch (e) { /* ignore */ }
    function isOwnResource(u) {
      return !u || u.indexOf(location.origin) === 0 || u.indexOf('/pvz2-gardendless/') >= 0;
    }
    function isCriticalResource(u) {
      return /\/pvz2-gardendless\/(coop\.js|src\/system\.bundle\.js|src\/polyfills\.bundle\.js|src\/import-map\.json|tmpPatch\.js|offline-shim\.js|game-audio\.js|resource-codec-avif-support\.js|index\.js|application\.js)(\?|$)/.test(u) || /\/cocos-js\/cc\.js/.test(u);
    }
    window.addEventListener('error', function (ev) {
      try {
        var t = ev && ev.target;
        if (t && t !== window && t.tagName) {
          var u = String(t.src || t.currentSrc || t.href || '');
          if (!isOwnResource(u)) return;
          if (t.tagName === 'SCRIPT' || t.tagName === 'LINK') {
            s.failResource(u, 'load error');
            if (t.tagName === 'SCRIPT') s.fail('关键脚本加载失败：' + u.replace(/^https?:\/\/[^/]+/, ''));
            return;
          }
          if (t.tagName === 'IMG' || t.tagName === 'AUDIO' || t.tagName === 'VIDEO') { s.failResource(u, 'media load error'); return; }
          return;
        }
        if (ev && ev.message && !s.isReady) {
          var em = String(ev.message || '');
          if (/Script error|ResizeObserver|AudioContext|NotAllowedError|AbortError|play\(\)|net::ERR|fullscreen|exitFullscreen|requestFullscreen/i.test(em)) return;
          s.fail('启动脚本出错：' + em + (ev.filename ? ' @ ' + String(ev.filename).split('/').pop() + ':' + ev.lineno : ''));
        }
      } catch (e) { /* ignore */ }
    }, true);
    window.addEventListener('unhandledrejection', function (ev) {
      try {
        if (s.isReady) return;
        var r = ev && ev.reason;
        var msg = String((r && r.message) || r || '');
        var stack = String((r && r.stack) || '');
        var text = msg + ' ' + stack;
        // Fullscreen/audio/media rejections and aborted fetches are benign here.
        if (/AbortError|NotAllowedError|audio|play\(\)|net::ERR|fullscreen|exitFullscreen|requestFullscreen|mozCancelFullScreen|webkitExitFullscreen/i.test(text)) return;
        // Do NOT abort boot for an arbitrary unhandled rejection: games/bridges emit many
        // harmless ones, and failing here caused false "loading failed" panels (Round 21
        // hotfix). Record it and let the stall/watchdog report it only if boot truly stops.
        var first = msg || stack.split('\n')[0] || String(r || 'unknown');
        s.lastRejection = first.slice(0, 220);
        pushEvt('rejection', s.lastRejection);
        try { console.warn('[pvz2-boot] unhandled rejection recorded (boot continues):', r); } catch (e) { /* ignore */ }
      } catch (e) { /* ignore */ }
    });
    var watchdog = function () {
      if (s.isReady) return;
      var load = el('pz-loading');
      if (!load) return;
      if (!s.pct) s.report('page', 4, '正在启动游戏客户端…');
      if (!s._bound) paint();
      if (s.failed) return;
      var now = Date.now(), idle = now - s.lastAt, total = now - start;
      if (idle > STALL_MS) {
        s.stalled = true;
        var why = '加载卡在「' + (s.headline || s.stage) + '」超过 ' + Math.round(STALL_MS / 1000) + ' 秒';
        var errs = s.resources.errors;
        if (errs.length) { var last = errs[errs.length - 1]; why += '；最近失败资源：' + last.url + ' (' + last.status + ')'; }
        if (s.lastRejection) why += '；最近未处理异常：' + s.lastRejection;
        s.fail(why);
        return;
      }
      if (total > TOTAL_MS) {
        s.fail('加载超时：已等待 ' + Math.round(total / 1000) + ' 秒，当前阶段「' + (s.headline || s.stage) + '」' + (s.resources.done ? '，已接收 ' + s.resources.done + ' 个文件' : ''));
        return;
      }
      var le = el('pz-loading-elapsed');
      if (le) {
        var sec = Math.round(total / 1000);
        le.textContent = '已用 ' + sec + ' 秒' + (s.resources.done ? ' · 已接收 ' + s.resources.done + ' 个文件' : '') + (s.offline ? ' · 网络已断开' : '');
      }
    };
    s._timer = setInterval(watchdog, 500);
    window.addEventListener('offline', function () { if (!s.isReady) s.offline = true; });
    window.addEventListener('online', function () { s.offline = false; s.lastAt = Date.now(); });
    try { window.addEventListener('pageshow', function () { if (!s.isReady) paint(); }); } catch (e) { /* ignore */ }
  } catch (e) {
    try { console.error('[pvz2-boot] monitor init failed', e); } catch (e2) { /* ignore */ }
  }
})();
