import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import type { GroundHit, GroundQuery } from '../../src/game/groundQuery';
import { Physics, initPhysics } from '../../src/game/physics';
import { ABS, CAR } from '../../src/game/tuning';
import { Vehicle } from '../../src/game/vehicle';

const DT = 1 / 60;

beforeAll(() => initPhysics());

/** 一块没有边的平地,`loose(x)` 决定每个位置有多松。车头朝 +Z。 */
function field(loose: (x: number) => number): GroundQuery {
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
      out.inPit = false;
      out.loose = loose(x);
      out.tangentX = 0;
      out.tangentZ = 1;
      out.wallLeft = Number.NEGATIVE_INFINITY;
      out.wallRight = Number.POSITIVE_INFINITY;
      out.softLeft = false;
      out.softRight = false;
    },
  };
}

const ASPHALT = (): number => 0;
const DIRT = (): number => 1;

function drive(ground: (x: number) => number, seconds: number): Vehicle {
  const car = new Vehicle(field(ground), new Physics());
  car.reset(0, 0, 0);
  const input = createInputFrame();
  input.throttle = 1;
  for (let t = 0; t < seconds; t += DT) {
    car.update(input, DT);
  }
  return car;
}

describe('路外的松软地面', () => {
  it('踩满油门也跑不快:土里的极速不到柏油的一半', () => {
    const asphalt = drive(ASPHALT, 30).groundSpeed;
    const dirt = drive(DIRT, 30).groundSpeed;
    expect(asphalt * 3.6).toBeGreaterThan(200);
    expect(dirt * 3.6).toBeLessThan(asphalt * 3.6 * 0.5);
  });

  it('从静止能自己开出来,不会陷死', () => {
    expect(drive(DIRT, 4).groundSpeed * 3.6).toBeGreaterThan(20);
    // 只有一侧轮子压在土里也一样。
    expect(drive((x) => (x > 0 ? 1 : 0), 4).groundSpeed * 3.6).toBeGreaterThan(20);
  });

  it('150 km/h 冲进土里,松开油门 3 秒掉掉四分之一以上的速度', () => {
    let where: () => number = ASPHALT;
    const car = new Vehicle(field(() => where()), new Physics());
    car.reset(0, 0, 0);
    const input = createInputFrame();
    input.throttle = 1;
    while (car.groundSpeed < 150 / 3.6) {
      car.update(input, DT);
    }
    input.throttle = 0;
    where = DIRT;
    for (let t = 0; t < 3; t += DT) {
      car.update(input, DT);
    }
    expect(car.looseShare).toBe(1);
    expect(car.groundSpeed * 3.6).toBeLessThan(150 * 0.75);
  });
});

describe('防抱死', () => {
  it('踩死刹车时前轮还在转,而且转得动方向', () => {
    const car = new Vehicle(field(ASPHALT), new Physics());
    car.reset(0, 0, 0);
    const input = createInputFrame();
    input.throttle = 1;
    while (car.groundSpeed < 100 / 3.6) {
      car.update(input, DT);
    }
    input.throttle = 0;
    input.airBrake = 1;
    input.steer = 1;
    const yaw = car.yaw;
    for (let t = 0; t < 0.8; t += DT) {
      car.update(input, DT);
      const front = car.wheelViews[0];
      expect((front?.spin ?? 0) * CAR.wheelRadius).toBeGreaterThan(car.groundSpeed * (1 - ABS.slip) * 0.85);
    }
    expect(Math.abs(car.yaw - yaw) * (180 / Math.PI)).toBeGreaterThan(8);
  });

  it('照样停得下来', () => {
    const car = new Vehicle(field(ASPHALT), new Physics());
    car.reset(0, 0, 0);
    const input = createInputFrame();
    input.throttle = 1;
    while (car.groundSpeed < 100 / 3.6) {
      car.update(input, DT);
    }
    input.throttle = 0;
    input.airBrake = 1;
    for (let t = 0; t < 4; t += DT) {
      car.update(input, DT);
    }
    expect(car.groundSpeed).toBeLessThan(0.3);
  });
});
