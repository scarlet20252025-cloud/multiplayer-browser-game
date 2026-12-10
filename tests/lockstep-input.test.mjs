import test from 'node:test';
import assert from 'node:assert/strict';
import {createKeyState} from '../public/lockstep/input.mjs';

test('releasing an arrow alias keeps the same WASD direction held',()=>{
  const keys=createKeyState();
  assert.equal(keys.press('KeyD',2),2);
  assert.equal(keys.press('ArrowRight',2),2);
  assert.equal(keys.release('ArrowRight'),2);
  assert.equal(keys.press('Space',16),18);
  assert.equal(keys.press('KeyJ',16),18);
  assert.equal(keys.release('Space'),18);
  assert.equal(keys.release('KeyD'),16);
  assert.equal(keys.release('KeyJ'),0);
});

test('key repeat does not stick and focus recovery drops every physical key',()=>{
  const keys=createKeyState();keys.press('KeyW',4);keys.press('KeyW',4);
  assert.equal(keys.release('KeyW'),0);
  keys.press('KeyA',1);keys.press('ArrowRight',2);
  assert.equal(keys.clear(),0);
  assert.equal(keys.release('KeyA'),0);
  assert.equal(keys.press('KeyD',2),2);
});
