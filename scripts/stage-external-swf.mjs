import {readFile,writeFile,cp,mkdir,copyFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {join} from 'node:path'
const records=JSON.parse(await readFile('builds/verification/flash-candidates-20261214.json','utf8'))
for(const [dir,file,title,tickRate,levels] of [
 ['badminton-two','stick-figure-badminton-2.swf','火柴人打羽毛球2',60,['双人比赛']],
 ['boxhead-two','Boxhead-2Play-Rooms.swf','僵尸危机3',50,['双人合作','双人对战']]
]){
 const bytes=await readFile(join('local/original-candidates',file))
 const sha=createHash('sha256').update(bytes).digest('hex')
 if(records.find(r=>r.file===file)?.sha256!==sha)throw Error('Unexpected movie '+file)
 const out=join('local/external-stage',dir)
 await mkdir(out,{recursive:true})
 await cp('adapters/external-swf/web',out,{recursive:true})
 await copyFile('scripts/ruffle-clock.mjs',join(out,'clock.mjs'))
 await cp(process.argv[2]&&tickRate===60?process.argv[2]:'node_modules/@ruffle-rs/ruffle',join(out,'runtime'),{recursive:true,filter:p=>!p.endsWith('.map')})
 await writeFile(join(out,sha+'.swf'),bytes)
 await writeFile(join(out,'build.mjs'),'export default '+JSON.stringify({title,tickRate,file:sha+'.swf'}))
 await writeFile(join(out,'levels.json'),JSON.stringify({levels:levels.map((type,id)=>({id,type}))}))
 const manifest={schemaVersion:1,id:dir,title,subtitle:levels.join(' · '),runtime:'browser-lockstep',adapter:'frame-lockstep',order:tickRate===60?51:52,seats:2,online:true,capabilities:{lockstep:true,levelVote:true},package:{dir,entry:'index.html',levels:'levels.json',templeId:'retro',storagePrefix:dir+'-lockstep',bridge:'netplay.mjs',tickRate,maxFrameLead:3}}
 await mkdir('local/external-stage/manifests',{recursive:true})
 await writeFile('local/external-stage/manifests/'+dir+'.json',JSON.stringify(manifest,null,2))
}
