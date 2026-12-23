import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { FIXED_DT } from '../../src/core/loop';
import type { GroundHit, GroundQuery } from '../../src/game/groundQuery';
import { Physics, initPhysics } from '../../src/game/physics';
import { Vehicle, wallReach } from '../../src/game/vehicle';

/*
 * 分区损伤在真车上的接线:撞墙方向要换算到车身坐标系,左右符号最容易反,
 * 只测 `CarCondition` 是测不出来的。
 */

const HALF = 10;

/** 沿 +Z 的直走廊。切向 (0,1) 时「右」是 -X,和车头朝 +Z 时驾驶员的右手边一致。 */
function corridor(half: number, soft = false): GroundQuery {
  return {
    sample(x: number, _z: number, out: GroundHit): void {
      out.height = 0;
      out.normalX = 0;
      out.normalY = 1;
      out.normalZ = 0;
      out.lateral = -x;
      out.arc = 0;
      out.segment = 0;
      out.onTrack = true;
      out.tangentX = 0;
      out.tangentZ = 1;
      out.wallLeft = -half;
      out.wallRight = half;
      out.softLeft = soft;
      out.softRight = soft;
    },
  };
}

/**
 * 从贴着墙的位置以给定水平速度撞上去。`side` 是墙在世界 X 的哪边。
 * 直接写刚体速度:靠油门加速拿不到精确的撞击速度和姿态。
 */
function crash(side: -1 | 1, yaw: number, vx: number, vz: number, soft = false): Vehicle {
  const physics = new Physics();
  const car = new Vehicle(corridor(HALF, soft), physics);
  const noseToWall = side * Math.sin(yaw);
  car.reset(side * (HALF - wallReach(noseToWall) - 0.05), 0, yaw);
  const { body } = car as unknown as { body: Parameters<Physics['setVelocity']>[0] };
  physics.setVelocity(body, vx, 0, vz, 0, 0, 0);
  const input = createInputFrame();
  for (let i = 0; i < 30 && car.condition.damage === 0; i++) {
    car.update(input, FIXED_DT);
  }
  return car;
}

beforeAll(async () => {
  await initPhysics();
});

describe('撞墙的分区', () => {
  const v = 20;
  const d = v * Math.SQRT1_2;

  it('正前、正后、左、右各进各的区', () => {
    const cases = [
      ['front', crash(-1, -Math.PI / 2, -v, 0)],
      ['rear', crash(-1, Math.PI / 2, -v, 0)],
      ['right', crash(-1, 0, -v, 0)],
      ['left', crash(1, 0, v, 0)],
    ] as const;
    for (const [zone, car] of cases) {
      expect(car.condition.zones[zone], zone).toBeGreaterThan(0.4);
      expect(car.condition.zones[zone], zone).toBeGreaterThan(0.9 * car.condition.damage);
    }
  });

  it('斜 45 度:车头和那一侧各一半', () => {
    const right = crash(-1, -Math.PI / 4, -d, d).condition.zones;
    expect(right.front).toBeGreaterThan(0.1);
    expect(right.right / right.front).toBeCloseTo(1, 1);
    expect(right.left + right.rear).toBe(0);
    const left = crash(1, Math.PI / 4, d, d).condition.zones;
    expect(left.front).toBeGreaterThan(0.1);
    expect(left.left / left.front).toBeCloseTo(1, 1);
    expect(left.right + left.rear).toBe(0);
  });

  it('轮胎墙打对折', () => {
    const hard = crash(-1, -Math.PI / 2, -v, 0).condition.zones.front;
    const soft = crash(-1, -Math.PI / 2, -v, 0, true).condition.zones.front;
    expect(soft / hard).toBeCloseTo(0.5, 1);
  });

  it('贴墙轻蹭不坏车', () => {
    expect(crash(-1, 0, -2, 20).condition.damage).toBe(0);
  });
});

describe('撞到最烂', () => {
  it('仍然开得动:满油门 20 秒超过 10 m/s', () => {
    for (const oneSide of [false, true]) {
      const car = new Vehicle(corridor(1e6), new Physics());
      Object.assign(car.condition.zones, { front: 1, rear: 1, left: 1, right: oneSide ? 0 : 1 });
      const input = createInputFrame();
      input.throttle = 1;
      for (let i = 0; i < 60 * 20; i++) {
        car.update(input, FIXED_DT);
      }
      expect(car.groundSpeed).toBeGreaterThan(10);
      // 极速也得实打实地掉:完好的车这段能跑到 60 m/s 以上。
      expect(car.groundSpeed).toBeLessThan(55);
    }
  });
});
