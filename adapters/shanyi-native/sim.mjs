/**
 * 闪翼双星：原生固定步长模拟（第一版，不依赖 SWF）。
 *
 * 这一版已拟合 Level1 普通水平移动、单跳、地面制动和 FireMan 碰撞前的空中松键片段；二段跳、fasting、IceMan 飞行、着地碰撞瞬间及其他交互仍是临时近似。
 * 设计约束：
 * - 固定 60 Hz，只吃「这一 tick 的输入」，不读 wall clock；
 * - 碰撞体是关卡导出的 AABB 列表；
 * - 跳跃是边沿触发，支持二段跳（原版冰娃能力）。
 */
export const TICK_HZ = 60;
export const DT = 1 / TICK_HZ;

export const HERO = Object.freeze({
  width: 22,
  height: 34,
  // Normal run, gravity, and jump speed are Level1 native-tick fits.
  // Double-jump speed, max fall, and other branches remain provisional.
  runSpeed: 132.211447,
  // FireMan's Hero body has zero linear damping. Above the source 1.0
  // velocity threshold Hero.as subtracts one Box2D unit per source step;
  // below it, Level1's contact friction produces the measured slow decay.
  groundBrakePerNativeTick: 45,
  friction: 83.656436,
  groundBrakeThreshold: 90,
  airBrakePerNativeTick: 6.75,
  airBrakeThreshold: 18,
  airBrakeStopThreshold: 4.5,
  gravity: 540,
  maxFall: 1200,
  jumpSpeed: 267.75,
  doubleJumpSpeed: 560,
});

export function createHero(x, y) {
  return {x, y, vx: 0, vy: 0, w: HERO.width, h: HERO.height,
    onGround: false, jumps: 0, facing: 1, jumpHeld: false,
    groundBrakeTicks: 0, groundBrakeHighThisFrame: false,
    airBrakeTicks: 0};
}

const overlaps = (a, b) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

function moveAxis(hero, solids, dx, dy) {
  hero.x += dx;
  for (const solid of solids) {
    if (!overlaps(hero, solid)) continue;
    if (dx > 0) hero.x = solid.x - hero.w;
    else if (dx < 0) hero.x = solid.x + solid.w;
    hero.vx = 0;
  }
  hero.y += dy;
  hero.onGround = false;
  for (const solid of solids) {
    if (!overlaps(hero, solid)) continue;
    if (dy > 0) {
      hero.y = solid.y - hero.h;
      hero.vy = 0;
      hero.onGround = true;
      hero.jumps = 0;
    } else if (dy < 0) {
      hero.y = solid.y + solid.h;
      hero.vy = 0;
    }
  }
}

/**
 * 箱子推动：英雄水平挤到箱子时把箱子按重叠量顶开，箱子再和地形求解，
 * 顶不动就反过来把英雄挡回去（贴住箱面）。
 */
export function pushBoxes(hero, boxes, solids, fromX) {
  for (const box of boxes) {
    if (!overlaps(hero, box)) continue;
    const dir = hero.x > fromX ? 1 : hero.x < fromX ? -1 : 0;
    if (!dir) continue;
    const overlap = dir > 0
      ? hero.x + hero.w - box.x
      : box.x + box.w - hero.x;
    if (overlap <= 0) continue;
    const nextX = box.x + dir * overlap;
    const moved = {...box, x: nextX};
    const blocked = solids.some(s => overlaps(moved, s)) || boxes.some(b => b !== box && overlaps(moved, b));
    if (blocked) {
      hero.x = dir > 0 ? box.x - hero.w : box.x + box.w;
      hero.vx = 0;
    } else {
      box.x = nextX;
    }
  }
}

export function stepHero(hero, solids, input, dt = DT, boxes = null) {
  const axis = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  if (axis) {
    hero.facing = axis;
    hero.vx = axis * HERO.runSpeed;
    hero.groundBrakeTicks = 0;
    hero.groundBrakeHighThisFrame = false;
    hero.airBrakeTicks = 0;
  } else if (hero.onGround) {
    hero.airBrakeTicks = 0;
    hero.groundBrakeTicks += 1;
    if (hero.groundBrakeTicks % 2 === 1) {
      hero.groundBrakeHighThisFrame = Math.abs(hero.vx) >= HERO.groundBrakeThreshold;
      if (hero.groundBrakeHighThisFrame) {
        const drop = HERO.groundBrakePerNativeTick * 2;
        hero.vx = Math.abs(hero.vx) <= drop ? 0 : hero.vx - Math.sign(hero.vx) * drop;
      } else {
        const drop = HERO.friction * dt;
        hero.vx = Math.abs(hero.vx) <= drop ? 0 : hero.vx - Math.sign(hero.vx) * drop;
      }
    } else {
      if (!hero.groundBrakeHighThisFrame) {
        const drop = HERO.friction * dt;
        hero.vx = Math.abs(hero.vx) <= drop ? 0 : hero.vx - Math.sign(hero.vx) * drop;
      }
      hero.groundBrakeHighThisFrame = false;
    }
  }

  const jumpPressed = input.jump && !hero.jumpHeld;
  hero.jumpHeld = Boolean(input.jump);
  if (jumpPressed) {
    if (hero.onGround || hero.jumps === 0) {
      hero.vy = -HERO.jumpSpeed;
      hero.jumps = 1;
      hero.onGround = false;
    } else if (hero.jumps === 1) {
      hero.vy = -HERO.doubleJumpSpeed;
      hero.jumps = 2;
    }
  }

  if (!axis && !hero.onGround && hero.jumps > 0) {
    hero.airBrakeTicks += 1;
    if (hero.airBrakeTicks % 2 === 1) {
      const speed = Math.abs(hero.vx);
      const drop = HERO.airBrakePerNativeTick * 2;
      if (speed > HERO.airBrakeThreshold) {
        hero.vx = hero.vx - Math.sign(hero.vx) * drop;
        if (Math.abs(hero.vx) <= HERO.airBrakeStopThreshold) hero.vx = 0;
      }
    }
  } else if (hero.onGround) {
    hero.airBrakeTicks = 0;
  }

  hero.vy = Math.min(HERO.maxFall, hero.vy + HERO.gravity * dt);
  const beforeX = hero.x;
  moveAxis(hero, solids, hero.vx * dt, 0);
  if (boxes) pushBoxes(hero, boxes, solids, beforeX);
  moveAxis(hero, solids, 0, hero.vy * dt);
  return hero;
}
