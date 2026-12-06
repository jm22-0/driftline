import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/core/rng';
import { isPhysicsReady } from '../../src/game/physics';
import { Stage } from '../../src/game/stage';

/*
 * B1(HANDOFF 第八十四节):首屏能先画赛道,靠的是 `Stage` 不碰物理引擎。
 *
 * **这个文件故意一次都不调 `initPhysics()`。** vitest 按文件隔离模块,所以
 * 这里的物理引擎确实没加载 —— 谁往 `Stage` 里塞了一个要 Rapier 的东西,
 * 这条就会在构造时抛错。放在别的测试文件里验不出来,那些都先 init 过。
 */
describe('Stage 不需要物理引擎', () => {
  it('物理没加载时照样造得出赛道场景', () => {
    expect(isPhysicsReady()).toBe(false);
    for (const seed of [42, 135]) {
      const stage = new Stage(new Rng(seed), 'race');
      expect(stage.track).not.toBeNull();
      expect(stage.trackMesh).not.toBeNull();
      expect(stage.scene.children.length).toBeGreaterThan(3);
    }
    expect(new Stage(new Rng(7), 'flat').track).toBeNull();
    expect(isPhysicsReady()).toBe(false);
  });
});
