// Compare an isolated candidate against the deployed exact original-engine pack.
// Only normal player inputs are applied. No flags/coordinates/native state writes.
import assert from 'node:assert/strict';
import http from 'node:http';import path from 'node:path';import{createHash}from'node:crypto';
import{spawnSync}from'node:child_process';
import{readFile,mkdir,writeFile}from'node:fs/promises';import{chromium,firefox}from'playwright';
const baseline=path.resolve(process.env.BADICE_BASELINE||'local/private-games/bad-ice-cream');
const candidate=path.resolve(process.env.BADICE_CANDIDATE||'local/private-games/bad-ice-cream-statecache-v2');
assert.notEqual(candidate.toLowerCase(),baseline.toLowerCase());
const tag=process.env.BADICE_CANDIDATE_TAG||path.basename(candidate);
assert.match(tag,/^[a-z0-9-]+$/);
const levels=(process.env.BADICE_CANDIDATE_LEVELS||'1,23').split(',').map(Number);
const frames=Number(process.env.BADICE_CANDIDATE_FRAMES||360);
const browserName=process.env.BADICE_CANDIDATE_BROWSER||'chromium';
assert.ok(['chromium','firefox'].includes(browserName));
// Explicit opt-in solely for documented premultiplied-alpha rounding. Default
// stays byte-exact; neither geometry drift nor a 2/255 channel delta is accepted.
const pixelTolerance=Number(process.env.BADICE_CANDIDATE_PIXEL_TOLERANCE||0);
assert.ok([0,1].includes(pixelTolerance));
const identity=async root=>{
 const build=await readFile(path.join(root,'build.mjs'),'utf8'),files=[];
 for(const name of build.match(/(?:host|original)-[a-f0-9]{20}\.swf/g)||[]){const bytes=await readFile(path.join(root,name));files.push({name,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')})}
 assert.equal(files.length,2,'Expected selected host and original');return{build,files};
};
const identities={baseline:await identity(baseline),candidate:await identity(candidate)};
const port=19536,mime={'.html':'text/html','.mjs':'text/javascript','.js':'text/javascript','.wasm':'application/wasm','.swf':'application/x-shockwave-flash'};
const server=http.createServer(async(req,res)=>{try{
 const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
 if(pathname==='/probe'){res.setHeader('content-type','text/html');res.end('<!doctype html><style>body{margin:0}</style><main style="width:550px"></main>');return}
 const prefix=pathname.startsWith('/candidate/')?'/candidate/':'/baseline/';
 assert.ok(pathname.startsWith(prefix));const root=prefix==='/candidate/'?candidate:baseline;
 const file=path.resolve(root,pathname.slice(prefix.length));assert.ok(file.startsWith(root+path.sep));
 res.setHeader('content-type',mime[path.extname(file)]||'application/octet-stream');res.end(await readFile(file));
}catch{res.writeHead(404);res.end()}});
await new Promise(resolve=>server.listen(port,'127.0.0.1',resolve));let browser;const evidence=[];
try{
 browser=await(browserName==='firefox'?firefox:chromium).launch({headless:process.env.PROFILE_HEADED!=='1',args:browserName==='chromium'?['--mute-audio']:[]});const pages=[await browser.newPage({viewport:{width:550,height:550}}),await browser.newPage({viewport:{width:550,height:550}})];
 for(const page of pages){page.on('pageerror',error=>console.log('PAGEERROR',error.message));page.on('console',message=>{if(/Error #|panicked/.test(message.text()))console.log('NATIVEERROR',message.text())})}
 const boot=async levelId=>{
  for(const[i,page]of pages.entries()){
   await page.goto(`http://127.0.0.1:${port}/probe`);
   await page.evaluate(async({levelId,prefix})=>{const{createGame}=await import(prefix+'/netplay.mjs');window.game=await createGame({mount:document.querySelector('main'),seed:12345,levelId})},{levelId,prefix:i===0?'/baseline':'/candidate'});
  }
 };
 await mkdir('local/evidence',{recursive:true});
 for(const levelId of levels){
  await boot(levelId);let previous=0;
  for(let frame=0;frame<=frames;frame+=30){
   const pair=await Promise.all(pages.map(page=>page.evaluate(({from,to})=>{
    for(let f=from;f<=to;f++){
     const masks=f<=35?[16,16]:f<=95?[2,1]:f<=155?[8,4]:f<=215?[1,2]:f<=275?[4,8]:[16,16];
     game.step({frame:f,masks});
    }
    return game.inspect();
   },{from:previous+1,to:frame})));
   if(pair[0]!==pair[1]){await writeFile(`local/evidence/${tag}-divergence.json`,JSON.stringify({levelId,frame,pair}));assert.fail(`Exact canonical mismatch at native level ${levelId+1}, host ${frame}`)}
   const native=Number(pair[0].match(/frameNumber:(\d+)/)[1]);assert.equal(native,frame+2);
   const images=await Promise.all(pages.map(page=>page.screenshot()));
   const equalPixels=images[0].equals(images[1]);
   let pixelDifference;
   if(!equalPixels){for(let i=0;i<2;i++)await writeFile(`local/evidence/${tag}-level${levelId+1}-f${frame}-${i}.png`,images[i]);}
   if(!equalPixels&&pixelTolerance){
    const result=spawnSync('python',['-c',`from PIL import Image,ImageChops\nimport sys,json\na=Image.open(sys.argv[1]).convert('RGBA');b=Image.open(sys.argv[2]).convert('RGBA')\nassert a.size==b.size\nd=ImageChops.difference(a,b);pixels=list(d.get_flattened_data());print(json.dumps({'maxChannelDifference':max(max(p)for p in pixels),'maxAlphaDifference':max(p[3]for p in pixels),'changedPixels':sum(any(p)for p in pixels),'bbox':d.convert('RGB').getbbox()}))`,...images.map((_,i)=>`local/evidence/${tag}-level${levelId+1}-f${frame}-${i}.png`)],{encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);pixelDifference=JSON.parse(result.stdout);
   }
   if(pixelDifference)assert.equal(pixelDifference.maxAlphaDifference,0,'Opaque stage alpha must remain identical');
   assert.ok(equalPixels||pixelDifference?.maxChannelDifference<=pixelTolerance,`Raster mismatch beyond ${pixelTolerance}/255 at native level ${levelId+1}, host ${frame}`);
   evidence.push({levelId,frame,native,exactState:true,exactPng:equalPixels,pixelDifference,sha256:createHash('sha256').update(pair[0]).digest('hex')});
   previous=frame;
  }
  console.log('LEVEL_AB_PASS',levelId+1,frames,'state exact', 'PNG exact:',evidence.filter(x=>x.levelId===levelId).every(x=>x.exactPng));
 }
 // A complete direction tap between ticks must now reach the native engine.
 let taps;
 if(process.env.BADICE_CHECK_TAP==='1'){
 await boot(1);
 taps=await Promise.all(pages.map(page=>page.evaluate(()=>{
  for(let f=1;f<=35;f++)game.step({frame:f,masks:[16,16]});
  const before=game.inspect();game.step({frame:36,masks:[0,0],pressed:[8,8]});
  for(let f=37;f<=45;f++)game.step({frame:f,masks:[0,0]});
  const after=game.inspect();const pos=state=>state.match(/player1:[^{}]*\{x=([^,]+),y=([^,]+)/)?.slice(1).join(',');
  return{before:pos(before),after:pos(after),nativeFrame:Number(after.match(/frameNumber:(\d+)/)[1])};
 })));
 assert.equal(taps[0].before,taps[0].after,'Baseline must reproduce the lost short direction tap');
 assert.notEqual(taps[1].before,taps[1].after,'Candidate must deliver the short direction tap to the original player');
 }
 assert.deepEqual(await identity(baseline),identities.baseline,'Baseline changed during QA');
 assert.deepEqual(await identity(candidate),identities.candidate,'Candidate changed during QA');
 await writeFile(`local/evidence/${tag}-ab.json`,JSON.stringify({passed:true,browserName,browserVersion:browser.version(),candidate,baseline,identities,frames,levels,pixelTolerance,taps,checkpoints:evidence},null,2));
 console.log('PASS exact canonical state + raster A/B (channel tolerance '+pixelTolerance+'/255)',taps?JSON.stringify(taps):'');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve))}
