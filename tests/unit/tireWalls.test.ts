import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { Rng } from '../../src/core/rng';
import { cornerOutsideSide } from '../../src/game/corners';
import { Course } from '../../src/game/course';
import { createGroundHit } from '../../src/game/groundQuery';
import { Physics, initPhysics } from '../../src/game/physics';
import { createPitLane, pitRowIndex } from '../../src/game/pitLane';
import { generateTrack } from '../../src/game/trackLayout';
import { TIRE_WALL, TRACK } from '../../src/game/tuning';
import { Vehicle } from '../../src/game/vehicle';
import { createTireWalls } from '../../src/gfx/tireWalls';

/*
 * 轮胎墙(HANDOFF 第八十五节):弯道外侧、混凝土墙里面,吸能。
 */
const SEEDS = [42, 7, 135, 1337];

function build(seed: number): Course {
  const rng = new Rng(seed);
  const layout = generateTrack(rng.fork());
  const pit = createPitLane(layout, layout.halfWidth + TRACK.shoulderWidth);
  return new Course(layout, rng.fork(), pit);
}

/** 第 `row` 行中点、横向 `lateral` 处的世界坐标。`Course` 的横向正方向是 (-tz, tx)。 */
function at(course: Course, row: number, lateral: number): { x: number; z: number } {
  const a = course.layout.samples[row];
  const b = course.layout.samples[(row + 1) % course.layout.samples.length];
  if (a === undefined || b === undefined) {
    throw new Error('采样点缺失');
  }
  const x = (a.x + b.x) / 2;
  const z = (a.z + b.z) / 2;
  return { x: x - a.tangentZ * lateral, z: z + a.tangentX * lateral };
}

describe('轮胎墙的位置', () => {
  it('只在弯道外侧,维修道那几行的正侧不放', () => {
    for (const seed of SEEDS) {
      const course = build(seed);
      const outside = cornerOutsideSide(course);
      let rows = 0;
      course.tireWalls.forEach((side, row) => {
        if (side === 0) {
          return;
        }
        rows++;
        expect(side, `seed ${String(seed)} row ${String(row)}`).toBe(outside[row]);
        if (side === 1 && course.pit !== null) {
          expect(pitRowIndex(course.pit, row)).toBeLessThan(0);
        }
      });
      expect(rows, `seed ${String(seed)}`).toBeGreaterThan(0);
    }
  });

  it('碰撞墙面跟着往里挪出轮胎的厚度,直道上的墙一点没动', () => {
    const hit = createGroundHit();
    for (const seed of SEEDS) {
      const course = build(seed);
      const plan = course.tireWalls;
      const n = plan.length;
      for (let row = 0; row < n; row++) {
        // 只看前后都一样的行,楔形头尾单独测。
        if (plan[row] !== plan[(row + 1) % n] || plan[row] !== plan[(row + 2) % n] || plan[row] !== plan[(row - 1 + n) % n]) {
          continue;
        }
        const { x, z } = at(course, row, 0);
        course.sample(x, z, hit);
        if (hit.segment !== row) {
          continue;
        }
        const side = plan[row];
        if (side === -1) {
          expect(hit.wallLeft).toBeCloseTo(-course.outerHalfWidth + TIRE_WALL.depth, 6);
          expect(hit.softLeft).toBe(true);
        } else if (side === 0) {
          expect(hit.wallLeft).toBe(-course.outerHalfWidth);
          expect(hit.softLeft).toBe(false);
          expect(hit.softRight).toBe(false);
        }
      }
    }
  });

  it('画出来的每一摞轮胎都在物理墙面外面 —— 不会有「穿过去的轮胎」', () => {
    const hit = createGroundHit();
    for (const seed of SEEDS) {
      const course = build(seed);
      const mesh = createTireWalls(course);
      expect(mesh).not.toBeNull();
      if (mesh === null) {
        continue;
      }
      const m = mesh.instanceMatrix.array;
      for (let i = 0; i < mesh.count; i++) {
        const x = m[i * 16 + 12] ?? 0;
        const z = m[i * 16 + 14] ?? 0;
        course.sample(x, z, hit);
        const lateral = hit.lateral;
        // 胎心离碰撞边界不超过一个胎半径:胎在边界外侧,不伸进车能到的走廊。
        expect(lateral < 0 ? lateral - hit.wallLeft : hit.wallRight - lateral).toBeLessThan(0.31);
        expect(Math.abs(lateral) + 0.3).toBeLessThanOrEqual(course.outerHalfWidth + 0.05);
      }
    }
  });
});

describe('撞轮胎墙和撞混凝土墙', () => {
  beforeAll(async () => {
    await initPhysics();
  });

  /**
   * 离墙 12 米、斜 18° 全油门冲向第 `row` 行的 `side` 侧墙,返回撞上之后 0.5 秒的速度。
   * 两次撞击的起点、角度、油门完全相同,只有墙不同。
   */
  function crash(course: Course, row: number, side: -1 | 1): { after: number; impact: number } {
    const car = new Vehicle(course, new Physics());
    const a = course.layout.samples[row];
    if (a === undefined) {
      throw new Error('采样点缺失');
    }
    const startRow = (row - 7 + course.layout.samples.length) % course.layout.samples.length;
    const { x, z } = at(course, startRow, side * (course.outerHalfWidth - TIRE_WALL.depth - 12));
    const along = Math.atan2(a.tangentX, a.tangentZ);
    // 车头朝 Course 横向 `side` 一侧偏:yaw 加 δ 时车头朝横向负方向转。
    car.reset(x, z, along - side * 0.31);
    const input = createInputFrame();
    input.throttle = 1;
    let impact = 0;
    let after = -1;
    let sinceHit = -1;
    for (let i = 0; i < 600 && after < 0; i++) {
      car.update(input, 1 / 60);
      if (car.wallNormalSpeed > 1 && sinceHit < 0) {
        impact = car.wallNormalSpeed;
        sinceHit = 0;
        input.throttle = 0;
      }
      if (sinceHit >= 0 && ++sinceHit >= 30) {
        after = car.groundSpeed;
      }
    }
    expect(impact, '必须真的撞上墙').toBeGreaterThan(1);
    return { after, impact };
  }

  it('同样的角度和速度,撞轮胎墙之后剩下的速度明显更少(被兜住)', () => {
    const course = build(42);
    const plan = course.tireWalls;
    const n = plan.length;
    let soft = -1;
    let hard = -1;
    for (let row = 2; row < n - 2 && (soft < 0 || hard < 0); row++) {
      const run = [-2, -1, 0, 1, 2].map((k) => plan[(row + k + n) % n]);
      if (soft < 0 && run.every((s) => s === -1)) {
        soft = row;
      }
      if (hard < 0 && run.every((s) => s === 0) && cornerOutsideSide(course)[row] === 0) {
        hard = row;
      }
    }
    expect(soft).toBeGreaterThan(0);
    expect(hard).toBeGreaterThan(0);
    const tires = crash(course, soft, -1);
    const concrete = crash(course, hard, -1);
    // 撞击本身差不多硬(同样的起点和油门),否则比较没有意义。
    expect(Math.abs(tires.impact - concrete.impact)).toBeLessThan(concrete.impact * 0.5);
    expect(tires.after).toBeLessThan(concrete.after * 0.85);
  });
});
