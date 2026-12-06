import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { Rng } from '../../src/core/rng';
import { initPhysics, isPhysicsReady } from '../../src/game/physics';
import { Stage } from '../../src/game/stage';
import { World } from '../../src/game/world';

/*
 * ══════════════════════════════════════════════════════════════════════════
 * B1(HANDOFF 第八十四节):首屏先造 `Stage` 画赛道,物理到货再拿**同一个 rng**
 * 造 `World`。这条拆分唯一不能出错的地方是随机数顺序 —— 错一位,同一个 seed
 * 就是另一个世界(车壳配色、幽灵、天气全变),精选赛道的目标时间和玩家的
 * 最佳圈全部作废。所以这里断言的是**逐位相同**,不是「差不多」。
 * ══════════════════════════════════════════════════════════════════════════
 */
describe('先造 Stage 再造 World', () => {
  beforeAll(async () => {
    await initPhysics();
  });

  function drive(world: World): number[] {
    const input = createInputFrame();
    input.throttle = 1;
    input.steer = 0.2;
    for (let i = 0; i < 240; i++) {
      world.update(input, 1 / 60);
    }
    const cars = [world.vehicle, ...world.rivals];
    return [
      ...cars.flatMap((car) => [car.position.x, car.position.y, car.position.z, car.arc]),
      world.weather.damp,
      world.weather.trackTempC,
      world.atmosphere.sunDirection.x,
    ];
  }

  for (const seed of [42, 135, 1337]) {
    it(`seed ${String(seed)}:和一口气造完逐位相同,跑 240 帧之后也一样`, () => {
      const whole = new World(new Rng(seed), 'race', { skipCountdown: true });
      const rng = new Rng(seed);
      const stage = new Stage(rng, 'race');
      const split = new World(rng, 'race', { skipCountdown: true }, stage);
      expect(split.scene).toBe(stage.scene);
      expect(drive(split)).toEqual(drive(whole));
    });
  }

  it('平地场同样成立', () => {
    const whole = new World(new Rng(7), 'flat', { skipCountdown: true });
    const rng = new Rng(7);
    const split = new World(rng, 'flat', { skipCountdown: true }, new Stage(rng, 'flat'));
    expect(drive(split)).toEqual(drive(whole));
  });

  it('Stage 和 World 的场地类型对不上时直接报错,不悄悄造出一个错的世界', () => {
    const rng = new Rng(1);
    const stage = new Stage(rng, 'flat');
    expect(() => new World(rng, 'race', {}, stage)).toThrow();
  });

});

describe('initPhysics', () => {
  it('并发调用共用同一次加载', async () => {
    const a = initPhysics();
    const b = initPhysics();
    expect(a).toBe(b);
    await Promise.all([a, b]);
    expect(isPhysicsReady()).toBe(true);
  });
});
