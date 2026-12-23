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
import { CAR, TIRE, TRACK } from '../../src/game/tuning';
import { Vehicle } from '../../src/game/vehicle';

/**
 * 起步与修方向(HANDOFF 第一百零八节)。人类反馈「手感很差,尤其是刚起步的时候
 * 特别飘」,根因是一挡力矩远超后轴抓地,后轮一直空转、没有侧向力。
 *
 * 甩尾那一侧的守卫在 gripFlat.test.ts,两边要一起看。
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

function standing(): { car: Vehicle; input: InputFrame; run: (seconds: number) => void } {
  const car = new Vehicle(flatGround, new Physics());
  car.reset(0, 0, 0);
  const input = createInputFrame();
  const run = (seconds: number): void => {
    for (let i = 0; i < Math.round(seconds / FIXED_DT); i++) {
      car.update(input, FIXED_DT);
    }
  };
  run(1);
  return { car, input, run };
}

/** 后轮滑移率。分母下限和 vehicle.ts 里算轮胎力时用的一样。 */
function rearSlip(car: Vehicle): number {
  const surface = (car.wheelViews[2]?.spin ?? 0) * CAR.wheelRadius;
  return (surface - car.groundSpeed) / Math.max(car.groundSpeed, 2.5);
}

describe('起步不飘', () => {
  it('全油门直线起步,后轮不越过峰值滑移', () => {
    const { car, input } = standing();
    input.throttle = 1;
    let peak = 0;
    for (let i = 0; i < 60 * 4; i++) {
      car.update(input, FIXED_DT);
      peak = Math.max(peak, rearSlip(car));
    }
    expect(peak).toBeGreaterThan(0.03);
    expect(peak).toBeLessThan(TIRE.peakSlipRatio);
  });

  it('全油门点一下方向再松开,车自己停止转向 —— 不会越转越多', () => {
    // 修之前,起步后 2.4~3.1 秒点这一下会转 90~154°(升二挡前后),其他时刻 5~18°。
    for (const at of [1, 1.6, 2.4, 2.6, 2.9, 3.5]) {
      const { car, input, run } = standing();
      input.throttle = 1;
      run(at);
      input.steer = 1;
      run(0.2);
      input.steer = 0;
      const released = car.yaw;
      run(4);
      expect(Math.abs(car.yaw - released) * (180 / Math.PI)).toBeLessThan(15);
      expect(Math.abs(car.yawRate)).toBeLessThan(0.05);
    }
  });

  it('起步就按住满舵也开得走,不会被差速器拖在原地画圈', () => {
    const { car, input, run } = standing();
    input.throttle = 1;
    input.steer = 1;
    run(3);
    expect(car.groundSpeed * 3.6).toBeGreaterThan(25);
  });
});

describe('对手甩出去之后', () => {
  it('头朝外停在维修道入口边上,会倒车掉头,不会拐进维修道', () => {
    const rng = new Rng(135);
    const layout = generateTrack(rng.fork());
    const lane = createPitLane(layout, layout.halfWidth + TRACK.shoulderWidth);
    expect(lane).not.toBeNull();
    const course = new Course(layout, rng.fork(), lane);
    const count = layout.samples.length;
    let tried = 0;
    let entered = 0;
    let moving = 0;
    for (let row = 0; row < count; row += 6) {
      const at = layout.samples[row];
      if (at === undefined) {
        continue;
      }
      const forward = Math.atan2(at.tangentX, at.tangentZ);
      // 维修道在哪一侧,用探针车试出来:放到条带外缘外面一点,看它算不算进了维修道。
      const probe = new Vehicle(course, new Physics());
      const probeOut = layout.halfWidth + TRACK.shoulderWidth + 0.5;
      probe.reset(at.x - at.tangentZ * probeOut, at.z + at.tangentX * probeOut, forward);
      probe.update(createInputFrame(), FIXED_DT);
      if (!probe.inPit) {
        continue;
      }
      // 甩出去停下的典型姿态:压在路肩外沿,车头朝外、还带一点朝后。
      const out = layout.halfWidth + 2;
      for (const behind of [0, 0.4, 0.8]) {
        tried++;
        const car = new Vehicle(course, new Physics());
        car.reset(
          at.x - at.tangentZ * out,
          at.z + at.tangentX * out,
          forward - Math.PI / 2 - behind,
        );
        const pilot = new RacingPilot(layout);
        const input = createInputFrame();
        let pit = 0;
        for (let f = 0; f < 60 * 10; f++) {
          pilot.drive(car, input, []);
          car.update(input, FIXED_DT);
          pit += car.inPit ? 1 : 0;
        }
        entered += pit > 0 ? 1 : 0;
        moving += car.groundSpeed > 5 ? 1 : 0;
      }
    }
    expect(entered).toBe(0);
    // 10 秒而不是更短:车尾蹭着护墙倒车时要慢慢磨出来,实测最慢 7 秒多。
    expect(moving).toBe(tried);
    expect(tried).toBeGreaterThan(0);
  });
});
