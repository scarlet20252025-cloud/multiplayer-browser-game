import test from 'node:test';
import assert from 'node:assert/strict';
import {readResource} from '../adapters/great-race/web/resources.mjs';

test('original-resource transient502 retries once and consumes the recovered bytes',async()=>{
 const calls=[],delays=[];
 const blob=await readResource('/original.png','blob',{fetcher:async(url,options)=>{
  calls.push({url,cache:options.cache});return calls.length===1?new Response('',{status:502}):new Response('original pixels');
 },wait:async ms=>delays.push(ms)});
 assert.equal(await blob.text(),'original pixels');assert.deepEqual(calls.map(x=>x.cache),['default','reload']);assert.deepEqual(delays,[250]);
});
test('resource retries have a hard four-attempt limit while404 fails immediately',async()=>{
 for(const [status,expected] of [[502,4],[404,1]]){
  let calls=0;await assert.rejects(readResource('/image.png','blob',{fetcher:async()=>{calls++;return new Response('',{status});},wait:async()=>{}}),new RegExp('RESOURCE_HTTP_'+status));
  assert.equal(calls,expected);
 }
});
test('truncated metadata/network failure can recover but ending loading cancels further requests',async()=>{
 let calls=0;const value=await readResource('/assets.json','json',{fetcher:async()=>{
  calls++;if(calls===1)throw new TypeError('transient network failure');return Response.json({original:true});
 },wait:async()=>{}});assert.deepEqual(value,{original:true});assert.equal(calls,2);
 const controller=new AbortController();let retries=0;
 await assert.rejects(readResource('/map.png','blob',{signal:controller.signal,fetcher:async()=>{retries++;throw new TypeError('network');},wait:async()=>controller.abort()}),{name:'AbortError'});
 assert.equal(retries,1);
});
