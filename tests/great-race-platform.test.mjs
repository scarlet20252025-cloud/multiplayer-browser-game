import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {WebSocket} from 'ws';
import {validateGameManifest} from '../server/game-adapter.mjs';
import {loadGameCatalog} from '../server/game-catalog.mjs';
import {startHtml5ResearchHost} from '../scripts/html5-research-host.mjs';
import {TYPING_RUNTIME,TYPING_SOCKET} from '../adapters/great-race/protocol.mjs';

async function manifest() {
  return JSON.parse(await readFile(new URL('../config/games/great-race.json',import.meta.url),'utf8'));
}
async function pack(t) {
  const temp=await mkdtemp(path.join(os.tmpdir(),'typing-platform-'));
  const cleanup=[];
  t.after(async()=>{for(const close of cleanup.reverse())await close();await rm(temp,{recursive:true,force:true});});
  const root=path.join(temp,'games'),privateRoot=path.join(temp,'private');
  await mkdir(root);await mkdir(path.join(privateRoot,'great-race/assets'),{recursive:true});
  const gameRoot=path.join(privateRoot,'great-race');
  await writeFile(path.join(gameRoot,'index.html'),'<title>Authored typing fixture</title>');
  await writeFile(path.join(gameRoot,'client.mjs'),'export const fixture=true;');
  await writeFile(path.join(gameRoot,'levels.json'),JSON.stringify({levels:[{id:0,type:'general'}]}));
  await writeFile(path.join(gameRoot,'content.json'),JSON.stringify({articles:Array.from({length:50},(_,id)=>
    ({id,title:'Authored article '+id,text:id===3?'abcd':'Only authored letters belong to this typing fixture. '+id}))}));
  const files=[];
  for(const extension of ['png','wav']){
    const bytes=Buffer.from('Authored '+extension+' resource fixture');
    const filename=createHash('sha256').update(bytes).digest('hex').slice(0,20)+'.'+extension;
    await writeFile(path.join(gameRoot,'assets',filename),bytes);files.push({filename,bytes,extension});
  }
  const game=validateGameManifest({...await manifest(),listed:true});
  const catalog=await loadGameCatalog({root,manifests:[game],extraRoots:{'great-race':privateRoot}});
  return {temp,root,privateRoot,gameRoot,catalog,files,cleanup};
}

test('verified typing manifest lists an explicitly two-seat authority port',async()=>{
  const raw=await manifest(),normalized=validateGameManifest(raw);
  assert.equal(normalized.runtime,TYPING_RUNTIME);assert.equal(normalized.adapter,TYPING_RUNTIME);
  assert.equal(normalized.listed,true);assert.equal(normalized.seats,2);assert.equal(normalized.minSeats,2);
  assert.equal(validateGameManifest({...raw,listed:false}).listed,false);
  assert.throws(()=>validateGameManifest({...raw,seats:4,minSeats:2}),/exactly two players/);
  assert.throws(()=>validateGameManifest({...raw,adapter:'tank-arena'}),/used together/);
  assert.throws(()=>validateGameManifest({...raw,package:{...raw.package,entry:'play.html'}}),/index.html/);
});

test('typing private pack serves original image and WAV resources with immutable hashed URLs',async t=>{
  const f=await pack(t);
  assert.equal(f.catalog[0].serveRoot,f.privateRoot);
  assert.equal(f.catalog[0].entryPath,'/great-race/index.html');
  let forwardedSocket;
  const host=await startHtml5ResearchHost({root:f.root,games:f.catalog,lobbyWsUrl:'ws://127.0.0.1:12345/lobby',
    arenaViewerUpgrade:(request,socket)=>{forwardedSocket=request.url;socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');}});
  f.cleanup.push(()=>host.close());
  const entry=await fetch(host.url+'/great-race/index.html');
  assert.equal(entry.status,200);assert.equal(entry.headers.get('x-typing-race-entry'),'1');
  assert.match(await entry.text(),/Authored typing fixture/);
  const module=await fetch(host.url+'/great-race/client.mjs');
  assert.equal(module.status,200);assert.match(module.headers.get('content-type'),/javascript/);await module.text();
  const content=await fetch(host.url+'/great-race/content.json');
  assert.equal(content.headers.get('cache-control'),'no-store');assert.equal((await content.json()).articles.length,50);
  for(const {filename,bytes,extension} of f.files){
    const response=await fetch(host.url+'/great-race/assets/'+filename);
    assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'public, max-age=31536000, immutable');
    assert.equal(response.headers.get('content-type'),extension==='wav'?'audio/wav':'image/png');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);
  }
  const denied=await new Promise(resolve=>{
    const ws=new WebSocket(host.url.replace(/^http/,'ws')+TYPING_SOCKET+'?token=fixture');
    ws.once('error',error=>resolve(error.message));t.after(()=>ws.terminate());
  });
  assert.match(denied,/403/);assert.equal(forwardedSocket,TYPING_SOCKET+'?token=fixture');
});

async function post(url,body){
  const response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  return {status:response.status,body:await response.json()};
}
function client(t,url,token,origin){
  const ws=new WebSocket(url+'?'+new URLSearchParams({token}),origin?{origin}:{}),messages=[];
  ws.on('message',bytes=>messages.push(JSON.parse(bytes)));
  t.after(()=>ws.terminate());
  return {ws,messages,async waitFor(predicate){
    const end=Date.now()+5000;
    while(Date.now()<end){const found=messages.find(predicate);if(found)return found;await new Promise(resolve=>setTimeout(resolve,10));}
    throw Error('Missing typing platform message: '+JSON.stringify(messages.slice(-3)));
  }};
}

test('typing room uses unified matching, private compact seats and its own authenticated socket',async t=>{
  const {startRoomLobby}=await import('../server/room-lobby.mjs');
  const f=await pack(t);
  const app=await startRoomLobby({port:0,catalog:f.catalog,roomsFile:path.join(f.temp,'rooms.json')});
  f.cleanup.push(()=>app.close());
  const data={name:'Typing platform fixture',password:'typing-qa-pass',gameId:'great-race'};
  const first=await post(app.url+'/api/rooms',data),second=await post(app.url+'/api/rooms/join',data);
  assert.equal(first.status,201);assert.equal(second.status,200);
  assert.equal((await post(app.url+'/api/rooms/join',data)).status,409);
  let a=client(t,app.lobbyWsUrl,first.body.token);const b=client(t,app.lobbyWsUrl,second.body.token);
  await a.waitFor(m=>m.room?.bothConnected);
  a.ws.send(JSON.stringify({type:'propose-level',gameId:'great-race',levelId:0}));
  assert.equal((await a.waitFor(m=>m.code==='TYPING_USE_READY')).type,'lobby-error');
  a.ws.send(JSON.stringify({type:'set-typing-ready',revision:0,memberRevision:0,ready:true}));
  await b.waitFor(m=>m.room?.seats[0].typingRace?.ready);
  b.ws.send(JSON.stringify({type:'set-typing-settings',revision:0,memberRevision:0,vehicle:'car'}));
  const vehicle=await a.waitFor(m=>m.room?.seats[1].typingRace?.revision===1);
  assert.equal(vehicle.room.seats[0].typingRace.ready,true,'Personal vehicle must not clear partner ready');
  a.ws.close();a=client(t,app.lobbyWsUrl,first.body.token);
  const refreshed=await a.waitFor(m=>m.type==='welcome');assert.equal(refreshed.room.seats[0].typingRace.ready,true);
  b.ws.send(JSON.stringify({type:'set-typing-ready',revision:0,memberRevision:0,ready:true}));
  assert.equal((await b.waitFor(m=>m.code==='TYPING_MEMBER_STALE')).type,'lobby-error');
  a.ws.send(JSON.stringify({type:'set-typing-settings',revision:0,memberRevision:0,articleId:'3'}));
  const article=await b.waitFor(m=>m.room?.typingRaceSettings?.revision===1);
  assert.equal(article.room.typingRaceSettings.articleId,'3');
  assert.ok(article.room.seats.every(seat=>!seat.typingRace.ready));
  b.ws.send(JSON.stringify({type:'set-typing-settings',revision:1,memberRevision:1,role:'police'}));
  const swapped=await a.waitFor(m=>m.room?.typingRaceSettings?.revision===2);
  assert.deepEqual(swapped.room.seats.map(seat=>seat.typingRace.role),['thief','police']);
  a.ws.send(JSON.stringify({type:'set-typing-ready',revision:1,memberRevision:0,ready:true}));
  assert.equal((await a.waitFor(m=>m.code==='TYPING_SETTINGS_STALE')).type,'lobby-error');
  a.ws.send(JSON.stringify({type:'set-typing-ready',revision:2,memberRevision:1,ready:true}));
  await b.waitFor(m=>m.room?.typingRaceSettings?.revision===2&&m.room.seats[0].typingRace.ready);
  b.ws.send(JSON.stringify({type:'set-typing-ready',revision:2,memberRevision:2,ready:true}));
  const sessions=await Promise.all([a,b].map(peer=>peer.waitFor(m=>m.type==='session-start')));
  assert.deepEqual(sessions.map(m=>m.session.seat),[0,1]);
  for(const {session} of sessions){
    assert.equal(session.tokenInFragment,true);assert.equal(session.lockstep,undefined);
    assert.equal(new URL(session.wsUrl).pathname,TYPING_SOCKET);assert.equal(session.levelId,0);
  }
  assert.notEqual(sessions[0].session.token,sessions[1].session.token);
  const socketUrl=new URL(app.lobbyWsUrl);socketUrl.pathname=TYPING_SOCKET;
  const peers=sessions.map(m=>client(t,socketUrl.href,m.session.token,'http://127.0.0.1:8787'));
  const welcomes=await Promise.all(peers.map(p=>p.waitFor(m=>m.type==='welcome')));
  assert.deepEqual(welcomes.map(m=>m.seat),[0,1]);
  assert.ok(welcomes.every(message=>message.roomPrepared&&message.phase==='loading'));
  assert.equal(welcomes[0].articleId,'3');assert.deepEqual(welcomes[0].players.map(player=>player.role),['thief','police']);
  assert.deepEqual(welcomes[0].players.map(player=>player.vehicle),['bike','car']);
  for(const peer of peers)peer.ws.send(JSON.stringify({type:'runtime-loaded',round:1,revision:2}));
  await Promise.all(peers.map(peer=>peer.waitFor(m=>m.phase==='playing')));
  peers[0].ws.send(JSON.stringify({type:'type',round:1,revision:2,seq:1,text:'abcd'}));
  await Promise.all(peers.map(peer=>peer.waitFor(m=>m.phase==='completed')));
  for(const peer of peers)peer.ws.send(JSON.stringify({type:'restart',round:1}));
  const returned=await a.waitFor(m=>m.room?.phase==='select'&&m.room.typingRaceSettings?.revision===3);
  assert.equal(returned.room.typingRaceSettings.articleId,'3');
  assert.deepEqual(returned.room.seats.map(seat=>seat.typingRace.role),['thief','police']);
  assert.deepEqual(returned.room.seats.map(seat=>seat.typingRace.vehicle),['bike','car']);
  assert.deepEqual(returned.room.seats.map(seat=>seat.typingRace.ready),[false,false]);
  assert.deepEqual(returned.room.seats.map(seat=>seat.typingRace.wins),[1,0]);
  a.ws.send(JSON.stringify({type:'set-typing-ready',revision:2,memberRevision:1,ready:true}));
  assert.equal((await a.waitFor(m=>m.code==='TYPING_SETTINGS_STALE')).type,'lobby-error');
  a.ws.send(JSON.stringify({type:'set-typing-ready',revision:3,memberRevision:1,ready:true}));
  b.ws.send(JSON.stringify({type:'set-typing-ready',revision:3,memberRevision:2,ready:true}));
  const later=await Promise.all([a,b].map(peer=>peer.waitFor(m=>m.type==='session-start'&&m.session.token!==sessions[[a,b].indexOf(peer)].session.token)));
  const again=later.map(m=>client(t,socketUrl.href,m.session.token,'http://127.0.0.1:8787'));
  const againWelcome=await Promise.all(again.map(peer=>peer.waitFor(m=>m.type==='welcome')));
  assert.deepEqual(againWelcome[0].players.map(player=>player.wins),[1,0],'Return and next ticket must keep per-player wins');
  const rejected=await new Promise(resolve=>{
    const ws=new WebSocket(socketUrl.href+'?token='+first.body.token,{origin:'http://127.0.0.1:8787'});
    ws.once('error',error=>resolve(error.message));ws.once('open',()=>{ws.close();resolve('incorrectly admitted')});
    t.after(()=>ws.terminate());
  });
  assert.match(rejected,/403/);
});
