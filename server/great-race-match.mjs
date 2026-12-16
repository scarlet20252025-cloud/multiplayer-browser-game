import path from 'node:path';
import {readFile,realpath,stat} from 'node:fs/promises';
import {WebSocket} from 'ws';
import {TYPING_PROTOCOL,ROLES,VEHICLES,INPUT_LIMIT} from '../adapters/great-race/protocol.mjs';
import {
  DEFAULT_ROLE,START_GAP,ROUTE_LENGTH,TICK_MS,SNAPSHOT_MS,COUNTDOWN_MS,
  RECONNECT_MS,SETUP_MS,INPUT_BURST,INPUTS_PER_SECOND,advancePlayer,accelerate,roleSeat,chaseInteraction,
} from '../adapters/great-race/rules.mjs';

const MAX_BYTES=2*1024*1024,MAX_BUFFERED=128*1024;
const coded=(code,message=code)=>Object.assign(new Error(message),{code});
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const boundedString=(value,max)=>typeof value==='string'&&Array.from(value).length<=max&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);

export function normalizeGreatRaceContent(content){
  if(!plain(content)||!Array.isArray(content.articles)||content.articles.length<1||content.articles.length>51)
    throw coded('TYPING_CONTENT_INVALID','Expected one to fifty-one original articles');
  const seen=new Set();let total=0;
  const articles=content.articles.map((article,index)=>{
    if(!plain(article))throw coded('TYPING_CONTENT_INVALID');
    const id=String(article.id??index),title=article.title,text=article.text?.replace?.(/\r\n?/g,'\n');
    if(!/^[a-zA-Z0-9_.-]{1,80}$/.test(id)||seen.has(id)||!boundedString(title,160)||!title.trim()||
      !boundedString(text,24_000)||!text.trim())throw coded('TYPING_CONTENT_INVALID');
    seen.add(id);const characters=Object.freeze(Array.from(text));total+=characters.length;
    if(total>500_000)throw coded('TYPING_CONTENT_INVALID');
    return Object.freeze({id,title,text,characters,index,length:characters.length});
  });
  return Object.freeze({articles:Object.freeze(articles)});
}

export async function loadGreatRaceContent({root,dir}){
  if(typeof root!=='string'||!root.trim()||typeof dir!=='string'||!dir.trim()||path.isAbsolute(dir)||
    /^[a-zA-Z]:/.test(dir)||dir.split(/[\\/]/).some(part=>!part||part==='.'||part==='..'))throw coded('TYPING_CONTENT_PATH');
  const base=await realpath(path.resolve(root)),file=await realpath(path.join(base,dir,'content.json'));
  if(!file.startsWith(base+path.sep)||(await stat(file)).size>MAX_BYTES)throw coded('TYPING_CONTENT_PATH');
  const data=await readFile(file,'utf8');
  return normalizeGreatRaceContent(JSON.parse(data));
}

export function createGreatRaceMatch({levelId=0,playerCount=2,playerNames=[],content,preparation,onEnd}={}){
  if(playerCount!==2||levelId!==0)throw new RangeError('Great Race requires the two-seat preparation level');
  const catalog=normalizeGreatRaceContent(content);
  const roomPrepared=preparation!==undefined;
  const preparedArticle=roomPrepared&&plain(preparation)?catalog.articles.find(article=>article.id===preparation.articleId):null;
  if(roomPrepared&&(!plain(preparation)||!Number.isSafeInteger(preparation.revision)||preparation.revision<0||
      !preparedArticle||!Array.isArray(preparation.roles)||preparation.roles.length!==2||new Set(preparation.roles).size!==2||
      !preparation.roles.every(role=>ROLES.includes(role))||!Array.isArray(preparation.vehicles)||preparation.vehicles.length!==2||
      !preparation.vehicles.every(vehicle=>VEHICLES.includes(vehicle))||
      (preparation.wins!==undefined&&(!Array.isArray(preparation.wins)||preparation.wins.length!==2||
        !preparation.wins.every(value=>Number.isSafeInteger(value)&&value>=0&&value<Number.MAX_SAFE_INTEGER)))))throw new RangeError('Invalid room preparation');
  let article=preparedArticle||catalog.articles[0],phase=roomPrepared?'loading':'select',round=1,
    revision=roomPrepared?preparation.revision:1,elapsedMs=0,countdownMs=0,winner=null,reason=null,traversal=1;
  let accumulator=0,lastStep=performance.now(),lastBroadcast=lastStep,setupDeadline=lastStep+SETUP_MS,ended=false;
  const peers=[null,null],deadlines=[null,null],votes=new Set(),budgets=[INPUT_BURST,INPUT_BURST],budgetAt=[lastStep,lastStep];
  const loadedSeats=[false,false];
  const players=Array.from({length:2},(_,seat)=>({seat,name:typeof playerNames[seat]==='string'?Array.from(playerNames[seat].trim()).slice(0,32).join('')||`P${seat+1}`:`P${seat+1}`,
    role:roomPrepared?preparation.roles[seat]:DEFAULT_ROLE[seat],vehicle:roomPrepared?preparation.vehicles[seat]:'bike',
    ready:roomPrepared,cursor:0,totalCorrect:0,cycles:0,mistakes:0,speed:0,
    position:(roomPrepared?preparation.roles[seat]:DEFAULT_ROLE[seat])==='thief'?START_GAP:0,mode:0,lastSeq:0,
    wins:roomPrepared?(preparation.wins?.[seat]??0):0}));
  const connected=()=>peers.every(peer=>peer?.ws.readyState===WebSocket.OPEN);
  const runtimeReady=()=>connected()&&(!roomPrepared||loadedSeats.every(Boolean));
  const paused=()=>!runtimeReady()&&['playing','countdown'].includes(phase);
  const metadata=()=>({id:article.id,title:article.title,index:article.index,length:article.length});
  const articleList=()=>catalog.articles.map(({id,title,index,length})=>({id,title,index,length}));
  const snapshot=(full=false)=>({type:'race',protocol:TYPING_PROTOCOL,roomPrepared,loadedSeats:[...loadedSeats],phase,paused:paused(),round,revision,articleId:article.id,currentArticle:metadata(),
    ...(full?{text:article.text,articles:articleList()}:{}),players:players.map((player,seat)=>({...player,progress:player.cursor,fraction:player.cursor/article.length,
      connected:Boolean(peers[seat]?.ws.readyState===WebSocket.OPEN),expiresAt:deadlines[seat]===null?null:Date.now()+Math.max(0,deadlines[seat]-performance.now())})),
    serverNow:Date.now(),elapsedMs,countdownMs,winner,reason,traversal,restartVotes:[...votes],routeLength:ROUTE_LENGTH});
  function send(ws,message,limit=MAX_BUFFERED){
    if(ws?.readyState===WebSocket.OPEN&&ws.bufferedAmount<limit)ws.send(JSON.stringify(message));
  }
  function broadcast(full=false){const message=snapshot(full);for(const peer of peers)send(peer?.ws,message);lastBroadcast=performance.now();}
  function error(peer,code,message=code){send(peer.ws,{type:'error',code,message,round,revision});}
  function end(code,notify=true){
    if(ended)return;ended=true;phase='ended';reason=code;clearInterval(loop);
    const message={...snapshot(true),type:'ended',code,reason:code};
    for(const peer of peers){send(peer?.ws,message);peer?.ws.close(1000);}
    if(notify)onEnd?.(code);
  }
  function complete(seat,why){
    if(phase!=='playing')return;winner=seat;reason=why;phase='completed';countdownMs=0;votes.clear();players[seat].wins++;
    for(const player of players)player.ready=false;
    broadcast(true);
  }
  function reset(){
    round++;revision++;phase='select';elapsedMs=countdownMs=accumulator=0;winner=reason=null;traversal=1;votes.clear();lastStep=performance.now();
    for(const player of players)Object.assign(player,{ready:false,cursor:0,totalCorrect:0,cycles:0,mistakes:0,speed:0,
      position:player.role==='thief'?START_GAP:0,mode:0,lastSeq:0});
    for(let seat=0;seat<2;seat++){budgets[seat]=INPUT_BURST;budgetAt[seat]=lastStep;}
    broadcast(true);
  }
  function startIfReady(){
    if(phase!==(roomPrepared?'loading':'select')||!runtimeReady()||!players.every(player=>player.ready))return;
    setupDeadline=null;
    phase='countdown';countdownMs=COUNTDOWN_MS;accumulator=0;lastStep=performance.now();broadcast(true);
  }
  function detached(seat,ws){
    const peer=peers[seat];if(ended||peer?.ws!==ws)return;
    peers[seat]=null;loadedSeats[seat]=false;deadlines[seat]??=performance.now()+RECONNECT_MS;votes.delete(seat);lastStep=performance.now();accumulator=0;broadcast();
  }
  function keys(message,allowed){return Object.keys(message).every(key=>allowed.includes(key));}
  function settings(peer,message){
    if(phase!=='select')return error(peer,'NOT_PREPARING');
    if(message.revision!==revision)return error(peer,'STALE_SETTINGS');
    if(!keys(message,['type','revision','role','vehicle','articleId'])||
      (message.role!==undefined&&!ROLES.includes(message.role))||(message.vehicle!==undefined&&!VEHICLES.includes(message.vehicle)))return error(peer,'INVALID_SETTINGS');
    const nextArticle=message.articleId===undefined?article:catalog.articles.find(item=>item.id===String(message.articleId));
    if(!nextArticle)return error(peer,'INVALID_ARTICLE');
    const player=players[peer.seat];let global=false,changed=false;
    if(message.role!==undefined&&message.role!==player.role){
      players[1-peer.seat].role=player.role;player.role=message.role;global=changed=true;
      for(const item of players)item.position=item.role==='thief'?START_GAP:0;
    }
    if(nextArticle!==article){article=nextArticle;global=changed=true;}
    if(message.vehicle!==undefined&&message.vehicle!==player.vehicle){player.vehicle=message.vehicle;changed=true;}
    if(global){revision++;for(const item of players)item.ready=false;}
    else if(changed)player.ready=false;
    broadcast(true);
  }
  function type(peer,message){
    if(!keys(message,['type','seq','round','revision','text'])||!Number.isSafeInteger(message.seq)||message.seq<1||
      !boundedString(message.text,INPUT_LIMIT)||!message.text.length)return error(peer,'INVALID_INPUT');
    if(message.round!==round||message.revision!==revision)return error(peer,'STALE_ROUND');
    const player=players[peer.seat];
    if(message.seq<=player.lastSeq){send(peer.ws,{type:'typed',seq:message.seq,accepted:0,rejected:0,duplicate:true,cursor:player.cursor,
      totalCorrect:player.totalCorrect,mistakes:player.mistakes,lastSeq:player.lastSeq,round,revision});return;}
    if(phase!=='playing'||paused())return error(peer,'NOT_PLAYING');
    const chars=Array.from(message.text),now=performance.now();
    budgets[peer.seat]=Math.min(INPUT_BURST,budgets[peer.seat]+(now-budgetAt[peer.seat])*INPUTS_PER_SECOND/1000);budgetAt[peer.seat]=now;
    player.lastSeq=message.seq;
    if(budgets[peer.seat]<chars.length){send(peer.ws,{type:'typed',seq:message.seq,accepted:0,rejected:0,limited:true,cursor:player.cursor,
      totalCorrect:player.totalCorrect,mistakes:player.mistakes,lastSeq:player.lastSeq,round,revision});return;}
    budgets[peer.seat]-=chars.length;
    let accepted=0,rejected=0;
    for(const char of chars){
      if(phase!=='playing')break;
      if(char!==article.characters[player.cursor]){player.mistakes++;rejected++;continue;}
      player.cursor++;player.totalCorrect++;accepted++;accelerate(player);
      if(player.cursor===article.length){
        if(player.role==='thief')complete(peer.seat,'THIEF_ESCAPED');
        else{player.cursor=0;player.cycles++;}
      }
    }
    send(peer.ws,{type:'typed',seq:message.seq,accepted,rejected,cursor:player.cursor,totalCorrect:player.totalCorrect,
      cycles:player.cycles,mistakes:player.mistakes,lastSeq:player.lastSeq,round,revision});broadcast();
  }
  function receive(peer,raw,binary){
    if(ended||peers[peer.seat]!==peer)return;
    if(binary||Buffer.byteLength(raw)>4096)return peer.ws.close(1008,'Invalid message');
    let message;try{message=JSON.parse(String(raw));}catch{return peer.ws.close(1008,'Invalid message');}
    if(!plain(message)||typeof message.type!=='string')return error(peer,'INVALID_MESSAGE');
    if(message.type==='ping'){
      if(message.id!==undefined&&(!Number.isSafeInteger(message.id)||message.id<0||message.id>0xffffffff))return error(peer,'INVALID_PING');
      return send(peer.ws,{type:'pong',id:message.id,serverNow:Date.now()});
    }
    if(message.type==='leave')return end('MATCH_ABORTED');
    if(message.type==='runtime-loaded'){
      if(!roomPrepared||!keys(message,['type','round','revision']))return error(peer,'INVALID_RUNTIME_READY');
      if(message.round!==round||message.revision!==revision)return error(peer,'STALE_ROUND');
      loadedSeats[peer.seat]=true;deadlines[peer.seat]=null;
      if(runtimeReady())setupDeadline=null;
      broadcast();startIfReady();return;
    }
    if(roomPrepared&&['settings','ready'].includes(message.type))return error(peer,'ROOM_PREPARATION_REQUIRED');
    if(message.type==='settings')return settings(peer,message);
    if(message.type==='ready'){
      if(!keys(message,['type','revision','ready'])||typeof message.ready!=='boolean')return error(peer,'INVALID_READY');
      if(phase!=='select')return error(peer,'NOT_PREPARING');
      if(message.revision!==revision)return error(peer,'STALE_SETTINGS');
      players[peer.seat].ready=message.ready;broadcast();startIfReady();return;
    }
    if(message.type==='type')return type(peer,message);
    if(message.type==='restart'){
      if(phase!=='completed')return error(peer,'NOT_COMPLETED');
      if(message.round!==undefined&&message.round!==round)return error(peer,'STALE_ROUND');
      votes.add(peer.seat);broadcast();
      if(connected()&&votes.size===2){if(roomPrepared)end('RETURN_TO_PREPARATION');else reset();}
      return;
    }
    error(peer,'UNKNOWN_MESSAGE');
  }
  function update(){
    const now=performance.now(),delta=Math.min(250,Math.max(0,now-lastStep));lastStep=now;
    if(setupDeadline!==null&&now>=setupDeadline)return end('MATCH_SETUP_TIMEOUT');
    for(const deadline of deadlines)if(deadline!==null&&now>=deadline)return end('MATCH_RECONNECT_TIMEOUT');
    for(const peer of peers){
      if(!peer)continue;
      if(peer.probeAt!==null&&now-peer.probeAt>12_000){peer.ws.terminate();continue;}
      if(peer.probeAt===null&&now-peer.lastProbe>=5000&&typeof peer.ws.ping==='function'){
        peer.lastProbe=now;peer.probeAt=now;peer.ws.ping();
      }
    }
    if(!paused()){
      if(phase==='countdown'){
        countdownMs=Math.max(0,countdownMs-delta);
        if(countdownMs===0){phase='playing';elapsedMs=0;accumulator=0;broadcast();}
      }else if(phase==='playing'){
        accumulator+=delta;
        while(accumulator>=TICK_MS&&phase==='playing'){
          accumulator-=TICK_MS;elapsedMs+=TICK_MS;
          for(const player of players)advancePlayer(player,traversal);
          const police=roleSeat(players,'police'),thief=roleSeat(players,'thief');
          const interaction=chaseInteraction(players[police].position,players[thief].position,traversal);
          if(interaction==='capture')complete(police,'POLICE_CAPTURED');
          else if(interaction==='reverse')traversal*=-1;
        }
      }
    }else accumulator=0;
    if(now-lastBroadcast>=SNAPSHOT_MS)broadcast();
  }
  const loop=setInterval(update,TICK_MS);loop.unref();
  return{
    canAttach:seat=>!ended&&Number.isInteger(seat)&&seat>=0&&seat<2,
    attach(ws,seat){
      if(!this.canAttach(seat))return ws.close(1008,'Seat unavailable');
      const previous=peers[seat],now=performance.now();
      const peer={seat,ws,lastProbe:now,probeAt:null};peers[seat]=peer;
      deadlines[seat]=roomPrepared&&['playing','countdown'].includes(phase)?(deadlines[seat]??now+RECONNECT_MS):null;
      if(roomPrepared)loadedSeats[seat]=false;
      if(previous&&previous.ws!==ws)previous.ws.close(4000,'Seat superseded');
      ws.on('message',(raw,binary)=>receive(peer,raw,binary));ws.on('close',()=>detached(seat,ws));
      ws.on('error',()=>{detached(seat,ws);ws.terminate();});
      ws.on('pong',()=>{if(peers[seat]===peer)peer.probeAt=null;});
      if(runtimeReady())setupDeadline=null;
      lastStep=now;accumulator=0;
      send(ws,{...snapshot(true),type:'welcome',seat});broadcast();startIfReady();
    },
    async close(){end('SESSION_ENDED',false)},
    inspect:()=>snapshot(true),
  };
}
