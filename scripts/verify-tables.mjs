import {startRoomLobby} from '../server/room-lobby.mjs';
import {tables,richman} from '../server/tabletop.mjs';
import {chromium} from 'playwright';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
const dir=await mkdtemp(path.join(os.tmpdir(),'table-'));
import http from 'node:http';
import {readFile} from 'node:fs/promises';
const host=http.createServer(async(req,res)=>{
 const url=new URL(req.url,viewerOrigin);
 if(url.pathname==='/'){res.setHeader('Content-Type','text/html');res.end('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/__lobby__/lobby.css"><div id="app"></div><script>window.__LOBBY_CONFIG__='+JSON.stringify({wsUrl:app.lobbyWsUrl,viewerOrigin})+'</script><script type="module" src="/__lobby__/lobby.mjs"></script>');return;}
 if(!url.pathname.startsWith('/__lobby__/')){res.writeHead(404);res.end();return;}
 res.setHeader('Content-Type',url.pathname.endsWith('.mjs')?'text/javascript':url.pathname.endsWith('.css')?'text/css':'image/webp');
 try{res.end(await readFile('public/lobby/'+url.pathname.slice(11)));}catch{res.writeHead(404);res.end();}
});
await new Promise(resolve=>host.listen(0,'127.0.0.1',resolve));
const viewerOrigin='http://127.0.0.1:'+host.address().port;
const app=await startRoomLobby({port:0,viewerOrigin,catalog:[...tables,richman],roomsFile:path.join(dir,'rooms.json')});
const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'msedge',args:['--mute-audio']});
try{
 const pages=[];
 for(let i=0;i<4;i++){
  const p=await browser.newPage({viewport:i===1?{width:375,height:810}:{width:1440,height:960}});
  p.on('pageerror',e=>{console.error(e);process.exitCode=1;});
  p.setDefaultTimeout(7000);
  pages.push(p);
 }
 for(const {id,seats} of tables){
  const group=pages.slice(0,seats),p=pages[0];
  await p.goto(viewerOrigin);await p.waitForSelector('.game-card[data-game=gomoku]');
  if(process.argv.includes('--shots'))await p.screenshot({path:'local/boards.png'});
  await p.click('.game-card[data-game='+id+'] .game-create');
  await p.fill('#create-name',id);
  await p.locator('#create-form button[type=submit]').click();
  await p.waitForSelector('.atelier');
  for(const q of group.slice(1)){
    await q.goto(viewerOrigin+'/?room='+id);
    await q.click('[data-action=confirm-join]');
    await q.waitForSelector('.atelier');
  }
  await Promise.all(group.map(q=>q.click('[data-op=ready]')));
  await p.waitForSelector('.atelier [data-action=ask-resign]');
  if(process.argv.includes('--shots'))for(const [i,q] of group.slice(0,2).entries())await q.screenshot({path:'local/'+id+i+'.png'});
  if(id==='gomoku'){
    const q=group[1];
    await p.click('[data-action=ask-resign]');
    await p.click('[data-action=keep-playing]');
    await p.click('.point[data-index="112"]');
    await p.click('[data-op=undo]');
    await q.waitForSelector('[data-op=accept]');
    if(process.argv.includes('--shots'))await q.screenshot({path:'local/undo.png',animations:'disabled'});
    await q.click('[data-op=accept]');
    await p.waitForSelector('.point[data-index="112"]');
    for(const i of [0,15,1,16,2,17,3,18,4])await group[i>=15?1:0].click('.point[data-index="'+i+'"]');
    await p.waitForSelector('.table-turn:has-text("获胜")');
    await Promise.all(group.map(q=>q.click('[data-op=ready]')));
    await group[1].waitForSelector('.point');
    await p.click('[data-action=ask-resign]');
    await p.click('[data-op=resign]');
    await q.waitForSelector('.table-turn:has-text("获胜")');
  }else{
    await p.click('[data-op=roll]');
    await group[3].waitForSelector('.atelier small:has-text("掷出")');
  }
  console.log(id,'OK');
  await Promise.all(group.map(q=>q.goto('about:blank')));
 }
 const [captain,guest]=pages;
 await captain.goto(viewerOrigin);
 await captain.click('.game-card[data-game=richman-party] .game-create');
 await captain.fill('#create-name','飞鱼派对');
 await captain.locator('#create-form button[type=submit]').click();
 await captain.waitForSelector('#party-form');
 await guest.goto(viewerOrigin+'/?room=飞鱼派对');
 await guest.click('[data-action=confirm-join]');
 await guest.waitForSelector('.party-panel');
 assert.equal(await guest.locator('#party-form').count(),0);
 await captain.fill('#party-form input','0123');
 await captain.click('#party-form .primary');
 await guest.waitForSelector('.party-code strong:has-text("0123")');
 if(process.argv.includes('--shots'))await guest.screenshot({path:'local/rich-party.png'});
 assert.equal(await guest.locator('.party-cover a').getAttribute('href'),'https://richman.playclassicgame.com/play.html?lang=hans');
 await captain.goto('about:blank');
 await guest.waitForSelector('#party-form');
 await guest.click('[data-action=clear-party]');
 await guest.waitForSelector('.party-code',{state:'detached'});
 console.log('party sync OK');
}finally{host.close();await browser.close();await app.close();await rm(dir,{recursive:true,force:true});}
