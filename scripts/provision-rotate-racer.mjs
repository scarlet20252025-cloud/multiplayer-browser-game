import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,writeFile,copyFile,cp} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const args=process.argv.slice(2);let output,gpuBlit=false;
for(let i=0;i<args.length;i++){
  if(args[i]==='--gpu-blit')gpuBlit=true;
  else if(args[i]==='--output'&&args[i+1]&&!args[i+1].startsWith('--'))output=args[++i];
  else throw Error('Usage: provision-rotate-racer.mjs [--output DIRECTORY] [--gpu-blit]');
}
const stable=path.join(root,'local/private-games/rotate-racer');
const out=output?path.resolve(root,output):stable;
const samePath=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
if(gpuBlit&&samePath(out,stable))throw Error('EXPERIMENT_REQUIRES_SEPARATE_OUTPUT: --gpu-blit must use --output outside the stable package');
const inputHash=createHash('sha256').update(await readFile(path.join(root,'local/games-raw/rotate-racer-play.swf'))).digest('hex');
if(inputHash!=='b4dc718ca08dced6c284fe44ac6ed903f306c8793775144f24cc86aa9b4556e8')throw Error('ORIGINAL_INPUT_SHA256_MISMATCH');
await mkdir(out,{recursive:true});
const sdk=path.join(root,'local/tools/as3-probe/apache-flex-sdk-4.16.1-bin');
const swc=path.join(sdk,'frameworks/libs/player/27.0/playerglobal.swc');
const result=spawnSync('java',['-Dfile.encoding=UTF-8','-Dapplication.home='+sdk,'-cp',path.join(sdk,'lib/mxmlc.jar'),'flex2.tools.Mxmlc',
  '-load-config=','-compiler.omit-trace-statements=false','-static-link-runtime-shared-libraries=true','-target-player=11.1',
  '-compiler.external-library-path='+swc,'-output='+path.join(out,'host.swf'),path.join(root,'adapters/rotate-racer/NetplayHost.as')],{encoding:'utf8',timeout:120000});
if(result.status!==0)throw Error(result.stdout+'\n'+result.stderr);console.log(result.stdout);
const patchRoot=path.join(root,'local/tmp');await mkdir(patchRoot,{recursive:true});
const patchDir=await mkdtemp(path.join(patchRoot,'rotate-netplay-private-'));
const patch=spawnSync('python',[path.join(root,'adapters/rotate-racer/add-private-state.py'),path.join(root,'local/games-raw/out-ffdec/rotate-racer-play/scripts'),patchDir],{encoding:'utf8'});
if(patch.status!==0)throw Error(patch.stdout+'\n'+patch.stderr);console.log(patch.stdout);
const view=spawnSync('python',[path.join(root,'adapters/rotate-racer/optimize-view.py'),path.join(root,'local/games-raw/out-ffdec/rotate-racer-play/scripts/com/nitrome/flipside/Viewport.as'),path.join(patchDir,'com/nitrome/flipside/Viewport.as'),'--replay-skip',...(gpuBlit?['--gpu-blit']:[])],{encoding:'utf8'});
if(view.status!==0)throw Error(view.stdout+'\n'+view.stderr);console.log(view.stdout);
const imported=path.join(out,'inspected-original.swf');
const ffdec=spawnSync('java',['-jar',path.join(root,'local/bvn-candidates/ffdec-26.2.1/ffdec-cli.jar'),'-importScript',path.join(root,'local/games-raw/rotate-racer-play.swf'),imported,patchDir],{encoding:'utf8',timeout:120000});
if(ffdec.status!==0)throw Error(ffdec.stdout+'\n'+ffdec.stderr);
const original=await readFile(imported);
const hostBytes=await readFile(path.join(out,'host.swf'));const hostHash=createHash('sha256').update(hostBytes).digest('hex');const hostName='host-'+hostHash.slice(0,20)+'.swf';await writeFile(path.join(out,hostName),hostBytes);
const hash=createHash('sha256').update(original).digest('hex');const originalName='original-'+hash.slice(0,20)+'.swf';
await writeFile(path.join(out,originalName),original);
await cp(path.join(root,'adapters/rotate-racer/web'),out,{recursive:true});
await mkdir(path.join(out,'levels'),{recursive:true});
for(let level=1;level<=15;level++){const filename=createHash('md5').update('trailblazing'+level).digest('hex')+'.xml';await copyFile(path.join(root,'local/games-raw/levels',filename),path.join(out,'levels',filename));}

await copyFile(path.join(root,'scripts/ruffle-clock.mjs'),path.join(out,'clock.mjs'));
await copyFile(path.join(root,'scripts/ruffle-assets.mjs'),path.join(out,'assets.mjs'));
await cp(path.join(root,'node_modules/@ruffle-rs/ruffle'),path.join(out,'runtime'),{recursive:true,
 filter:p=>p===path.join(root,'node_modules/@ruffle-rs/ruffle')||/^(ruffle\.js|core\.ruffle\.[a-f0-9]+\.js|[a-f0-9]+\.wasm|LICENSE_[A-Z]+)$/.test(path.basename(p))});
await writeFile(path.join(out,'build.mjs'),`export const GAME_FILE=${JSON.stringify(hostName)};\nexport const ORIGINAL_FILE=${JSON.stringify(originalName)};\n`);
await writeFile(path.join(out,'levels.json'),JSON.stringify({levels:Array.from({length:15},(_,id)=>({id,type:'关卡 '+(id+1)}))},null,2));
console.log('Rotate Racer built',out);
