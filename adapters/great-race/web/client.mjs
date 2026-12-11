import {createRenderer} from './render.mjs';
import {TYPING_PROTOCOL,TYPING_SOCKET,INPUT_LIMIT} from './protocol.mjs';
import {mountGameLoader} from '/__lockstep__/loading.mjs';

const $=id=>document.getElementById(id);
const params=new URLSearchParams(location.search),seat=Number(params.get('seat')),room=params.get('room')||'';
const returnUrl=room?'/?room='+encodeURIComponent(room):'/';
const storageKey='typing-seat:'+location.pathname+location.search;
const saved=fn=>{try{return fn()}catch{return null}};
const token=new URLSearchParams(location.hash.slice(1)).get('token')||saved(()=>sessionStorage.getItem(storageKey));
if(token){saved(()=>sessionStorage.setItem(storageKey,token));history.replaceState(null,'',location.pathname+location.search)}
$('return').href=$('result-return').href=returnUrl;$('room-name').textContent=room?'· 房间 '+room:'';
const loader=mountGameLoader($('loader-mount'),{backUrl:returnUrl});
let state,socket,renderer,assetsReady=false,stopped=false,seq=0,pending=new Map(),lastMessage=performance.now(),reconnectAt,attempt=0;
let sound=true,previousPhase,probe=0,probes=new Map(),feedbackTimer;
const roleName=role=>role==='police'?'警察':'小偷';
const escape=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
function send(message){if(socket?.readyState===WebSocket.OPEN)socket.send(JSON.stringify(message))}
function notice(message){$('notice').textContent=message}
function own(){return state?.players?.[seat]}
function readyToType(){return assetsReady&&state?.phase==='playing'&&!state.paused&&socket?.readyState===WebSocket.OPEN}
function predictedCursor(){
  let cursor=own()?.cursor??0;const chars=Array.from(state?.text??'');
  for(const input of pending.values())for(const char of input)if(char===chars[cursor]){
    cursor++;if(cursor===chars.length&&own()?.role==='police')cursor=0;
  }
  return cursor;
}
function drawPassage(){
  const text=Array.from(state?.text??'');const cursor=predictedCursor();
  $('passage-title').textContent=state?.currentArticle?.title??'等待选择文章';
  $('count').textContent=cursor+' / '+text.length;
  const start=Math.max(0,cursor-20),prefix=document.createElement('span'),next=document.createElement('mark'),tail=document.createTextNode(text.slice(cursor+1,cursor+125).join(''));
  prefix.className='done';prefix.textContent=text.slice(start,cursor).join('');next.className='next';next.textContent=text[cursor]===' '?'␣':text[cursor]??'';
  $('passage').replaceChildren(prefix,next,tail);
  const player=own();const correct=player?.totalCorrect??0,mistakes=player?.mistakes??0;
  $('wpm').textContent=state?.elapsedMs>0?Math.round(correct*12000/state.elapsedMs):0;
  $('accuracy').textContent=correct+mistakes?Math.round(100*correct/(correct+mistakes)):100;
  $('mistakes').textContent=mistakes;
}
function syncSettings(){
  const player=own();if(!player)return;
  for(const button of document.querySelectorAll('[data-role]')){button.setAttribute('aria-pressed',String(button.dataset.role===player.role));button.disabled=state.phase!=='select'||!assetsReady}
  for(const button of document.querySelectorAll('[data-vehicle]')){button.setAttribute('aria-pressed',String(button.dataset.vehicle===player.vehicle));button.disabled=state.phase!=='select'||!assetsReady}
  const list=state.articles;
  if(list&&$('article').options.length!==list.length){$('article').replaceChildren(...list.map(article=>{const option=document.createElement('option');option.value=article.id;option.textContent=article.title;return option}))}
  $('article').value=String(state.articleId);$('article').disabled=state.phase!=='select'||!assetsReady;
  $('ready').textContent=player.ready?'已准备 · 点击取消':'准备';$('ready').disabled=!assetsReady||state.phase!=='select';
  if(renderer){
    const preview=renderer.preview(player.role,player.vehicle);
    if($('vehicle-preview').dataset.preview!==preview){
      const image=new Image();image.src=preview;image.alt=roleName(player.role)+' · '+(player.vehicle==='car'?'汽车':'自行车');
      $('vehicle-preview').replaceChildren(image);$('vehicle-preview').dataset.preview=preview;
    }
  }
}
function updateUI(){
  if(!state)return;
  const player=own();if(!player)return;
  const textLength=Array.from(state.text??'').length||state.currentArticle?.length||1;
  $('players').innerHTML=state.players.map(item=>`<div class="player" data-role="${escape(item.role)}"><strong>${escape(item.name)}${item.seat===seat?'（你）':''}</strong><small>${roleName(item.role)} · ${item.vehicle==='car'?'汽车':'自行车'} · ${item.connected?(item.ready?'已准备':'在线'):'重连中'}</small><div class="progress"><i style="width:${Math.max(0,Math.min(100,100*item.cursor/textLength))}%"></i></div><small>${item.cursor}/${textLength} 字符 · 胜场 ${item.wins??0}</small></div>`).join('');
  $('elapsed').textContent=Math.floor(state.elapsedMs/60000)+':'+String(Math.floor(state.elapsedMs/1000)%60).padStart(2,'0');
  $('typing').disabled=!readyToType();
  $('connection').textContent=state.paused?'正在等待玩家重新连接。':state.phase==='playing'?'对战中 · '+roleName(player.role):state.phase==='completed'?'本局已结束':'双人准备';
  const phase=state.phase;
  $('screen').hidden=phase==='playing'&&!state.paused;
  $('settings').hidden=phase!=='select'||state.paused;
  $('result-actions').hidden=phase!=='completed'&&phase!=='ended';
  $('restart').hidden=phase==='ended';
  if(state.paused){$('screen-title').textContent='正在重连';$('screen-detail').textContent='本局已暂停，保留你的角色和打字进度。'}
  else if(phase==='select'){$('screen-title').textContent='准备开始追逐';$('screen-detail').textContent='警察追上小偷获胜，小偷完成文章逃脱。'}
  else if(phase==='countdown'){$('screen-title').textContent=String(Math.max(1,Math.ceil(state.countdownMs/1000)));$('screen-detail').textContent='准备好键盘，即将开始！'}
  else if(phase==='completed'){
    $('screen-title').textContent=state.winner===seat?'你获胜了！':'本局结束';
    $('screen-detail').textContent=state.reason==='THIEF_ESCAPED'?'小偷完成文章，成功逃脱。':'警察追上了小偷。';
    const voted=state.restartVotes?.includes(seat);$('restart').textContent=`${voted?'已同意再开':'再来一局'} ${state.restartVotes?.length??0}/2`;$('restart').disabled=Boolean(voted);
  }else if(phase==='ended'){$('screen-title').textContent='对局已结束';$('screen-detail').textContent='玩家离开或未能及时重新连接，请返回房间。'}
  if(phase!==previousPhase&&phase==='playing'&&!state.paused)$('typing').focus({preventScroll:true});
  previousPhase=phase;
  syncSettings();drawPassage();renderer?.update(state,seat);
}
function receive(message){
  if(message.protocol!==undefined&&message.protocol!==TYPING_PROTOCOL)throw Error('GAME_VERSION_MISMATCH');
  if(message.type==='welcome'||message.type==='race'||message.type==='ended'){
    if(message.type==='welcome'&&message.seat!==seat)throw Error('INVALID_SEAT');
    const changed=state&&(message.round!==state.round||message.revision!==state.revision);
    state={...state,...message};
    if(changed||message.type==='welcome'){pending.clear();seq=own()?.lastSeq??0}
    else for(const id of pending.keys())if(id<=own().lastSeq)pending.delete(id);
    if(message.type==='welcome'){$('ping').textContent='已连接';reconnectAt=undefined;attempt=0}
    if(message.type==='ended')stopped=true;
    if(assetsReady)loader.hide();updateUI();return;
  }
  if(message.type==='typed'){
    if(message.round!==state?.round||message.revision!==state?.revision)return;
    const player=own();if(message.lastSeq<player.lastSeq)return;
    for(const field of ['cursor','totalCorrect','mistakes','lastSeq','cycles'])if(message[field]!==undefined)player[field]=message[field];
    for(const id of pending.keys())if(id<=message.lastSeq)pending.delete(id);
    if(message.limited)notice('输入过快，请逐字输入。');
    if(message.rejected){$('typing').classList.add('bad');clearTimeout(feedbackTimer);feedbackTimer=setTimeout(()=>$('typing').classList.remove('bad'),180)}
    drawPassage();return;
  }
  if(message.type==='pong'){
    const sent=probes.get(message.id);if(sent!==undefined){$('ping').textContent=Math.round(performance.now()-sent)+' ms';probes.delete(message.id)}return;
  }
  if(message.type==='error'){
    const labels={STALE_SETTINGS:'设置已更新，请按当前选项重新确认。',STALE_ROUND:'本局已经切换，请稍候。',NOT_PLAYING:'正在等待开局或重新连接。',NOT_PREPARING:'本局已经开始。'};
    notice(labels[message.code]??message.message??'操作未完成。');return;
  }
  throw Error('INVALID_GAME_MESSAGE');
}
function connect(){
  if(stopped)return;
  const url=new URL(TYPING_SOCKET,location.href);url.protocol=location.protocol==='https:'?'wss:':'ws:';url.searchParams.set('token',token);
  const candidate=new WebSocket(url);socket=candidate;
  candidate.addEventListener('message',event=>{if(socket!==candidate)return;lastMessage=performance.now();try{receive(JSON.parse(event.data))}catch(error){fatal(error)}});
  candidate.addEventListener('close',()=>{
    if(socket!==candidate||stopped)return;reconnectAt??=performance.now();pending.clear();$('typing').disabled=true;
    if(performance.now()-reconnectAt>=20000)return fatal(Error('RECONNECT_TIMEOUT'));
    $('screen').hidden=false;$('settings').hidden=true;$('screen-title').textContent='正在恢复连接';$('screen-detail').textContent='你的席位和本局进度会暂时保留。';
    setTimeout(connect,Math.min(2000,500+attempt++*250));
  });
  candidate.addEventListener('error',()=>{});
}
function submit(text){
  if(!readyToType()||!text)return;
  const chars=Array.from(text);if(chars.length>INPUT_LIMIT){notice('请逐字输入文章，不支持粘贴整段内容。');return}
  const id=++seq;pending.set(id,text);send({type:'type',seq:id,round:state.round,revision:state.revision,text});
  renderer?.sound('TYPE');drawPassage();
}
$('typing').addEventListener('beforeinput',event=>{
  if(event.inputType==='insertFromPaste'||event.inputType==='insertFromDrop'){event.preventDefault();notice('请逐字输入文章。');return}
  if(event.isComposing)return;
  if(event.data){event.preventDefault();submit(event.data)}
  else if(event.inputType.startsWith('delete'))event.preventDefault();
});
$('typing').addEventListener('compositionend',event=>{submit(event.data);$('typing').value=''});
$('typing').addEventListener('input',()=>{$('typing').value=''});
$('typing').addEventListener('paste',event=>event.preventDefault());
for(const button of document.querySelectorAll('[data-role]'))button.addEventListener('click',()=>send({type:'settings',revision:state.revision,role:button.dataset.role}));
for(const button of document.querySelectorAll('[data-vehicle]'))button.addEventListener('click',()=>send({type:'settings',revision:state.revision,vehicle:button.dataset.vehicle}));
$('article').addEventListener('change',()=>send({type:'settings',revision:state.revision,articleId:$('article').value}));
$('ready').addEventListener('click',()=>{renderer?.setAudio(sound);send({type:'ready',revision:state.revision,ready:!own().ready})});
$('restart').addEventListener('click',()=>send({type:'restart'}));
$('audio').addEventListener('click',()=>{sound=!sound;$('audio').textContent=sound?'音效开':'音效关';renderer?.setAudio(sound)});
for(const id of ['return','result-return'])$(id).addEventListener('click',()=>{stopped=true;send({type:'leave'});renderer?.dispose()});
$('invite').addEventListener('click',async()=>{const invite=new URL(returnUrl,location.origin).href;try{await navigator.clipboard.writeText(invite);notice('房间邀请链接已复制。')}catch{notice('邀请好友打开：'+invite)}});
function fatal(error){console.error(error);stopped=true;socket?.close();renderer?.dispose();$('screen').hidden=false;$('settings').hidden=true;$('result-actions').hidden=false;$('restart').hidden=true;$('screen-title').textContent='暂时无法继续';$('screen-detail').textContent=error.message==='RECONNECT_TIMEOUT'?'重连时间已结束，请返回房间重新加入。':'游戏连接或资源加载失败，请刷新后重试。';loader.hide()}
function fit(){
  const top=$('stage').getBoundingClientRect().top;
  const typingHeight=document.querySelector('.typing-box').getBoundingClientRect().height;
  const available=Math.max(180,(window.visualViewport?.height??innerHeight)-top-typingHeight-36);
  $('stage').style.setProperty('--stage-width',Math.floor(available*4/3)+'px');
}
window.addEventListener('resize',fit);window.visualViewport?.addEventListener('resize',fit);new ResizeObserver(fit).observe(document.querySelector('.typing-box'));fit();
setInterval(()=>{
  if(stopped)return;const now=performance.now();
  if(socket?.readyState===WebSocket.OPEN){if(now-lastMessage>8000)socket.close();else{if(probes.size>4)probes.delete(probes.keys().next().value);probes.set(++probe,now);send({type:'ping',id:probe})}}
},2000);
if(!/^[a-f0-9]{48}$/.test(token??'')||!Number.isInteger(seat)||seat<0||seat>1||!params.has('seat'))fatal(Error('INVALID_TICKET'));
else{
  $('screen').hidden=true;loader.show({phase:'download',title:'正在加载原版游戏素材',detail:'地图、角色动画与音效来自原版资源。'});connect();
  createRenderer($('field'),{onProgress:(loaded,total)=>loader.show({phase:'download',title:'正在加载原版游戏素材',percent:Math.round(loaded*100/total),detail:`图像资源 ${loaded}/${total}`})}).then(value=>{
    if(stopped){value.dispose();return}renderer=value;assetsReady=true;loader.hide();
    for(const button of document.querySelectorAll('[data-role]')){
      const image=new Image();image.src=renderer.preview(button.dataset.role);image.alt='';button.prepend(image);
    }
    updateUI();fit();
  }).catch(fatal);
}
