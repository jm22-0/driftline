import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { Gearbox } from '../../src/game/gearbox';
import type { GroundHit, GroundQuery } from '../../src/game/groundQuery';
import { Physics, initPhysics } from '../../src/game/physics';
import { Vehicle } from '../../src/game/vehicle';

/*
 * 转弯手感随情况变化(HANDOFF 第一百二十八节)。人类原话:「转弯手感你也要看情况,并不是
 * 一直都是同一个样子」。
 */

const DT = 1 / 60;

const flat: GroundQuery = {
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
    out.loose = 0;
    out.tangentX = 0;
    out.tangentZ = 1;
    out.wallLeft = Number.NEGATIVE_INFINITY;
    out.wallRight = Number.POSITIVE_INFINITY;
    out.softLeft = false;
    out.softRight = false;
  },
};

/** 全油门直线加速到 `kmh`。 */
function upTo(kmh: number): Vehicle {
  const car = new Vehicle(flat, new Physics());
  car.reset(0, 0, 0);
  const input = createInputFrame();
  input.throttle = 1;
  for (let i = 0; i < 3600 && car.groundSpeed * 3.6 < kmh; i++) car.update(input, DT);
  expect(car.groundSpeed * 3.6).toBeGreaterThanOrEqual(kmh);
  return car;
}

/** 稳住车速转弯 0.8 秒,再按 `lift` 收油或继续稳住 1 秒,返回这一秒里偏航的峰值和最后的值。 */
function turn(kmh: number, lift: boolean): { peak: number; yaw: number; slip: number } {
  const car = upTo(kmh);
  const input = createInputFrame();
  input.steer = -1;
  let peak = 0;
  for (let i = 0; i < 108; i++) {
    input.throttle = lift && i >= 48 ? 0 : Math.max(0, Math.min(0.8, (kmh / 3.6 - car.groundSpeed) * 0.5 + 0.3));
    car.update(input, DT);
    if (i >= 48) peak = Math.max(peak, Math.abs(car.yawRate));
  }
  return { peak, yaw: Math.abs(car.yawRate), slip: Math.abs(car.lateralSpeed) / car.groundSpeed };
}

describe('转弯手感', () => {
  beforeAll(async () => {
    await initPhysics();
  });

  it('弯里收油,车头会往里收,但不会打转', () => {
    for (const kmh of [80, 120]) {
      const held = turn(kmh, false);
      const lifted = turn(kmh, true);
      // 收油 0.2 秒时载荷压到前轮,先猛收一下,再稳在比原来多两成左右。
      expect(lifted.peak / held.peak, `${kmh} km/h`).toBeGreaterThan(1.2);
      expect(lifted.yaw / held.yaw, `${kmh} km/h`).toBeGreaterThan(1.1);
      expect(lifted.slip).toBeLessThan(0.2);
    }
  });

  it('发动机制动:低挡拖得比高挡狠,踩着油门没有', () => {
    const at = (gear: number, throttle: number): number => {
      const box = new Gearbox();
      box.gear = gear;
      box.rpm = 5000;
      return box.engineBrake(throttle);
    };
    expect(at(1, 0)).toBeGreaterThan(at(4, 0) * 1.8);
    expect(at(1, 0.5)).toBe(0);
  });

  it('松油门滑行会被拖慢,停着的车不会被它推着走', () => {
    const car = upTo(80);
    const input = createInputFrame();
    const before = car.groundSpeed;
    for (let i = 0; i < 60; i++) car.update(input, DT);
    const lost = before - car.groundSpeed;
    expect(lost).toBeGreaterThan(1.2);
    expect(lost).toBeLessThan(4);
    const parked = new Vehicle(flat, new Physics());
    parked.reset(0, 0, 0);
    for (let i = 0; i < 180; i++) parked.update(input, DT);
    expect(parked.groundSpeed).toBeLessThan(0.02);
  });

  it('车越快方向盘越沉', () => {
    const reach = (kmh: number): number => {
      const car = upTo(kmh);
      const input = createInputFrame();
      input.steer = -1;
      input.throttle = 0.4;
      for (let i = 0; i < 12; i++) car.update(input, DT);
      const early = car.steerAngle;
      for (let i = 0; i < 90; i++) car.update(input, DT);
      return early / car.steerAngle;
    };
    expect(reach(60)).toBeGreaterThan(reach(190) + 0.1);
  });
});
