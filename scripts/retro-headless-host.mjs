#!/usr/bin/env node
/**
 * 服务端权威主机：headless Chromium + Ruffle 跑游戏。
 *
 * 客户端只发输入（/authority/input）并读取状态（/authority/state）；
 * 输入通过 Playwright 的 CDP 键盘事件注入（Ruffle 只认真实事件），
 * 状态由 SWF 补丁 trace("RETRO_STATE ...") 输出，这里从 console 抓取。
 */
import http from 'node:http';
import {chromium} from 'playwright';

const PORT = Number(process.env.RETRO_AUTHORITY_PORT || 8890);
const VIEWER = process.env.RETRO_VIEWER || 'http://127.0.0.1:8870';

const KEYMAP = {
  '37': 'ArrowLeft', '38': 'ArrowUp', '39': 'ArrowRight', '40': 'ArrowDown',
  '13': 'Enter', '32': ' ', '16': 'Shift', '17': 'Control', '27': 'Escape',
  '65': 'a', '66': 'b', '67': 'c', '68': 'd', '69': 'e', '70': 'f', '71': 'g',
  '72': 'h', '73': 'i', '74': 'j', '75': 'k', '76': 'l', '77': 'm', '78': 'n',
  '79': 'o', '80': 'p', '81': 'q', '82': 'r', '83': 's', '84': 't', '85': 'u',
  '86': 'v', '87': 'w', '88': 'x', '89': 'y', '90': 'z',
  '49': '1', '50': '2', '51': '3', '52': '4', '53': '5',
};

const rooms = new Map(); // room -> {browser,page,state,ready,logs,lastUsed,idleTimer}
// 资源护栏：每个房间一个 headless Chromium（5 进程 + 软件渲染），
// 只增不减会把整机拖死。强制最多 MAX_ROOMS 个，并且空闲 IDLE_MS 后自动关闭。
const MAX_ROOMS = Math.max(1, Number(process.env.RETRO_AUTHORITY_MAX_ROOMS || 2));
const IDLE_MS = Math.max(60_000, Number(process.env.RETRO_AUTHORITY_IDLE_MS || 10 * 60_000));

async function closeRoom(room, reason) {
  const entry = rooms.get(room);
  if (!entry) return;
  rooms.delete(room);
  if (entry.idleTimer) clearInterval(entry.idleTimer);
  if (entry.heldTimers) {
    for (const timer of entry.heldTimers.values()) clearInterval(timer);
    entry.heldTimers.clear();
  }
  await entry.browser.close().catch(() => {});
  console.log('AUTHORITY_ROOM_CLOSED ' + room + ' ' + reason);
}

// headless Ruffle 里单次 CDP keydown 只维持 2~3 帧就被清掉（键态丢失），
// 按住期间按固定间隔重发 keydown，让 SWF 的 Input.Keys 保持 true 到 up 为止。
const HOLD_REPEAT_MS = 120;
const HOLD_MAX_MS = 60000;
function holdKey(entry, key, page) {
  if (!entry.heldTimers) entry.heldTimers = new Map();
  if (entry.heldTimers.has(key)) return;
  const startedAt = Date.now();
  const timer = setInterval(() => {
    if (Date.now() - startedAt > HOLD_MAX_MS) {
      clearInterval(timer);
      entry.heldTimers.delete(key);
      return;
    }
    page.keyboard.down(key).catch(() => {});
  }, HOLD_REPEAT_MS);
  entry.heldTimers.set(key, timer);
}
function releaseKey(entry, key) {
  if (!entry.heldTimers || !entry.heldTimers.has(key)) return;
  clearInterval(entry.heldTimers.get(key));
  entry.heldTimers.delete(key);
}

// Flash 键码归一化：Ruffle AVM1 在 headless 里收不到 CDP 键盘（Key.isDown 恒 false、
// Key listener 一个事件都不触发），AS2 游戏只能改成「SWF 轮询服务端键位」。
// 这里把查询参数统一成 Flash 键码字符串（'39'、'87'…），供 /authority/keys 下发。
function normalizeCode(code) {
  const raw = String(code || '').trim();
  if (!raw) return '';
  if (/^\d+$/.test(raw)) return raw;
  if (raw.length === 1) return String(raw.toUpperCase().charCodeAt(0));
  return raw;
}

async function enforceLimits(roomToKeep) {
  const now = Date.now();
  for (const [room, entry] of [...rooms.entries()]) {
    if (room !== roomToKeep && now - entry.lastUsed > IDLE_MS) await closeRoom(room, 'idle');
  }
  while (rooms.size >= MAX_ROOMS) {
    const candidates = [...rooms.entries()].filter(([room]) => room !== roomToKeep);
    if (!candidates.length) break;
    candidates.sort((a, b) => a[1].lastUsed - b[1].lastUsed);
    await closeRoom(candidates[0][0], 'limit');
  }
}

const json = (res, data, status = 200) => {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    // 子 SWF 跑在 8870（viewer）里，轮询 8890 的 /authority/state 属跨域请求；
    // Ruffle 的 fetch 受浏览器 CORS 限制，没有这个头会整条链路失败。
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
  });
  res.end(body);
};

function touch(room) {
  const entry = rooms.get(room);
  if (entry) entry.lastUsed = Date.now();
  return entry;
}

async function ensure(room, game) {
  const existing = rooms.get(room);
  if (existing) { existing.lastUsed = Date.now(); return existing; }
  await enforceLimits(room);
  try {
    return await createRoom(room, game);
  } catch (error) {
    console.log('AUTHORITY_CREATE_ERR ' + String(error).slice(0, 200));
    throw error;
  }
}

// H5（OpenFL/lime + Starling）游戏不能走 Ruffle 宿主页：host-h5-dino.html 直接 iframe 嵌
// /g/dino-quake-h5/index.html，从 iframe 里的 Starling runtime 读 hero.xPos/yPos，
// 再按 SWF 同样的 RETRO_STATE 格式上报，/authority/state 与客户端链路不用改。
const H5_HOST_PAGES = new Map([['retro-dino-run', 'host-h5-dino.html']]);

async function createRoom(room, game) {
  const browser = await chromium.launch({headless: true, args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--mute-audio']});
  const page = await browser.newPage({viewport: {width: 900, height: 700}});
  const entry = {browser, page, state: '', ready: false, logs: [], keys: new Set()};
  page.on('response', response => {
    const u = response.url();
    if (u.includes('/g/levels/') || response.status() >= 400) {
      entry.logs.push('HTTP ' + response.status() + ' ' + u.slice(-90));
    }
  });
  page.on('console', message => {
    const text = message.text();
    if (text.includes('AUTHORITY_READY')) entry.ready = true;
    const match = text.match(/RETRO_STATE ((?:game|menu):[^"\s]+)/);
    if (match) entry.state = match[1];
    if (entry.logs.length < 400) entry.logs.push(text.slice(0, 400));
  });
  const pageName = H5_HOST_PAGES.get(game) || 'host-authority.html';
  const url = `${VIEWER}/retro-mirror/pages/${pageName}?game=${encodeURIComponent(game)}&room=${encodeURIComponent(room)}`;
  // 广告/统计域名在 headless 里不可达，且会卡住 SWF 预加载，直接拦截。
  await page.route('**/*mochiads*', route => route.abort()).catch(() => {});
  await page.route('**/*mochi*', route => route.abort()).catch(() => {});
  await page.route('**/*nitrome.com/php/*', route => route.abort()).catch(() => {});
  page.goto(url, {waitUntil: 'load', timeout: 60000}).catch(() => {});
  // Ruffle/iframe 里的游戏都需要页面焦点才接收键盘；headless 里用真实点击模拟。
  // H5 的 ready 更早（~10s），3s 先点一次让 iframe 拿到焦点。
  const clickDelays = H5_HOST_PAGES.has(game) ? [3000, 12000, 26000] : [12000, 26000];
  for (const delay of clickDelays) {
    page.waitForTimeout(delay).then(() => page.mouse.click(450, 350).catch(() => {})).catch(() => {});
  }
  entry.lastUsed = Date.now();
  rooms.set(room, entry);
  return entry;
}

async function waitReady(entry, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (!entry.ready && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 300));
  return entry.ready;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const q = url.searchParams;
  try {
    if (url.pathname === '/authority/start') {
      const room = (q.get('room') || 'r1').slice(0, 32);
      const game = q.get('game') || 'retro-double-edged';
      const entry = await ensure(room, game);
      const ready = await waitReady(entry);
      return json(res, {room, game, ready, state: entry.state});
    }
    if (url.pathname === '/authority/input') {
      const room = (q.get('room') || 'r1').slice(0, 32);
      let entry = touch(room);
      if (!entry) {
        // 纯键位广播房间（确定性实验用）：没有 headless 页面，只记录键位。
        entry = { keys: new Set(), lastUsed: Date.now(), keysOnly: true };
        rooms.set(room, entry);
      }
      const code = q.get('code') || '';
      const down = q.get('down') === '1';
      const key = KEYMAP[code] || code;
      if (!key) return json(res, {error: 'bad-key'}, 400);
      const norm = normalizeCode(code);
      if (down) entry.keys.add(norm); else entry.keys.delete(norm);
      // 没有页面（纯键位广播房间，确定性实验用）时只记录键位，不注入 CDP。
      if (!entry.page) return json(res, {ok: true, key, keysOnly: true});
      if (down) {
        await entry.page.keyboard.down(key);
        holdKey(entry, key, entry.page);
      } else {
        releaseKey(entry, key);
        await entry.page.keyboard.up(key);
      }
      return json(res, {ok: true, key});
    }
    if (url.pathname === '/authority/keys') {
      // SWF（8870 同源页面里的 AS2 补丁）轮询的键位快照，由 8870 反代过来。
      const room = (q.get('room') || '').slice(0, 32);
      const entry = touch(room);
      const keys = entry ? [...entry.keys] : [];
      // AS2 的 LoadVars 只认 URL 编码，text 格式专供 SWF 轮询。
      if (q.get('format') === 'text') {
        res.writeHead(200, {'content-type': 'text/plain; charset=utf-8'});
        // 把按帧计划编码进 keys 值本身（带冒号的段 = 帧号:键码+方向），避免额外字段破坏 LoadVars。
        const parts = [];
        if (entry.plan) parts.push(entry.plan);
        if (keys.length) parts.push(keys.join(','));
        return res.end('keys=' + parts.join(','));
      }
      return json(res, {keys});
    }
    if (url.pathname === '/authority/plan') {
      // 确定性实验：按帧号下发的输入计划。POST 设置，GET 读取。
      const room = (q.get('room') || 'spike').slice(0, 32);
      let entry = rooms.get(room);
      if (!entry) { entry = { keys: new Set(), lastUsed: Date.now(), keysOnly: true }; rooms.set(room, entry); }
      entry.lastUsed = Date.now();
      // 用查询参数设置，避免依赖 body 解析。
      if (q.get('set')) entry.plan = String(q.get('set')).slice(0, 4000);
      const plan = entry.plan || '';
      if (q.get('format') === 'text') {
        res.writeHead(200, {'content-type': 'text/plain; charset=utf-8'});
        return res.end('plan=' + encodeURIComponent(plan));
      }
      return json(res, {plan});
    }
    if (url.pathname === '/authority/state') {
      const room = (q.get('room') || 'r1').slice(0, 32);
      const entry = touch(room);
      // 客户端 SWF 每次轮询顺手把本地按键边沿带上来（edges=39d,39u,...），
      // 这里转成 CDP 真实键盘事件注入 headless 里的游戏。
      const edges = (q.get('edges') || '').slice(0, 2000);
      if (entry && edges) {
        for (const edge of edges.split(',').filter(Boolean)) {
          const down = edge.endsWith('d');
          const code = edge.slice(0, -1);
          const key = KEYMAP[code] || code;
          const norm = normalizeCode(code);
          if (norm) { if (down) entry.keys.add(norm); else entry.keys.delete(norm); }
          try {
            if (down) {
              await entry.page.keyboard.down(key);
              holdKey(entry, key, entry.page);
            } else {
              releaseKey(entry, key);
              await entry.page.keyboard.up(key);
            }
            console.log('AUTHORITY_INPUT ' + room + ' ' + key + (down ? ' down' : ' up'));
          } catch {}
        }
      }
      return json(res, {state: entry?.state || '', ready: entry?.ready || false});
    }
    if (url.pathname === '/authority/debug') {
      const room = (q.get('room') || 'r1').slice(0, 32);
      const entry = touch(room);
      if (!entry) return json(res, {error: 'no-room'}, 404);
      const info = await entry.page.evaluate(() => {
        window.__keyCount = window.__keyCount || 0;
        if (!window.__keyListenerAdded) {
          window.addEventListener('keydown', () => { window.__keyCount++; }, true);
          window.__keyListenerAdded = true;
        }
        const active = document.activeElement;
        const player = document.querySelector('ruffle-player');
        const canvas = player?.shadowRoot?.querySelector('canvas');
        const rect = canvas?.getBoundingClientRect?.();
        const swfReady = Boolean(window.__authorityReady);
        return {
          activeTag: active ? active.tagName : null,
          activeId: active && active.id ? active.id : null,
          hasPlayer: Boolean(player),
          hasCanvas: Boolean(canvas),
          canvasRect: rect ? {x: rect.x, y: rect.y, w: rect.width, h: rect.height} : null,
          swfReady,
          keyCount: window.__keyCount,
        };
      });
      return json(res, info);
    }
    if (url.pathname === '/authority/logs') {
      const room = (q.get('room') || 'r1').slice(0, 32);
      const entry = touch(room);
      return json(res, {logs: entry?.logs || []});
    }
    if (url.pathname === '/authority/stop') {
      const room = (q.get('room') || 'r1').slice(0, 32);
      await closeRoom(room, 'stop');
      return json(res, {ok: true});
    }
    json(res, {error: 'not found'}, 404);
  } catch (error) {
    json(res, {error: String(error).slice(0, 240)}, 500);
  }
});

setInterval(() => { enforceLimits().catch(() => {}); }, 60_000).unref();

server.listen(PORT, '127.0.0.1', () => console.log('retro authority host listening on ' + PORT + ' -> ' + VIEWER + ' maxRooms=' + MAX_ROOMS + ' idleMs=' + IDLE_MS));