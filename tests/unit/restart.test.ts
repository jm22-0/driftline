import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { FIXED_DT } from '../../src/core/loop';
import { Rng } from '../../src/core/rng';
import { initPhysics } from '../../src/game/physics';
import { Race } from '../../src/game/race';
import { setStorageEnabled } from '../../src/game/records';
import { World } from '../../src/game/world';

beforeAll(async () => {
  await initPhysics();
});

function driven(world: World, seconds: number): void {
  const input = createInputFrame();
  input.throttle = 1;
  for (let i = 0; i < seconds / FIXED_DT; i++) world.update(input, FIXED_DT);
}

describe('重开一局', () => {
  it('第一帧就画在发车位上,对手不带着上一场的油门', () => {
    const world = new World(new Rng(110), 'race', { skipCountdown: true });
    driven(world, 4);
    expect(world.rivalControls.some((c) => c.throttle > 0)).toBe(true);
    world.spawnAtStart();
    // 主循环重新开跑的第一帧 alpha = 0,画的是「上一步」的位姿。
    world.present(0);
    expect(world.movingGroups[0]?.position.distanceTo(world.vehicle.position)).toBeLessThan(0.01);
    expect(world.movingGroups[1]?.position.distanceTo(world.rivals[0]!.position)).toBeLessThan(0.01);
    expect(world.rivalControls.every((c) => c.throttle === 0 && c.steer === 0)).toBe(true);
  });

  it('安全车的碰撞体跟着回车位,不在下一步横扫过去', () => {
    const world = new World(new Rng(110), 'race', { skipCountdown: true, safety: true });
    world.safety!.gone = 400;
    driven(world, 0.1);
    const body = world['safetyBody']!;
    const out = { ...body.translation() };
    world.spawnAtStart();
    const back = { ...body.translation() };
    expect(Math.hypot(back.x - out.x, back.z - out.z)).toBeGreaterThan(50);
    driven(world, FIXED_DT);
    const next = body.translation();
    expect(Math.hypot(next.x - back.x, next.z - back.z)).toBeLessThan(0.1);
  });

  it('行车线开关立刻生效,暂停时不用等下一步', () => {
    const world = new World(new Rng(110), 'race', { skipCountdown: true });
    world.showDrivingLine(true);
    const line = world.scene.getObjectByName('driving-line')!;
    world.showDrivingLine(false);
    expect(line.visible).toBe(false);
    world.showDrivingLine(true);
    expect(line.visible).toBe(true);
  });

  it('存不了成绩时,重开不丢这一局里跑出来的最佳圈', () => {
    setStorageEnabled(false);
    const world = new World(new Rng(110), 'race', { skipCountdown: true });
    const race = new Race(world.track!);
    race.setSeed(110);
    race.bestLapTime = 61.5;
    race.reset();
    expect(race.bestLapTime).toBe(61.5);
    setStorageEnabled(true);
  });
});
