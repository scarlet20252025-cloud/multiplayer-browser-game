#!/usr/bin/env node
// Assemble only the selected build, never stale SWFs left by earlier experiments.
import path from 'node:path';
import {parseArgs} from 'node:util';
import {mkdir,readFile,readdir,copyFile,writeFile,lstat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const {values}=parseArgs({options:{source:{type:'string',default:'local/private-games'},output:{type:'string'},games:{type:'string'}}});
if(!values.output||!values.games)throw Error('Use --output <new directory> --games <comma-separated package directories>');
const source=path.resolve(values.source),output=path.resolve(values.output);
if(output===source||source.startsWith(output+path.sep)||output.startsWith(source+path.sep))throw Error('Stage must be separate from source');
const names=values.games.split(',');
if(!names.length||new Set(names).size!==names.length||names.some(n=>!/[a-z]/.test(n)||!/^[a-z0-9-]+$/.test(n)))throw Error('Invalid package names');
await mkdir(output,{recursive:false});
for(const name of names){
  const src=path.join(source,name),dst=path.join(output,name);
  const build=await readFile(path.join(src,'build.mjs'),'utf8');
  const movies=[...build.matchAll(/export const (?:GAME_FILE|ORIGINAL_FILE)\s*=\s*['"]([a-zA-Z0-9._-]+\.swf)['"]/g)].map(m=>m[1]);
  if(!movies.length)throw Error('No selected movie: '+name);
  const expected=new Set(movies),files=[];
  const levelSalt={'double-edged':'squibbidee','rotate-racer':'trailblazing'}[name];
  const levelFiles=levelSalt?new Set(JSON.parse(await readFile(path.join(src,'levels.json'),'utf8')).levels.map((_,i)=>
    createHash('md5').update(levelSalt+(i+1)).digest('hex')+'.xml')):null;
  async function walk(dir,prefix=''){
    for(const entry of (await readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name,'en'))){
      const relative=prefix+entry.name,full=path.join(dir,entry.name);
      if((await lstat(full)).isSymbolicLink())throw Error('Unexpected symlink: '+relative);
      if(entry.isDirectory()){
        if(!prefix&& !['runtime','levels'].includes(entry.name))throw Error('Unexpected package directory: '+relative);
        await walk(full,relative+'/');continue;
      }
      if(!prefix&&entry.name.endsWith('.swf')&&!expected.has(entry.name))continue;
      if(prefix==='levels/'&&levelFiles&&!levelFiles.has(entry.name))continue;
      if(!prefix&&!/\.(?:mjs|html|json|swf)$/.test(entry.name))throw Error('Unexpected package file: '+relative);
      const target=path.join(dst,relative);await mkdir(path.dirname(target),{recursive:true});await copyFile(full,target);
      const bytes=await readFile(target);files.push({path:relative,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
    }
  }
  await walk(src);
  for(const file of expected)if(!files.some(f=>f.path===file))throw Error('Missing selected movie: '+file);
  for(const file of levelFiles??[])if(!files.some(f=>f.path==='levels/'+file))throw Error('Missing selected level: '+file);
  const manifest={schemaVersion:1,buildId:path.basename(output)+'-'+name,package:name,files};
  await writeFile(path.join(output,name+'.manifest.json'),JSON.stringify(manifest,null,2)+'\n');
  console.log(JSON.stringify({package:name,files:files.length,bytes:files.reduce((n,f)=>n+f.bytes,0),movies}));
}
