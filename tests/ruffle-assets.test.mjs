import test from 'node:test'
import assert from 'node:assert/strict'
import {fetchGameAsset} from '../scripts/ruffle-assets.mjs'

globalThis.location=new URL('http://localhost/')
globalThis.parent=globalThis
const request=path=>new Request(new URL(path,location))
const movie=request('/boxhead-two/original-123.swf')
test('502 and truncated body retry with reload', async()=>{
 const modes=[]
 const response=await fetchGameAsset(async(input,options)=>{
  modes.push(options.cache)
  return modes.length===1?new Response('',{status:502}):
   new Response(modes.length===2?'F':'FWS',{headers:{'content-length':'3'}})
 },movie)
 assert.equal(await response.text(),'FWS')
 assert.deepEqual(modes,[undefined,'reload','reload'])
})
test('evicted hint is cache-only and falls back to current game',async()=>{
 const path='/runtime/172de42e6619eac8f371.wasm'
 const controller=new AbortController()
 Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:()=>'/square-meal'+path}})
 const calls=[]
 await assert.rejects(fetchGameAsset(async(input,opts)=>{
  calls.push([input.url||input.href,opts.cache])
  if(calls.length===1)return new Response('',{status:504})
  controller.abort()
  throw new DOMException('Cancelled','AbortError')
 },request('/boxhead-two'+path),controller.signal),{name:'AbortError'})
 assert.deepEqual(calls,[[location.origin+'/square-meal'+path,'only-if-cached'],[location.origin+'/boxhead-two'+path,undefined]])
})
test('abort before fetch never retries',async()=>{
 await assert.rejects(fetchGameAsset(()=>assert.fail(),movie,AbortSignal.abort()),{name:'AbortError'})
})
