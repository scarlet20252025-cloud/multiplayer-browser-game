const colors=['#d74b39','#158c78','#2462b3','#e5a028'];
const repeat=(n,f)=>Array.from({length:n},(_,i)=>f(i)).join('');
const defs=`<defs>
  <linearGradient id="wood" x2=".4" y2="1"><stop stop-color="#ffe4a6"/><stop offset=".52" stop-color="#eeb872"/><stop offset="1" stop-color="#cd8346"/></linearGradient>
  <linearGradient id="sea" x2="0" y2="1"><stop stop-color="#13504c"/><stop offset="1" stop-color="#062e35"/></linearGradient>
  <radialGradient id="s1" cx=".32" cy=".18" r=".8"><stop stop-color="#717477"/><stop offset=".4" stop-color="#27272b"/><stop offset=".9" stop-color="#0b0c0e"/><stop offset="1" stop-color="#242425"/></radialGradient>
  <radialGradient id="s2" cx=".3" cy=".22" r=".86"><stop stop-color="white"/><stop offset=".58" stop-color="#fff8e7"/><stop offset=".91" stop-color="#cec4ad"/><stop offset="1" stop-color="#fff5ce"/></radialGradient>
  <linearGradient id="sky" x2=".4" y2="1"><stop stop-color="#71bfcf"/><stop offset=".62" stop-color="#c9e8db"/><stop offset="1" stop-color="#f7d698"/></linearGradient>
  <path id="jet" d="M0 -20 Q4 -19 4 -7 L18 2 18 6 4 3 3 12 9 16 9 19 0 17 -9 19 -9 16 -3 12 -4 3 -18 6 -18 2 -4 -7 Q-4 -19 0 -20Z"/>
</defs>`;
const stone=(x,y,c,r)=>`<g transform="translate(${x} ${y}) scale(${r/20})">
 <circle cy="4" r="21" fill="#1e100b" opacity=".32"/><circle cy="2" r="20" fill="${c===1?'#111':'#a29478'}"/>
 <circle r="20" fill="url(#s${c})"/><ellipse cx="-5" cy="-12" rx="8" ry="3" transform="rotate(-16)" fill="white" opacity=".18"/></g>`;
const hills=repeat(4,j=>{
  let d='M0 700';
  for(let i=0;i<=700;i+=4){
    const y=508+j*51+Math.sin(i/60+j)*43+Math.sin(i/19)*9+Math.cos(i/7+j)*5+Math.sin(i*3)*3;
    d+='L'+i+' '+Math.round(y);
  }
  return '<path fill="#733807" opacity=".056" d="'+d+'V700Z"/>';
});
const engraving=repeat(4,i=>`<path transform="rotate(${i*90} 350 350)" fill="none" stroke="#ffe4a3" stroke-width="2" d="M15 61V22H54M21 45V15H45M23 23h9v9h-9Z"/>`);
const grain=repeat(90,i=>`<path d="M-20 ${i*8} q130 ${Math.sin(i)*14} 320 0 t460 0" stroke="#8b441a" stroke-width="${i%5===0?2:.7}" fill="none" opacity=".085"/>`);
const jet=(x,y,i,scale,angle)=>`<g transform="translate(${x} ${y}) rotate(${angle}) scale(${scale})"><use href="#jet" y="3" fill="#233954" opacity=".55"/><use href="#jet" fill="${colors[i]}" stroke="#fff9e8" stroke-width="1.8" stroke-linejoin="round"/><path d="M-2 -12Q0 -16 2 -12L2 -9H-2Z" fill="#133249"/><path d="M-12 1v4M12 1v4M-3 10h6" stroke="#fff7dc" stroke-width="2"/></g>`;
const clouds=repeat(12,i=>`<path transform="translate(${i*173%700-55} ${30+i*237%630}) scale(${.55+i%4*.22})" d="M0 0q2 -22 31 -19a32 32 0 0 1 62 2q28 -6 33 17Z" fill="white" opacity=".46"/>`);
const compass=`<g transform="translate(350 350)" fill="#235773">${repeat(8,i=>`<g transform="rotate(${i*45})"><path d="M0 -75L-12 -14L0 0Z"/><path d="M0 -75L12 -14L0 0Z" fill="#fffae3"/></g>`)}<circle r="14" fill="#df9835" stroke="#fff6dd" stroke-width="4"/></g>`;
const covers=new Map();
export function boardCover(id){
  if(!['aeroplane','gomoku','reversi'].includes(id))return '';
  if(!covers.has(id)){
    const dark=id==='reversi';
    const image=id==='aeroplane'?`<rect width="700" height="500" fill="url(#sky)"/>${clouds}
    <circle cx="535" cy="116" r="76" fill="#ffedb9"/>
    <path d="M-30 425 Q185 -48 556 328 M140 480 Q264 276 509 125" stroke="#fff" stroke-width="6" stroke-dasharray="14 11" fill="none"/>
    ${jet(470,169,2,3.2,45)}${jet(242,207,0,6.7,63)}${jet(565,330,1,2.6,132)}`:
    `<rect width="700" height="500" fill="url(#${dark?'sea':'wood'})"/>${dark?'':grain}
    <g transform="translate(350 195) rotate(-19) skewX(8) scale(1 .82)">
    ${repeat(13,i=>`<path d="M-800 ${(i-6)*133}h1600M${(i-6)*133} -800v1600" stroke="${dark?'#dab66d':'#673718'}" stroke-width="3" opacity=".65"/>`)}
    ${(dark?[[0,-1,1],[1,-1,2],[-1,0,1],[0,0,2],[1,0,1],[0,1,1],[-2,1,2]]:[[-2,-1,2],[1,-1,1],[-1,0,1],[0,0,2],[2,0,2],[-1,1,2],[0,1,1],[1,1,1]]).map(([x,y,c])=>stone(x*133+(dark?66:0),y*133+(dark?66:0),c,61)).join('')}</g>`;
    covers.set(id,'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 700 500">${defs}${image}</svg>`));
  }
  return covers.get(id);
}
const action=(b,op,i=0)=>`data-action="table" data-op="${op}" data-index="${i}" data-rev="${b.rev}"`;
function grid(b,mine){
  const go=b.id==='gomoku',n=go?15:8,step=go?44:80,start=go?42:70;
  const cells=b.cells??Array(n*n).fill(0);
  const edge=go?42:30;
  return `<rect width="700" height="700" fill="url(#${go?'wood':'sea'})"/>${go?grain+hills:''}
    <rect x="13" y="13" width="674" height="674" rx="7" fill="none" stroke="${go?'#a56230':'#be9959'}" stroke-width="2"/>
    ${engraving}
    ${repeat(go?n:n+1,i=>`<path d="M${edge} ${edge+i*step}H${700-edge} M${edge+i*step} ${edge}V${700-edge}" fill="none" stroke="${go?'#643618':'#ecd99f'}" stroke-width="1.45" opacity="${go?.84:.48}"/>`)}
    ${repeat(n*n,i=>{
      const x=start+i%n*step,y=start+Math.floor(i/n)*step,c=cells[i];
      const dot=go&&[3,11].includes(i%n)&&[3,11].includes(Math.floor(i/n))||go&&i===112;
      const legal=mine&&!c&&(go||b.legal?.includes(i));
      return (c?stone(x,y,c,step*.454):dot?`<circle cx="${x}" cy="${y}" r="5" fill="#663412"/>`:!go&&b.legal?.includes(i)?`<circle cx="${x}" cy="${y}" r="9" fill="#ffe1a3" opacity=".82"/>`:'')+
        (b.winLine?.includes(i)||i===b.last?`<circle cx="${x}" cy="${y}" r="${step*.24}" fill="none" stroke="${go?'#ed603a':'#dfa329'}" stroke-width="4"/>`:'')+
        (legal?`<rect role="button" tabindex="0" aria-label="第${Math.floor(i/n)+1}行第${i%n+1}列" class="point" x="${x-step/2}" y="${y-step/2}" width="${step}" height="${step}" rx="${step/2}" fill="transparent" ${action(b,'move',i)}/>`:'');
    })}`;
}
const quarter=[[8,0],[9,0],[10,0],[11,1],[11,2],[11,3],[11,4],[12,5],[13,5],[14,5],[15,5],[16,6],[16,7]];
function rotate([x,y],s){
  for(let i=0;i<s%4;i++)[x,y]=[16-y,x];
  return [30+40*x,30+40*y];
}
const pos=i=>rotate(quarter[i%13],Math.floor(i/13));
const pad=s=>rotate([12,0],s);
const lane=(s,i)=>rotate([8,i],s);
const heading=i=>{
  const [x,y]=pos(i),[u,v]=pos(i+1);
  return Math.atan2(u-x,y-v)*180/Math.PI;
};
function flight(b,mine){
  let map=`<rect width="700" height="700" fill="url(#sky)"/>${clouds}
    <path d="M${repeat(52,i=>pos(i).join(' ')+' ')}Z" stroke="#fffbec" stroke-linejoin="round" stroke-width="39" fill="#f5f3dc" fill-opacity=".72"/>
    <g transform="translate(140 140) scale(.6)">${compass}</g>`;
  const stacks=new Map();
  for(let s=0;s<4;s++){
    const [x,y]=rotate([14,2.45],s),c=colors[s];
    map+=`<g transform="rotate(${s*90} 350 350)">
      <path d="M350 30V283" stroke="#fff9dc" stroke-width="39"/>
      <path d="M350 51V273" stroke="${c}" stroke-width="34"/>
      ${repeat(6,j=>`<path d="M333 ${50+j*40}h34" stroke="#fff9dc" stroke-width="3"/><path transform="translate(350 ${70+j*40})" d="M-8 -5L0 4L8 -5" fill="none" stroke="white" stroke-width="3"/>`)}
      <path d="M323 283H377L350 311Z" fill="${c}" stroke="#fff9dc" stroke-width="3"/>
      <path d="M510 30L470 70" stroke="${c}" stroke-width="5"/>
      <circle cx="510" cy="30" r="21" fill="${c}" stroke="white" stroke-width="3"/>
      <path d="M520 20L500 40M500 29V40H511" stroke="white" stroke-width="4" fill="none"/>
    </g>
    <rect x="${x-75}" y="${y-86}" width="150" height="172" rx="30" fill="${c}" stroke="#fff9eb" stroke-width="6"/>
    <text x="${x}" y="${y-57}" text-anchor="middle" font-size="23" font-weight="bold" fill="white">P${s+1}</text>`;
    for(let i=0;i<4;i++){
      const d=b.planes?.[s][i]??-1;
      const home=[x+(i%2?34:-34),y+(i<2?-19:48)];
      const [u,v]=d<0?home:d===0?pad(s):d<=50?pos(s*13+d+2):lane(s,d-50);
      map+=`<circle cx="${home[0]}" cy="${home[1]}" r="28" fill="#fff7de" opacity=".86"/>`;
      if(b.players&&!b.players.includes(s))continue;
      const key=u+','+v;
      if(!stacks.has(key))stacks.set(key,[]);
      stacks.get(key).push({u,v,s,i,d});
    }
  }
  map+=repeat(4,s=>`<g transform="rotate(${s*90} 350 350)">
    <path d="M448 510H252" stroke="#fff" stroke-width="6"/>
    <path d="M448 510H252" stroke="${colors[s]}" stroke-width="4" stroke-dasharray="8 6"/>
    <path d="M270 500L250 510L270 520Z" fill="${colors[s]}"/>
  </g>`);
  map+=repeat(52,i=>{
    const [x,y]=pos(i);
    return `<g transform="translate(${x} ${y})">
      <rect x="-18.5" y="-18.5" width="37" height="37" rx="9" fill="${colors[i%4]}" stroke="white" stroke-width="1.5"/>
      <path transform="rotate(${heading(i)})" d="M-7 4L0 -4L7 4" stroke="white" stroke-width="3" fill="none"/>
    </g>`;
  });
  for(const stack of stacks.values()){
    const {u,v,s,i,d}=stack[0],legal=mine&&s===b.turn&&b.legal?.includes(i);
    map+=`<g ${legal?action(b,'move',i)+' role="button" tabindex="0" class="takeoff" aria-label="移动飞机"':''}>
      <circle cx="${u}" cy="${v}" r="26" fill="${legal?'#ffe361':'transparent'}" stroke="${legal?'#173e56':'none'}" stroke-width="3"/>
      ${jet(u,v,s,d<0?1.25:1,d<0?36+90*s:d===0?225+90*s:d<50?heading(s*13+d+2):180+s*90)}
      ${stack.length>1?`<circle cx="${u+14}" cy="${v-14}" r="12" fill="#18304b"/><text x="${u+14}" y="${v-8}" text-anchor="middle" font-size="17" fill="white">${stack.length}</text>`:''}
    </g>`;
  }
  return map;
}
function controls(b,seat,go){
  if(b.status!=='live'||!b.players.includes(seat))return '';
  const flag='<svg viewBox="0 0 24 24"><path d="M5 21V3m0 1c6-5 9 4 16 0v11c-7 4-10-5-16 0" /></svg>';
  const back='<svg viewBox="0 0 24 24"><path d="M9 4L2 10l7 6M3 10h10q8 0 8 10"/></svg>';
  if(b.undo){
    const own=b.undo.by===seat;
    return `<aside class="chess-prompt" role="status"><b>${own?'等待对方同意':'对方申请悔棋'} · 撤回 ${b.undo.count} 手</b>
      ${own?`<button ${action(b,'withdraw')}>撤回申请</button>`:`<button ${action(b,'decline')}>拒绝</button><button ${action(b,'accept')}>同意</button>`}
    </aside>`;
  }
  return `<div class="table-tools">
    ${go?`<button ${action(b,'undo')} ${b.paused||!b.moves.some(m=>m.seat===seat)||b.asked===b.moves.length?'disabled':''}>${back}申请悔棋</button>`:''}
    <button data-action="ask-resign" ${b.paused?'disabled':''}>${flag}认输</button>
    <aside class="chess-prompt" role="alertdialog" aria-label="确认认输" hidden>
      <b>确定认输？</b><button data-action="keep-playing">取消</button><button ${action(b,'resign')}>确认认输</button>
    </aside>
  </div>`;
}
export function boardPanel(b,seat,seats,esc){
  const fly=b.id==='aeroplane',go=b.id==='gomoku',live=b.status==='live',done=b.status==='done';
  const mine=live&&!b.paused&&!b.undo&&seat===b.turn;
  const label=i=>'P'+(i+1)+' '+esc(seats.find(s=>s.seat===i)?.name||'');
  const status=done?b.aborted?'玩家已离开 · 本局中止':b.winner===-1?'和局':label(b.winner)+' 获胜':
    live?b.undo?'悔棋确认中 · 30 秒内有效':b.paused?'等待玩家重连':mine?fly?b.die?'选择亮起的飞机':'轮到你掷骰子':'轮到你落子':'等待 '+label(b.turn):
    '已准备 '+b.ready.length+' / '+seats.filter(s=>s.connected).length;
  const rules=go?'横、竖或斜向连成五子即胜，长连有效。双方每局轮换先手，朱圈标记最后一手。申请悔棋会撤回到你上次落子前，对方若已跟手则一并撤回，须对方同意。':
    fly?'六点可移到起飞坪并再掷。沿箭头顺时针走，同色跳四格。落到同色虚线起点，飞越十二格再跳四格；跳到起点则只飞越。触碰或飞越的敌机回机场，同队可叠放。进入本色终点航道后须恰好到达，超出则折返。四架全部抵达先胜。':
    '点金色标记落子，沿八个方向夹住的对手棋子会翻面。无合法落点时自动跳过，双方都无路可走时子多者胜。';
  const players=b.players??seats.filter(s=>s.connected).map(s=>s.seat);
  return `<section class="atelier ${b.id}">
    <div class="table-head"><span>${go?'松间 · 五子棋':fly?'云海 · 飞行棋':'碧潭 · 黑白棋'}</span><small>第 ${b.round||1} 局</small></div>
    <div class="table-players">${players.map(s=>`<span class="${live&&b.turn===s?'moving':''}"><i style="background:${fly?colors[s]:s?'#fff5dc':'#191819'}"></i> P${s+1} ${fly?(b.planes?.[s].filter(x=>x===57).length??0)+'/4':go?s?'白':'黑':b.cells?.filter(x=>x===s+1).length??0}</span>`).join('')}</div>
    <div class="table-turn"><b role="status">${status}</b>
    ${!live?`<button ${action(b,'ready')}>${b.ready.includes(seat)?'取消准备':done?'再来一局':'准备开局'}</button>`:fly?`<button ${action(b,'roll')} ${mine&&!b.die?'':'disabled'}>${b.lastRoll?String.fromCodePoint(9855+b.lastRoll)+' ':''}掷骰子</button>`:''}</div>
    ${fly&&b.note?`<small>${esc(b.note)}</small>`:b.skipped&&!done?'<small>无合法落点的一方自动跳过</small>':''}
    <svg class="play-surface" viewBox="0 0 700 700" aria-label="棋盘">${defs}${fly?flight(b,mine):grid(b,mine)}</svg>
    ${go&&live&&b.info&&!b.undo?`<small role="status">${b.info}</small>`:''}
    <footer><details><summary>玩法说明</summary><p>${rules} 全员准备后自动开局，断线保留席位 20 秒。</p></details>
    ${controls(b,seat,go)}</footer>
  </section>`;
}
