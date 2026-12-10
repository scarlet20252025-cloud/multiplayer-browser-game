/**
 * 经典 Flash 静态资源服务。
 *
 * 联机本身不使用这里的任何实时通道：镜像房间由大厅的 room-lobby 每局启动
 * （见 server/shanyi-mirror-room.mjs）。本服务只提供页面、CSS、Ruffle 运行时
 * 和 /g/ 下的 SWF/关卡文件，供大厅反代使用。
 */
import http from 'node:http';
import path from 'node:path';
import {readFile,stat} from 'node:fs/promises';

const MIME={'.html':'text/html; charset=utf-8','.mjs':'text/javascript; charset=utf-8',
  '.js':'text/javascript; charset=utf-8','.wasm':'application/wasm','.swf':'application/x-shockwave-flash',
  '.json':'application/json; charset=utf-8','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg',
  '.gif':'image/gif','.mp3':'audio/mpeg','.xml':'application/xml; charset=utf-8','.css':'text/css; charset=utf-8',
  '.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf','.bin':'application/octet-stream'};

export const RETRO_GAMES=Object.freeze({
  'retro-double-edged':{title:'双刃战士',swf:'double-edged-4399-key.swf',seats:2},
  'retro-bad-ice-cream':{title:'坏蛋冰淇淋',swf:'bad-ice-cream-key.swf',seats:2},
  'retro-rotate-racer':{title:'双人旋转赛车',swf:'nitrome.com/play.swf',seats:2},
  'retro-chaos-faction':{title:'混乱大枪战',swf:'chaos-faction-key.swf',seats:2},
  'retro-magic-monster':{title:'神奇小妖怪',swf:'magic-monster-archive/Square_Meal.swf',seats:2},
  'retro-dino-run':{title:'地震小恐龙',swf:'dino-quake.swf',seats:2},
});

const MIRROR_PATH='/retro-mirror/';
// 服务端权威主机（8890）：AS2 补丁读不到键盘，改由 SWF 同源轮询这里，这里再去 8890 取键位。
const AUTHORITY_PORT=Number(process.env.RETRO_AUTHORITY_PORT||8890);
// Ruffle 运行时（ruffle.js / core.*.js / *.wasm，约 28MB）只读一次：
// 双端并发首次加载时反复读盘会让浏览器等到超时。
const runtimeCache=new Map();

function safeJoin(root,relative){
  const target=path.resolve(root,relative);
  return target===root||target.startsWith(root+path.sep)?target:null;
}

function readBody(req){
  return new Promise(resolve=>{
    let data='';
    req.on('data',chunk=>{data+=chunk;if(data.length>8192){req.destroy();resolve('');return;}});
    req.on('end',()=>resolve(data));
    req.on('error',()=>resolve(''));
  });
}

export function createRetroMirrorServer({root,gameDir,pagesDir,ruffleDir,host='127.0.0.1',port=0}){
  // Legacy research routes only. Pinned Ruffle 0.7.1 DOES support
  // ExternalInterface; published originals now use the main lobby's input
  // lockstep. Do not use the old coordinate/HTTP relay as a compatibility fix.
  const migratedGames=new Set(['retro-magic-monster','retro-double-edged',
    'retro-bad-ice-cream','retro-rotate-racer','retro-chaos-faction']);
  const heroStates=new Map();
  const edgeQueues=new Map();
  const lockstepRooms=new Map();
  const server=http.createServer(async (req,res)=>{
    try{
      const url=new URL(req.url,'http://127.0.0.1');
      const pathname=url.pathname;
      if(pathname==='/retro-mirror/pages/mirror.html'&&migratedGames.has(url.searchParams.get('game'))){
        const room=(url.searchParams.get('room')||'').slice(0,80);
        res.writeHead(302,{location:room?'/?room='+encodeURIComponent(room):'/', 'cache-control':'no-store'});
        return res.end();
      }
      if(pathname==='/retro-mirror'||pathname==='/retro-mirror/'){
        return sendFile(res,path.join(pagesDir,'index.html'));
      }
      if(pathname==='/retro-mirror/lockstep-stats'){
        const room=(url.searchParams.get('room')||'').slice(0,32);
        const state=lockstepRooms.get(room);
        const body=JSON.stringify(state?{tick:Math.floor((Date.now()-state.startAt)/33),
          edgesReceived:state.edgesReceived??[0,0],peerForwarded:state.peerForwarded??[0,0],
          hashes:state.hashes.size,desync:state.desync,queues:[...state.queues.entries()].map(([k,v])=>[k,v.length])}:{});
        res.writeHead(200,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});
        res.end(body);
        return;
      }
      if(pathname==='/retro-mirror/lockstep'){
        // 输入：FIFO 边沿队列（不按 tick 过滤，避免两端请求相位不同丢输入）。
        // 摘要：按服务器 tick 记录，tick%30 时在最近几 tick 内比对。
        const q=url.searchParams;
        const room=(q.get('room')||'').slice(0,32);
        const seat=Number(q.get('seat'));
        const hash=(q.get('hash')||'').slice(0,64);
        const edges=(q.get('edges')||'').split(',').filter(Boolean).slice(0,64);
        if(!room||!Number.isInteger(seat)||seat<0||seat>3){
          res.writeHead(400,{'content-type':'text/plain; charset=utf-8'});
          res.end('bad');
          return;
        }
        let state=lockstepRooms.get(room);
        if(!state){
          state={startAt:Date.now(),queues:new Map(),hashes:new Map(),desync:false};
          lockstepRooms.set(room,state);
        }
        const tick=Math.floor((Date.now()-state.startAt)/33);
        state.edgesReceived=state.edgesReceived??[0,0];
        state.peerForwarded=state.peerForwarded??[0,0];
        if(edges.length){
          state.edgesReceived[seat]=(state.edgesReceived[seat]??0)+edges.length;
          const ownKey=seat+':q';
          const queue=state.queues.get(ownKey)??[];
          state.queues.set(ownKey,queue.concat(edges).slice(-256));
        }
        const bucket=Math.floor(tick/30);
        if(hash)state.hashes.set(seat+':'+bucket,hash);
        // seat 2 = 服务端权威实例：它要读取 seat 0 和 seat 1 的全部输入。
        let peerEdges=[];
        if(seat===2){
          for(const k of [0,1]){
            const key=k+':q';
            const list=state.queues.get(key)??[];
            if(list.length)peerEdges=peerEdges.concat(list);
            state.queues.delete(key);
          }
        } else {
          const otherSeat=seat===0?1:0;
          const otherKey=otherSeat+':q';
          peerEdges=state.queues.get(otherKey)??[];
          state.queues.delete(otherKey);
        }
        if(peerEdges.length)state.peerForwarded[seat]=(state.peerForwarded[seat]??0)+peerEdges.length;
        {
          // 公网两端采样时刻天然有偏差：容忍 ±1 秒桶，连续 3 次全不匹配才判定不同步。
          const pick=(seat,offset)=>state.hashes.get(seat+':'+(bucket+offset));
          const h0=pick(0,0);
          const h1=pick(1,0);
          const h1a=[pick(1,-2),pick(1,-1),pick(1,0),pick(1,1)].filter(Boolean);
          const h0a=[pick(0,-2),pick(0,-1),pick(0,0),pick(0,1)].filter(Boolean);
          let matched=false;
          if(h0&&h1a.includes(h0))matched=true;
          else if(h1&&h0a.includes(h1))matched=true;
          if((h0||h1)&&h0a.length&&h1a.length){
            state.desyncStreak=matched?0:(state.desyncStreak??0)+1;
            if(state.desyncStreak>=5)state.desync=true;
          }
        }
        if(tick%150===0){
          for(const key of state.hashes.keys()){
            const b=Number(key.split(':')[1]);
            if(bucket-b>40)state.hashes.delete(key);
          }
        }
        if(tick%30===0)console.log('LS',room,'seat',seat,'tick',tick,'edges',edges.length,'peer',peerEdges.length);
        const body=peerEdges.join(',')+'|'+(state.desync?1:0)+'|'+tick;
        res.writeHead(200,{'content-type':'text/plain; charset=utf-8','cache-control':'no-store','content-length':Buffer.byteLength(body)});
        res.end(body);
        return;
      }
      if(pathname==='/retro-mirror/sync'){
        const q=url.searchParams;
        const room=q.get('room')||'';
        const seat=Number(q.get('seat'));
        const x=Number(q.get('x'));
        const y=Number(q.get('y'));
        if(Number.isInteger(seat)&&seat>=0&&seat<4){
          if(Number.isFinite(x)&&Number.isFinite(y))heroStates.set(room+':'+seat,{x,y,at:Date.now()});
          // 按键边沿投递给对端队列，由对端下一次轮询取走。
          const incoming=(q.get('edges')||'').split(',').filter(Boolean).slice(0,64);
          if(incoming.length){
            const targetKey=room+':'+(seat===0?1:0);
            const queue=edgeQueues.get(targetKey)??[];
            edgeQueues.set(targetKey,queue.concat(incoming).slice(-128));
          }
        }
        const myKey=room+':'+seat;
        const myEdges=edgeQueues.get(myKey)??[];
        edgeQueues.delete(myKey);
        const otherSeat=seat===0?1:0;
        const other=heroStates.get(room+':'+otherSeat);
        const fresh=other&&Date.now()-other.at<2000?other:null;
        const body=`${myEdges.join(',')}|${fresh?fresh.x:0},${fresh?fresh.y:0}`;
        res.writeHead(200,{'content-type':'text/plain; charset=utf-8','cache-control':'no-store','content-length':Buffer.byteLength(body)});
        res.end(body);
        return;
      }
      if(pathname==='/retro-mirror/authority'){
        // AS2 权威端：SWF（同源 8870）每 150~200ms 用 LoadVars POST {room,state}，
        // 这里转成 8890 /authority/keys 拿当前按住的服务端键位，回 URL 编码的 keys=39,37。
        const body=req.method==='POST'?await readBody(req):'';
        const params=new URLSearchParams(body||url.search.slice(1));
        const room=(params.get('room')||'authority').slice(0,32);
        let keys='';
        try{
          const r=await fetch(`http://127.0.0.1:${AUTHORITY_PORT}/authority/keys?room=${encodeURIComponent(room)}`);
          if(r.ok) keys=((await r.json()).keys??[]).join(',');
        }catch{}
        const out='keys='+keys;
        res.writeHead(200,{'content-type':'text/plain; charset=utf-8','cache-control':'no-store','content-length':Buffer.byteLength(out)});
        res.end(out);
        return;
      }
      if(pathname==='/retro-mirror/api/games'){
        return sendJson(res,Object.fromEntries(Object.entries(RETRO_GAMES).map(([id,game])=>[id,{title:game.title,seats:game.seats}])));
      }
      if(pathname.startsWith(MIRROR_PATH.slice(0,-1)+'/pages/')||pathname.startsWith(MIRROR_PATH+'pages/')){
        const relative=decodeURIComponent(pathname.split('/pages/')[1]||'');
        const file=safeJoin(pagesDir,relative);
        return file?sendFile(res,file):sendJson(res,{error:'not found'},404);
      }
      if(pathname.startsWith(MIRROR_PATH+'runtime/')){
        const relative=decodeURIComponent(pathname.slice((MIRROR_PATH+'runtime/').length));
        const file=safeJoin(ruffleDir,relative);
        return file?sendFile(res,file,true):sendJson(res,{error:'not found'},404);
      }
      if(pathname.startsWith(MIRROR_PATH+'covers/')){
        const relative=decodeURIComponent(pathname.slice((MIRROR_PATH+'covers/').length));
        const file=safeJoin(pagesDir,path.join('covers',relative));
        return file?sendFile(res,file):sendJson(res,{error:'not found'},404);
      }
      if(pathname.startsWith('/g/')){
        let relative=decodeURIComponent(pathname.slice(3));
        // loadBytes 加载的子 SWF 里 loaderInfo.url 会变成
        // <host>/g/retro-host.swf/[[DYNAMIC]]/levels/x.xml；把 [[DYNAMIC]] 之后
        // 的真路径还原出来，否则关卡 XML 永远 404。
        const dyn=relative.indexOf('[[DYNAMIC]]/');
        if(dyn>=0) relative=relative.slice(dyn+'[[DYNAMIC]]/'.length);
        const file=safeJoin(gameDir,relative);
        return file?sendFile(res,file):sendJson(res,{error:'not found'},404);
      }
      if(pathname.startsWith(MIRROR_PATH+'game/')){
        const relative=decodeURIComponent(pathname.slice((MIRROR_PATH+'game/').length));
        const file=safeJoin(gameDir,relative);
        return file?sendFile(res,file):sendJson(res,{error:'not found'},404);
      }
      sendJson(res,{error:'not found'},404);
    }catch{sendJson(res,{error:'internal'},500);}
  });
  return new Promise((resolve,reject)=>{
    server.on('error',reject);
    server.listen(port,host,()=>{
      const address=server.address();
      resolve({server,url:'http://'+host+':'+address.port+'/'});
    });
  });
}

function sendJson(res,data,status=200){
  const body=JSON.stringify(data);
  res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});
  res.end(body);
}
async function sendFile(res,file,cache=false){
  let data=cache?runtimeCache.get(file):null;
  if(!data){
    const info=await stat(file).catch(()=>null);
    if(!info||!info.isFile())return sendJson(res,{error:'not found'},404);
    data=await readFile(file);
    if(cache)runtimeCache.set(file,data);
  }
  res.writeHead(200,{'content-type':MIME[path.extname(file).toLowerCase()]??'application/octet-stream',
    'content-length':data.length,'cache-control':'no-store'});
  res.end(data);
}
