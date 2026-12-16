import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,writeFile,copyFile,cp} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const {values}=parseArgs({options:{output:{type:'string'},'gpu-blit':{type:'boolean',default:false},'host-only':{type:'boolean',default:false},'floor-cache':{type:'boolean',default:false},'sprite-cache':{type:'boolean',default:false},responsive:{type:'boolean',default:false},'baseline-host':{type:'boolean',default:false}}});
const stable=path.join(root,'local/private-games/bad-ice-cream');
const out=path.resolve(values.output??stable);
if(values['host-only']&&(values['gpu-blit']||values['floor-cache']||values['sprite-cache']||values.responsive))throw Error('INCOMPATIBLE_EXPERIMENT_OPTIONS');
if((values['gpu-blit']||values['host-only']||values['floor-cache']||values['sprite-cache']||values.responsive||values['baseline-host'])&&out.toLowerCase()===stable.toLowerCase())throw Error('EXPERIMENT_REQUIRES_SEPARATE_OUTPUT');
const inputHash=createHash('sha256').update(await readFile(path.join(root,'local/games-raw/bad-ice-cream-real.swf'))).digest('hex');
if(inputHash!=='9964f4cad10d7c891aba158c2cd231d300660d8fafb129704740c68b2f21a81f')throw Error('ORIGINAL_INPUT_SHA256_MISMATCH');
await mkdir(out,{recursive:true});
const sdk=path.join(root,'local/tools/as3-probe/apache-flex-sdk-4.16.1-bin');
const swc=path.join(sdk,'frameworks/libs/player/27.0/playerglobal.swc');
if(values['gpu-blit']||values['baseline-host']){
 // Keep the exact frozen host when changing only the private visual class.
 const stableBuild=await readFile(path.join(stable,'build.mjs'),'utf8');
 const host=stableBuild.match(/export const GAME_FILE=["'](host-[a-f0-9]{20}\.swf)["'];/)?.[1];
 if(!host)throw Error('STABLE_HOST_FILE_NOT_FOUND');
 await copyFile(path.join(stable,host),path.join(out,'host.swf'));
}else{
 const result=spawnSync('java',['-Dfile.encoding=UTF-8','-Dapplication.home='+sdk,'-cp',path.join(sdk,'lib/mxmlc.jar'),'flex2.tools.Mxmlc',
  '-load-config=','-compiler.omit-trace-statements=false','-static-link-runtime-shared-libraries=true','-target-player=11.1',
  '-compiler.external-library-path='+swc,'-output='+path.join(out,'host.swf'),path.join(root,'adapters/bad-ice-cream/NetplayHost.as')],{encoding:'utf8',timeout:120000});
 if(result.status!==0)throw Error(result.stdout+'\n'+result.stderr);console.log(result.stdout);
}
let original,patchDir;
if(values['host-only']){
 const stableBuild=await readFile(path.join(stable,'build.mjs'),'utf8');
 const filename=stableBuild.match(/export const ORIGINAL_FILE=["'](original-[a-f0-9]{20}\.swf)["'];/)?.[1];
 if(!filename)throw Error('STABLE_ORIGINAL_FILE_NOT_FOUND');
 original=await readFile(path.join(stable,filename));
}else{
// Never reuse an import tree: a previous experimental renderer or removed
// inspector class must not leak into a later default/stable build.
const scratchRoot=path.join(root,'local/tmp');await mkdir(scratchRoot,{recursive:true});
const scratch=await mkdtemp(path.join(scratchRoot,values['gpu-blit']?'badice-gpublit-build-':'badice-stable-build-'));
patchDir=path.join(scratch,'scripts');await mkdir(patchDir);
const patch=spawnSync('python',[path.join(root,'adapters/bad-ice-cream/add-private-state.py'),path.join(root,'local/games-raw/out-ffdec/badice-real/scripts'),patchDir],{encoding:'utf8'});
if(patch.status!==0)throw Error(patch.stdout+'\n'+patch.stderr);console.log(patch.stdout);
if(values['gpu-blit']){
 const renderable='com/nitrome/badicecream/Renderable.as';
 const optimized=path.join(scratch,'Renderable-generated.as');
 const experiment=spawnSync('python',[path.join(root,'adapters/bad-ice-cream/optimize-view.py'),path.join(patchDir,renderable),optimized],{encoding:'utf8'});
 if(experiment.status!==0)throw Error(experiment.stdout+'\n'+experiment.stderr);
 await copyFile(optimized,path.join(patchDir,renderable));console.log(experiment.stdout);
}
if(values['floor-cache']){
 const experiment=spawnSync('python',[path.join(root,'adapters/bad-ice-cream/cache-floor.py'),path.join(root,'local/games-raw/out-ffdec/badice-real/scripts'),patchDir],{encoding:'utf8'});
 if(experiment.status!==0)throw Error(experiment.stdout+'\n'+experiment.stderr);console.log(experiment.stdout);
}
if(values['sprite-cache']){
 const experiment=spawnSync('python',[path.join(root,'adapters/bad-ice-cream/cache-sprites.py'),patchDir],{encoding:'utf8'});
 if(experiment.status!==0)throw Error(experiment.stdout+'\n'+experiment.stderr);console.log(experiment.stdout);
}
if(values.responsive){
 const player=path.join(patchDir,'com/nitrome/badicecream/Player.as');const changed=path.join(scratch,'Player-responsive.as');
 const experiment=spawnSync('python',[path.join(root,'adapters/bad-ice-cream/responsive-input.py'),player,changed],{encoding:'utf8'});
 if(experiment.status!==0)throw Error(experiment.stdout+'\n'+experiment.stderr);await copyFile(changed,player);console.log(experiment.stdout);
}
const imported=path.join(out,'inspected-original.swf');
const ffdec=spawnSync('java',['-jar',path.join(root,'local/bvn-candidates/ffdec-26.2.1/ffdec-cli.jar'),'-importScript',path.join(root,'local/games-raw/bad-ice-cream-real.swf'),imported,patchDir],{encoding:'utf8',timeout:120000});
if(ffdec.status!==0)throw Error(ffdec.stdout+'\n'+ffdec.stderr);
original=await readFile(imported);
}
const hostBytes=await readFile(path.join(out,'host.swf'));const hostHash=createHash('sha256').update(hostBytes).digest('hex');const hostName='host-'+hostHash.slice(0,20)+'.swf';await writeFile(path.join(out,hostName),hostBytes);
const hash=createHash('sha256').update(original).digest('hex');const originalName='original-'+hash.slice(0,20)+'.swf';
await writeFile(path.join(out,originalName),original);
await cp(path.join(root,'adapters/bad-ice-cream/web'),out,{recursive:true});
await copyFile(path.join(root,'scripts/ruffle-clock.mjs'),path.join(out,'clock.mjs'));
await copyFile(path.join(root,'scripts/ruffle-assets.mjs'),path.join(out,'assets.mjs'));
await cp(path.join(root,'node_modules/@ruffle-rs/ruffle'),path.join(out,'runtime'),{recursive:true,
 filter:p=>p===path.join(root,'node_modules/@ruffle-rs/ruffle')||/^(ruffle\.js|core\.ruffle\.[a-f0-9]+\.js|[a-f0-9]+\.wasm|LICENSE_[A-Z]+)$/.test(path.basename(p))});
await writeFile(path.join(out,'build.mjs'),`export const GAME_FILE=${JSON.stringify(hostName)};\nexport const ORIGINAL_FILE=${JSON.stringify(originalName)};\n`);
await writeFile(path.join(out,'levels.json'),JSON.stringify({levels:Array.from({length:40},(_,id)=>({id,type:'关卡 '+(id+1)}))},null,2));
await writeFile(path.join(out,'source-build.json'),JSON.stringify({game:'retro-bad-ice-cream',inputSha256:inputHash,hostSha256:hostHash,hostName,originalSha256:hash,originalName,
 baselineHost:values['baseline-host'],responsiveInput:values.responsive,experimentalFloorCache:values['floor-cache'],experimentalSpriteCache:values['sprite-cache'],experimentalGpuBlit:values['gpu-blit'],privatePatchDir:patchDir?path.relative(root,patchDir):undefined,hostOnly:values['host-only'],warning:values['gpu-blit']||values['sprite-cache']?'Experimental visual optimization; requires semantic and screenshot A/B acceptance before release':undefined},null,2)+'\n');
console.log('Bad Ice Cream built',out);
