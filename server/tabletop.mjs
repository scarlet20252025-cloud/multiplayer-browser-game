import {randomInt} from 'node:crypto';

export const tables=[['gomoku','五子棋',2],['aeroplane','飞行棋',4],['reversi','黑白棋',2]].map(([id,title,seats])=>({
  id,title,seats,minSeats:2,runtime:'tabletop',adapter:'room',levels:[],capabilities:{}
}));
export const isTable=id=>tables.some(g=>g.id===id);
const insist=(ok,message='这一步不可用')=>{if(!ok)throw Error(message);};
const directions=[1,0,-1].flatMap(x=>[1,0,-1].map(y=>[x,y])).filter(([x,y])=>x||y);
function ray(cells,n,i,[dx,dy],color){
  const line=[];
  let x=i%n+dx,y=Math.floor(i/n)+dy;
  while(x>=0&&y>=0&&x<n&&y<n&&cells[y*n+x]===color){
    line.push(y*n+x);x+=dx;y+=dy;
  }
  return {line,end:x>=0&&x<n&&y>=0&&y<n?cells[y*n+x]:0};
}
function flips(cells,i,c){
  return directions.flatMap(d=>{
    const {line,end}=ray(cells,8,i,d,3-c);
    return end===c?line:[];
  });
}
const moves=(cells,c)=>cells.flatMap((v,i)=>!v&&flips(cells,i,c).length?[i]:[]);
const finish=(b,winner)=>{b.status='done';b.winner=winner;b.legal=[];};
function place(b,i){
  const {cells,turn}=b,c=turn+1;
  insist(Number.isInteger(i)&&cells[i]===0);
  if(b.id==='reversi'){
    const taken=flips(cells,i,c);
    insist(taken.length);
    for(const j of taken)cells[j]=c;
    cells[i]=c;b.last=i;b.turn=1-turn;b.skipped=false;
    b.legal=moves(cells,b.turn+1);
    if(!b.legal.length){
      b.turn=turn;b.legal=moves(cells,c);b.skipped=true;
      if(!b.legal.length){
        const delta=cells.reduce((n,v)=>n+(v===1?1:v===2?-1:0),0);
        finish(b,delta===0?-1:delta>0?0:1);
      }
    }
  }else{
    cells[i]=c;b.last=i;
    for(const [x,y] of directions.slice(0,4)){
      const line=[...ray(cells,15,i,[x,y],c).line.reverse(),i,...ray(cells,15,i,[-x,-y],c).line];
      if(line.length>=5){b.winLine=line;finish(b,turn);return;}
    }
    if(!cells.includes(0))finish(b,-1);
    else b.turn=1-turn;
  }
}
const ring=(s,d)=>(s*13+d+2)%52;
function fly(b,op,i,dice){
  const s=b.turn,planes=b.planes[s];
  if(op==='roll'){
    insist(!b.die);
    b.die=dice();b.lastRoll=b.die;
    b.legal=planes.flatMap((d,j)=>d<56&&(d>=0||b.die===6)?[j]:[]);
    b.note='P'+(s+1)+' 掷出 '+b.die;
    if(b.legal.length)return;
    b.note+=' · 无法起飞';
  }else{
    insist(op==='move'&&b.die&&b.legal.includes(i));
    let d=planes[i]<0?0:planes[i]+b.die;
    if(d>56)d=112-d;
    let hits=0;
    function land(){
      if(d<1||d>50)return;
      for(const t of b.players)if(t!==s)b.planes[t].forEach((v,k)=>{
        if(v>0&&v<=50&&ring(t,v)===ring(s,d)){b.planes[t][k]=-1;hits++;}
      });
    }
    land();
    b.note='P'+(s+1)+' · '+(planes[i]<0?'起飞':'前进 '+b.die+' 格');
    // 0 is the launch pad, 1..50 the public route and 51..56 the home lane.
    const jump=()=>{d+=4;land();b.note+=' · 同色跳跃';};
    const shortcut=()=>{
      const opposite=(s+2)%4;
      b.planes[opposite].forEach((v,k)=>{
        if(v===54){b.planes[opposite][k]=-1;hits++;}
      });
      d=30;land();b.note+=' · 飞越航线';
    };
    if(d===18){shortcut();jump();}
    else if(d<=46&&d%4===2){jump();if(d===18)shortcut();}
    if(hits)b.note+=' · 送回 '+hits+' 架';
    if(d===56)b.note+=' · 抵达';
    planes[i]=d;b.last=s*4+i;
    if(planes.every(v=>v===56))finish(b,s);
  }
  if(b.die!==6)b.turn=b.players[(b.players.indexOf(s)+1)%b.players.length];
  b.die=0;b.legal=[];
}
export function expireUndo(room){
  const b=room.table;
  if(!b?.undo||b.undo.until>Date.now())return false;
  delete b.undo;b.rev++;b.info='申请超时，继续对局';return true;
}
function undo(b,seat,op){
  insist(b.id==='gomoku');
  if(op==='undo'){
    insist(!b.undo&&b.moves.some(m=>m.seat===seat)&&b.asked!==b.moves.length,'本手无法再次申请');
    b.asked=b.moves.length;
    b.undo={by:seat,count:b.turn===seat?2:1,until:Date.now()+30000};
    b.info='';return;
  }
  insist(b.undo&&((op==='withdraw')===(b.undo.by===seat)));
  if(op==='accept'){
    const {by,count}=b.undo;
    for(const m of b.moves.splice(-count))b.cells[m.index]=0;
    delete b.asked;
    b.turn=by;b.last=b.moves.at(-1)?.index;
    b.info='已同意悔棋，撤回 '+count+' 手';
  }else b.info=op==='withdraw'?'申请已撤回':'悔棋申请未通过，继续对局';
  delete b.undo;
}
export function tableState(room){
  expireUndo(room);
  const b=room.table??={id:room.gameId,status:'idle',legal:[],ready:[],rev:0,round:0};
  const online=room.members.flatMap((m,i)=>m?.connected?[i]:[]);
  if(b.status==='live'){
    if(b.players.some(i=>room.tableMembers[i]!==room.members[i]?.token)){
      finish(b,-1);b.aborted=true;b.rev++;
    }
    b.paused=b.players.some(i=>!online.includes(i));
    if(b.paused&&b.undo){delete b.undo;b.rev++;b.info="申请已取消";}
  }
  b.ready=b.ready.filter(i=>online.includes(i)&&room.tableMembers?.[i]===room.members[i]?.token);
  return b;
}
export function tableAction(room,seat,msg,dice=()=>randomInt(1,7)){
  let b=tableState(room);
  insist(room.members[seat]?.connected&&msg.rev===b.rev,'棋局已更新，请重新操作');
  if(msg.op==='ready'){
    insist(b.status!=='live');
    insist(typeof msg.ready==='boolean');
    room.tableMembers??=[];
    room.tableMembers[seat]=room.members[seat].token;
    b.ready=b.ready.filter(i=>i!==seat);
    if(msg.ready)b.ready.push(seat);
    const players=room.members.flatMap((m,i)=>m?.connected?[i]:[]);
    if(players.length<2||!players.every(i=>b.ready.includes(i)))return;
    const turn=players[b.round%players.length];
    b=room.table={id:room.gameId,status:'live',ready:[],players,turn,rev:b.rev+1,round:b.round+1,legal:[]};
    if(b.id==='aeroplane')b.planes=Array.from({length:4},()=>Array(4).fill(-1));
    else if(b.id==='reversi'){
      b.cells=Array(64).fill(0);b.cells[27]=b.cells[36]=2;b.cells[28]=b.cells[35]=1;
      b.legal=moves(b.cells,turn+1);
    }else {b.cells=Array(225).fill(0);b.moves=[];}
    return;
  }
  insist(b.status==='live'&&!b.paused&&b.players.includes(seat));
  if(['undo','accept','decline','withdraw'].includes(msg.op)){
    undo(b,seat,msg.op);b.rev++;return;
  }
  if(msg.op==='resign'){
    delete b.undo;
    if(b.players.length===2)finish(b,b.players.find(i=>i!==seat));
    else {b.players=b.players.filter(i=>i!==seat);b.planes[seat].fill(-1);
      if(b.turn===seat){b.turn=b.players.find(i=>i>seat)??b.players[0];b.die=0;b.legal=[];}}
  }else{
    insist(!b.undo,'请先处理悔棋申请');
    insist(b.turn===seat,'请等待其他玩家');
    if(b.id==='aeroplane')fly(b,msg.op,msg.index,dice);
    else {
      insist(msg.op==='move');place(b,msg.index);
      if(b.moves){b.moves.push({seat,index:msg.index});b.info='';}
    }
  }
  b.rev++;
}
