import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import path from 'node:path';
import os from 'node:os';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {WebSocket} from 'ws';
import {createGreatRaceMatch,loadGreatRaceContent,normalizeGreatRaceContent} from '../server/great-race-match.mjs';
import {pointOnRoute,ROUTE_LENGTH,START_GAP,COUNTDOWN_MS,RECONNECT_MS,SETUP_MS,advancePlayer,accelerate,chaseInteraction} from '../adapters/great-race/rules.mjs';

class Peer extends EventEmitter{
  readyState=WebSocket.OPEN;bufferedAmount=0;messages=[];
  send(data){this.messages.push(JSON.parse(data));}
  message(type,fields={}){this.emit('message',Buffer.from(JSON.stringify({type,...fields})),false);}
  close(){if(this.readyState===WebSocket.CLOSED)return;this.readyState=WebSocket.CLOSED;this.emit('close');}
  terminate(){this.close();}
  ping(){this.emit('pong');}
  get state(){return this.messages.findLast(message=>['race','welcome','ended'].includes(message.type));}
  get ack(){return this.messages.findLast(message=>message.type==='typed');}
  get error(){return this.messages.findLast(message=>message.type==='error');}
}
const articles=(text='a'.repeat(500))=>({articles:[{id:0,title:'Original test passage',text},{id:1,title:'Second passage',text:'bcdef'}]});
function fixture(t,content=articles(),options={}){
  let now=0;const ends=[];
  t.mock.method(performance,'now',()=>now);t.mock.timers.enable({apis:['setInterval']});
  const advance=milliseconds=>{for(let elapsed=0;elapsed<milliseconds;elapsed+=20){now+=20;t.mock.timers.tick(20);}};
  const match=createGreatRaceMatch({levelId:0,playerCount:2,playerNames:['Police','Thief'],content,onEnd:code=>ends.push(code),...options});
  t.after(()=>match.close());
  const peers=[new Peer(),new Peer()];peers.forEach((peer,seat)=>match.attach(peer,seat));
  const ready=()=>{for(const peer of peers)peer.message('ready',{revision:match.inspect().revision,ready:true});advance(COUNTDOWN_MS+20);assert.equal(match.inspect().phase,'playing');};
  const type=(seat,text,extra={})=>{const state=match.inspect();peers[seat].message('type',{seq:state.players[seat].lastSeq+1,round:state.round,revision:state.revision,text,...extra});};
  return{match,peers,advance,ready,type,ends};
}

const preparation=(patch={})=>({revision:7,articleId:'0',roles:['police','thief'],vehicles:['bike','car'],...patch});
const loaded=(peer,match)=>peer.message('runtime-loaded',{round:match.inspect().round,revision:match.inspect().revision});

test('room-prepared game waits for both runtime resource barriers and never asks users to ready again',t=>{
  const{match,peers,advance}=fixture(t,articles(),{preparation:preparation({articleId:'1',roles:['thief','police']})});
  assert.equal(match.inspect().roomPrepared,true);assert.equal(match.inspect().phase,'loading');
  assert.equal(match.inspect().articleId,'1');assert.equal(match.inspect().text,'bcdef');
  assert.deepEqual(match.inspect().players.map(p=>p.role),['thief','police']);
  assert.deepEqual(match.inspect().players.map(p=>p.vehicle),['bike','car']);
  assert.deepEqual(match.inspect().players.map(p=>p.ready),[true,true]);
  assert.deepEqual(match.inspect().players.map(p=>p.position),[START_GAP,0]);
  advance(COUNTDOWN_MS+1000);assert.equal(match.inspect().phase,'loading');assert.equal(match.inspect().elapsedMs,0);
  loaded(peers[0],match);loaded(peers[0],match);assert.equal(match.inspect().phase,'loading');
  peers[1].message('settings',{revision:7,vehicle:'bike'});assert.equal(peers[1].error.code,'ROOM_PREPARATION_REQUIRED');
  peers[1].message('ready',{revision:7,ready:true});assert.equal(peers[1].error.code,'ROOM_PREPARATION_REQUIRED');
  peers[1].message('runtime-loaded',{round:1,revision:6});assert.equal(peers[1].error.code,'STALE_ROUND');
  assert.deepEqual(match.inspect().loadedSeats,[true,false]);loaded(peers[1],match);
  assert.equal(match.inspect().phase,'countdown');advance(500);const remaining=match.inspect().countdownMs;
  loaded(peers[1],match);assert.equal(match.inspect().countdownMs,remaining,'Duplicate resource ready must not reset countdown');
  advance(COUNTDOWN_MS);assert.equal(match.inspect().phase,'playing');
});

test('room-prepared cold resources retain a finite setup deadline even after both sockets connect',t=>{
  const{match,advance,ends}=fixture(t,articles(),{preparation:preparation()});
  advance(SETUP_MS+20);assert.equal(match.inspect().phase,'ended');assert.deepEqual(ends,['MATCH_SETUP_TIMEOUT']);
});

test('room-prepared reconnect stays frozen until resources reload and pending resources still time out',t=>{
  const{match,peers,advance,type,ends}=fixture(t,articles(),{preparation:preparation()});
  peers.forEach(peer=>loaded(peer,match));advance(COUNTDOWN_MS+20);type(0,'aaa');advance(100);
  const frozen=match.inspect(),replacement=new Peer();peers[0].close();advance(500);match.attach(replacement,0);
  assert.equal(match.inspect().paused,true);advance(500);
  assert.equal(match.inspect().elapsedMs,frozen.elapsedMs);assert.equal(match.inspect().players[0].cursor,3);
  advance(RECONNECT_MS+20);assert.equal(match.inspect().phase,'ended');assert.deepEqual(ends,['MATCH_RECONNECT_TIMEOUT']);
});

test('room-prepared refreshed resources resume the same progress without another countdown',t=>{
  const{match,peers,advance,type}=fixture(t,articles(),{preparation:preparation()});
  peers.forEach(peer=>loaded(peer,match));advance(COUNTDOWN_MS+20);type(0,'aaa');advance(100);
  const before=match.inspect(),replacement=new Peer();match.attach(replacement,0);
  assert.equal(match.inspect().paused,true);peers[0].message('runtime-loaded',{round:1,revision:7});
  assert.equal(match.inspect().paused,true,'Old socket cannot satisfy new resources');
  advance(500);assert.equal(match.inspect().elapsedMs,before.elapsedMs);
  loaded(replacement,match);assert.equal(match.inspect().paused,false);assert.equal(match.inspect().phase,'playing');
  advance(100);assert.ok(match.inspect().elapsedMs>before.elapsedMs);assert.equal(match.inspect().players[0].cursor,3);
});

test('room-prepared rematch votes return both players to the unified preparation instead of resetting inside the game',t=>{
  const{match,peers,advance,type,ends}=fixture(t,articles('a'),{preparation:preparation({wins:[2,4]})});
  peers.forEach(peer=>loaded(peer,match));advance(COUNTDOWN_MS+20);type(1,'a');
  assert.equal(match.inspect().phase,'completed');peers[0].message('restart',{round:1});
  assert.equal(match.inspect().phase,'completed');peers[1].message('restart',{round:1});
  assert.equal(match.inspect().phase,'ended');assert.deepEqual(ends,['RETURN_TO_PREPARATION']);
  assert.deepEqual(match.inspect().players.map(player=>player.wins),[2,5]);
});

test('original route closes, keeps native headstart geometry and uses Single speed overshoot',()=>{
  assert.equal(ROUTE_LENGTH,1728);assert.equal(START_GAP,128);
  assert.deepEqual(pointOnRoute(0),{x:0,y:0,direction:0});
  assert.deepEqual(pointOnRoute(128),{x:-256,y:-128,direction:2});
  assert.deepEqual(pointOnRoute(1728),pointOnRoute(0));
  assert.deepEqual(pointOnRoute(-1),{x:2,y:-1,direction:1});
  const p={speed:0,vehicle:'bike',position:1727,mode:0};
  for(let i=0;i<4;i++)accelerate(p);
  assert.equal(p.speed,Math.fround(Math.fround(Math.fround(Math.fround(.4)+Math.fround(.4))+Math.fround(.4))+Math.fround(.4)));
  const overshoot=p.speed;accelerate(p);assert.equal(p.speed,overshoot);
  advancePlayer(p);assert.ok(p.position<2);assert.equal(p.speed,Math.fround(overshoot-Math.fround(.025)));assert.equal(p.mode,2);
  assert.equal(chaseInteraction(0,128),null,'Initial thief headstart must not reverse/capture');
  assert.equal(chaseInteraction(127,128),null,'Police close BEHIND thief is not capture');
  assert.equal(chaseInteraction(129,128),'capture');
  assert.equal(chaseInteraction(152,128),'reverse');
  assert.equal(chaseInteraction(288,128),'reverse');
  assert.equal(chaseInteraction(289,128),null);
});

test('readiness is independent, repeated targets are idempotent and personal vehicle preserves peer ready',t=>{
  const{match,peers,advance}=fixture(t);
  peers[0].message('ready',{revision:1,ready:true});
  peers[0].message('ready',{revision:1,ready:true});
  peers[1].message('settings',{revision:1,vehicle:'car'});
  assert.deepEqual(match.inspect().players.map(p=>p.ready),[true,false]);assert.equal(match.inspect().revision,1);
  peers[1].message('ready',{revision:1,ready:true});assert.equal(match.inspect().phase,'countdown');
  advance(COUNTDOWN_MS+20);assert.equal(match.inspect().phase,'playing');assert.equal(match.inspect().winner,null);
});

test('shared article/role changes revise settings and reject stale ready without reviving old state',t=>{
  const{match,peers}=fixture(t);
  peers[0].message('ready',{revision:1,ready:true});
  peers[1].message('settings',{revision:1,articleId:1});assert.equal(match.inspect().revision,2);
  assert.deepEqual(match.inspect().players.map(p=>p.ready),[false,false]);assert.equal(match.inspect().text,'bcdef');
  peers[0].message('ready',{revision:1,ready:true});assert.equal(peers[0].error.code,'STALE_SETTINGS');
  peers[0].message('settings',{revision:2,role:'thief'});assert.equal(match.inspect().revision,3);
  assert.deepEqual(match.inspect().players.map(p=>p.role),['thief','police']);
  assert.deepEqual(match.inspect().players.map(p=>p.position),[128,0]);
  peers[0].message('settings',{revision:3,articleId:'missing'});assert.equal(peers[0].error.code,'INVALID_ARTICLE');assert.equal(match.inspect().revision,3);
});

test('server validates literal next character, counts mistakes and rejects forged positions/replayed typing',t=>{
  const{match,peers,ready,type}=fixture(t,articles('abc'.repeat(100)));ready();
  type(0,'axbc');assert.equal(peers[0].ack.accepted,3);assert.equal(peers[0].ack.rejected,1);
  assert.equal(match.inspect().players[0].cursor,3);assert.equal(match.inspect().players[0].mistakes,1);
  type(0,'a',{seq:1});assert.equal(peers[0].ack.duplicate,true);assert.equal(match.inspect().players[0].cursor,3);
  type(0,'a',{position:99999});assert.equal(peers[0].error.code,'INVALID_INPUT');assert.equal(match.inspect().players[0].cursor,3);
  type(0,'a',{round:0});assert.equal(peers[0].error.code,'STALE_ROUND');
  type(0,'a'.repeat(17));assert.equal(peers[0].error.code,'INVALID_INPUT');
  assert.equal(match.inspect().players[1].cursor,0);
});

test('native police passage completion wraps cursor while thief completion ends the round',t=>{
  const{match,peers,ready,type}=fixture(t,articles('a'));ready();
  type(0,'a');assert.equal(match.inspect().phase,'playing');assert.equal(peers[0].ack.cursor,0);
  assert.equal(match.inspect().players[0].cycles,1);assert.equal(match.inspect().players[0].totalCorrect,1);
  type(1,'a');assert.equal(match.inspect().phase,'completed');assert.equal(match.inspect().winner,1);
  assert.equal(match.inspect().reason,'THIEF_ESCAPED');assert.deepEqual(match.inspect().players.map(p=>p.wins),[0,1]);
});

test('police capture occurs after overtaking with native movement, not merely approaching from behind',t=>{
  const{match,peers,ready,type,advance}=fixture(t);peers[0].message('settings',{revision:1,vehicle:'car'});ready();
  let sawCloseBehind=false;
  for(let frame=0;frame<250&&match.inspect().phase==='playing';frame++){
    if(frame%5===0)type(0,'a');
    advance(20);const p=match.inspect().players[0];
    if(p.position>104&&p.position<128){sawCloseBehind=true;assert.equal(match.inspect().phase,'playing');}
  }
  assert.equal(sawCloseBehind,true);assert.equal(match.inspect().winner,0);assert.equal(match.inspect().reason,'POLICE_CAPTURED');
});

test('input budget bounds bursts, acknowledges limited sequences and survives socket replacement',t=>{
  const{match,peers,ready,type,advance}=fixture(t);ready();type(0,'a'.repeat(16));assert.equal(peers[0].ack.accepted,16);
  type(0,'a');assert.equal(peers[0].ack.limited,true);assert.equal(match.inspect().players[0].lastSeq,2);
  const replacement=new Peer();match.attach(replacement,0);
  replacement.message('type',{seq:3,round:1,revision:1,text:'a'});assert.equal(replacement.ack.limited,true);
  assert.equal(match.inspect().players[0].cursor,16);
  peers[0].message('type',{seq:999,round:1,revision:1,text:'a'});assert.equal(match.inspect().players[0].lastSeq,3);
  advance(40);replacement.message('type',{seq:4,round:1,revision:1,text:'a'});assert.equal(replacement.ack.accepted,1);
});

test('disconnect freezes all race state and resumes the same cursor/seat within twenty seconds',t=>{
  const{match,peers,ready,type,advance,ends}=fixture(t);ready();type(0,'aaaa');type(1,'aa');advance(100);
  peers[1].close();const before=match.inspect();assert.equal(before.paused,true);
  advance(10_000);const during=match.inspect();
  assert.equal(during.elapsedMs,before.elapsedMs);
  assert.deepEqual(during.players.map(({position,speed,cursor})=>({position,speed,cursor})),before.players.map(({position,speed,cursor})=>({position,speed,cursor})));
  const replacement=new Peer();match.attach(replacement,1);assert.equal(replacement.messages[0].seat,1);
  assert.equal(replacement.messages[0].players[1].cursor,2);assert.equal(match.inspect().paused,false);
  advance(100);assert.ok(match.inspect().elapsedMs>before.elapsedMs);assert.deepEqual(ends,[]);
});

test('disconnect expiration and explicit leaving terminate once and reject later seat attachment',t=>{
  const{match,peers,advance,ends}=fixture(t);peers[0].close();advance(RECONNECT_MS);
  assert.equal(match.inspect().phase,'ended');assert.deepEqual(ends,['MATCH_RECONNECT_TIMEOUT']);assert.equal(match.canAttach(0),false);
  const denied=new Peer();match.attach(denied,0);assert.equal(denied.readyState,WebSocket.CLOSED);
  peers[1].message('leave');assert.equal(ends.length,1);
});

test('restart needs both original seats and resets only the new round while keeping settings/wins',t=>{
  const{match,peers,ready,type}=fixture(t,articles('a'));peers[0].message('settings',{revision:1,vehicle:'car'});ready();type(1,'a');
  peers[0].message('restart',{round:1});assert.equal(match.inspect().phase,'completed');assert.deepEqual(match.inspect().restartVotes,[0]);
  peers[1].message('restart',{round:1});const state=match.inspect();
  assert.equal(state.phase,'select');assert.equal(state.round,2);assert.equal(state.revision,2);
  assert.equal(state.players[0].vehicle,'car');assert.equal(state.players[1].wins,1);
  assert.deepEqual(state.players.map(p=>p.ready),[false,false]);assert.deepEqual(state.players.map(p=>p.lastSeq),[0,0]);
  type(1,'a',{round:1});assert.equal(peers[1].error.code,'STALE_ROUND');
});

test('content loader validates exact bounded text, IDs and rooted paths',async t=>{
  assert.throws(()=>normalizeGreatRaceContent({articles:[]}),/articles/);
  assert.throws(()=>normalizeGreatRaceContent({articles:Array.from({length:52},(_,id)=>({id,title:'T',text:'a'}))}));
  assert.throws(()=>normalizeGreatRaceContent({articles:[{id:1,title:'T',text:'a'},{id:1,title:'T',text:'b'}]}));
  const root=await mkdtemp(path.join(os.tmpdir(),'typing-content-'));t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(path.join(root,'great-race'));await writeFile(path.join(root,'great-race/content.json'),JSON.stringify(articles('a\r\nb')));
  const loaded=await loadGreatRaceContent({root,dir:'great-race'});assert.equal(loaded.articles[0].text,'a\nb');
  await assert.rejects(loadGreatRaceContent({root,dir:'../great-race'}),{code:'TYPING_CONTENT_PATH'});
});
