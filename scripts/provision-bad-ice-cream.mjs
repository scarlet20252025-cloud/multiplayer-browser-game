import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {mkdir,readFile,writeFile,copyFile,cp} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const inputHash=createHash('sha256').update(await readFile(path.join(root,'local/games-raw/bad-ice-cream-real.swf'))).digest('hex');
if(inputHash!=='9964f4cad10d7c891aba158c2cd231d300660d8fafb129704740c68b2f21a81f')throw Error('ORIGINAL_INPUT_SHA256_MISMATCH');
const out=path.join(root,'local/private-games/bad-ice-cream');await mkdir(out,{recursive:true});
const sdk=path.join(root,'local/tools/as3-probe/apache-flex-sdk-4.16.1-bin');
const swc=path.join(sdk,'frameworks/libs/player/27.0/playerglobal.swc');
const result=spawnSync('java',['-Dfile.encoding=UTF-8','-Dapplication.home='+sdk,'-cp',path.join(sdk,'lib/mxmlc.jar'),'flex2.tools.Mxmlc',
  '-load-config=','-compiler.omit-trace-statements=false','-static-link-runtime-shared-libraries=true','-target-player=11.1',
  '-compiler.external-library-path='+swc,'-output='+path.join(out,'host.swf'),path.join(root,'adapters/bad-ice-cream/NetplayHost.as')],{encoding:'utf8',timeout:120000});
if(result.status!==0)throw Error(result.stdout+'\n'+result.stderr);console.log(result.stdout);
const patchDir=path.join(root,'local/tmp/badice-netplay-private-patch');await mkdir(patchDir,{recursive:true});
const patch=spawnSync('python',[path.join(root,'adapters/bad-ice-cream/add-private-state.py'),path.join(root,'local/games-raw/out-ffdec/badice-real/scripts'),patchDir],{encoding:'utf8'});
if(patch.status!==0)throw Error(patch.stdout+'\n'+patch.stderr);console.log(patch.stdout);
const imported=path.join(out,'inspected-original.swf');
const ffdec=spawnSync('java',['-jar',path.join(root,'local/bvn-candidates/ffdec-26.2.1/ffdec-cli.jar'),'-importScript',path.join(root,'local/games-raw/bad-ice-cream-real.swf'),imported,patchDir],{encoding:'utf8',timeout:120000});
if(ffdec.status!==0)throw Error(ffdec.stdout+'\n'+ffdec.stderr);
const original=await readFile(imported);
const hostBytes=await readFile(path.join(out,'host.swf'));const hostHash=createHash('sha256').update(hostBytes).digest('hex');const hostName='host-'+hostHash.slice(0,20)+'.swf';await writeFile(path.join(out,hostName),hostBytes);
const hash=createHash('sha256').update(original).digest('hex');const originalName='original-'+hash.slice(0,20)+'.swf';
await writeFile(path.join(out,originalName),original);
await cp(path.join(root,'adapters/bad-ice-cream/web'),out,{recursive:true});
await copyFile(path.join(root,'scripts/ruffle-clock.mjs'),path.join(out,'clock.mjs'));
await cp(path.join(root,'node_modules/@ruffle-rs/ruffle'),path.join(out,'runtime'),{recursive:true,
 filter:p=>p===path.join(root,'node_modules/@ruffle-rs/ruffle')||/^(ruffle\.js|core\.ruffle\.[a-f0-9]+\.js|[a-f0-9]+\.wasm|LICENSE_[A-Z]+)$/.test(path.basename(p))});
await writeFile(path.join(out,'build.mjs'),`export const GAME_FILE=${JSON.stringify(hostName)};\nexport const ORIGINAL_FILE=${JSON.stringify(originalName)};\n`);
await writeFile(path.join(out,'levels.json'),JSON.stringify({levels:Array.from({length:40},(_,id)=>({id,type:'关卡 '+(id+1)}))},null,2));
console.log('Bad Ice Cream built',out);
