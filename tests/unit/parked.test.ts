import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { FIXED_DT } from '../../src/core/loop';
import { Rng } from '../../src/core/rng';
import { initPhysics } from '../../src/game/physics';
import { World } from '../../src/game/world';

/** 以前对手会顶着停在路上的玩家一路推,最远推出去 38 米。 */
describe('停在路上的玩家', () => {
  beforeAll(async () => {
    await initPhysics();
  });

  it.each([
    [110, 90, 0, 3],
    [135, 40, 0, 0],
    [135, 90, 0, 3],
    [135, 160, 1.5, 0],
    [107, 194, 0, 0],
    [154, 348, 0, 0],
  ])('seed %i 第 %i 行:七辆对手都绕过去,不推着走', { timeout: 120_000 }, (seed, row, turn, lateral) => {
    const world = new World(new Rng(seed), 'race', { skipCountdown: true });
    const input = createInputFrame();
    const at = world.track?.samples[row];
    if (at === undefined) throw new Error('没有这一行');
    for (let i = 0; i < 240; i++) world.update(input, FIXED_DT);
    world.vehicle.reset(at.x + at.tangentZ * lateral, at.z - at.tangentX * lateral, Math.atan2(at.tangentX, at.tangentZ) + turn);
    input.airBrake = 1;
    const start = world.vehicle.position.clone();
    for (let i = 0; i < 45 * 60; i++) world.update(input, FIXED_DT);
    // 刹着车在坡上自己会往下蹭一点点。
    expect(world.vehicle.position.distanceTo(start)).toBeLessThan(1.5);
    // 都过去了,没有谁在后面排队。
    for (const rival of world.rivals) expect(rival.arc - row * (world.track?.spacing ?? 0)).toBeGreaterThan(30);
  });
});
