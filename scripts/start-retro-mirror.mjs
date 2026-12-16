#!/usr/bin/env node
/** Legacy static art/research assets. Published originals use main-lobby lockstep. */
import path from 'node:path';
import {existsSync} from 'node:fs';
import {createRetroMirrorServer} from '../server/retro-mirror-room.mjs';

const root=path.resolve(import.meta.dirname,'..');
const port=Number(process.env.RETRO_PORT||8870);
const PROD_GAMES_DIR='D:/GameLobby/retro-games';
const localGames=path.join(root,'local/games-raw');
const gameDir=path.resolve(process.env.RETRO_GAMES_DIR||(existsSync(localGames)?localGames:PROD_GAMES_DIR));
const pagesDir=path.resolve(process.env.RETRO_PAGES_DIR||path.join(root,'public/retro-mirror'));
const RUFFLE_CANDIDATES=[
  path.join(root,'node_modules/@ruffle-rs/ruffle'),
  path.join(root,'vendor/ruffle'),
  'D:/GameLobby/retro-games/ruffle',
].filter(candidate=>existsSync(candidate));
const ruffleDir=path.resolve(RUFFLE_CANDIDATES[0]||path.join(root,'node_modules/@ruffle-rs/ruffle'));
const host=process.env.RETRO_HOST||'127.0.0.1';
const {url}=await createRetroMirrorServer({root,gameDir,pagesDir,ruffleDir,host,port});
console.log('retro-mirror static listening '+url);
console.log('Choose published original games through the main room lobby.');
