// Natural track-1 bot. It reads the original authored instruction map and
// semantic snapshot, then supplies ordinary left/right key masks. No game
// fields, AI mode, position, lap, finish flag, rank or clock rate are forced.
import assert from 'node:assert/strict';
import http from 'node:http';import path from 'node:path';
import{readFile,writeFile,mkdir}from'node:fs/promises';
import{createHash}from'node:crypto';import{chromium}from'playwright';
const root=path.resolve('local/private-games/rotate-racer');
const trackFile=createHash('md5').update('trailblazing1').digest('hex')+'.xml';
const xml=await readFile(path.join(root,'levels',trackFile),'utf8');
const width=Number(xml.match(/w="(\d+)"/)[1]);
const instructions=xml.match(/<i>([^<]*)<\/i>/)[1].split(',').flatMap(token=>{const[v,n]=token.split(':');return Array(Number(n||1)).fill(v)});
assert.ok(instructions.every(v=>['-','r','l','rf','lf'].includes(v)),'Track-1 policy only supports the audited instruction set');

function readCars(state){
 const node=id=>{const a=state.indexOf('|'+id+':');if(a<0)throw Error('Missing state node '+id);return state.slice(a,state.indexOf('}',a)+1)};
 const field=(text,name)=>{const key=name.length+':'+name+'=',a=text.indexOf(key);if(a<0)throw Error('Missing state field '+JSON.stringify(name));return text.slice(a+key.length)};
 const number=(text,name)=>Number(field(text,name).match(/^[^,}]+/)[0]);
 const ref=(text,name)=>{const m=field(text,name).match(/^@(\d+)/);if(!m)throw Error('Missing reference '+JSON.stringify(name));return Number(m[1])};
 const vector=(text,name)=>{const raw=field(text,name);if(raw.startsWith('null'))return null;const m=raw.match(/^v\(([^,]+),([^)]*)\)/);if(!m)throw Error('Missing vector '+JSON.stringify(name));return[Number(m[1]),Number(m[2])]};
 const position=body=>vector(node(ref(body,'m_xf')),'position');
 const dot=(a,b)=>a[0]*b[0]+a[1]*b[1];
 return[...state.matchAll(/\|(\d+):com\.nitrome\.flipside::Car\{/g)].map(m=>{
  const car=node(Number(m[1])),axle=node(ref(car,'axle'));
  const left=position(node(ref(car,'\x01\x03\x0c\x0e'))),right=position(node(ref(car,'\x01\x03\x0c\x0f')));
  const delta=[right[0]-left[0],right[1]-left[1]],len=Math.hypot(...delta),unit=delta.map(x=>x/len),normal=[-unit[1],unit[0]];
  const c1=vector(car,'\x01\x03\x0f\x07'),c2=vector(car,'\x01\x03\x0f\x08');
  const flipped=!!(c1&&c2&&dot(normal,left)>dot(normal,[(c1[0]+c2[0])/2,(c1[1]+c2[1])/2]));
  return{index:number(car,'index'),position:position(axle),speed:dot(vector(axle,'m_linearVelocity'),unit)*(flipped?-1:1),
   finished:field(car,'finished').startsWith('true'),lap:number(car,'lap'),rank:number(car,'rank'),finishFrameNumber:number(car,'finishFrameNumber'),
   nextGate:ref(car,'nextGate'),wheelSpin:number(car,'wheelSpin')};
 }).sort((a,b)=>a.index-b.index);
}

// Static policy/parser check is available without opening any browser.
if(process.argv.includes('--plan')){
 const old=JSON.parse(await readFile('local/evidence/rotate-states.json','utf8'));
 console.log(JSON.stringify({trackFile,width,instructionSet:[...new Set(instructions)],sample:readCars(old.states[0].state)},null,2));
 process.exit(0);
}
const mime={'.mjs':'text/javascript','.js':'text/javascript','.html':'text/html','.wasm':'application/wasm','.swf':'application/x-shockwave-flash','.xml':'application/xml'};
const missingRequests=[];
const server=http.createServer(async(req,res)=>{try{
 const name=new URL(req.url,'http://localhost').pathname;
 if(name==='/'){res.writeHead(200,{'content-type':'text/html'});return res.end('<!doctype html><main style="width:700px"></main>')}
 if(name==='/favicon.ico'){res.writeHead(204);return res.end()}
 const file=path.resolve(root,'.'+decodeURIComponent(name));if(!file.startsWith(root+path.sep))throw Error('Denied');
 const data=await readFile(file);res.writeHead(200,{'content-type':mime[path.extname(file)]||'application/octet-stream'});res.end(data);
}catch{missingRequests.push(req.url);res.writeHead(404);res.end()}});
await new Promise(resolve=>server.listen(19525,'127.0.0.1',resolve));
let browser;const startedAt=Date.now(),trajectory=[],samples=[],errors=[];
try{
 browser=await chromium.launch({headless:false,channel:'msedge',args:['--mute-audio','--disable-background-timer-throttling']});
 const page=await browser.newPage();page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
 await page.goto('http://127.0.0.1:19525/');
 await page.evaluate(async({reader,width,instructions})=>{
  const{createGame}=await import('/netplay.mjs');window.game=await createGame({mount:document.querySelector('main'),seed:12345,levelId:0});
  window.readCars=(0,eval)('('+reader+')');window.bot={width,instructions,memory:[{instruction:'r'},{instruction:'r'}],frame:0};
 },{reader:readCars.toString(),width,instructions});
 let end,last;
 for(let batch=0;batch<160&&Date.now()-startedAt<120000;batch++){
  const data=await page.evaluate(()=>{
   const runs=[];let result,last;
   for(let block=0;block<10&&!result;block++){
    const state=game.inspect(),cars=readCars(state);
    const masks=cars.map((car,i)=>{
     if(car.finished)return 0;
     const x=Math.floor(car.position[0]/2),y=Math.floor(car.position[1]/2),memory=bot.memory[i],cell=x+','+y;
     if(cell!==memory.cell){memory.cell=cell;const instruction=bot.instructions[x+y*bot.width];if(instruction&&instruction!=='-')memory.instruction=instruction;}
     const c=memory.instruction;
     return c==='r'?2:c==='l'?1:c==='rf'?(car.speed>6?2:1):(car.speed<-6?1:2);
    });
    for(let i=0;i<5&&!result;i++){
     const frame=++bot.frame;result=game.step({frame,masks,replay:frame%50!==0});
     const tail=runs.at(-1);if(tail&&tail.masks[0]===masks[0]&&tail.masks[1]===masks[1])tail.to=frame;else runs.push({from:frame,to:frame,masks});
    }
    last={frame:bot.frame,cars:readCars(game.inspect()),result};
   }
   return{runs,last,hash:game.stateHash()};
  });
  trajectory.push(...data.runs);last=data.last;samples.push({...last,hash:data.hash});
  if(batch%5===0||last.result)console.log('RACE',JSON.stringify({...last,elapsedMs:Date.now()-startedAt}));
  if(last.result){end=last;break}
 }
 // Re-enable and repaint through an ordinary additional physics frame; never
 // directly call the private renderer or set a game terminal flag.
 if(end)await page.evaluate(()=>game.step({frame:++bot.frame,masks:[0,0],replay:false}));
 await mkdir('local/evidence',{recursive:true});
 await page.screenshot({path:'local/evidence/rotate-racer-natural-ending.png'});
  const report={passed:!!end,elapsedMs:Date.now()-startedAt,trackFile,seed:12345,end,last,samples,trajectory,errors,missingRequests,build:await readFile(path.join(root,'build.mjs'),'utf8'),
  policy:'Read-only original instructionGrid + original forwardSpeed formula; ordinary left/right masks; intermediate replay paint suppression only'};
 await writeFile('local/evidence/rotate-racer-natural-ending.json',JSON.stringify(report,null,2)+'\n');
 if(end){assert.ok(end.cars.every(c=>c.finished&&c.lap===4));console.log('PASS both cars naturally completed original three-lap race')}
 else console.log('PENDING: natural completion not reached within 8000 frames / 120 seconds; no forced terminal state');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve))}
