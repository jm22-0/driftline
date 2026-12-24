import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { Rng } from '../../src/core/rng';
import { Course } from '../../src/game/course';
import { createGroundHit } from '../../src/game/groundQuery';
import { Physics, initPhysics } from '../../src/game/physics';
import { createPitLane } from '../../src/game/pitLane';
import { generateTrack } from '../../src/game/trackLayout';
import { CAR, TIRE_WALL, TRACK } from '../../src/game/tuning';
import { Vehicle, wallReach } from '../../src/game/vehicle';
import { BodyShape, createBodyGeometry } from '../../src/gfx/carBody';
import { ALL_STYLES } from '../../src/gfx/carStyles';

/*
 * 护墙接触(HANDOFF 第一百零七节):车身占多宽要看朝向。只看半宽的那一版,车头正对着
 * 墙能扎进去一米多。
 */

function build(seed: number): Course {
  const rng = new Rng(seed);
  const layout = generateTrack(rng.fork());
  const pit = createPitLane(layout, layout.halfWidth + TRACK.shoulderWidth);
  return new Course(layout, rng.fork(), pit);
}

/** 车身轮廓的世界坐标越过 `side` 侧**画出来的**墙线多少米,取最深的一点。负 = 没碰到。 */
function deepest(course: Course, edge: Float64Array, car: Vehicle, side: -1 | 1, row: number, inset: number): number {
  const rows = course.layout.samples.length;
  const sin = Math.sin(car.yaw);
  const cos = Math.cos(car.yaw);
  let worst = Number.NEGATIVE_INFINITY;
  for (const [half, along] of CAR.wallOutline) {
    for (const mirror of [-1, 1]) {
      const x = car.position.x + sin * along + cos * half * mirror;
      const z = car.position.z + cos * along - sin * half * mirror;
      let best = Number.POSITIVE_INFINITY;
      let signed = 0;
      for (let k = -3; k <= 3; k++) {
        const a = ((row + k + rows) % rows) * 3;
        const b = ((row + k + 1 + rows) % rows) * 3;
        const ax = edge[a] ?? 0;
        const az = edge[a + 2] ?? 0;
        const dx = (edge[b] ?? 0) - ax;
        const dz = (edge[b + 2] ?? 0) - az;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
        const px = x - ax - dx * t;
        const pz = z - az - dz * t;
        const distance = Math.hypot(px, pz);
        if (distance < best) {
          best = distance;
          signed = distance * Math.sign((pz * dx - px * dz) * side);
        }
      }
      worst = Math.max(worst, signed + inset);
    }
  }
  return worst;
}

describe('撞墙用的车身轮廓', () => {
  it('和墙平行时就是半车宽 —— 贴着墙开的位置不变', () => {
    expect(wallReach(0)).toBe(CAR.halfWidth);
  });

  it.each(Object.keys(ALL_STYLES))('和画出来的车身对得上:任何朝向都不会多空一截,也不会少算(%s)', (name) => {
    const style = ALL_STYLES[name];
    if (style === undefined) throw new Error(name);
    const position = createBodyGeometry(new BodyShape(style)).getAttribute('position');
    for (let deg = -90; deg <= 90; deg += 5) {
      const along = Math.sin((deg * Math.PI) / 180);
      const across = Math.cos((deg * Math.PI) / 180);
      let body = 0;
      for (let i = 0; i < position.count; i++) {
        body = Math.max(body, position.getX(i) * across + position.getZ(i) * along);
      }
      expect(Math.abs(wallReach(along) - body), `${deg}°`).toBeLessThan(0.06);
    }
  });
});

describe('撞上护墙', () => {
  beforeAll(async () => {
    await initPhysics();
  });

  /** 从离墙 6 米处以 `deg` 度全油门冲向墙,每步回调一次;开进维修道就放弃,返回 false。 */
  function ram(course: Course, row: number, side: -1 | 1, deg: number, frames: number, each: (car: Vehicle, i: number) => void): Vehicle | null {
    const s = course.layout.samples[row];
    if (s === undefined) {
      throw new Error('采样点缺失');
    }
    const d = side * (course.outerHalfWidth - 6);
    const car = new Vehicle(course, new Physics());
    car.reset(
      s.x - s.tangentZ * d,
      s.z + s.tangentX * d,
      Math.atan2(s.tangentX, s.tangentZ) - (side * deg * Math.PI) / 180,
    );
    const input = createInputFrame();
    input.throttle = 1;
    for (let i = 0; i < frames; i++) {
      car.update(input, 1 / 60);
      if (car.inPit) {
        return null;
      }
      each(car, i);
    }
    return car;
  }

  it('斜着撞、正着撞,车头都不会穿进墙里', () => {
    const hit = createGroundHit();
    for (const seed of [42, 7]) {
      const course = build(seed);
      const rows = course.layout.samples.length;
      const edges = { left: course.buildEdgeLine(-1), right: course.buildEdgeLine(1) };
      let touched = 0;
      for (const deg of [15, 30, 60, 90]) {
        for (let row = 5; row < rows; row += Math.floor(rows / 10)) {
          for (const side of [-1, 1] as const) {
            ram(course, row, side, deg, 150, (car) => {
              course.sample(car.position.x, car.position.z, hit);
              const soft = side > 0 ? hit.softRight : hit.softLeft;
              const wall = side > 0 ? hit.wallRight : -hit.wallLeft;
              const depth = deepest(
                course,
                side > 0 ? edges.right : edges.left,
                car,
                side,
                hit.segment,
                course.outerHalfWidth - wall,
              );
              if (car.wallNormalSpeed > 0) {
                touched++;
              }
              // 混凝土墙的墙面往后倒 0.18~0.25 米,0.2 以内看不出来;轮胎墙本来就会被压扁。
              // 改之前正撞是 1.2~1.45。
              // 胎现在是真的让车陷进去的(第一百五十六节):让了多深先扣掉,剩下的还是老规矩。
              expect(depth - car.tireDepth, `seed ${seed} 行 ${row} ${deg}°`).toBeLessThan(soft ? 0.35 : 0.2);
              // 不管陷多深,都碰不到胎后面的混凝土。
              if (soft) expect(depth, `seed ${seed} 行 ${row} ${deg}°`).toBeLessThan(hit.tires + 0.2);
            });
          }
        }
      }
      expect(touched, '得真的撞上墙').toBeGreaterThan(100);
      expect(TIRE_WALL.depth).toBeGreaterThan(0.35);
    }
  });

  it('车头顶在墙上之后,倒车倒得出来', () => {
    const course = build(42);
    for (const deg of [30, 60, 90]) {
      for (const side of [-1, 1] as const) {
        const car = ram(course, 60, side, deg, 150, () => undefined);
        expect(car).not.toBeNull();
        if (car === null) {
          continue;
        }
        const from = Math.abs(car.lateral);
        const input = createInputFrame();
        input.reverse = 1;
        for (let i = 0; i < 150; i++) {
          car.update(input, 1 / 60);
        }
        // 2.5 秒里实测离墙 0.9~10 米。改之前 30° 那次反而往墙里多陷了 0.44 米。
        expect(from - Math.abs(car.lateral), `${deg}° side ${side}`).toBeGreaterThan(0.5);
      }
    }
  });
});
