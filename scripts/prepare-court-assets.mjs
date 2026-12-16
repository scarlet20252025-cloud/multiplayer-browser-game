import {createHash} from 'node:crypto'
import {readFile,copyFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'

// Use the existing lockstep host's immutable URL and gzip conventions.
export async function prepareCourtAssets(out){
 const file=join(out,'build.mjs')
 const build=JSON.parse((await readFile(file,'utf8')).replace(/^export default /,''))
 const js=await readFile(join(out,'runtime/ruffle.js'),'utf8')
 const wasm=js.match(/ruffle_web_bg\.[\w-]+\.wasm/)?.[0]
 if(!wasm)throw Error('Missing dedicated badminton runtime')
 build.assets=[]
 for(const [original,label] of [['runtime/'+wasm,'播放器'],[build.file,'游戏文件']]){
  const path=join(out,original)
  const buffer=await readFile(path)
  const id=createHash('sha256').update(buffer).digest('hex').slice(0,20)
  const url=original.endsWith('.wasm')?'runtime/'+id+'.wasm':'original-'+id+'.swf'
  await copyFile(path,join(out,url))
  build.assets.push({original,url,label,size:buffer.length})
 }
 await writeFile(file,'export default '+JSON.stringify(build))
}
