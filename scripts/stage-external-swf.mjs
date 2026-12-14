import {readFile,writeFile,cp,mkdir,copyFile,mkdtemp,readdir} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {join} from 'node:path'
const records=JSON.parse(await readFile('builds/verification/flash-candidates-20261214.json','utf8'))
const release=process.argv.includes('--release')
const override=process.argv.slice(2).find(arg=>!arg.startsWith('--'))
const root=release?await mkdtemp('local/external-release-'):'local/external-stage'
const inventory={}
for(const [dir,file,title,tickRate,levels] of [
 ...(process.argv.includes('--classic')?[
 ['boxhead-rooms','Boxhead-The-Rooms.swf','僵尸危机 · 密室',40,['立柱','方阵','桥梁','隧道','墓室']],
 ['boxhead-halloween','Boxhead.swf','僵尸危机 · 万圣节',45,['疏散行动']]
 ]:[]),
 ...(process.argv.includes('--shared')?[['boxhead-more','Boxhead-More-Rooms.swf','僵尸危机 · 更多房间',50,['方阵','机关','迷宫','角斗场','长廊','狭道','立柱 2','城堡']]]:[]),
 ['badminton-two','stick-figure-badminton-2.swf','火柴人打羽毛球2',60,['双人比赛']],
 ['boxhead-two','Boxhead-2Play-Rooms.swf','僵尸危机3',50,['双人合作','双人对战']]
]){
 const bytes=await readFile(join('local/original-candidates',file))
 const sha=createHash('sha256').update(bytes).digest('hex')
 if(records.find(r=>r.file===file)?.sha256!==sha)throw Error('Unexpected movie '+file)
 const out=join(root,dir)
 await mkdir(out,{recursive:true})
 await cp('adapters/external-swf/web',out,{recursive:true})
 await copyFile('scripts/ruffle-clock.mjs',join(out,'clock.mjs'))
 const runtime=override&&tickRate===60?override:'node_modules/@ruffle-rs/ruffle'
 const {version}=JSON.parse(await readFile(join(runtime,'package.json'),'utf8'))
 if(release&&version!==(tickRate===60?'0.8.0':'0.7.1'))throw Error('Unexpected runtime '+version+' for '+dir)
 await cp(runtime,join(out,'runtime'),{recursive:true,filter:p=>!p.endsWith('.map')})
 await writeFile(join(out,sha+'.swf'),bytes)
 await writeFile(join(out,'build.mjs'),'export default '+JSON.stringify({id:dir,title,tickRate,file:sha+'.swf'}))
 await writeFile(join(out,'levels.json'),JSON.stringify({levels:levels.map((type,id)=>({id,type}))}))
 const manifest={schemaVersion:1,id:dir,title,subtitle:dir.startsWith('boxhead-')&&dir!=='boxhead-two'?'双人分工 · 共控一个角色':levels.join(' · '),runtime:'browser-lockstep',adapter:'frame-lockstep',order:({'boxhead-more':53,'boxhead-rooms':54,'boxhead-halloween':55}[dir]??(tickRate===60?51:52)),seats:2,online:true,capabilities:{lockstep:true,levelVote:true},package:{dir,entry:'index.html',levels:'levels.json',templeId:'retro',storagePrefix:dir+'-lockstep',bridge:'netplay.mjs',tickRate,maxFrameLead:3}}
 await mkdir(join(root,'manifests'),{recursive:true})
 await writeFile(join(root,'manifests',dir+'.json'),JSON.stringify(manifest,null,2))
 inventory[dir]={version,sha}
}

if(release){
 const hashes={}
 for(const entry of await readdir(root,{recursive:true,withFileTypes:true})){
  if(!entry.isFile())continue
  const path=join(entry.parentPath,entry.name)
  hashes[path.slice(root.length+1).replaceAll('\\','/')]=createHash('sha256').update(await readFile(path)).digest('hex')
 }
 await writeFile(join(root,'inventory.json'),JSON.stringify({inventory,hashes},null,2))
 console.log(root,Object.keys(hashes).length,'files')
}
