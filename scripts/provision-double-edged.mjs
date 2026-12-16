import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {spawnSync} from 'node:child_process';
import {mkdir,readFile,writeFile,cp,copyFile,stat,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const {values}=parseArgs({options:{input:{type:'string'},output:{type:'string'},ffdec:{type:'string'},source:{type:'string'}}});
const input=path.resolve(values.input??path.join(root,'local/games-raw/double-edged-4399.swf'));
const output=path.resolve(values.output??path.join(root,'local/private-games/double-edged'));
const ffdec=path.resolve(values.ffdec??path.join(root,'local/bvn-candidates/ffdec-26.2.1/ffdec-cli.jar'));
const inputHash=createHash('sha256').update(await readFile(input)).digest('hex');
const source=path.resolve(values.source??path.join(root,'local/tmp/double-edged-source-'+inputHash.slice(0,12)+'/scripts'));
const patch=path.join(root,'local/tmp/double-edged-lockstep-patch');
await stat(input);await stat(ffdec);await mkdir(output,{recursive:true});await mkdir(patch,{recursive:true});
if(!await stat(path.join(source,'DoubleEdged_fla/MainTimeline.as')).catch(()=>null)){
  if(values.source)throw Error('Provided decompiled source is incomplete');
  const exported=spawnSync('java',['-jar',ffdec,'-export','script',path.dirname(source),input],{encoding:'utf8',timeout:120000,maxBuffer:32*1024*1024});
  await writeFile(path.join(root,'local/tmp/double-edged-export.log'),(exported.stdout||'')+(exported.stderr||''));
  if(exported.error||exported.status!==0)throw exported.error??Error('FFDEC_EXPORT_FAILED');
}
function inject(text,addition){const end=text.lastIndexOf('\n   }');if(end<0)throw Error('AS3_CLASS_BOUNDARY_NOT_FOUND');return text.slice(0,end)+'\n'+addition+text.slice(end)}
async function edit(file,fn){const text=(await readFile(path.join(source,file),'utf8')).replace(/\r\n/g,'\n');const out=path.join(patch,file);await mkdir(path.dirname(out),{recursive:true});await writeFile(out,fn(text));}
const namespace='com/nitrome/beatemup/';
await edit(namespace+'Controller.as',text=>inject(text,'      public static function netplayInfoReady():Boolean { return levelInfo != null; }\n'));
function fields(text,name,includeStatics=false){
  const matches=[...text.matchAll(/^\s*(?:public|internal|private|protected)\s+(?:(static)\s+)?var\s+((?:§[^§]+§)|\w+)\s*:\s*[^;=]+(?:[^;]*)?;/gm)];
  const body=matches.filter(m=>!m[2].startsWith('netplay')&&(!m[1]||includeStatics)).map(m=>{
    const expr=m[2];let key=expr.startsWith('§')?expr.slice(1,-1):expr;
    if(m[1])key='$static:'+key;
    return JSON.stringify(key)+':'+(m[1]?'FightingGameMain.':'this.')+expr;
  }).join(',\n');
  return `      public function ${name}():Object { return {${body}}; }\n`;
}
await edit(namespace+'CharacterFinal.as',text=>inject(text,fields(text,'netplayFields')));
await edit(namespace+'CPUCharacterFinal.as',text=>inject(text,fields(text,'netplayFieldsCPU')));
const state=await readFile(path.join(root,'adapters/double-edged/game-state.as.inc'),'utf8');
const extra=(await readdir(path.join(source,namespace))).filter(file=>file.endsWith('.as')&&!['Controller.as','FightingGameMain.as','CharacterFinal.as','CPUCharacterFinal.as'].includes(file)).sort();
const methods=extra.map(file=>'netplayDeclared'+path.basename(file,'.as'));
for(const [i,file] of extra.entries())await edit(namespace+file,text=>inject(text,fields(text,methods[i])));
await edit(namespace+'FightingGameMain.as',text=>inject(text.replace('import flash.display.MovieClip;','import flash.display.MovieClip;\n   import flash.display.DisplayObject;\n   import flash.utils.Dictionary;\n   import flash.utils.getQualifiedClassName;').replace('public function update(param1:Event) : *\n      {','public function update(param1:Event) : *\n      {\n         netplayMainFrame++;'),`      private static const NETPLAY_DECLARED:Array=${JSON.stringify(methods)};\n`+state+fields(text,'netplayFields',true)));
const main=await readFile(path.join(root,'adapters/double-edged/main-timeline.as.inc'),'utf8');
await edit('DoubleEdged_fla/MainTimeline.as',text=>inject(text.replace('if(!QuickURLCheck.isAtNitrome(this))','if(false)').replace('public function MainTimeline()\n      {\n         super();','public function MainTimeline()\n      {\n         super();\n         addEventListener(Event.ENTER_FRAME,netplayBootstrap,false,-1000);'),main));
await edit('com/nitrome/game/Preloader.as',text=>text.replace('public function enterFrame(param1:Event) : void\n      {','public function enterFrame(param1:Event) : void\n      {\n         if(stage == null) { removeEventListener(Event.ENTER_FRAME,enterFrame); return; }'));
const result=spawnSync('java',['-jar',ffdec,'-importScript',input,path.join(output,'game.swf'),patch],{encoding:'utf8',timeout:120000});
await writeFile(path.join(root,'local/tmp/double-edged-import.log'),(result.stdout||'')+(result.stderr||''));
if(result.error||result.status!==0)throw result.error??Error('FFDEC_IMPORT_FAILED: see local/tmp/double-edged-import.log');
const movie=await readFile(path.join(output,'game.swf'));
const raw=movie.subarray(0,3).toString()==='CWS'?(await import('node:zlib')).inflateSync(movie.subarray(8)):movie.subarray(8);
if(!raw.includes(Buffer.from('DOUBLE_EDGED_BRIDGE_READY')))throw Error('DOUBLE_EDGED_PATCH_NOT_INSTALLED');
const gameHash=createHash('sha256').update(movie).digest('hex');const gameFile='game-'+gameHash.slice(0,20)+'.swf';
await copyFile(path.join(output,'game.swf'),path.join(output,gameFile));
await cp(path.join(root,'adapters/double-edged/web'),output,{recursive:true});
await copyFile(path.join(root,'scripts/ruffle-clock.mjs'),path.join(output,'clock.mjs'));
await copyFile(path.join(root,'scripts/ruffle-assets.mjs'),path.join(output,'assets.mjs'));
await mkdir(path.join(output,'levels'),{recursive:true});
for(let level=1;level<=12;level++){
  const name=createHash('md5').update('squibbidee'+level).digest('hex')+'.xml';
  await copyFile(path.join(path.dirname(input),'levels',name),path.join(output,'levels',name));
}
await cp(path.join(root,'node_modules/@ruffle-rs/ruffle'),path.join(output,'runtime'),{recursive:true,
 filter:p=>p===path.join(root,'node_modules/@ruffle-rs/ruffle')||/^(ruffle\.js|core\.ruffle\.[a-f0-9]+\.js|[a-f0-9]+\.wasm|LICENSE_[A-Z]+)$/.test(path.basename(p))});
await writeFile(path.join(output,'build.mjs'),`export const GAME_FILE=${JSON.stringify(gameFile)};\nexport const GAME_SHA256=${JSON.stringify(gameHash)};\n`);
await writeFile(path.join(output,'provenance.json'),JSON.stringify({game:'double-edged',inputSha256:inputHash,patchedSha256:gameHash,ruffle:'0.7.1',frameRate:30,players:2},null,2)+'\n');
await writeFile(path.join(output,'levels.json'),JSON.stringify({levels:Array.from({length:12},(_,id)=>({id,type:'关卡 '+(id+1)}))},null,2)+'\n');
console.log('Double Edged private build ready:',output);
