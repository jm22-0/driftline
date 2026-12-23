import { beforeAll, describe, expect, it } from 'vitest';
import type { BufferAttribute } from 'three';
import { FIXED_DT } from '../../src/core/loop';
import { createInputFrame } from '../../src/core/input';
import { Rng } from '../../src/core/rng';
import { initPhysics } from '../../src/game/physics';
import { CAR_EFFECTS } from '../../src/game/tuning';
import { World } from '../../src/game/world';
import { CarEffects, brakeGlow } from '../../src/gfx/carEffects';
import { PLAYER_STYLE } from '../../src/gfx/carStyles';

beforeAll(() => initPhysics());

function make(): { world: World; effects: CarEffects } {
  const world = new World(new Rng(7), 'flat', { skipCountdown: true });
  const effects = world.scene.getObjectByName('car-effects');
  expect(effects).toBeDefined();
  return { world, effects: (world as unknown as { effects: CarEffects }).effects };
}

function drive(world: World, steps: number, controls: Partial<ReturnType<typeof createInputFrame>>): void {
  const input = { ...createInputFrame(), ...controls };
  for (let i = 0; i < steps; i++) world.update(input, FIXED_DT);
}

/** 单独一份特效,直接喂改过的车辆状态。 */
const alone = (): CarEffects => new CarEffects([PLAYER_STYLE], [0.3, 0.3, 0.3], 0, make().world.atmosphere.sunDirection);

describe('赛车实时特效', () => {
  it('停着不动什么都不放', () => {
    const { world, effects } = make();
    drive(world, 60, {});
    expect([effects.smoke.alive, effects.sparks.alive, effects.flames.alive, effects.marks.laid]).toEqual([0, 0, 0, 0]);
  });

  it('甩尾时冒烟、留胎印;重开之后全部清掉', () => {
    const { world, effects } = make();
    drive(world, 150, { throttle: 1 });
    drive(world, 80, { throttle: 1, steer: -1 });
    expect(effects.smoke.alive).toBeGreaterThan(20);
    expect(effects.marks.laid).toBeGreaterThan(20);
    expect(effects.marks.mesh.geometry.drawRange.count).toBe(effects.marks.laid * 6);
    world.spawnAtStart();
    expect([effects.smoke.alive, effects.marks.laid, effects.marks.mesh.geometry.drawRange.count]).toEqual([0, 0, 0]);
  });

  it('同一段输入放出来的特效逐位相同', () => {
    const [a, b] = [make(), make()].map(({ world, effects }) => {
      drive(world, 150, { throttle: 1 });
      drive(world, 60, { throttle: 1, steer: 1 });
      return Array.from((effects.smoke.points.geometry.getAttribute('position') as BufferAttribute).array);
    });
    expect(a).toEqual(b);
  });

  it('蹭混凝土墙出火花,蹭轮胎墙不出', () => {
    for (const soft of [false, true]) {
      const { vehicle } = make().world;
      vehicle.wallTangentSpeed = 40;
      vehicle.wallSoft = soft;
      const effects = alone();
      for (let i = 0; i < 10; i++) effects.update(FIXED_DT, [vehicle], [createInputFrame()]);
      if (soft) expect(effects.sparks.alive).toBe(0);
      else expect(effects.sparks.alive).toBeGreaterThan(40);
    }
  });

  it('高转收油回火,低转收油不回火', () => {
    for (const rpm of [7000, 2500]) {
      const { vehicle } = make().world;
      vehicle.velocity.set(0, 0, 40);
      vehicle.gearbox.rpm = rpm;
      const effects = alone();
      effects.update(FIXED_DT, [vehicle], [{ ...createInputFrame(), throttle: 1 }]);
      effects.update(FIXED_DT, [vehicle], [createInputFrame()]);
      expect(effects.flames.alive > 0).toBe(rpm === 7000);
    }
  });

  it('一直甩也不会超过粒子上限,寿命到了会散干净', () => {
    const { world, effects } = make();
    drive(world, 150, { throttle: 1 });
    drive(world, 600, { throttle: 1, steer: -1 });
    expect(effects.smoke.alive).toBeLessThanOrEqual(CAR_EFFECTS.puffs);
    for (let i = 0; i < 400; i++) effects.smoke.step(FIXED_DT);
    expect(effects.smoke.alive).toBe(0);
    expect(effects.smoke.points.visible).toBe(false);
  });

  it('刹车盘冷的时候不红,热透了全红', () => {
    const { vehicle } = make().world;
    expect(brakeGlow(vehicle)).toBe(0);
    vehicle.condition.brakeHeat = 1;
    expect(brakeGlow(vehicle)).toBe(1);
  });
});
