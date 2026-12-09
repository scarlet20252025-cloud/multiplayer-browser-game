import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHero, stepHero, HERO, DT, TICK_HZ} from '../adapters/shanyi-native/sim.mjs';

const solids = [
  {x: 0, y: 400, w: 600, h: 40},      // 地面
  {x: 300, y: 300, w: 60, h: 20},     // 平台
  {x: 600, y: 380, w: 20, h: 60},     // 右侧墙
];

const idle = {left: false, right: false, jump: false};
const run = overrides => ({...idle, ...overrides});

function simulate(hero, input, ticks, heroStep = stepHero) {
  for (let i = 0; i < ticks; i++) heroStep(hero, solids, input, DT);
  return hero;
}

test('人物会落到地面上并停住', () => {
  const hero = createHero(100, 200);
  simulate(hero, idle, 120);
  assert.equal(hero.onGround, true);
  assert.ok(Math.abs(hero.y + HERO.height - 400) < 1, '脚应贴在地面 y=400');
  assert.equal(hero.vy, 0);
});

test('按右进入拟合稳态速度，松手后地面摩擦停下', () => {
  const hero = createHero(100, 366);
  hero.onGround = true;
  const startX = hero.x;
  simulate(hero, run({right: true}), 3);
  assert.ok(Math.abs(hero.vx - HERO.runSpeed) < 1e-6);
  assert.ok(Math.abs(hero.x - startX - HERO.runSpeed * DT * 3) < 1e-6);
  simulate(hero, idle, 45);
  assert.equal(hero.vx, 0, '松手后地面制动与摩擦应最终把速度归零');
});

test('跳跃离地、到顶后回落，且只跳一次', () => {
  const hero = createHero(100, 300);
  simulate(hero, idle, 90);
  const groundY = hero.y;
  hero.jumpHeld = false;
  simulate(hero, run({jump: true}), 6);
  assert.ok(hero.vy < 0, '按下跳跃后应有向上速度');
  assert.ok(hero.y < groundY, '应离开地面');
  simulate(hero, idle, 90);
  assert.equal(hero.onGround, true, '最终应落回地面');
});

test('二段跳：空中再按一次能再抬升，第三次无效', () => {
  const hero = createHero(100, 300);
  simulate(hero, idle, 90);
  hero.jumpHeld = false;
  simulate(hero, run({jump: true}), 4);
  simulate(hero, idle, 6);
  const beforeDouble = hero.y;
  hero.jumpHeld = false;
  simulate(hero, run({jump: true}), 4);
  assert.ok(hero.y < beforeDouble, '二段跳应继续上升');
  hero.vy = 0;
  hero.jumpHeld = false;
  simulate(hero, run({jump: true}), 2);
  assert.ok(hero.vy >= 0, '第三段跳不应再给向上速度');
});

test('落地后跳跃次数会重置', () => {
  const hero = createHero(100, 300);
  simulate(hero, idle, 90);
  assert.equal(hero.jumps, 0);
  assert.equal(hero.onGround, true);
});

test('水平移动会被平台侧面挡住', () => {
  const hero = createHero(400, 400 - HERO.height);
  simulate(hero, run({right: true}), 240);
  assert.ok(hero.x + HERO.width <= 600 + 1, '应停在地面右端的墙前');
});

test('不会穿过地面（60Hz 下不隧穿）', () => {
  const hero = createHero(100, 300);
  hero.vy = 5000;
  simulate(hero, idle, 10);
  assert.ok(hero.y + HERO.height <= 401);
});

test('Level1 原版跳跃轨迹可映射到每帧两个 60Hz native tick', () => {
  const trace = JSON.parse(readFileSync(
    new URL('./fixtures/shanyi-level1-jump-trace.json', import.meta.url), 'utf8'));
  const {worldScalePixelsPerUnit: scale, worldStepSeconds, levelStageFrameRate} = trace.sourcePhysics;
  const ticksPerFlashFrame = TICK_HZ / levelStageFrameRate;
  const worldTimeScale = worldStepSeconds * levelStageFrameRate;
  const target = trace.samples.filter(([frame]) =>
    frame >= trace.fitWindow.firstFrame && frame <= trace.fitWindow.lastFrame);
  const floor = [{x: -1000, y: trace.samples[0][1] + HERO.height, w: 5000, h: 100}];
  const candidates = [];

  for (let inputOffset = 0; inputOffset <= 3; inputOffset++) {
    for (let alignment = -1; alignment <= 1; alignment++) {
      const hero = createHero(65, trace.samples[0][1]);
      hero.onGround = true;
      const byFrame = new Map([[trace.samples[0][0], {...hero}]]);
      for (let frame = trace.samples[0][0] + 1; frame <= trace.fitWindow.lastFrame + 1; frame++) {
        const jump = frame >= trace.input.requestedDownFrame + inputOffset &&
          frame <= trace.input.observedReleaseFrame;
        for (let tick = 0; tick < ticksPerFlashFrame; tick++) {
          stepHero(hero, floor, run({jump}), DT);
        }
        byFrame.set(frame, {...hero});
      }
      const predictedMotionOnsetFrame = [...byFrame.entries()].find(([frame, state]) =>
        frame > trace.samples[0][0] && state.y < trace.samples[0][1] - 0.001)?.[0] ?? null;
      const errors = target.map(([frame, y, vy]) => {
        const predicted = byFrame.get(frame + alignment);
        if (!predicted) return {y: Infinity, vy: Infinity};
        return {y: Math.abs(predicted.y - y), vy: Math.abs(predicted.vy / worldTimeScale - vy * scale)};
      });
      candidates.push({inputOffset, alignment, predictedMotionOnsetFrame,
        onsetFrameError: Math.abs(predictedMotionOnsetFrame - trace.input.observedMotionOnsetFrame),
        meanY: errors.reduce((sum, error) => sum + error.y, 0) / errors.length,
        maxY: Math.max(...errors.map(error => error.y)),
        meanVy: errors.reduce((sum, error) => sum + error.vy, 0) / errors.length,
      });
    }
  }

  const best = candidates.sort((a, b) =>
    a.onsetFrameError - b.onsetFrameError || a.meanY - b.meanY)[0];
  console.log('[shanyi-jump-fit]', JSON.stringify(best));
  assert.ok(best.onsetFrameError === 0 && best.meanY <= 1.5 &&
    best.maxY <= 3 && best.meanVy <= 3,
    `best jump frame alignment ${JSON.stringify(best)} exceeds trace-fit tolerance`);
});

test('Level1 空中松键制动轨迹可复现', () => {
  const trace = JSON.parse(readFileSync(
    new URL('./fixtures/shanyi-level1-air-brake-trace.json', import.meta.url), 'utf8'));
  const {worldScalePixelsPerUnit: scale, worldStepSeconds, levelStageFrameRate} = trace.sourcePhysics;
  const worldTimeScale = worldStepSeconds * levelStageFrameRate;
  const first = trace.samples[0];
  const hero = createHero(first.x, first.y);
  hero.jumps = 1;
  hero.onGround = false;
  hero.vx = first.vx * scale * worldTimeScale;
  hero.vy = first.vy * scale;
  const floor = [{x: -1000, y: 400, w: 5000, h: 100}];
  const byFrame = new Map([[first.frame, {...hero}]]);
  for (let frame = first.frame + 1; frame <= trace.fitWindow.lastFrame; frame++) {
    for (let tick = 0; tick < TICK_HZ / levelStageFrameRate; tick++) {
      stepHero(hero, floor, idle, DT);
    }
    byFrame.set(frame, {...hero});
  }
  const errors = trace.samples.slice(1).map(sample => {
    const predicted = byFrame.get(sample.frame);
    return {
      x: Math.abs(predicted.x - sample.x),
      vx: Math.abs(predicted.vx / worldTimeScale - sample.vx * scale),
    };
  });
  const result = {
    meanX: errors.reduce((sum, error) => sum + error.x, 0) / errors.length,
    maxX: Math.max(...errors.map(error => error.x)),
    meanVx: errors.reduce((sum, error) => sum + error.vx, 0) / errors.length,
  };
  console.log('[shanyi-air-brake-fit]', JSON.stringify(result));
  assert.ok(result.meanX <= 0.2 && result.maxX <= 0.5 && result.meanVx <= 0.5,
    `air-brake residual ${JSON.stringify(result)} exceeds tolerance`);
});


test('Level1 跳跃落地后的地面制动轨迹可复现', () => {
  const trace = JSON.parse(readFileSync(
    new URL('./fixtures/shanyi-level1-jump-brake-trace.json', import.meta.url), 'utf8'));
  const {worldScalePixelsPerUnit: scale, worldStepSeconds, levelStageFrameRate} = trace.sourcePhysics;
  const worldTimeScale = worldStepSeconds * levelStageFrameRate;
  const first = trace.samples[0];
  const hero = createHero(first.x, first.y);
  hero.onGround = true;
  hero.vx = first.vx * scale * worldTimeScale;
  const floor = [{x: -1000, y: first.y + HERO.height, w: 5000, h: 100}];
  const byFrame = new Map([[first.frame, {...hero}]]);

  for (let frame = first.frame + 1; frame <= trace.fitWindow.lastFrame; frame++) {
    for (let tick = 0; tick < TICK_HZ / levelStageFrameRate; tick++) {
      stepHero(hero, floor, idle, DT);
    }
    byFrame.set(frame, {...hero});
  }

  const errors = trace.samples.map(sample => {
    const predicted = byFrame.get(sample.frame);
    return {
      x: Math.abs(predicted.x - sample.x),
      vx: Math.abs(predicted.vx / worldTimeScale - sample.vx * scale),
    };
  });
  const result = {
    meanX: errors.reduce((sum, error) => sum + error.x, 0) / errors.length,
    maxX: Math.max(...errors.map(error => error.x)),
    meanVx: errors.reduce((sum, error) => sum + error.vx, 0) / errors.length,
  };
  console.log('[shanyi-jump-brake-fit]', JSON.stringify(result));
  assert.ok(first.vx < 1 && trace.input.landingFrame < trace.fitWindow.firstFrame &&
    trace.input.runUpFrame < trace.input.landingFrame &&
    result.meanX <= 0.15 && result.maxX <= 0.25 && result.meanVx <= 0.1,
    `post-landing brake residual ${JSON.stringify(result)} exceeds tolerance`);
});

test('Level1 松键制动轨迹可映射到每帧两个 60Hz native tick', () => {
  const trace = JSON.parse(readFileSync(
    new URL('./fixtures/shanyi-level1-brake-trace.json', import.meta.url), 'utf8'));
  const {worldScalePixelsPerUnit: scale, worldStepSeconds, levelStageFrameRate} = trace.sourcePhysics;
  const ticksPerFlashFrame = TICK_HZ / levelStageFrameRate;
  const worldTimeScale = worldStepSeconds * levelStageFrameRate;
  const firstBrakeFrame = trace.samples.find(sample => sample.frame === 11);
  const target = trace.samples.filter(sample =>
    sample.frame >= 12 && sample.frame <= trace.fitWindow.lastFrame);
  const floor = [{x: -1000, y: trace.samples[0].y + HERO.height, w: 5000, h: 100}];
  const hero = createHero(firstBrakeFrame.x, firstBrakeFrame.y);
  hero.onGround = true;
  hero.vx = firstBrakeFrame.vx * scale * worldTimeScale;
  const byFrame = new Map([[firstBrakeFrame.frame, {...hero}]]);
  for (let frame = firstBrakeFrame.frame + 1; frame <= trace.fitWindow.lastFrame; frame++) {
    for (let tick = 0; tick < ticksPerFlashFrame; tick++) {
      stepHero(hero, floor, idle, DT);
    }
    byFrame.set(frame, {...hero});
  }
  const errors = target.map(sample => {
    const predicted = byFrame.get(sample.frame);
    return {
      x: Math.abs(predicted.x - sample.x),
      vx: Math.abs(predicted.vx / worldTimeScale - sample.vx * scale),
    };
  });
  const result = {
    meanX: errors.reduce((sum, error) => sum + error.x, 0) / errors.length,
    maxX: Math.max(...errors.map(error => error.x)),
    meanVx: errors.reduce((sum, error) => sum + error.vx, 0) / errors.length,
  };
  console.log('[shanyi-brake-fit]', JSON.stringify(result));
  assert.ok(result.meanX <= 0.15 && result.maxX <= 0.25 && result.meanVx <= 0.1,
    `brake trace residual ${JSON.stringify(result)} exceeds tolerance`);
});


test('Level1 普通右移轨迹可映射到每帧两个 60Hz native tick', () => {
  const trace = JSON.parse(readFileSync(
    new URL('./fixtures/shanyi-level1-d-trace.json', import.meta.url), 'utf8'));
  const {worldScalePixelsPerUnit: scale, worldStepSeconds, levelStageFrameRate} = trace.sourcePhysics;
  const ticksPerFlashFrame = TICK_HZ / levelStageFrameRate;
  const worldTimeScale = worldStepSeconds * levelStageFrameRate;
  const target = trace.samples.filter(sample =>
    sample.frame >= trace.fitWindow.firstFrame && sample.frame <= trace.fitWindow.lastFrame);
  const floor = [{x: -1000, y: trace.samples[0].y + HERO.height, w: 5000, h: 100}];
  const candidates = [];

  for (let inputOffset = 0; inputOffset <= 3; inputOffset++) {
    for (let alignment = -1; alignment <= 1; alignment++) {
      const hero = createHero(trace.samples[0].x, trace.samples[0].y);
      hero.onGround = true;
      const byFrame = new Map([[trace.samples[0].frame, {...hero}]]);
      const lastFrame = trace.fitWindow.lastFrame + 1;
      for (let frame = trace.samples[0].frame + 1; frame <= lastFrame; frame++) {
        const right = frame >= trace.input.requestedDownFrame + inputOffset &&
          frame <= trace.input.requestedReleaseFrame;
        for (let tick = 0; tick < ticksPerFlashFrame; tick++) {
          stepHero(hero, floor, run({right}), DT);
        }
        byFrame.set(frame, {...hero});
      }

      const predictedMotionOnsetFrame = [...byFrame.entries()].find(([frame, state]) =>
        frame > trace.samples[0].frame && state.x > trace.samples[0].x + 0.001)?.[0] ?? null;
      const errors = target.map(sample => {
        const predicted = byFrame.get(sample.frame + alignment);
        if (!predicted) return {x: Infinity, vx: Infinity};
        return {
          x: Math.abs(predicted.x - sample.x),
          vx: Math.abs(predicted.vx / worldTimeScale - sample.vx * scale),
        };
      });
      candidates.push({inputOffset, alignment,
        predictedMotionOnsetFrame,
        onsetFrameError: Math.abs(predictedMotionOnsetFrame - trace.input.observedMotionOnsetFrame),
        meanX: errors.reduce((sum, e) => sum + e.x, 0) / errors.length,
        maxX: Math.max(...errors.map(e => e.x)),
        meanVx: errors.reduce((sum, e) => sum + e.vx, 0) / errors.length,
      });
    }
  }

  const best = candidates.sort((a, b) =>
    a.onsetFrameError - b.onsetFrameError || a.meanX - b.meanX)[0];
  console.log('[shanyi-trace-fit]', JSON.stringify(best));
  assert.ok(best.onsetFrameError === 0 && best.meanX <= 1.5 &&
    best.maxX <= 2 && best.meanVx <= 2.5,
    `best frame alignment ${JSON.stringify(best)} exceeds trace-fit tolerance`);
});
