#!/usr/bin/env node
// Store an exact private runtime in Git without publishing its original assets.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {createCipheriv,createDecipheriv,randomBytes,createHash} from 'node:crypto';
import {parseArgs} from 'node:util';
import path from 'node:path';
const {values}=parseArgs({options:{mode:{type:'string'},input:{type:'string'},output:{type:'string'},key:{type:'string'}}});
if(!['encrypt','decrypt'].includes(values.mode)||!values.input||!values.output||!values.key)
  throw Error('Use --mode encrypt|decrypt --input <file> --output <file> --key <private key file>');
if(path.resolve(values.input)===path.resolve(values.output))throw Error('Input and output must differ');
let key;
try{key=await readFile(values.key)}catch(error){
  if(error.code!=='ENOENT'||values.mode!=='encrypt')throw error;
  await mkdir(path.dirname(values.key),{recursive:true});
  key=randomBytes(32);await writeFile(values.key,key,{flag:'wx',mode:0o600});
}
if(key.length!==32)throw Error('Archive key must contain exactly 32 bytes');
const input=await readFile(values.input);
let output;
if(values.mode==='encrypt'){
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(Buffer.from('MULTIPLAYER_BUILD_V1'));
  const body=Buffer.concat([cipher.update(input),cipher.final()]);
  output=Buffer.concat([Buffer.from('MGB1'),iv,cipher.getAuthTag(),body]);
}else{
  if(input.length<32||input.subarray(0,4).toString()!=='MGB1')throw Error('Unknown archive format');
  const decipher=createDecipheriv('aes-256-gcm',key,input.subarray(4,16));
  decipher.setAAD(Buffer.from('MULTIPLAYER_BUILD_V1'));decipher.setAuthTag(input.subarray(16,32));
  output=Buffer.concat([decipher.update(input.subarray(32)),decipher.final()]);
}
await mkdir(path.dirname(values.output),{recursive:true});
await writeFile(values.output,output,{flag:'wx'});
const hash=buffer=>createHash('sha256').update(buffer).digest('hex');
console.log(JSON.stringify({mode:values.mode,inputBytes:input.length,outputBytes:output.length,inputSha256:hash(input),outputSha256:hash(output)}));
