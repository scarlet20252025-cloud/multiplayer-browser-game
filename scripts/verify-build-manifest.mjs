#!/usr/bin/env node
import {readFile,readdir} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';
const {values}=parseArgs({options:{manifest:{type:'string'},root:{type:'string'}}});
if(!values.manifest||!values.root)throw Error('Use --manifest <json> --root <restored package directory>');
const manifest=JSON.parse(await readFile(values.manifest,'utf8'));
const root=path.resolve(values.root),expected=new Set();
for(const file of manifest.files){
  const target=path.resolve(root,file.path);
  if(!target.startsWith(root+path.sep)||expected.has(file.path))throw Error('Invalid manifest path');
  expected.add(file.path);
  const bytes=await readFile(target);
  if(bytes.length!==file.bytes||createHash('sha256').update(bytes).digest('hex')!==file.sha256)
    throw Error('BUILD_MISMATCH: '+file.path);
}
async function walk(dir,prefix=''){
  for(const entry of await readdir(dir,{withFileTypes:true})){
    const relative=prefix+entry.name;
    if(entry.isSymbolicLink())throw Error('Unexpected symlink: '+relative);
    if(entry.isDirectory())await walk(path.join(dir,entry.name),relative+'/');
    else if(!expected.has(relative))throw Error('Unexpected build file: '+relative);
  }
}
await walk(root);
console.log(JSON.stringify({verified:true,buildId:manifest.buildId,files:expected.size}));
