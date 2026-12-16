import path from 'node:path';
import {parseArgs} from 'node:util';
import {spawnSync} from 'node:child_process';
import {mkdir,readFile,writeFile,cp,copyFile} from 'node:fs/promises';
import {inflateSync,deflateSync} from 'node:zlib';
import {createHash} from 'node:crypto';
const root=path.resolve(import.meta.dirname,'..');
const {values}=parseArgs({options:{input:{type:'string'},output:{type:'string'},ffdec:{type:'string'}}});
const input=path.resolve(values.input??path.join(root,'local/games-raw/chaos-faction-cn-15.swf'));
const output=path.resolve(values.output??path.join(root,'local/private-games/chaos-faction'));
const ffdec=path.resolve(values.ffdec??path.join(root,'local/bvn-candidates/ffdec-26.2.1/ffdec-cli.jar'));
await mkdir(output,{recursive:true});
const temporary=path.join(root,'local/tmp/chaos-bootstrap-compiled.swf');
const result=spawnSync('java',['-jar',ffdec,'-importScript',input,temporary,path.join(root,'adapters/chaos-faction')],{encoding:'utf8',timeout:120000});
if(result.error||result.status!==0)throw result.error??Error(result.stderr||'FFDEC_IMPORT_FAILED');
function unpack(raw){return raw.subarray(0,3).toString()==='CWS'?inflateSync(raw.subarray(8)):raw.subarray(8)}
function parse(body){
  const start=Math.ceil((5+4*(body[0]>>>3))/8)+4;
  let offset=start,frame=1;const tags=[];
  while(offset+2<=body.length){let word=body.readUInt16LE(offset);offset+=2;const code=word>>>6;let size=word&63;
    if(size===63){size=body.readUInt32LE(offset);offset+=4}const data=body.subarray(offset,offset+size);offset+=size;
    tags.push({code,data,frame});if(code===1)frame++;if(code===0)break;
  }return {prefix:body.subarray(0,start),tags};
}
function tag(code,data){const header=Buffer.alloc(data.length>=63?6:2);header.writeUInt16LE((code<<6)|Math.min(63,data.length));if(header.length===6)header.writeUInt32LE(data.length,2);return Buffer.concat([header,data])}
const original=await readFile(input), compiled=parse(unpack(await readFile(temporary)));
const patch=compiled.tags.find(t=>t.frame===5&&t.code===12)?.data;
if(!patch?.includes(Buffer.from('CHAOS_FACTION_BRIDGE_READY')))throw Error('FFDEC_PATCH_NOT_INSTALLED');
const source=parse(unpack(original));const tags=[];
for(const item of source.tags){if(item.frame===2&&item.code===1)tags.push(tag(12,patch));tags.push(tag(item.code,item.data))}
const body=Buffer.concat([source.prefix,...tags]);const header=Buffer.from(original.subarray(0,8));header.writeUInt32LE(body.length+8,4);
const movie=Buffer.concat([header,original.subarray(0,3).toString()==='CWS'?deflateSync(body):body]);
const gameHash=createHash('sha256').update(movie).digest('hex'),gameFile='game-'+gameHash.slice(0,20)+'.swf';
await writeFile(path.join(output,gameFile),movie);
await cp(path.join(root,'adapters/chaos-faction/web'),output,{recursive:true});
await copyFile(path.join(root,'scripts/ruffle-clock.mjs'),path.join(output,'clock.mjs'));
await copyFile(path.join(root,'scripts/ruffle-assets.mjs'),path.join(output,'assets.mjs'));
await cp(path.join(root,'node_modules/@ruffle-rs/ruffle'),path.join(output,'runtime'),{recursive:true,
  filter:source=>source===path.join(root,'node_modules/@ruffle-rs/ruffle')||/^(ruffle\.js|core\.ruffle\.[a-f0-9]+\.js|[a-f0-9]+\.wasm|LICENSE_[A-Z]+)$/.test(path.basename(source))});
await writeFile(path.join(output,'build.mjs'),`export const GAME_FILE=${JSON.stringify(gameFile)};\nexport const GAME_SHA256=${JSON.stringify(gameHash)};\n`);
await writeFile(path.join(output,'levels.json'),JSON.stringify({levels:Array.from({length:10},(_,id)=>({id,type:'竞技场 '+(id+1)}))},null,2)+'\n');
await writeFile(path.join(output,'source-build.json'),JSON.stringify({game:'retro-chaos-faction',sourceVariant:'Gun Mayhem Redux · 中文版（嗨皮猿汉化组 V1.01）',
  originalTitle:'Gun Mayhem Redux',translationVersion:'V1.01',legacyIdReason:'Keep existing room IDs and paths; cn-15 is only the historical input locator, not a version number',
  identityEvidence:{text6:'Gun Mayhem Redux',text657:'coding/design - Kevin Gu',text658:'map art - Anda Chitescu',text659:'sponsor - Armor Games',text369:'嗨皮猿汉化组',text370:'V1.01'},
  sourceSha256:createHash('sha256').update(original).digest('hex'),gameSha256:gameHash,gameFile,width:1000,height:560,frameRate:35,players:2,
  patch:'Append authored frame_5 action to original frame_2; preserve original player scripts'},null,2)+'\n');
console.log('Gun Mayhem Redux private build ready (legacy chaos-faction):',output);
