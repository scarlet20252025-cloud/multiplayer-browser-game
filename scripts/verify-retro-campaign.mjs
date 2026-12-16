// Input-only campaign acceptance. No game coordinate, health, fruit or result
// fields are written: the planner observes the ordinary semantic checkpoint.
// node scripts/verify-retro-campaign.mjs --discover --headed --chromium-channel msedge
// node scripts/verify-retro-campaign.mjs --private-root local/campaign-candidate
// node scripts/verify-retro-campaign.mjs --origin http://<deployed-viewer>
// Scope: native Bad Ice Cream level 1 victory -> level 2/reconnect, not all 40 wins.
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
import {chromium, firefox} from 'playwright';
import {startGameLobby} from './start-game-lobby.mjs';

// This is a QA decoder for the existing textual snapshot, not a new game API.
// Cyclic objects are resolved with the snapshot's own stable reference IDs.
export function parseBadIceWorld(state) {
  const marker = state.indexOf('|world=');
  if (marker < 0) throw Error('Missing original world snapshot');
  let at = marker + 7;
  const references = new Map();
  function read() {
    const object = /^([^#{},]+)#(\d+)\{/.exec(state.slice(at));
    if (object) {
      const value = {$class: object[1], $id: Number(object[2])};
      references.set(value.$id, value);
      at += object[0].length;
      while (state[at] !== '}') {
        const begin = at;
        while (state[at] !== ':' && state[at] !== '=') {
          if (at >= state.length) throw Error('Truncated original snapshot');
          at++;
        }
        const key = state.slice(begin, at++);
        value[key] = read();
        if (state[at] === ',') at++;
        else if (state[at] !== '}') throw Error('Invalid snapshot separator');
      }
      at++;
      return value;
    }
    const begin = at;
    while (at < state.length && !['}', ',', '|'].includes(state[at])) at++;
    const scalar = state.slice(begin, at);
    if (scalar.startsWith('@')) {
      assert.ok(references.has(Number(scalar.slice(1))), 'Unresolved snapshot reference');
      return references.get(Number(scalar.slice(1)));
    }
    if (scalar === 'null' || scalar === 'undefined') return null;
    if (scalar === 'true' || scalar === 'false') return scalar === 'true';
    if (scalar === 'NaN') return NaN;
    return scalar !== '' && !Number.isNaN(Number(scalar)) ? Number(scalar) : scalar;
  }
  return read();
}

const directions = [[-1, 0, 1], [1, 0, 2], [0, -1, 4], [0, 1, 8]];
const isIce = object => object?.$class?.endsWith('::IceTile');
const isPlayer = object => object?.$class?.includes('::Player');
const dead = player => player.netplayPrivate_Player.dead;

export function chooseBadIceAction(world) {
  const players = [world.player1, world.player2];
  const seat = players.findIndex(player => player && !dead(player));
  assert.ok(seat >= 0, 'Both original players died before collecting the fruit');
  const player = players[seat];
  if (world.currentCollectibleNumber >= 10) return {seat, mask: 0, frames: 60, reason: 'native victory animation'};
  const grid = world.tileGrid.grid;
  const enemies = Object.values(world.activeArray).filter(object => object?.$class &&
    !isIce(object) && !object.$class.includes('::Collectible') && !isPlayer(object) &&
    Number.isFinite(object.tileX) && !object.dead);
  const frontier = [{x: player.tileX, y: player.tileY, cost: 0}];
  const seen = new Set();
  while (frontier.length) {
    frontier.sort((a, b) => a.cost - b.cost);
    const node = frontier.shift();
    const key = node.x + ',' + node.y;
    if (seen.has(key)) continue;
    seen.add(key);
    const fruit = grid[node.x]?.[node.y]?.collectibleInside;
    if (fruit?.v && !fruit.collected && node.first) {
      const [dx, dy, mask] = node.first;
      const next = grid[player.tileX + dx]?.[player.tileY + dy]?.itemInside;
      return {seat, mask: mask | (isIce(next) ? 16 : 0), frames: isIce(next) ? 65 : 8,
        reason: isIce(next) ? 'ordinary ice break' : 'ordinary movement', target: [node.x, node.y]};
    }
    for (const direction of directions) {
      const [dx, dy] = direction, x = node.x + dx, y = node.y + dy, tile = grid[x]?.[y];
      if (!tile || tile.wall || (tile.itemInside && !isIce(tile.itemInside) && tile.itemInside !== player)) continue;
      const risk = enemies.reduce((sum, enemy) => sum + (Math.abs(enemy.tileX - x) + Math.abs(enemy.tileY - y) <= 2 ? 100 : 0), 0);
      frontier.push({x, y, cost: node.cost + (isIce(tile.itemInside) ? 8 : 1) + risk, first: node.first || direction});
    }
  }
  return {seat, mask: 0, frames: 20, reason: 'waiting for fruit appearance'};
}

const keyCodes = {1: 'KeyA', 2: 'KeyD', 4: 'KeyW', 8: 'KeyS', 16: 'KeyJ'};
export async function campaignPackageIdentity(origin) {
  const base = new URL('/bad-ice-cream/', origin);
  const response = await fetch(new URL('build.mjs', base), {signal: AbortSignal.timeout(15000)});
  assert.equal(response.status, 200, 'Public package build selector');
  const source = await response.text();
  const names = {
    host: source.match(/GAME_FILE=["'](host-([a-f0-9]{20})\.swf)["']/),
    original: source.match(/ORIGINAL_FILE=["'](original-([a-f0-9]{20})\.swf)["']/),
  };
  const identity = {};
  for (const [kind, match] of Object.entries(names)) {
    assert.ok(match, 'Invalid content-addressed ' + kind + ' selector');
    const resource = await fetch(new URL(match[1], base), {signal: AbortSignal.timeout(30000)});
    assert.equal(resource.status, 200);
    const bytes = Buffer.from(await resource.arrayBuffer());
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    assert.ok(sha256.startsWith(match[2]), 'Selected game content does not match its name');
    identity[kind] = {name: match[1], bytes: bytes.length, sha256};
  }
  return identity;
}
async function pulse(page, mask) {
  await page.evaluate(codes => {
    for (const code of codes) window.dispatchEvent(new KeyboardEvent('keydown', {code, bubbles: true}));
    for (const code of codes) window.dispatchEvent(new KeyboardEvent('keyup', {code, bubbles: true}));
  }, Object.entries(keyCodes).filter(([bit]) => mask & Number(bit)).map(([, code]) => code));
}

async function main() {
  const {values} = parseArgs({options: {
    origin: {type: 'string'}, port: {type: 'string', default: '19640'},
    'private-root': {type: 'string', default: 'local/responsive-candidate/private-games'},
    'package-dir': {type: 'string'}, discover: {type: 'boolean', default: false},
    mixed: {type: 'boolean', default: true}, headed: {type: 'boolean', default: false},
    'chromium-channel': {type: 'string'}, tag: {type: 'string', default: ''},
  }});
  assert.ok(/^[a-z0-9-]*$/.test(values.tag), 'Invalid evidence tag');
  const suffix = values.tag ? '-' + values.tag : '';
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'retro-campaign-'));
  let app, server, browser, second, progressWatch, pages = [];
  const steps = [], events = [], errors = [];
  try {
    browser = await chromium.launch({headless: !values.headed, channel: values['chromium-channel'],
      args: ['--mute-audio', '--disable-background-timer-throttling']});
    if (values.mixed && !values.discover) second = await firefox.launch({headless: !values.headed});
    pages = [await browser.newPage({viewport: {width: 1366, height: 768}})];
    if (!values.discover) pages.push(await (second || browser).newPage({viewport: {width: 1366, height: 768}}));
    for (const page of pages) {
      page.setDefaultTimeout(60000);
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(() => {
        window.campaignEvents = [];
        const Native = WebSocket;
        window.WebSocket = class extends Native {
          constructor(...args) {
            super(...args);
            if (new URL(args[0], location.href).pathname === '/lockstep') {
              this.addEventListener('message', ({data}) => {
                const message = JSON.parse(data);
                if (message.type !== 'frame') window.campaignEvents.push(message);
              });
            }
          }
        };
      });
      await page.route('**/bad-ice-cream/netplay.mjs', async route => {
        const response = await route.fetch();
        const source = await response.text();
        await route.fulfill({response, body: source + `\nconst campaignFactory=createGame;
createGame=async options=>{const game=await campaignFactory(options);window.campaignGame=game;window.campaignFrame=0;window.campaignHashes={};
const stateHash=game.stateHash;game.stateHash=()=>{const hash=stateHash();window.campaignHashes[campaignFrame]=hash;return hash};
const step=game.step;game.step=message=>{const value=step(message);window.campaignFrame=message.frame;
if(value)window.campaignEnding={frame:message.frame,label:game.resultLabel(),state:game.inspect(),outcome:game.campaignOutcome?.()};return value};return game};`});
      });
    }
    progressWatch = setInterval(() => {
      void Promise.all(pages.map(page => page.evaluate(() => ({
        path: location.pathname + location.search, text: document.body.innerText.slice(-350), frame: window.campaignFrame,
        events: window.campaignEvents?.slice(-2),
      })).catch(error => ({error: error.message})))).then(rows => console.log('PROGRESS', JSON.stringify(rows)));
    }, 20000);
    progressWatch.unref();
    if (values.discover) {
      const root = path.resolve(values['package-dir'] || path.join(values['private-root'], 'bad-ice-cream'));
      const types = {'.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm', '.swf': 'application/x-shockwave-flash'};
      server = http.createServer(async (req, res) => {
        try {
          const pathname = new URL(req.url, 'http://localhost').pathname;
          if (pathname === '/') {res.setHeader('content-type', 'text/html');res.end('<main style="width:550px"></main>');return;}
          const file = path.resolve(root, '.' + decodeURIComponent(pathname));
          assert.ok(file.startsWith(root + path.sep));
          res.setHeader('content-type', types[path.extname(file)] || 'application/octet-stream');
          res.end(await readFile(file));
        } catch {res.writeHead(404);res.end();}
      });
      await new Promise(resolve => server.listen(Number(values.port), '127.0.0.1', resolve));
      const page = pages[0];
      await page.goto('http://127.0.0.1:' + values.port, {waitUntil: 'domcontentloaded'});
      await page.evaluate(async () => {
        const {createGame} = await import('/netplay.mjs');
        window.campaignGame = await createGame({mount: document.querySelector('main'), seed: 12345, levelId: 0});
        window.campaignFrame = 0;
      });
      let outcome;
      for (let iteration = 0; iteration < 350; iteration++) {
        const state = await page.evaluate(() => campaignGame.inspect());
        const world = parseBadIceWorld(state);
        const action = chooseBadIceAction(world);
        outcome = await page.evaluate(({action}) => {
          let result;
          for (let index = 0; index < action.frames; index++) {
            const masks = [0, 0];if (index === 0) masks[action.seat] = action.mask;
            result = campaignGame.step({frame: ++campaignFrame, masks});
            if (result) break;
          }
          return {frame: campaignFrame, result, label: campaignGame.resultLabel(),
            ...(result ? {status: document.querySelector('iframe').contentDocument.querySelector('ruffle-player').ruffle().callExternalInterface('netplayStatus'),
              nativeEnded: /ended:true/.test(campaignGame.inspect()), popup: campaignGame.inspect().split('|popup=')[1]?.split('|')[0]} : {})};
        }, {action});
        steps.push({...action, frame: outcome.frame, type: world.currentCollectibleNumber,
          position: [world.player1.tileX, world.player1.tileY, world.player2.tileX, world.player2.tileY]});
        if (iteration % 10 === 0 || outcome.result) console.log('DISCOVER', iteration, JSON.stringify(steps.at(-1)), outcome.label);
        if (outcome.result) break;
      }
      await mkdir('local/evidence', {recursive: true});
      await writeFile('local/evidence/badice-campaign-discovery' + suffix + '.json', JSON.stringify({outcome, steps, errors}, null, 2));
      assert.ok(outcome?.result, 'No native result within planner budget');
      assert.equal(outcome.label, '合作通关', 'Must prove actual native victory');
      console.log('PASS native input-only fruit collection victory', outcome.frame);
      return;
    }
    const game = 'retro-bad-ice-cream', room = 'QA-campaign-' + Date.now().toString(36), password = 'campaign-acceptance';
    if (values.origin) app = {url: values.origin, close: async () => {}};
    else {
      const manifestsDir = path.join(temporary, 'manifests');await mkdir(manifestsDir);
      await writeFile(path.join(manifestsDir, game + '.json'), await readFile('config/games/' + game + '.json'));
      app = await startGameLobby({root: temporary, shanyiRoot: path.resolve(values['private-root']), manifestsDir,
        roomsFile: path.join(temporary, 'rooms.json'), viewerPort: Number(values.port), lobbyPort: Number(values.port) + 1});
    }
    const packageIdentity = await campaignPackageIdentity(app.url);
    const [a, b] = pages;
    // Firefox's automation mouse driver can stall at an insecure-password
    // popup on HTTP. DOM click still invokes the real same UI/auth handler.
    const click = async (page, selector) => page.locator(selector).evaluate(button => button.click());
    const dismiss = async page => {const save = page.locator('[data-action="save-profile"]');if (await save.isVisible()) await click(page, '[data-action="save-profile"]');};
    const stage = async name => console.log('STAGE', name, JSON.stringify(await Promise.all(pages.map(page => page.evaluate(() => ({
      path: location.pathname + location.search, text: document.body.innerText.slice(-600),
    })).catch(error => ({error: error.message}))))));
    await a.goto(app.url, {waitUntil: 'domcontentloaded'});await a.locator(`[data-action="focus-create"][data-game="${game}"]`).waitFor();await dismiss(a);
    await stage('creator loaded');
    await a.locator(`[data-action="focus-create"][data-game="${game}"]`).click();
    await a.locator('#create-name').fill(room);await a.locator('#create-password').fill(password);await a.locator('[data-action="create-room"]').click();
    await a.locator('.room-layout').waitFor();await stage('room created');
    await b.goto(a.url(), {waitUntil: 'domcontentloaded'});await stage('invite loaded');await dismiss(b);
    await b.locator('#join-password').waitFor();await dismiss(b);await stage('join prompt');
    await b.locator('#join-password').fill(password);await click(b, '[data-action="confirm-join"]');await b.locator('.room-layout').waitFor();await stage('both joined');
    await a.locator(`[data-action="level"][data-game="${game}"][data-level="0"]`).click();await b.locator('[data-action="confirm-level"]').waitFor();await click(b, '[data-action="confirm-level"]');
    await Promise.all(pages.map(page => page.waitForURL('**/bad-ice-cream/index.html?*')));
    const waitFrame = (page, frame) => page.waitForFunction(frame => window.campaignFrame >= frame || campaignEvents.some(message => message.reason === 'MATCH_COMPLETED'), frame, {polling: 30, timeout: 180000});
    await Promise.all(pages.map(page => waitFrame(page, 5)));
    let ended;
    for (let iteration = 0; iteration < 350; iteration++) {
      ended = await a.evaluate(() => campaignEvents.findLast(message => message.reason === 'MATCH_COMPLETED'));
      if (ended) break;
      const observation = await a.evaluate(() => ({frame: campaignFrame, state: campaignGame.inspect()}));
      const world = parseBadIceWorld(observation.state), action = chooseBadIceAction(world);
      await pulse(pages[action.seat], action.mask);
      await waitFrame(a, observation.frame + action.frames + 4);
      steps.push({...action, frame: observation.frame, type: world.currentCollectibleNumber});
      if (iteration % 10 === 0) console.log('LIVE', iteration, JSON.stringify(steps.at(-1)));
    }
    assert.equal(ended?.outcome, 'success', 'Must finish with agreed native success');
    assert.equal(ended.canNextLevel, true);assert.equal(ended.nextLevelId, 1);
    const nativeEnding = await Promise.all(pages.map(page => page.evaluate(() => campaignEnding)));
    assert.deepEqual(nativeEnding[0], nativeEnding[1], 'Both complete original terminal states must agree');
    assert.equal(nativeEnding[0].label, '合作通关');assert.equal(nativeEnding[0].outcome, 'success');
    const originalEnd = parseBadIceWorld(nativeEnding[0].state);
    assert.equal(originalEnd.ended, true);assert.equal(originalEnd.currentCollectibleNumber, 10);
    await Promise.all(pages.map(page => page.locator('.game-loader__retry').filter({hasText: '下一关'}).waitFor()));
    // A split vote must keep the completed round; choosing another action must
    // replace the same player's vote instead of clearing their partner's vote.
    await click(a, '.game-loader__retry');
    await click(b, '.game-loader__secondary');
    await b.waitForFunction(() => campaignEvents.some(message => message.type === 'rematch-votes' && message.votes === 1 && message.nextVotes === 1));
    assert.equal(await a.evaluate(() => campaignEvents.filter(message => message.type === 'welcome').length), 1);
    await click(b, '.game-loader__retry');
    await Promise.all(pages.map(page => page.waitForFunction(() => window.campaignEvents?.some(message => message.type === 'welcome' && message.nextRound && message.levelId === 1))));
    await Promise.all(pages.map(page => page.waitForFunction(() => window.campaignEvents?.filter(message => message.type === 'start').length === 2 && window.campaignFrame >= 15)));
    for (const page of pages) assert.equal(new URL(page.url()).searchParams.get('level'), '1', 'URL must follow authoritative new level');
    const snapshots = await Promise.all(pages.map(page => page.evaluate(() => campaignGame.inspect())));
    assert.ok(snapshots.every(state => state.includes('|level=2|')), 'Both original games must load native level 2');
    await b.reload({waitUntil: 'domcontentloaded'});
    await Promise.all(pages.map(page => page.waitForFunction(() => window.campaignFrame >= 65, undefined, {timeout: 180000})));
    assert.ok((await b.evaluate(() => campaignGame.inspect())).includes('|level=2|'), 'Refreshing next level must keep it');
    const hashes = await Promise.all(pages.map(page => page.evaluate(() => campaignHashes)));
    for (const frame of [0, 30, 60]) {
      assert.ok(hashes[0][frame], 'Missing next-level checkpoint ' + frame);
      assert.equal(hashes[0][frame], hashes[1][frame], 'Next-level refresh replay state mismatch at ' + frame);
    }
    const layout = await a.evaluate(() => {
      const rect = document.querySelector('#match-view').getBoundingClientRect();
      return {viewport: [innerWidth, innerHeight], top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height,
        horizontalOverflow: document.documentElement.scrollWidth > innerWidth};
    });
    assert.ok(layout.bottom <= layout.viewport[1], 'Complete game viewport must fit the browser height');
    assert.equal(layout.horizontalOverflow, false, 'Game shell must fit browser width');
    await mkdir('local/evidence', {recursive: true});
    await a.screenshot({path: 'local/evidence/badice-campaign-next' + suffix + '.png'});
    for (const [seat, page] of pages.entries()) events.push({seat, events: await page.evaluate(() => campaignEvents)});
    for (const page of pages) await click(page, '#match-return');
    await Promise.all(pages.map(page => page.locator('.room-layout').waitFor()));
    await mkdir('local/evidence', {recursive: true});
    await writeFile('local/evidence/retro-badice-campaign-room' + suffix + '.json', JSON.stringify({passed: true, origin: app.url, mixed: values.mixed, packageIdentity,
      checks: ['native input-only victory', 'next-level offer', 'split vote stays completed', 'vote switch consensus', 'native next level both ends', 'refresh next level', 'next-level checkpoint equality 0/30/60', 'return room'],
      ending: ended, layout, nativeEnding: {frame: nativeEnding[0].frame, outcome: nativeEnding[0].outcome,
        label: nativeEnding[0].label, ended: originalEnd.ended, collectibleNumber: originalEnd.currentCollectibleNumber,
        popup: nativeEnding[0].state.split('|popup=')[1]?.split('|')[0]}, steps, events, errors}, null, 2));
    assert.deepEqual(errors, []);
    console.log('PASS real campaign victory, split votes, next level, refresh and return');
  } catch (error) {
    await mkdir('local/evidence', {recursive: true});
    const diagnostics = await Promise.all(pages.map(page => page.evaluate(() => {
      let state;try {state = window.campaignGame?.inspect?.().slice(0, 1600);} catch (error) {state = error.message;}
      return {text: document.body.innerText.slice(-2000), events: window.campaignEvents,
        frame: window.campaignFrame, state};
    }).catch(error => ({error: error.message}))));
    await writeFile('local/evidence/retro-badice-campaign-failure' + suffix + '.json', JSON.stringify({error: error.message, steps, diagnostics}, null, 2));
    throw error;
  } finally {
    clearInterval(progressWatch);
    await second?.close();await browser?.close();await app?.close();
    if (server) await new Promise(resolve => server.close(resolve));
    await rm(temporary, {recursive: true, force: true});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();
