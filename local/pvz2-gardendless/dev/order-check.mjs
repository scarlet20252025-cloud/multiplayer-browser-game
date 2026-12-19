#!/usr/bin/env node
// Print the manifest-only catalog order and the live /api/games order from a
// local lobby (used to verify the config/games order changes).
import path from 'node:path';
import os from 'node:os';
import {mkdtemp, rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {loadGameManifests} from '../../../server/game-adapter.mjs';
import {startGameLobby} from '../../../scripts/start-game-lobby.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..', '..');
const manifests = await loadGameManifests({dir: path.join(REPO, 'config', 'games')});
const manifestOrder = manifests.map(m => ({id: m.id, order: m.order, listed: m.listed !== false, runtime: m.runtime}));
const temporary = await mkdtemp(path.join(os.tmpdir(), 'pvz2-order-check-'));
let app;
try {
  app = await startGameLobby({
    root: path.join(REPO, 'local', 'private-games'), shanyiRoot: path.join(REPO, 'local', 'private-games'),
    manifestsDir: path.join(REPO, 'config', 'games'), roomsFile: path.join(temporary, 'rooms.json'),
    viewerPort: 19660, lobbyPort: 19661,
  });
  const response = await fetch(new URL('/api/games', app.roomServiceUrl));
  const body = await response.json();
  const apiOrder = (body.games || []).map(g => g.id);
  console.log(JSON.stringify({manifestCount: manifests.length, manifestOrder, apiStatus: response.status, apiOrder}, null, 2));
} finally {
  await app?.close().catch(() => {});
  await rm(temporary, {recursive: true, force: true}).catch(() => {});
}
