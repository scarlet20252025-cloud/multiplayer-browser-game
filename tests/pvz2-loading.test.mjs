import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const MONITOR = await readFile(new URL('../adapters/pvz2-gardendless/web/boot-monitor.js', import.meta.url), 'utf8');
const PROVISION = await readFile(new URL('../scripts/provision-pvz2-gardendless.mjs', import.meta.url), 'utf8');
const COOP = await readFile(new URL('../adapters/pvz2-gardendless/web/coop.js', import.meta.url), 'utf8');

function makeElement() {
  const listeners = {};
  const attrs = {};
  const classes = new Set();
  return {
    style: {}, textContent: '', className: '',
    classList: {add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c)},
    setAttribute: (k, v) => { attrs[k] = String(v); },
    getAttribute: (k) => attrs[k],
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
    click() { for (const fn of listeners.click || []) fn({}); },
    attrs, classes,
  };
}

function makeContext(search, initialStorage) {
  const elements = {};
  for (const id of ['pz-loading', 'pz-loading-text', 'pz-loading-percent', 'pz-loading-rail', 'pz-loading-fill',
    'pz-loading-detail', 'pz-loading-elapsed', 'pz-loading-actions', 'pz-loading-retry', 'pz-loading-back']) {
    elements[id] = makeElement();
  }
  const replaced = [];
  const storage = initialStorage || new Map();
  const timers = new Set();
  const winListeners = {};
  const context = {
    console: {log() {}, warn() {}, error() {}},
    URL, URLSearchParams, Date, Math, String, Number, Object, Array, RegExp, JSON, Error, Promise,
    location: {href: 'http://example.test/pvz2-gardendless/index.html' + search, search, replace: (u) => replaced.push(u)},
    sessionStorage: {getItem: (k) => storage.has(k) ? storage.get(k) : null, setItem: (k, v) => storage.set(k, String(v))},
    document: {getElementById: (id) => elements[id] || null},
    addEventListener(type, fn) { (winListeners[type] ||= []).push(fn); },
    PerformanceObserver: class { observe() {} },
    XMLHttpRequest: class { open() {} send() {} },
    setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); timers.add(t); return t; },
    setInterval: (fn, ms) => { const t = setInterval(fn, ms); timers.add(t); return t; },
    clearInterval: (t) => clearInterval(t),
    clearTimeout: (t) => clearTimeout(t),
  };
  context.window = context;
  vm.runInNewContext(MONITOR, context, {filename: 'boot-monitor.js'});
  return {
    window: context, elements, replaced, storage,
    dispatch(type, ev) { for (const fn of winListeners[type] || []) fn(ev); },
    cleanup() { for (const t of timers) { clearInterval(t); clearTimeout(t); } },
  };
}

test('boot monitor reports monotonic stages, completes ready, and clears the watchdog', async () => {
  const c = makeContext('?room=t1&seat=0');
  try {
    const boot = c.window.__pvz2Boot;
    assert.equal(typeof boot.report, 'function');
    boot.report('coop', 14, 'step'); boot.report('assets', 40, 'files'); boot.report('main', 82, 'menu'); boot.report('sync', 96, 'save');
    assert.ok(boot.pct >= 96);
    boot.ready();
    assert.equal(boot.isReady, true);
    assert.equal(boot.pct, 100);
    assert.equal(boot.failed, false);
    assert.equal(c.elements['pz-loading-fill'].style.width, '100%');
    assert.equal(c.elements['pz-loading-rail'].getAttribute('aria-valuenow'), '100');
    assert.equal(c.elements['pz-loading'].classList.contains('hide'), true);
  } finally { c.cleanup(); }
});

test('fast failure shows an actionable panel and binds manual retry immediately', async () => {
  const c = makeContext('?room=t2&seat=0&bootauto=0');
  try {
    const boot = c.window.__pvz2Boot;
    boot.fail('关键脚本加载失败：/pvz2-gardendless/coop.js');
    assert.equal(boot.failed, true);
    assert.equal(boot.autoReloadPending, false);
    assert.equal(c.elements['pz-loading-retry'].textContent, '重新加载');
    assert.match(c.elements['pz-loading-detail'].textContent, /请点击“重新加载”/);
    c.elements['pz-loading-retry'].click();
    assert.equal(c.replaced.length, 1);
    assert.match(c.replaced[0], /[?&]_bootretry=\d+/);
  } finally { c.cleanup(); }
});

test('first failure auto-retries once with cache-busted reload, second failure stays persistent', async () => {
  const c = makeContext('?room=t3&seat=0');
  try {
    const boot = c.window.__pvz2Boot;
    boot.fail('first failure');
    assert.equal(boot.autoRetried, true);
    assert.equal(boot.autoReloadPending, true);
    assert.equal(c.elements['pz-loading-retry'].textContent, '正在自动重试…');
    await new Promise(r => setTimeout(r, 1650));
    assert.equal(c.replaced.length, 1);
    assert.match(c.replaced[0], /[?&]_bootretry=\d+/);
    c.cleanup();
    // Simulate the auto-reloaded page: fresh monitor, same sessionStorage timestamp.
    const c2 = makeContext('?room=t3&seat=0', c.storage);
    try {
      const b2 = c2.window.__pvz2Boot;
      b2.fail('second failure');
      assert.equal(b2.failed, true);
      assert.equal(b2.autoReloadPending, false);
      assert.equal(b2.autoRetried, false);
      assert.match(c2.elements['pz-loading-detail'].textContent, /second failure.*返回房间/);
      assert.equal(c2.elements['pz-loading-retry'].textContent, '重新加载');
      assert.equal(c2.replaced.length, 0);
    } finally { c2.cleanup(); }
  } finally { c.cleanup(); }
});

test('stalled loading triggers watchdog error naming the stage and schedules one retry', async () => {
  const c = makeContext('?room=t4&seat=1&bootstall=80&boottimeout=5000');
  try {
    const boot = c.window.__pvz2Boot;
    boot.report('coop', 40, '联机模块已就绪，正在进入主菜单…');
    await new Promise(r => setTimeout(r, 750));
    assert.equal(boot.failed, true);
    assert.match(boot.error, /加载卡在「正在初始化联机模块…」超过/);
    assert.equal(boot.autoRetried, true);
    assert.equal(boot.autoReloadPending, true);
    assert.equal(c.elements['pz-loading'].getAttribute('data-failed'), 'true');
  } finally { c.cleanup(); }
});

test('resource failures are captured with url, status and a capped list', async () => {
  const c = makeContext('?room=t5&seat=0&bootauto=0');
  try {
    const boot = c.window.__pvz2Boot;
    for (let i = 0; i < 12; i++) boot.failResource('http://example.test/pvz2-gardendless/a' + i + '.js', i === 0 ? 0 : 503);
    assert.equal(boot.resources.failed, 12);
    assert.equal(boot.resources.errors.length, 8);
    assert.equal(boot.resources.errors[7].url, '/pvz2-gardendless/a11.js');
    assert.equal(boot.resources.errors[0].status, 503);
    assert.equal(boot.resources.errors.at(-1).status, 503);
  } finally { c.cleanup(); }
});

test('benign unhandled rejections (e.g. fullscreen bridge) never turn loading into a failure', async () => {
  const c = makeContext('?room=t7&seat=0');
  try {
    const boot = c.window.__pvz2Boot;
    const fullscreenRejection = {stack: 'exitFullscreen@http://example.test/pvz2-gardendless/tmpPatch.js:20:15'};
    c.dispatch('unhandledrejection', {reason: fullscreenRejection});
    assert.equal(boot.failed, false);
    assert.equal(boot.error, null);
    c.dispatch('unhandledrejection', {reason: new Error('harmless bridge rejection')});
    assert.equal(boot.failed, false);
    assert.match(boot.lastRejection, /harmless bridge rejection/);
    assert.ok(boot.events.some(e => e.kind === 'rejection'));
    boot.report('main', 82, '主菜单已加载');
    boot.ready();
    assert.equal(boot.isReady, true);
    assert.equal(boot.pct, 100);
    assert.equal(c.elements['pz-loading'].classList.contains('hide'), true);
    assert.equal(c.elements['pz-loading'].getAttribute('data-failed'), 'false');
  } finally { c.cleanup(); }
});

test('provisioned shell contains a real progress bar and exposes retry/back controls', () => {
  for (const needle of [
    'role="progressbar"', 'aria-valuenow="0"', 'id="pz-loading-fill"', 'id="pz-loading-percent"',
    'id="pz-loading-detail"', 'id="pz-loading-elapsed"', 'id="pz-loading-retry"', 'id="pz-loading-back"',
    '.pz-loading[data-failed="true"] .pz-load-actions{display:flex}', "await readFile(path.join(REPO_ROOT, 'adapters', 'pvz2-gardendless', 'web', 'boot-monitor.js'), 'utf8')",
  ]) assert.ok(PROVISION.includes(needle), 'missing ' + needle);
  assert.ok(PROVISION.includes("id=\"pvz2-boot-monitor\""));
  assert.ok(MONITOR.indexOf("el('pz-loading-retry')") !== -1);
  // Button binding must live in paint(), not only in the 500ms watchdog closure.
  const paintBody = MONITOR.slice(MONITOR.indexOf('function paint()'), MONITOR.indexOf('var paintQueued'));
  assert.match(paintBody, /addEventListener\('click', function \(\) \{ reloadFresh\('manual retry'\)/);
  assert.match(paintBody, /pz-loading-back/);
});

test('coop reports boot milestones, surfaces boot errors, and keeps ready as the single hide signal', () => {
  for (const needle of [
    "function bootReport(stage, pct, detail)", "window.__pvz2Boot.fail(String(msg))", "bootReport('main', 82,",
    "bootReport('sync', 96,", "bootReadySignal(); updateHud();", "loadEl.classList.add('hide'); bootReadySignal();",
  ]) assert.ok(COOP.includes(needle), 'missing ' + needle);
  const errBlock = COOP.slice(COOP.indexOf('function setError(msg)'), COOP.indexOf('function bootReport('));
  assert.match(errBlock, /__pvz2Boot\.fail/);
  assert.match(MONITOR, /quietFullscreen\(window\.Document && Document\.prototype/);
  assert.match(MONITOR, /quietFullscreen\(window\.Element && Element\.prototype/);
  const rejBlock = MONITOR.slice(MONITOR.indexOf("addEventListener('unhandledrejection'"), MONITOR.indexOf('var watchdog'));
  assert.doesNotMatch(rejBlock, /s\.fail\(/);
  assert.match(rejBlock, /boot continues/);
});
