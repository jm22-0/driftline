import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { FIXED_DT } from '../../src/core/loop';
import { Rng } from '../../src/core/rng';
import { initPhysics } from '../../src/game/physics';
import { World } from '../../src/game/world';

beforeAll(initPhysics);

describe('发车之后的一群车', () => {
  // 并排的两辆同时瞄准中间那条缝,第七秒撞在一起,弹上护墙几乎报废:每条精选赛道都这样。
  it.each([154, 325])('%i 号赛道:头 15 秒没有谁撞坏', { timeout: 30_000 }, (seed) => {
    const world = new World(new Rng(seed), 'race', { skipCountdown: true });
    const input = createInputFrame();
    for (let i = 0; i < 60 * 15; i++) world.update(input, FIXED_DT);
    expect(Math.max(...world.rivals.map((r) => r.condition.damage))).toBeLessThan(0.1);
  });
});
