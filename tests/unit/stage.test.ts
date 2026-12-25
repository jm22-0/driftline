import { InstancedMesh, Mesh, type Object3D } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { Rng } from '../../src/core/rng';
import { initPhysics, isPhysicsReady } from '../../src/game/physics';
import { Stage, stageSteps } from '../../src/game/stage';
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

  /** 每个网格的名字,加上顶点和实例矩阵逐位折成的一个数。 */
  function shapes(scene: Object3D): string[] {
    const out: string[] = [];
    scene.traverse((child) => {
      if (!(child instanceof Mesh)) return;
      let sum = 0;
      for (const data of [child.geometry.getAttribute('position').array, child instanceof InstancedMesh ? child.instanceMatrix.array : []]) {
        const bits = new Uint32Array(Float32Array.from(data).buffer);
        for (const word of bits) sum = (Math.imul(sum, 31) + word) | 0;
      }
      out.push(`${child.name} ${String(sum)}`);
    });
    return out;
  }

  it('一步一停造出来的场景和一口气造的逐位相同,随机数也停在同一处', () => {
    const rng = new Rng(135);
    const steps = stageSteps(rng, 'race', true, 0.5, null);
    let pauses = 0;
    let step = steps.next();
    for (; step.done !== true; step = steps.next()) pauses++;
    const other = new Rng(135);
    expect(shapes(step.value.scene)).toEqual(shapes(new Stage(other, 'race', true, 0.5).scene));
    expect(rng.next()).toBe(other.next());
    // 只停一两次的话,界面照样冻住一大截。
    expect(pauses).toBeGreaterThan(10);
  });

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
