const cfg=window.__LOBBY_CONFIG__;
// 允许本机回环与局域网地址（服务端可绑定 0.0.0.0 并对外公布内网 IP）
if(!cfg||!/^ws:\/\/[A-Za-z0-9._-]+:\d+\/lobby$/.test(cfg.wsUrl))
  throw Error('大厅配置无效');
const apiBase=cfg.wsUrl.replace(/^ws/,'http').replace(/\/lobby$/,'');
const app=document.getElementById('app');
const $=selector=>app.querySelector(selector);
const esc=value=>String(value??'').replace(/[&<>"']/g,ch=>
  ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
// 容量来自 manifest 的 seats 字段，缺省 2；广场卡片与聊天在线数都用它。
const gameSeats=game=>Number.isInteger(game?.seats)&&game.seats>0?game.seats:2;
const roomCapacity=item=>Number.isInteger(item?.capacity)&&item.capacity>0?item.capacity:2;
const gameSeatRange=game=>game.minSeats<gameSeats(game)?`${game.minSeats}–${gameSeats(game)}`:gameSeats(game);
const seatLabel=seat=>Number.isInteger(seat)?'P'+(seat+1):'未分配';
// 面向玩家的称呼优先用游客昵称，没有昵称时退回席位标签。
const seatName=seat=>{
  const entry=Array.isArray(room?.seats)?room.seats.find(item=>item.seat===seat):null;
  return entry?.name||seatLabel(seat);
};
const seatCapacity=()=>{
  if(Number.isInteger(room?.capacity)&&room.capacity>0)return room.capacity;
  return Array.isArray(room?.connected)?room.connected.length:2;
};
const seatEntries=()=>{
  if(Array.isArray(room?.seats)&&room.seats.length)
    return room.seats.map(item=>({...item,label:item.label||seatLabel(item.seat)}));
  return Array.from({length:seatCapacity()},(_,index)=>({
    seat:index,label:seatLabel(index),occupied:Boolean(room?.connected?.[index]),
    connected:Boolean(room?.connected?.[index]),name:null}));
};
const readyToPlay=()=>room?.canStart??room?.bothConnected;
const typeName=type=>type==='speed'?'限时':type==='puzzle'?'解谜':'普通';
const levelName=id=>id===0?'教学关':'第 '+id+' 关';
const versusRuntimes=new Set(['browser-lockstep','bvn33-online','tank-arena']);
const versusModeName=level=>level?.type&&level.type!=='general'?level.type:'双人对战';
const tokenKey=name=>'fb-lobby-token:'+name;
const profileKey='fb-guest-profile';
const params=new URLSearchParams(location.search);
const inviteRoom=params.get('room')??'';
const AVATARS=['🐟','🔥','💧','🐱','🐶','🦊','🐼','🐸','🦄','👾','🤖','🐯'];
const AVATAR_COLORS=['#2ecc71','#3498db','#e67e22','#9b59b6','#e74c3c','#f1c40f','#1abc9c','#34495e'];
const GAME_STYLE={
  forest:{emoji:'🔥',bg:'linear-gradient(135deg,#e67e22,#e74c3c)'},
  light:{emoji:'☀️',bg:'linear-gradient(135deg,#f1c40f,#e67e22)'},
  ice:{emoji:'❄️',bg:'linear-gradient(135deg,#3498db,#9b59b6)'},
  crystal:{emoji:'💎',bg:'linear-gradient(135deg,#9b59b6,#34495e)'},
  shanyi:{emoji:'⭐',bg:'linear-gradient(135deg,#1abc9c,#2ecc71)'},
  'tank-trouble':{emoji:'🛡️',bg:'linear-gradient(135deg,#234138,#775634)'},
  'bleach-vs-naruto':{emoji:'⚔️',bg:'linear-gradient(135deg,#303966,#af4559)'},
  bvn33:{emoji:'⚔️',bg:'linear-gradient(135deg,#303966,#af4559)'},
};
const styleFor=id=>GAME_STYLE[id]??{emoji:'🎮',bg:'linear-gradient(135deg,#2ecc71,#27ae60)'};
let games=[],room=null,seat=null,ws=null,view='auth',
  createGameId=null,plazaRooms=[],joinTarget=null,
  createForm={name:inviteRoom,password:''},joinForm={password:''},
  plazaQuery='',joinError='',focusJoin=false,busy=null,navigating=false,
  connectingRoom='',connectionTimer=null,reconnectTimer=null,toastTimer=null,lastError='',
  profile=readProfile(),profileDraft=profile?{...profile}:{name:randomGuestName(),avatar:'🐟',bg:'#2ecc71'},
  profileOpen=!profile,avatarPicker=false;

function toast(text){
  lastError=text;
  let node=document.getElementById('lobby-toast');
  if(!node){node=document.createElement('div');node.id='lobby-toast';node.className='toast';document.body.appendChild(node);}
  node.textContent=text;clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>node.remove(),4200);
}
function storeToken(name,token,seat){
  try{sessionStorage.setItem(tokenKey(name),JSON.stringify({token,seat}));}catch{}
}
function readToken(name){
  try{return JSON.parse(sessionStorage.getItem(tokenKey(name))||'null');}catch{return null;}
}
function clearToken(name){
  try{sessionStorage.removeItem(tokenKey(name));}catch{}
}
function randomGuestName(){return 'Guest'+(10+Math.floor(Math.random()*90));}
function readProfile(){
  try{
    const value=JSON.parse(localStorage.getItem(profileKey)||'null');
    if(value&&typeof value.name==='string'&&value.name.trim()&&
       typeof value.avatar==='string'&&AVATARS.includes(value.avatar)&&
       typeof value.bg==='string'&&AVATAR_COLORS.includes(value.bg))return value;
  }catch{}
  return null;
}
function saveProfile(value){
  try{localStorage.setItem(profileKey,JSON.stringify(value));}catch{}
  profile=value;
}
function chatTime(value){
  const date=new Date(value);
  if(Number.isNaN(date.valueOf()))return '';
  return date.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});
}
const SEAT_COLORS=['#c35911','#1d70a4','#8054a1','#137e6b','#a93459','#746116'];
function seatColor(value){
  return Number.isInteger(value)&&value>=0?SEAT_COLORS[value%SEAT_COLORS.length]:'#7c8c85';
}
async function fetchJson(url,options={}){
  const response=await fetch(url,{...options,headers:{'content-type':'application/json',...(options.headers??{})}});
  let body={};
  try{body=await response.json();}catch{}
  if(!response.ok)throw Object.assign(Error(body.message||body.error||('HTTP '+response.status)),{code:body.error});
  return body;
}

function topbar(){
  return `<header class="topbar"><div class="topbar-inner">
    <button class="brand" type="button" data-action="home"><span class="brand-mark">🐟</span><span class="brand-text">肥鱼乐园</span><span class="brand-dot">BLOOB STYLE</span></button>
    <nav class="top-nav"><button type="button" data-action="home">探索所有游戏</button><span class="nav-badge">多人联机</span></nav>
    <div class="top-actions">
      <span class="online-count"><i></i>本机大厅</span>
      ${profile
        ?`<button type="button" class="profile-chip" data-action="open-profile"><span class="avatar" style="--avatar-bg:${esc(profile.bg)}">${esc(profile.avatar)}</span><span class="profile-name">${esc(profile.name)}</span></button>`
        :'<button type="button" class="profile-chip guest" data-action="open-profile"><span class="avatar">👤</span>游客登录</button>'}
    </div>
  </div></header>`;
}
function profileModal(){
  if(!profileOpen)return '';
  const draft=profileDraft??{name:randomGuestName(),avatar:'🐟',bg:'#2ecc71'};
  return `<div class="modal-mask"><div class="welcome-modal" role="dialog" aria-modal="true" aria-label="游客登录">
    <div class="welcome-art"><div class="welcome-avatar" style="--avatar-bg:${esc(draft.bg)}">${esc(draft.avatar)}
      <button type="button" class="avatar-refresh" data-action="random-avatar" title="换一个">↻</button></div></div>
    <div class="welcome-body">
      <h2>${profile?'你的游客资料':'欢迎！'}</h2>
      <p>${profile?'随时修改昵称和造型，聊天时朋友会看到。':'这就是你。随便改改，或者直接开玩。'}</p>
      <label class="field-label" for="profile-name">昵称</label>
      <input id="profile-name" class="input" maxlength="16" autocomplete="off" value="${esc(draft.name)}" placeholder="Guest00">
      <div class="welcome-actions">
        <button type="button" class="welcome-quiet" data-action="toggle-avatars">👕 更多造型</button>
        <button type="button" class="welcome-quiet" data-action="random-avatar">🎲 随机造型</button>
      </div>
      ${avatarPicker?`<div class="avatar-picker">
        <div class="avatar-grid">${AVATARS.map(a=>`<button type="button" class="avatar-choice ${draft.avatar===a?'active':''}" data-action="pick-avatar" data-avatar="${a}">${a}</button>`).join('')}</div>
        <div class="color-grid">${AVATAR_COLORS.map(c=>`<button type="button" class="color-choice ${draft.bg===c?'active':''}" data-action="pick-avatar-bg" data-bg="${c}" style="--swatch:${c}" title="${c}"></button>`).join('')}</div>
      </div>`:''}
      <button type="button" class="welcome-play" data-action="save-profile">${profile?'保存并继续':'以游客身份游玩 →'}</button>
      ${profile?'<button type="button" class="welcome-link" data-action="close-profile">取消</button>':''}
      <div class="welcome-terms">使用条款 · 隐私 · 本机游客模式，无需邮箱</div>
    </div>
  </div></div>`;
}
function shell(inner){
  return `${topbar()}<main class="site-main">${inner}</main>
    <footer class="site-footer">由本机提供局域网联机服务。房间名全局唯一，用于长期保存房间与游戏进度。</footer>
    ${profileModal()}`;
}

function saveSummary(saves){
  const entries=Object.entries(saves??{});
  if(!entries.length)return '尚无存档';
  const shown=entries.slice(0,2).map(([id,save])=>{
    const title=games.find(game=>game.id===id)?.title??id;
    return title+' '+levelName(save?.levelId);
  });
  return shown.join(' · ')+(entries.length>shown.length?' …':'');
}
function roomCard(item,game){
  const running=['starting','playing'].includes(item.phase);
  const playing=item.phase==='playing';
  const count=running?item.participants||item.connected:item.connected;
  const saved=game?item.saves?.[game.id]:null;
  const status=playing?'进行中':running?'正在开局':item.connected?(item.available?'等候玩家':'已满'):'已保存';
  const joinLabel=item.midMatch?(item.available?'加入对局':'对局已满'):running?'对局中':'加入';
  const action=readToken(item.name)?.token
    ?`<button type="button" data-action="recent-room" data-room="${esc(item.name)}">返回房间</button>`
    :`<button type="button" data-action="pick-room" data-key="${esc(item.key)}" ${item.available?'':'disabled'}>${joinLabel}</button>`;
  return `<li class="catalog-room ${running?'live':''}"><div class="catalog-room-copy"><b>${esc(item.name)}</b><small>${status} · ${count}/${roomCapacity(item)} ${playing?'参赛':'在线'}${saved?' · '+esc(levelName(saved.levelId)):''}</small></div>${action}</li>`;
}
function filteredRooms(){
  const query=plazaQuery.trim().toLocaleLowerCase('en-US');
  return (query?plazaRooms.filter(item=>String(item.name).toLocaleLowerCase('en-US').includes(query)):plazaRooms)
    .slice().sort((a,b)=>Number(b.phase==='playing')-Number(a.phase==='playing')||b.connected-a.connected);
}
function plazaListHtml(){
  const rooms=filteredRooms();
  const knownGames=new Set(games.map(game=>game.id));
  const legacy=rooms.filter(item=>!knownGames.has(item.gameId));
  const search=plazaQuery.trim();
  const groups=games.map(game=>{
    const matches=rooms.filter(item=>item.gameId===game.id);
    if(search&&!matches.length)return '';
    const style=styleFor(game.id);
    return `<section class="catalog-game" data-game="${esc(game.id)}">
      <div class="catalog-game-head" style="background:${style.bg}"><span aria-hidden="true">${style.emoji}</span>
        <div><h2>${esc(game.title)}</h2><p>${esc(game.subtitle||'多人联机')}</p></div></div>
      <div class="catalog-game-actions"><span>${gameSeatRange(game)} 人 · ${versusRuntimes.has(game.runtime)?'对战':'合作'}</span>
        <button type="button" class="primary" data-action="focus-create" data-game="${esc(game.id)}">创建房间</button></div>
      ${matches.length?`<ul class="catalog-rooms">${matches.map(item=>roomCard(item,game)).join('')}</ul>`:'<p class="catalog-empty">暂无房间</p>'}
    </section>`;
  }).join('');
  const oldRooms=legacy.length?`<details class="catalog-legacy" ${search?'open':''}><summary>历史房间 · ${legacy.length}</summary><ul class="catalog-rooms">${legacy.map(item=>roomCard(item)).join('')}</ul></details>`:'';
  return groups+oldRooms||`<p class="catalog-empty">${search?'没有匹配的房间':'暂无可用游戏'}</p>`;
}
function renderPlazaList(){
  const list=document.getElementById('plaza-list');
  if(list)list.innerHTML=plazaListHtml();
  renderPlazaCount();
}
function renderPlazaCount(){
  const count=document.getElementById('plaza-count');
  if(count)count.textContent=plazaQuery.trim()?filteredRooms().length+' / '+plazaRooms.length+' 个房间':plazaRooms.length+' 个房间';
}
function joinModal(){
  if(!joinTarget)return '';
  const game=games.find(item=>item.id===joinTarget.gameId);
  return `<div class="modal-mask"><div class="dialog join-dialog">
    <div class="dialog-head"><span class="dialog-icon">🔑</span><div><h3>${esc(joinTarget.name)}</h3>${game?`<p>${esc(game.title)}</p>`:''}</div></div>
    <label class="field-label" for="join-password">房间密码</label>
    <input id="join-password" class="input" type="password" maxlength="64" autocomplete="current-password" value="${esc(joinForm.password)}" placeholder="至少 4 位">
    ${joinError?`<div class="notice error">${esc(joinError)}</div>`:''}
    <div class="dialog-actions"><button type="button" data-action="cancel-pick">取消</button>
      ${joinError&&readToken(joinTarget.name)?.token?'<button type="button" data-action="retry-room-connection">重试连接</button>':''}
      <button type="button" class="primary" data-action="confirm-join" ${busy?'disabled':''}>${busy==='join'?'<span class="spinner"></span>':''}${joinTarget.midMatch?'加入对局':'加入房间'}</button></div>
  </div></div>`;
}
function renderAuth(){
  view='auth';room=null;seat=null;
  const createGame=games.find(game=>game.id===createGameId);
  app.innerHTML=shell(`<div class="lobby-content">
    <div class="catalog-title"><h1>游戏大厅</h1>
      <div class="card-tools"><input id="plaza-search" class="input search-input" maxlength="24" autocomplete="off" value="${esc(plazaQuery)}" placeholder="搜索房间名" aria-label="搜索房间名">
        <span id="plaza-count" class="muted">${plazaRooms.length} 个房间</span>
        <button type="button" data-action="refresh-plaza" ${busy?'disabled':''}>刷新</button></div></div>
    ${lastError?`<div class="notice error">${esc(lastError)}</div>`:''}
    ${createGame?`<section id="create-room-card" class="content-card create-panel">
      <div class="card-head"><h2>创建房间 · ${esc(createGame.title)}</h2><button type="button" data-action="cancel-create" ${busy?'disabled':''}>取消</button></div>
      <div class="create-grid"><div class="field"><label for="create-name">房间名</label>
        <input id="create-name" class="input" maxlength="24" autocomplete="off" value="${esc(createForm.name)}" placeholder="2–24 个字符，不能重名"></div>
        <div class="field"><label for="create-password">房间密码</label>
        <input id="create-password" class="input" type="password" maxlength="64" autocomplete="new-password" value="${esc(createForm.password)}" placeholder="至少 4 位"></div>
        <button type="button" class="primary big" data-action="create-room" ${busy?'disabled':''}>${busy==='create'?'<span class="spinner"></span>':''}创建并进入房间</button></div>
    </section>`:''}
    <div id="plaza-list" class="catalog-grid">${plazaListHtml()}</div>
    ${joinModal()}
  </div>`);
  renderPlazaCount();
  const search=$('#plaza-search'),createName=$('#create-name'),createPassword=$('#create-password'),joinPassword=$('#join-password');
  search?.addEventListener('input',()=>{plazaQuery=search.value;renderPlazaList();});
  createName?.addEventListener('input',()=>{createForm.name=createName.value;});
  createPassword?.addEventListener('input',()=>{createForm.password=createPassword.value;});
  createPassword?.addEventListener('keydown',event=>{if(event.key==='Enter')void submitCreate();});
  joinPassword?.addEventListener('input',()=>{joinForm.password=joinPassword.value;});
  joinPassword?.addEventListener('keydown',event=>{if(event.key==='Enter')void submitJoin();});
  if(joinTarget&&focusJoin){focusJoin=false;joinPassword?.focus();}
}
function chatMessagesHtml(messages){
  const list=Array.isArray(messages)?messages:[];
  if(!list.length)return '<div class="chat-empty">还没有消息，打个招呼吧 👋</div>';
  return list.map(message=>{
    const mine=message.seat===seat;
    return `<div class="chat-msg ${mine?'mine':''}">
      <span class="chat-avatar" style="--avatar-bg:${seatColor(message.seat)}">${esc(message.avatar||'🐟')}</span>
      <div class="chat-body"><div class="chat-meta"><b>${esc(message.name||seatName(message.seat))}</b><time>${chatTime(message.at)}</time></div>
        <div class="chat-bubble">${esc(message.text)}</div></div></div>`;
  }).join('');
}
function chatPanel(){
  return `<aside class="chat-card" id="room-chat">
    <div class="chat-head"><div><h3>房间聊天</h3><span id="chat-status">${room?.connected?.filter(Boolean).length??0}/${seatCapacity()} 在线</span></div><span class="live-dot"></span></div>
    <div class="chat-log" id="chat-log">${chatMessagesHtml(room?.chat)}</div>
    <form class="chat-form" id="chat-form"><input id="chat-input" maxlength="500" autocomplete="off" placeholder="发送消息…"><button type="submit" class="chat-send">发送</button></form>
  </aside>`;
}
function currentGame(){return games.find(game=>game.id===room?.gameId)??null;}
function inviteLink(){return (cfg.viewerOrigin||location.origin)+'/?room='+encodeURIComponent(room?.name??'');}
function renderRoom(){
  view='room';
  const game=currentGame();
  const proposal=room?.proposal;
  const confirmations=proposal?.confirmations??[proposal?.bySeat];
  const voted=proposal&&confirmations.includes(seat);
  const needsConfirmation=proposal&&!voted;
  const waiting=!readyToPlay();
  const starting=room?.phase==='starting';
  const playing=room?.phase==='playing';
  const canSelectLevel=!(waiting||starting||playing||proposal);
  const levels=game?game.levels:[];
  const versus=versusRuntimes.has(game?.runtime);
  const arena=game?.runtime==='tank-arena';
  const proposalLabel=arena?'迷宫对战':versus
    ? versusModeName(levels.find(level=>level.id===proposal?.levelId))
    : levelName(proposal?.levelId);
  const saves=room?.saves??{};
  const phaseText=playing?'游戏进行中':starting?'正在启动':'等候开局';
  const seats=seatEntries();
  const awaiting=seats.filter(item=>item.connected&&!confirmations.includes(item.seat))
    .map(item=>item.name||item.label).join('、');
  const banner=voted?`<div class="banner"><div>已确认 <b>${esc(proposalLabel)}</b>，等待 ${esc(awaiting)}。</div><button type="button" data-action="cancel-proposal">${proposal.bySeat===seat?'撤回提议':'取消开局'}</button></div>`:'';
  const waitingBanner=waiting&&!starting&&!playing?`<div class="banner soft">至少 ${room.minimumSeats??seatCapacity()} 人在线才能开局。可复制邀请链接给好友。</div>`:'';
  const playingBanner=playing?`<div class="banner soft"><div>当前对局进行中。</div>${arena?'<button type="button" data-action="join-active">加入当前对局</button>':''}</div>`:'';
  const chatField=$('#chat-input');
  const chatDraft=chatField?.value??'';
  const restoreChat=chatField&&document.activeElement===chatField;
  app.innerHTML=shell(`
    <div class="room-banner">
      <div class="room-title-block"><span class="eyebrow">房间 · ${phaseText}</span><h1>${esc(room?.name??'')}</h1>
        <p>你是 ${seatName(seat)} · 房间名用于长期存档</p></div>
      <div class="room-banner-actions"><div class="seat-pills">${seats.map(item=>
        `<span class="seat-pill seat-${item.seat} ${item.connected?'on':''}" style="--seat-color:${seatColor(item.seat)}"><span class="dot"></span>${esc(item.name||item.label)}${item.seat===seat?'（你）':''}</span>`).join('')}</div>
        <button type="button" class="danger" data-action="leave">退出房间</button></div>
    </div>
    ${waitingBanner}${playingBanner}${banner}
    <div class="room-layout">
      <aside class="room-left">
        <section class="side-card"><h3>房间信息</h3><div class="info-row"><span>状态</span><b>${phaseText}</b></div>
          <div class="info-row"><span>存档</span><b>${esc(saveSummary(saves))}</b></div>
          <div class="info-row"><span>游戏</span><b>${esc(game?.title??'待选择')}</b></div></section>
        <section class="side-card"><h3>玩家</h3>
          ${seats.map(item=>{
            const isMe=item.seat===seat;
            const avatar=isMe?esc(profile?.avatar??'🐟'):'🎮';
            const name=isMe?(profile?.name??'游客'):(item.name||item.label);
            const note=isMe?'本机':(item.connected?'已加入':'等待加入');
            return `<div class="player-row"><span class="player-mini-avatar ${isMe?'':'opponent'}" style="--avatar-bg:${isMe?esc(profile?.bg??seatColor(item.seat)):seatColor(item.seat)};--seat-color:${seatColor(item.seat)}">${avatar}</span><div><b>${esc(name)}</b><small>${esc(item.label)} · ${esc(note)}</small></div></div>`;
          }).join('')}
        </section>
        <section class="side-card"><h3>邀请好友</h3><p class="side-note">复制链接发给其他玩家，或在广场搜索房间名。</p>
          <div class="invite-box"><input readonly value="${esc(inviteLink())}"><button type="button" data-action="copy-invite">复制</button></div></section>
        <section class="side-card"><h3>操作</h3><button type="button" class="danger wide" data-action="leave">退出当前房间</button></section>
      </aside>
      <section class="room-center">
        ${!room.boundGameId?`<section class="content-card"><div class="card-head"><div><h2>选择此房间的游戏</h2><p>选择后，房间将归入对应的游戏，原有存档继续保留。</p></div></div>
          <div class="room-game-grid legacy-games">${games.map(item=>`<button type="button" data-action="select-game" data-game="${esc(item.id)}" ${starting||playing?'disabled':''}>${styleFor(item.id).emoji} ${esc(item.title)}</button>`).join('')}</div></section>`:''}
        ${game?`<section class="content-card"><div class="card-head"><div><h2>${esc(game.title)}</h2><p>${arena?'所有在线玩家确认后开局，模式在对局内投票。':'发起提议，在线玩家确认后开始。'}</p></div></div>
          <div class="level-grid">${levels.map(level=>{
            const save=saves?.[game.id];
            const flash=game.runtime==='flash-ruffle';
            // external 游戏（坦克动荡）没有关卡概念：唯一一项就是「开一局」，
            // 由服务端分配 4 位房间码。
            const external=game.runtime==='html5-external';
            return `<button type="button" class="level-card ${canSelectLevel?'':'disabled'} ${save?.levelId===level.id?'saved':''}" data-action="level" data-level="${level.id}" data-game="${esc(game.id)}" ${canSelectLevel?'':'disabled'}>
              ${save?.levelId===level.id?'<span class="level-mark">存档</span>':''}
              <span class="level-n">${arena?'开局':versus?esc(versusModeName(level)):external||flash?'开始':level.id===0?'教学':level.id}</span>
              <span class="level-t">${external?'新建 4 位房间码':versus?`${gameSeatRange(game)} 人对战`:flash?'联机':typeName(level.type)}</span></button>`;
          }).join('')}</div></section>`:''}
      </section>
      ${chatPanel()}
    </div>
    ${starting?`<div class="modal-mask"><div class="dialog"><h3><span class="spinner"></span>正在启动游戏</h3><p>准备完成后会自动进入对局。</p></div></div>`:''}
    ${needsConfirmation&&!starting?`<div class="modal-mask"><div class="dialog"><div class="dialog-head"><span class="dialog-icon">🎮</span><div><h3>${esc(seatName(proposal.bySeat))} 请求开始</h3><p><b>${esc(game?.title??'')} · ${game?.runtime==='flash-ruffle'?'进入游戏':esc(proposalLabel)}</b></p></div></div>
      <p>已确认 ${confirmations.length} / ${room.connectedCount??seats.filter(item=>item.connected).length} 人</p>
      <div class="dialog-actions"><button type="button" data-action="cancel-proposal">取消</button><button type="button" class="primary" data-action="confirm-level">确定开始</button></div></div></div>`:''}
  `);
  const nextChat=$('#chat-input');
  if(nextChat){
    nextChat.value=chatDraft;
    if(restoreChat&&!starting&&!needsConfirmation){
      nextChat.focus({preventScroll:true});
      nextChat.setSelectionRange(chatField.selectionStart,chatField.selectionEnd);
    }
  }
  const log=document.getElementById('chat-log');if(log)log.scrollTop=log.scrollHeight;
}
function render(){
  if(view==='room'&&room)renderRoom();
  else if(view==='connecting')app.innerHTML=shell(`<div class="boot">
    <p role="status">正在连接房间「${esc(connectingRoom)}」…</p>
    <button type="button" data-action="cancel-room-connection">取消</button>
  </div>`);
  else renderAuth();
}
function typingInApp(){
  const active=document.activeElement;
  return Boolean(active&&app.contains(active)&&active.tagName==='INPUT');
}
async function loadPlaza({render=true}={}){
  try{const body=await fetchJson(apiBase+'/api/rooms');plazaRooms=Array.isArray(body.rooms)?body.rooms:[];}
  catch(error){if(render)lastError='读取房间广场失败：'+error.message;}
  if(joinTarget&&!joinTarget.manual){
    joinTarget=plazaRooms.find(item=>item.key===joinTarget.key)??null;
    if(!joinTarget){joinForm.password='';joinError='';}
  }
  if(render&&view==='auth'&&!busy&&!typingInApp())renderAuth();
}
async function loadGames(){
  try{games=await fetchJson(apiBase+'/api/games').then(body=>body.games??[]);}
  catch(error){lastError='读取游戏目录失败：'+error.message;}
}
function setRoomUrl(name){
  try{
    const url=new URL(location.href);
    if(name)url.searchParams.set('room',name);else url.searchParams.delete('room');
    history.replaceState(null,'',url.pathname+url.search+url.hash);
  }catch{}
}
function enterRoom(result){
  storeToken(result.room.name,result.token,result.seat);
  games=result.games??games;
  joinTarget=null;joinForm.password='';joinError='';focusJoin=false;
  busy=null;lastError='';
  if(result.session){
    setRoomUrl(result.room.name);
    navigateToGame(result.session);
  }else connect(result.room.name,result.token);
}
function showJoin(name,message=''){
  const known=plazaRooms.find(item=>item.name===name);
  joinTarget=known??{name,key:name.toLocaleLowerCase('en-US'),available:true,manual:true};
  joinForm.password='';joinError=message;lastError='';focusJoin=true;renderAuth();
}
function reenterRecent(name){
  const stored=readToken(name);
  if(stored?.token)connect(name,stored.token);
  else showJoin(name);
}
async function submitCreate(){
  if(busy||!createGameId)return;
  const name=(createForm.name||'').trim(),password=createForm.password||'';
  if(name.length<2){toast('请输入 2-24 个字符的房间名');return;}
  if(password.length<4){toast('密码至少 4 个字符');return;}
  busy='create';lastError='';renderAuth();
  try{const result=await fetchJson(apiBase+'/api/rooms',{method:'POST',body:JSON.stringify({name,password,gameId:createGameId})});enterRoom(result);}
  catch(error){busy=null;lastError=error.message;toast(error.message);renderAuth();}
}
async function submitJoin(){
  if(busy||!joinTarget)return;
  const password=joinForm.password||'';
  if(password.length<4){toast('密码至少 4 个字符');return;}
  busy='join';joinError='';lastError='';renderAuth();
  try{const result=await fetchJson(apiBase+'/api/rooms/join',{method:'POST',body:JSON.stringify({name:joinTarget.name,password,profile})});enterRoom(result);}
  catch(error){busy=null;joinError=error.message;toast(error.message);
    if(error.code==='ROOM_NOT_FOUND'){lastError=error.message;joinError='';joinTarget=null;joinForm.password='';void loadPlaza({render:false});}else void loadPlaza({render:false});
    renderAuth();}
}
function sendChat(){
  const input=$('#chat-input');const text=(input?.value||'').trim();
  if(!text)return;
  if(!profile){profileDraft={name:randomGuestName(),avatar:'🐟',bg:'#2ecc71'};profileOpen=true;render();return;}
  if(ws?.readyState!==WebSocket.OPEN){toast('大厅连接未建立，暂时无法发送');return;}
  ws.send(JSON.stringify({type:'chat',text,name:profile.name,avatar:profile.avatar}));
  if(input)input.value='';
}
// 把游客昵称同步给服务端席位，投票提示才能显示"谁请求了什么"。
function sendProfile(){
  if(!profile||ws?.readyState!==WebSocket.OPEN)return;
  ws.send(JSON.stringify({type:'profile',name:profile.name,avatar:profile.avatar}));
}
function closeLobbyConnection(){
  clearTimeout(connectionTimer);clearTimeout(reconnectTimer);
  connectionTimer=null;reconnectTimer=null;
  const previous=ws;
  ws=null;
  previous?.close();
}
function recoverRoom(name,message,{discardToken=false}={}){
  closeLobbyConnection();
  if(discardToken)clearToken(name);
  showJoin(name,message);
  void (games.length?loadPlaza():loadGames().then(()=>loadPlaza()));
}
function connect(name,token){
  closeLobbyConnection();
  connectingRoom=name;view='connecting';setRoomUrl(name);render();
  const socket=new WebSocket(cfg.wsUrl+'?token='+encodeURIComponent(token));
  ws=socket;
  let welcomed=false;
  const current=()=>ws===socket&&!navigating;
  const rejectToken=()=>recoverRoom(name,'房间凭证已失效，请输入密码重新加入。',{discardToken:true});
  connectionTimer=setTimeout(()=>{
    if(current())recoverRoom(name,'连接大厅超时，请重试。');
  },6000);
  socket.onmessage=event=>{
    if(!current())return;
    let message;try{message=JSON.parse(event.data);}catch{return;}
    if(message.type==='welcome'){
      clearTimeout(connectionTimer);connectionTimer=null;welcomed=true;
      seat=message.seat;room=message.room;games=message.games??games;
      setRoomUrl(room.name);lastError='';view='room';render();sendProfile();return;}
    if(message.type==='lobby-error'){
      if(['LOBBY_TOKEN_INVALID','LOBBY_TOKEN_EXPIRED'].includes(message.code))rejectToken();
      else toast(message.message||message.code);
      return;
    }
    if(!welcomed)return;
    if(message.type==='state'){room=message.room;
      if(view==='room')renderRoom();return;}
    if(message.type==='session-start'){navigateToGame(message.session);return;}
    if(message.type==='session-ended'){toast('游戏会话已结束：'+message.reason);return;}
  };
  socket.onclose=event=>{
    if(!current())return;
    clearTimeout(connectionTimer);connectionTimer=null;
    if(event.code===4003){rejectToken();return;}
    if(event.code===4001){
      recoverRoom(name,'该席位已在其他标签页使用，请输入密码重新加入。',{discardToken:true});
      return;
    }
    if(!welcomed){recoverRoom(name,'无法连接大厅，请重试。');return;}
    connectingRoom=name;view='connecting';render();
    reconnectTimer=setTimeout(()=>connect(name,token),1500);
  };
}
function navigateToGame(session){
  if(!navigating&&session?.launchUrl){
    const launch=new URL(session.launchUrl,location.origin);
    if(!['http:','https:'].includes(launch.protocol)||launch.username||launch.password)return;
    navigating=true;
    location.assign(launch);
    return;
  }
  if(navigating||!session?.wsUrl||!session?.entryPath)return;navigating=true;
  // external 游戏（坦克动荡）的 entryPath 自带 ?tank=create&code=XXXX&ws=...，
  // 再拼参数必须用 & 续接，否则会变成两个问号，参数全废。
  const [base,existing='']=session.entryPath.split('?');
  const query=new URLSearchParams(existing);
  query.set('room',session.roomName??room?.name??'');
  query.set('game',session.gameId);
  query.set('level',String(session.levelId));
  if(!session.lockstep){
    query.set('ws',session.wsUrl);
    query.set('token',session.token);
  }
  query.set('seat',String(session.seat??seat));
  // 把各席位昵称带进游戏页，游戏内"请求返回选关"等提示才能显示玩家名。
  try{
    const names=seatEntries().map(item=>item.name||'');
    if(names.some(Boolean))query.set('names',names.join('|'));
  }catch{}
  if(session.roomCode)query.set('code',session.roomCode);
  const fragment=session.lockstep?'#'+new URLSearchParams({token:session.token}):'';
  location.href=base+'?'+query.toString()+fragment;
}
function updateProfileDraft(patch){profileDraft={...(profileDraft??{name:randomGuestName(),avatar:'🐟',bg:'#2ecc71'}),...patch};}
app.addEventListener('input',event=>{if(event.target.id==='profile-name')updateProfileDraft({name:event.target.value});});
app.addEventListener('submit',event=>{if(event.target.id==='chat-form'){event.preventDefault();sendChat();}});
app.addEventListener('click',event=>{
  const target=event.target.closest('[data-action]');if(!target||target.disabled)return;
  const action=target.dataset.action;
  if(action==='home'){if(view==='room'){try{ws?.send(JSON.stringify({type:'leave'}));}catch{}if(room)clearToken(room.name);navigating=true;location.href='/';}else window.scrollTo({top:0,behavior:'smooth'});return;}
  if(action==='open-profile'){profileDraft=profile?{...profile}:{name:randomGuestName(),avatar:'🐟',bg:'#2ecc71'};avatarPicker=false;profileOpen=true;render();return;}
  if(action==='close-profile'){profileOpen=false;avatarPicker=false;render();return;}
  if(action==='toggle-avatars'){avatarPicker=!avatarPicker;render();return;}
  if(action==='pick-avatar'){updateProfileDraft({avatar:target.dataset.avatar});render();return;}
  if(action==='pick-avatar-bg'){updateProfileDraft({bg:target.dataset.bg});render();return;}
  if(action==='random-avatar'){updateProfileDraft({avatar:AVATARS[Math.floor(Math.random()*AVATARS.length)],bg:AVATAR_COLORS[Math.floor(Math.random()*AVATAR_COLORS.length)]});render();return;}
  if(action==='save-profile'){const draft=profileDraft??{};const name=String(draft.name??'').trim()||randomGuestName();
    if(name.length<2||name.length>16){toast('昵称需要 2-16 个字符');return;}
    saveProfile({name,avatar:AVATARS.includes(draft.avatar)?draft.avatar:'🐟',bg:AVATAR_COLORS.includes(draft.bg)?draft.bg:'#2ecc71'});
    profileOpen=false;avatarPicker=false;sendProfile();render();return;}
  if(action==='focus-create'){
    if(busy)return;
    createGameId=target.dataset.game;lastError='';renderAuth();
    $('#create-room-card')?.scrollIntoView({block:'center'});$('#create-name')?.focus({preventScroll:true});return;
  }
  if(action==='cancel-create'){createGameId=null;createForm.password='';renderAuth();return;}
  if(action==='create-room'){void submitCreate();return;}
  if(action==='confirm-join'){void submitJoin();return;}
  if(action==='pick-room'){const picked=plazaRooms.find(item=>item.key===target.dataset.key);if(!picked)return;joinTarget=picked;joinForm.password='';joinError='';lastError='';focusJoin=true;renderAuth();return;}
  if(action==='recent-room'){reenterRecent(target.dataset.room);return;}
  if(action==='retry-room-connection'){if(joinTarget&&!busy)reenterRecent(joinTarget.name);return;}
  if(action==='cancel-room-connection'){
    closeLobbyConnection();joinTarget=null;joinForm.password='';joinError='';lastError='';setRoomUrl('');renderAuth();
    void loadPlaza();return;
  }
  if(action==='cancel-pick'){joinTarget=null;joinForm.password='';joinError='';focusJoin=false;renderAuth();return;}
  if(action==='refresh-plaza'){void loadPlaza();return;}
  if(action==='select-game'){if(view==='room'&&room&&!room.boundGameId&&ws?.readyState===WebSocket.OPEN&&room.phase==='select')ws.send(JSON.stringify({type:'select-game',gameId:target.dataset.game}));return;}
  if(action==='level'){if(ws?.readyState!==WebSocket.OPEN||!readyToPlay()||room.phase!=='select'||room.proposal)return;ws.send(JSON.stringify({type:'propose-level',gameId:target.dataset.game,levelId:Number(target.dataset.level)}));return;}
  if(action==='cancel-proposal'){if(room?.proposal&&ws?.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'cancel-proposal',proposalId:room.proposal.id}));return;}
  if(action==='confirm-level'){if(room?.proposal&&ws?.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'confirm-level',proposalId:room.proposal.id}));return;}
  if(action==='join-active'){if(ws?.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'join-active'}));return;}
  if(action==='copy-invite'){const link=inviteLink();navigator.clipboard?.writeText(link).then(()=>toast('邀请链接已复制'),()=>toast(link));return;}
  if(action==='leave'){try{ws?.send(JSON.stringify({type:'leave'}));}catch{}if(room)clearToken(room.name);navigating=true;location.href='/';return;}
});
window.addEventListener('beforeunload',()=>{navigating=true;closeLobbyConnection();});
(async()=>{
  const stored=inviteRoom?readToken(inviteRoom):null;
  if(stored?.token)connect(inviteRoom,stored.token);
  else{
    await Promise.all([loadGames(),loadPlaza({render:false})]);
    if(inviteRoom){const invited=plazaRooms.find(item=>item.name===inviteRoom);if(invited){joinTarget=invited;focusJoin=true;}else if(!lastError){createForm.name=inviteRoom;lastError='邀请的房间「'+inviteRoom+'」不在广场中，请先创建或从广场选择。';}}
    renderAuth();
  }
  setInterval(()=>{if(view==='auth'&&!busy)void loadPlaza();},6000);
})();
