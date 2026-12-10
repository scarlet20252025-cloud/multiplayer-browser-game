// Authored resource fixtures; no original game binary is needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {startHtml5ResearchHost} from '../scripts/html5-research-host.mjs';
import {createRetroMirrorServer} from '../server/retro-mirror-room.mjs';

test('lockstep caches content-addressed host/original/game but revalidates selectors and unhashed movies',async t=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'lockstep-assets-'));
  const pack=path.join(root,'fixture');await mkdir(pack);
  const bytes=Buffer.from('Authored movie resource fixture');
  const digest=createHash('sha256').update(bytes).digest('hex').slice(0,20);
  const immutable=['game','host','original'].map(kind=>kind+'-'+digest+'.swf');
  await Promise.all([...immutable,'host.swf','original.swf'].map(name=>writeFile(path.join(pack,name),bytes)));
  await writeFile(path.join(pack,'build.mjs'),'export const GAME_FILE="host.swf";');
  await writeFile(path.join(pack,'netplay.mjs'),'export async function createGame(){}');
  let app;t.after(async()=>{await app?.close();await rm(root,{recursive:true,force:true})});
  app=await startHtml5ResearchHost({root,games:[{id:'fixture',dir:'fixture',serveRoot:root,
    runtime:'browser-lockstep',bridgeFile:'netplay.mjs'}],lobbyWsUrl:'ws://127.0.0.1:1234/lobby'});
  assert.equal((await fetch(app.url+'/__lockstep__/input.mjs')).status,200);
  for(const name of immutable){
    const response=await fetch(app.url+'/fixture/'+name);
    assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'public, max-age=31536000, immutable');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);
  }
  for(const name of ['host.swf','original.swf','build.mjs','netplay.mjs']){
    const response=await fetch(app.url+'/fixture/'+name);
    assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
  }
});

test('old migrated-game entry returns to the unified room without forwarding old seat credentials',async t=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'retro-entry-'));
  let app;t.after(async()=>{if(app)await new Promise(resolve=>app.server.close(resolve));await rm(root,{recursive:true,force:true})});
  app=await createRetroMirrorServer({root,gameDir:root,pagesDir:root,ruffleDir:root,port:0});
  for(const game of ['retro-magic-monster','retro-double-edged','retro-bad-ice-cream','retro-rotate-racer','retro-chaos-faction']){
    const query=new URLSearchParams({game,room:'朋友的2333房',seat:'old-private-ticket'});
    const response=await fetch(app.url+'retro-mirror/pages/mirror.html?'+query,{redirect:'manual'});
    assert.equal(response.status,302);assert.equal(response.headers.get('location'),'/?room='+encodeURIComponent('朋友的2333房'));
    assert.equal(response.headers.get('cache-control'),'no-store');
  }
  const excluded=await fetch(app.url+'retro-mirror/pages/mirror.html?game=retro-dino-run',{redirect:'manual'});
  assert.equal(excluded.status,404);assert.equal(excluded.headers.get('location'),null);
});
