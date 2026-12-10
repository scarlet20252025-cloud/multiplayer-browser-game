import assert from 'node:assert/strict';
import{createHash}from'node:crypto';
import os from 'node:os';import path from 'node:path';
import{mkdtemp,mkdir,writeFile,rm}from'node:fs/promises';
import{chromium}from'playwright';import{startGameLobby}from'./start-game-lobby.mjs';
const baseline=process.env.ROTATE_BASELINE_ORIGINAL;
const compareReplay=process.env.ROTATE_TEST_REPLAY==='1';
const sparse=Boolean(baseline||compareReplay);
if(baseline&&!/^original-[a-f0-9]{20}\.swf$/.test(baseline))throw Error('Invalid baseline filename');
const tmp=await mkdtemp(path.join(os.tmpdir(),'rotate-netplay-'));let app,browser;
try{
 const manifestsDir=path.join(tmp,'manifests');await mkdir(manifestsDir);
 await writeFile(path.join(manifestsDir,'rotate.json'),JSON.stringify({schemaVersion:1,id:'retro-rotate-racer',title:'双人旋转赛车',runtime:'browser-lockstep',adapter:'frame-lockstep',online:true,seats:2,capabilities:{lockstep:true,levelVote:true},package:{dir:'rotate-racer',entry:'index.html',levels:'levels.json',templeId:'rotate',storagePrefix:'rotate-lockstep',bridge:'netplay.mjs',tickRate:25}}));
 app=await startGameLobby({root:tmp,shanyiRoot:path.resolve('local/private-games'),manifestsDir,roomsFile:path.join(tmp,'rooms.json'),viewerPort:19532,lobbyPort:19533});
 browser=await chromium.launch({headless:true,args:['--mute-audio']});const pages=[await browser.newPage(),await browser.newPage()];
 for(const[i,page]of pages.entries()){
  page.on('console',m=>{if(/ROTATE_|error:|Error #/i.test(m.text()))console.log('CONSOLE',i,m.text().slice(0,550))});page.on('pageerror',e=>console.log('PAGEERROR',e.message));
  page.on('requestfailed',r=>console.log('REQUEST_FAILED',r.url(),r.failure()));
  await page.route('**/__rotate_probe',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><main style="width:550px"></main>'}));
  if(i===1&&baseline)await page.route('**/build.mjs',async route=>{const response=await route.fetch();await route.fulfill({response,body:(await response.text()).replace(/export const ORIGINAL_FILE=.*;/,'export const ORIGINAL_FILE='+JSON.stringify(baseline)+';')})});
  await page.goto(app.url+'__rotate_probe');
  console.log('INITIAL',i,await page.evaluate(async()=>{const{createGame}=await import('/rotate-racer/netplay.mjs');window.testGame=await createGame({mount:document.querySelector('main'),seed:12345,levelId:0});return{boot:testGame.bootFrames,state:testGame.inspect().slice(0,200)}}));
 }
 const states=[],hashes=[],positions=new Set();let finalState;
 for(let frame=0;frame<=340;frame++){
  const masks=[frame<135?2:frame<150?6:frame<235?2:1,frame<175?2:frame<190?6:frame<285?2:1];
  const sample=!sparse||frame%20===0;
  const pair=await Promise.all(pages.map((p,i)=>p.evaluate(({frame,masks,sample,replay})=>{if(frame)testGame.step({frame,masks,replay});return sample?testGame.inspect():null},{frame,masks,sample,replay:compareReplay&&i===1&&frame<340})));
  if(!sample)continue;
  if(pair[0]!==pair[1]){await mkdir('local/evidence',{recursive:true});await writeFile('local/evidence/rotate-divergence.json',JSON.stringify({frame,pair},null,2));assert.fail('Mismatch '+frame)}
  assert.equal(Number(pair[0].match(/\|native=(\d+)/)[1]),frame+1,'Native engine must advance once per delivered frame');
  positions.add(pair[0].match(/\|cars=([^|]+)/)[1]);finalState=pair[0];hashes.push(createHash('sha256').update(pair[0]).digest('hex'));
  if(frame%100===0||frame===340)states.push({frame,state:pair[0]});if(frame%100===0)console.log('FRAME',frame,pair[0].slice(0,200)+' LENGTH '+pair[0].length);
 }
 assert.ok(positions.size>(sparse?8:100),'Both real physics cars must move');
 assert.match(finalState,/netplayPrivate_ActiveObject/);assert.match(finalState,/m_linearVelocity/);assert.match(finalState,/m_sleepTime/);assert.match(finalState,/m_force/);assert.match(finalState,/m_manifold/);assert.match(finalState,/m_limitForce/);
 await mkdir('local/evidence',{recursive:true});await writeFile('local/evidence/rotate-states.json',JSON.stringify({baseline:baseline??null,compareReplay,actualNativeFrames:340,checkpoints:hashes.length,hashes,states}));await pages[0].screenshot({path:'local/evidence/rotate-netplay.png'});console.log('PASS 340 frames',baseline?'original-view vs optimized-view':compareReplay?'normal vs replay paint suppression':'two identical current packs');
}finally{await browser?.close();await app?.close();await rm(tmp,{recursive:true,force:true})}
