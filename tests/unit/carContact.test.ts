import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { FIXED_DT } from '../../src/core/loop';
import { type Hull, collide, createHull, outline, touch } from '../../src/game/carContact';
import { Heightfield } from '../../src/game/heightfield';
import { Rng } from '../../src/core/rng';
import { Physics, initPhysics } from '../../src/game/physics';
import { CAR } from '../../src/game/tuning';
import { Vehicle } from '../../src/game/vehicle';

beforeAll(async () => {
  await initPhysics();
});

function hull(x: number, z: number, yaw = 0, vx = 0, vz = 0): Hull {
  const h = createHull();
  h.mass = CAR.mass;
  h.x = x;
  h.z = z;
  h.vx = vx;
  h.vz = vz;
  h.qy = Math.sin(yaw / 2);
  h.qw = Math.cos(yaw / 2);
  outline(h);
  return h;
}

const spot = { depth: 0, nx: 0, nz: 0, x: 0, z: 0 };

describe('车碰车', () => {
  it('没碰着就是没碰着,碰着了说得清哪儿、多深、往哪边', () => {
    expect(touch(hull(0, 0), hull(0, CAR.bodyLength + 0.01), spot)).toBe(false);
    expect(touch(hull(0, 0), hull(0, CAR.bodyLength - 0.1), spot)).toBe(true);
    expect(spot.depth).toBeCloseTo(0.1, 6);
    expect(spot.nz).toBeGreaterThan(0.99);
    expect(spot.x).toBeCloseTo(0, 6);
    expect(spot.z).toBeCloseTo(CAR.bodyLength / 2 - 0.05, 6);
    // 只蹭到一个角:顶的是那个角。
    expect(touch(hull(0, 0), hull(CAR.bodyWidth - 0.1, CAR.bodyLength - 0.1), spot)).toBe(true);
    expect(spot.x).toBeCloseTo(CAR.bodyWidth / 2 - 0.05, 6);
    expect(spot.nx).toBeGreaterThan(0.3);
  });

  it('两边受的冲量大小相等、方向相反;推不动的那台自己不动', () => {
    const a = hull(0.5, 0, 0.2, 0, 25);
    const b = hull(0, 4, 0, 0, 10);
    collide([a, b], FIXED_DT);
    expect(a.jz).toBeLessThan(0);
    expect(a.jx + b.jx).toBeCloseTo(0, 6);
    expect(a.jz + b.jz).toBeCloseTo(0, 6);
    const wall = hull(0, 4, 0, 0, 10);
    wall.mass = Infinity;
    const c = hull(0.5, 0, 0.2, 0, 25);
    collide([c, wall], FIXED_DT);
    expect(c.jz).toBeLessThan(a.jz);
  });

  it('一次撞击摊在好几步里,撞完能量只少不多', () => {
    const field = new Heightfield(new Rng(4));
    const physics = new Physics();
    const a = new Vehicle(field, physics);
    const b = new Vehicle(field, physics);
    a.reset(0, 0, 0);
    b.reset(0.2, CAR.bodyLength + 0.3, 0);
    const { body } = a as unknown as { body: Parameters<Physics['setVelocity']>[0] };
    physics.setVelocity(body, 0, 0, 15, 0, 0, 0);
    const input = createInputFrame();
    let steps = 0;
    let largest = 0;
    let before = 15;
    for (let i = 0; i < 60; i++) {
      a.applyForces(input, FIXED_DT);
      b.applyForces(input, FIXED_DT);
      physics.step();
      a.readState(FIXED_DT);
      b.readState(FIXED_DT);
      const lost = before - a.velocity.z;
      before = a.velocity.z;
      if (lost > 0.5) steps++;
      largest = Math.max(largest, lost);
      expect(a.speed ** 2 + b.speed ** 2).toBeLessThan(15.2 ** 2);
    }
    expect(steps).toBeGreaterThanOrEqual(3);
    expect(largest).toBeLessThan(4);
    expect(b.velocity.z).toBeGreaterThan(a.velocity.z - 0.5);
  });
});
