// Authored resource fixtures; no original game binary is needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {startHtml5ResearchHost} from '../scripts/html5-research-host.mjs';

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
