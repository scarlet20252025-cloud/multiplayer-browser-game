import test from 'node:test';
import assert from 'node:assert/strict';
import {fitStage} from '../public/lockstep/viewport.mjs';

test('square stage respects short desktop height as well as narrow mobile width', () => {
  assert.deepEqual(fitStage({width: 1024, height: 600, aspect: 1}), {width: 600, height: 600});
  assert.deepEqual(fitStage({width: 360, height: 650, aspect: 1}), {width: 360, height: 360});
  assert.deepEqual(fitStage({width: 1024, height: 400, aspect: 11 / 8}), {width: 550, height: 400});
});

test('stage fitting rejects invalid dimensions', () => {
  for (const value of [0, -1, NaN, Infinity]) {
    assert.throws(() => fitStage({width: value, height: 500}), RangeError);
    assert.throws(() => fitStage({width: 500, height: value}), RangeError);
  }
});
