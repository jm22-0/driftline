import { beforeAll, describe, expect, it } from 'vitest';
import { FIXED_DT } from '../../src/core/loop';
import { Rng } from '../../src/core/rng';
import { initPhysics } from '../../src/game/physics';
import { CROSSOVER_DAMP, suitedTyre, tyreGripScale, tyreWearScale } from '../../src/game/tyres';
import { World } from '../../src/game/world';

beforeAll(initPhysics);

const idle = { throttle: 0, reverse: 0, steer: 0, airBrake: 0 };

describe('干胎和雨胎', () => {
  it('干路上的干胎、湿路上的雨胎恰好是 1;雨天不会比干路抓得更牢', () => {
    expect(tyreGripScale('dry', 0)).toBe(1);
    expect(tyreGripScale('wet', 1)).toBe(1);
    for (const damp of [0, 0.2, 0.5, 1]) {
      expect(tyreGripScale('dry', damp)).toBeLessThanOrEqual(1);
      expect(tyreGripScale('wet', damp)).toBeLessThanOrEqual(1);
      expect(tyreWearScale('dry', damp)).toBe(1);
    }
  });

  it('雨胎湿路比干胎抓、干路更滑也更费', () => {
    expect(tyreGripScale('wet', 0.8)).toBeGreaterThan(tyreGripScale('dry', 0.8));
    expect(tyreGripScale('wet', 0)).toBeLessThan(1);
    expect(tyreWearScale('wet', 0)).toBeGreaterThan(2);
    expect(tyreGripScale('wet', CROSSOVER_DAMP)).toBeCloseTo(tyreGripScale('dry', CROSSOVER_DAMP), 12);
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
