import { beforeAll, describe, expect, it } from 'vitest';
import { FIXED_DT } from '../../src/core/loop';
import { Rng } from '../../src/core/rng';
import { initPhysics } from '../../src/game/physics';
import { CROSSOVER_DAMP, suitedTyre, tyreGripScale, tyreWearScale } from '../../src/game/tyres';
import { World } from '../../src/game/world';

beforeAll(initPhysics);

const idle = { throttle: 0, reverse: 0, steer: 0, airBrake: 0 };

describe('干胎和雨胎', () => {
  it('干胎什么路面都是 1,和从前逐位一样', () => {
    for (const damp of [0, 0.2, 0.5, 1]) {
      expect(tyreGripScale('dry', damp)).toBe(1);
      expect(tyreWearScale('dry', damp)).toBe(1);
    }
  });

  it('雨胎湿路更抓、干路更滑也更费', () => {
    expect(tyreGripScale('wet', 0.8)).toBeGreaterThan(1);
    expect(tyreGripScale('wet', 0)).toBeLessThan(1);
    expect(tyreWearScale('wet', 0)).toBeGreaterThan(2);
    expect(tyreGripScale('wet', CROSSOVER_DAMP)).toBeCloseTo(1, 12);
    expect(suitedTyre(0)).toBe('dry');
    expect(suitedTyre(0.7)).toBe('wet');
  });

  it('发车的胎跟着天气;T 只在维修道附近管用;换过胎之后倒带装回旧胎', () => {
    const world = new World(new Rng(110), 'race', { skipCountdown: true, rewind: true });
    expect(world.vehicle.tyre).toBe(suitedTyre(world.weather.damp));
    const before = world.nextTyre;
    world.toggleTyreChoice();
    expect(world.nextTyre).toBe(before);
    world.spawnAtPit('entry');
    world.update(idle, FIXED_DT);
    world.toggleTyreChoice();
    const chosen = world.nextTyre;
    expect(chosen).not.toBe(before);
    world.spawnAtPit('box');
    for (let i = 0; i < 1200 && world.vehicle.tyre !== chosen; i++) world.update(idle, FIXED_DT);
    expect(world.vehicle.tyre).toBe(chosen);
    const grip = world.vehicle.gripScale;
    expect(world.pressRewind()).toBe(true);
    for (let i = 0; i < 2000 && world.rewinding; i++) {
      world.update(idle, FIXED_DT);
      world.present(1);
    }
    // 按住不放,一直倒到作业开始之前。
    expect(world.vehicle.tyre).toBe(before);
    expect(world.vehicle.gripScale).not.toBe(grip);
  });
});
