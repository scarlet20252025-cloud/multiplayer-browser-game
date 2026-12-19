#!/usr/bin/env node
// SUPERSEDED in round 4: coop.js now starts at the main menu and plays the native
// menu -> world map -> level -> seed chooser flow, so the round-1..3 auto-enter suites
// no longer apply (old versions kept in dev/legacy/). This wrapper runs the round-4 suite.
import { spawnSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
console.log('[coop] this script is superseded by verify-round4.mjs (running the round-4 suite instead)');
const r = spawnSync(process.execPath, [path.join(HERE, 'verify-round4.mjs')], { stdio: 'inherit' });
process.exit(r.status === null ? 1 : r.status);
