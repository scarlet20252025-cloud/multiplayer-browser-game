import test from 'node:test'
import assert from 'node:assert/strict'
import {captureGlortonKeyboard} from '../public/glorton-online/local-session.mjs'

test('touch and keyboard share a Glorton action without releasing each other',()=>{
  const view=new EventTarget()
  view.document=new EventTarget()
  const input=captureGlortonKeyboard(view,()=>true,()=>{})
  const key=type=>view.dispatchEvent(Object.assign(new Event(type),{code:'KeyA'}))
  key('keydown')
  input.setTouch(new Set(['KeyA','KeyJ']))
  key('keyup')
  assert.deepEqual(JSON.parse(input.read()).events,[['left',true],['punch',true]])
  input.setTouch(new Set())
  assert.deepEqual(JSON.parse(input.read()).events,[['left',false],['punch',false]])
  input.setTouch(new Set(['KeyK']))
  input.setTouch(new Set())
  assert.deepEqual(JSON.parse(input.read()).events,[['special',true]])
  assert.deepEqual(JSON.parse(input.read()).events,[['special',false]])
  input.setTouch(new Set(['KeyD']))
  view.dispatchEvent(new Event('blur'))
  assert.deepEqual(JSON.parse(input.read()),{reset:true,events:[]})
})
