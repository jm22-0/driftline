import { beforeAll, describe, expect, it } from 'vitest';
import { type InputFrame, createInputFrame } from '../../src/core/input';
import { FIXED_DT } from '../../src/core/loop';
import { Rng } from '../../src/core/rng';
import { Course } from '../../src/game/course';
import type { GroundHit, GroundQuery } from '../../src/game/groundQuery';
import { Physics, initPhysics } from '../../src/game/physics';
import { createPitLane } from '../../src/game/pitLane';
import { RacingPilot } from '../../src/game/racingPilot';
import { generateTrack } from '../../src/game/trackLayout';
import { CAR, TRACK } from '../../src/game/tuning';
import { Vehicle } from '../../src/game/vehicle';

/*
 * `Vehicle.bumpSpeed`:车撞车的音效信号。
 *
 * 第一版拿「一步之内水平速度变了多少」直接和 0.6 m/s 比,结果一辆车自己跑也会响 ——
 * 高速甩尾、颠簸时光是自己的轮胎力一步就能到 1.4 m/s,而两车以 1 m/s 追尾只有 0.6,
 * 调阈值分不开。
 */

const flatGround: GroundQuery = {
  sample(_x: number, _z: number, out: GroundHit): void {
    out.height = 0;
    out.normalX = 0;
    out.normalY = 1;
    out.normalZ = 0;
    out.lateral = 0;
    out.arc = 0;
    out.segment = 0;
    out.onTrack = true;
    out.tangentX = 0;
    out.tangentZ = 1;
    out.wallLeft = Number.NEGATIVE_INFINITY;
    out.wallRight = Number.POSITIVE_INFINITY;
  },
};

beforeAll(async () => {
  await initPhysics();
});

describe('只有一辆车', () => {
  it('在真赛道上怎么开都不报:极限过弯、甩尾、冲上路肩、腾空、两种墙都撞过', () => {
    let hardestKick = 0;
    let slides = 0;
    let shoulder = 0;
    let airborne = 0;
    let concrete = 0;
    let tires = 0;
    for (const seed of [1, 7, 42, 135, 207, 235, 11, 9, 35, 66]) {
      const rng = new Rng(seed);
      const layout = generateTrack(rng.fork());
      const pit = createPitLane(layout, layout.halfWidth + TRACK.shoulderWidth);
      const course = new Course(layout, rng.fork(), pit);
      const start = layout.samples[0];
      if (start === undefined) {
        throw new Error('测试赛道没有采样点');
      }
      const car = new Vehicle(course, new Physics());
      car.reset(start.x, start.z, Math.atan2(start.tangentX, start.tangentZ));
      const pilot = new RacingPilot(layout);
      const input = createInputFrame();
      let bumps = 0;
      for (let i = 0; i < 60 * 60; i++) {
        pilot.drive(car, input, []);
        // 每 10 秒满油满舵甩 1.5 秒,左右轮着来:会甩出去,冲上路肩和撞墙都靠它。
        const phase = i % 600;
        // 车损调重以后不修的话,后半程开不快,下面那些狠的工况就都没有了。
        if (phase === 0) car.condition.reset();
        if (phase > 300 && phase < 390) {
          input.throttle = 1;
          input.airBrake = 0;
          input.steer = i % 1200 < 600 ? 1 : -1;
        }
        const { x, z } = car.velocity;
        car.update(input, FIXED_DT);
        // 真翻了,车壳砸在地上报撞击是对的;这里守的是四轮着地时不误报。
        bumps += car.bumpSpeed > 0 && !car.tumbling ? 1 : 0;

        if (car.wallNormalSpeed > 0) {
          concrete += car.wallSoft ? 0 : 1;
          tires += car.wallSoft ? 1 : 0;
        } else if (car.wallTangentSpeed === 0) {
          hardestKick = Math.max(hardestKick, Math.hypot(car.velocity.x - x, car.velocity.z - z));
        }
        slides += Math.abs(car.lateralSpeed) > 4 ? 1 : 0;
        shoulder += !car.inPit && Math.abs(car.lateral) > layout.halfWidth + CAR.halfWidth ? 1 : 0;
        airborne += car.grounded ? 0 : 1;
      }
      expect(bumps, `seed ${String(seed)}`).toBe(0);
    }
    // 下面这些工况一样都不能少,少了上面那个 0 就没有意义。
    expect(hardestKick).toBeGreaterThan(0.6);
    expect(slides).toBeGreaterThan(60);
    expect(shoulder).toBeGreaterThan(60);
    expect(airborne).toBeGreaterThan(20);
    expect(concrete).toBeGreaterThan(20);
    expect(tires).toBeGreaterThan(5);
  });
});

interface Pair {
  a: Vehicle;
  b: Vehicle;
  inputA: InputFrame;
  inputB: InputFrame;
  step: () => void;
}

/** 平地上两辆车共用一个物理世界,`b` 在原点。 */
function pair(ax: number, az: number, yawB = 0): Pair {
  const physics = new Physics();
  const a = new Vehicle(flatGround, physics);
  const b = new Vehicle(flatGround, physics);
  a.reset(ax, az, 0);
  b.reset(0, 0, yawB);
  const inputA = createInputFrame();
  const inputB = createInputFrame();
  const step = (): void => {
    a.applyForces(inputA, FIXED_DT);
    b.applyForces(inputB, FIXED_DT);
    physics.step();
    a.readState(FIXED_DT);
    b.readState(FIXED_DT);
  };
  return { a, b, inputA, inputB, step };
}

/** `a` 从后面 `runUp` 米处全油门撞上停着的 `b`,返回撞前那一步的车速和两边报的数。 */
function ram(runUp: number, yawB: number): { closing: number; bumpA: number; bumpB: number } {
  const reachB = yawB === 0 ? CAR.bodyLength / 2 : CAR.bodyWidth / 2;
  const { a, b, inputA, step } = pair(0, -CAR.bodyLength / 2 - reachB - runUp, yawB);
  inputA.throttle = 1;
  for (let i = 0; i < 60 * 10; i++) {
    const closing = a.groundSpeed;
    step();
    if (a.bumpSpeed > 0) {
      return { closing, bumpA: a.bumpSpeed, bumpB: b.bumpSpeed };
    }
  }
  throw new Error('没撞上');
}

describe('两辆车', () => {
  for (const [name, yawB] of [
    ['追尾', 0],
    ['T 字侧撞', Math.PI / 2],
  ] as const) {
    it(`${name}:两边都报,数值就是动量守恒该给的那么多,撞得越重越大`, () => {
      let last = 0;
      for (const runUp of [1, 5, 20, 80]) {
        const { closing, bumpA, bumpB } = ram(runUp, yawB);
        // 两车一样重,正碰时各自的速度变化 = 闭合速度 × (1 + 弹性) / 2。
        const expected = (closing * (1 + CAR.collisionRestitution)) / 2;
        expect(bumpA / expected, `助跑 ${String(runUp)} 米`).toBeGreaterThan(0.9);
        expect(bumpA / expected, `助跑 ${String(runUp)} 米`).toBeLessThan(1.1);
        expect(bumpB).toBeCloseTo(bumpA, 2);
        expect(bumpA).toBeGreaterThan(last);
        last = bumpA;
      }
      expect(last).toBeGreaterThan(10);
    });
  }

  it('车撞车也坏车:撞的那辆坏车头,挨撞的按被撞的那一面记', () => {
    for (const [yawB, hit] of [
      [0, 'rear'],
      // 车头朝 +X 时驾驶员的左手边是 -Z,正是撞过来的那一侧。
      [Math.PI / 2, 'left'],
      [-Math.PI / 2, 'right'],
    ] as const) {
      const reachB = yawB === 0 ? CAR.bodyLength / 2 : CAR.bodyWidth / 2;
      const { a, b, inputA, step } = pair(0, -CAR.bodyLength / 2 - reachB - 40, yawB);
      inputA.throttle = 1;
      for (let i = 0; i < 60 * 10 && a.bumpSpeed === 0; i++) {
        step();
      }
      expect(a.condition.zones.front, hit).toBeGreaterThan(0.2);
      expect(a.condition.zones.rear, hit).toBe(0);
      expect(b.condition.zones[hit], hit).toBeGreaterThan(0.2);
      expect(b.condition.zones[hit], hit).toBeGreaterThan(0.9 * b.condition.damage);
    }
  });

  it('顶着前车一直推,只在刚碰上时报,不会每一步都报', () => {
    const { a, b, inputA, inputB, step } = pair(0, -CAR.bodyLength - 2);
    inputA.throttle = 1;
    inputB.airBrake = 0.3;
    let bumps = 0;
    let touching = 0;
    for (let i = 0; i < 60 * 5; i++) {
      step();
      bumps += a.bumpSpeed > 0 ? 1 : 0;
      touching += Math.abs(b.position.z - a.position.z) < CAR.bodyLength + 0.02 ? 1 : 0;
    }
    expect(touching).toBeGreaterThan(200);
    expect(bumps).toBeGreaterThan(0);
    expect(bumps).toBeLessThanOrEqual(3);
  });

  it('并排互相打方向挤过去会报,之后贴在一起不会每一步都报', () => {
    const { a, b, inputA, inputB, step } = pair(-CAR.bodyWidth - 1, 0);
    inputA.throttle = 1;
    inputB.throttle = 1;
    let bumps = 0;
    let touching = 0;
    for (let i = 0; i < 60 * 6; i++) {
      // 直着跑 2 秒再打方向。yaw 为 0 时驾驶员的右手边是 -X。
      const steer = i < 120 ? 0 : 0.6;
      inputA.steer = -steer;
      inputB.steer = steer;
      step();
      bumps += a.bumpSpeed > 0 ? 1 : 0;
      touching += Math.abs(b.position.x - a.position.x) < CAR.bodyWidth + 0.05 ? 1 : 0;
    }
    expect(touching).toBeGreaterThan(100);
    expect(bumps).toBeGreaterThan(0);
    expect(bumps).toBeLessThanOrEqual(5);
  });

  it('同样的输入跑两遍,每一步报的数都一样', () => {
    const run = (): number[] => {
      const { a, b, inputA, inputB, step } = pair(0.6, -CAR.bodyLength - 6, 0.4);
      const out: number[] = [];
      inputA.throttle = 1;
      for (let i = 0; i < 60 * 5; i++) {
        inputB.steer = i > 90 ? 1 : 0;
        inputB.throttle = i > 90 ? 1 : 0;
        step();
        out.push(a.bumpSpeed, b.bumpSpeed);
      }
      return out;
    };
    const first = run();
    expect(Math.max(...first)).toBeGreaterThan(CAR.bumpThreshold);
    expect(run()).toEqual(first);
  });

  it('reset() 清零', () => {
    const { a, inputA, step } = pair(0, -CAR.bodyLength - 5);
    inputA.throttle = 1;
    for (let i = 0; i < 600 && a.bumpSpeed === 0; i++) {
      step();
    }
    expect(a.bumpSpeed).toBeGreaterThan(0);
    a.reset(0, -50, 0);
    expect(a.bumpSpeed).toBe(0);
  });
});
