import { InstancedMesh, Matrix4 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { Rng } from '../../src/core/rng';
import type { Course } from '../../src/game/course';
import { initPhysics } from '../../src/game/physics';
import { TREE_SNAP } from '../../src/game/tuning';
import { World } from '../../src/game/world';
import { fallAngle } from '../../src/gfx/fallenTrees';
import { trunkOf } from '../../src/gfx/stageObstacles';

beforeAll(() => initPhysics());

/** 把车摆在第 `index` 样东西前 `gap` 米,以 `speed` 直着开过去,跑到停下或者过去。 */
function charge(world: World, index: number, speed: number): { kept: number; damage: number; felled: boolean } {
  const { vehicle } = world;
  const course = (world as unknown as { course: Course }).course;
  const o = course.obstacles!.items[index]!;
  vehicle.condition.reset();
  vehicle.reset(o.x, o.z - 3.6, 0);
  const inner = vehicle as unknown as { physics: { setVelocity(b: unknown, ...v: number[]): void }; body: unknown };
  vehicle.velocity.set(0, 0, speed);
  inner.physics.setVelocity(inner.body, 0, 0, speed, 0, 0, 0);
  const input = createInputFrame();
  for (let i = 0; i < 40; i++) {
    vehicle.update(input, 1 / 60);
    if (course.obstacles!.isDown(index)) break;
  }
  return { kept: vehicle.velocity.z / speed, damage: vehicle.condition.damage, felled: course.obstacles!.isDown(index) };
}

describe('撞得断的树', () => {
  it('越粗越费劲:十米的树断了接着开,十五米的撞不断', () => {
    expect(trunkOf({ scale: 10 / TREE_SNAP.tall })).toBeCloseTo(0.155, 2);
    expect(trunkOf({ scale: 15 / TREE_SNAP.tall })).toBeGreaterThan(TREE_SNAP.firm);
    expect(fallAngle(0)).toBe(0);
    expect(fallAngle(4)).toBeCloseTo(TREE_SNAP.lie, 2);
  });

  it.each([55, 5])('赛段 %i:快的时候撞断,慢的时候被挡住;重开之后又站着', (seed) => {
    const world = new World(new Rng(seed), 'rally', { skipCountdown: true });
    const course = (world as unknown as { course: Course }).course;
    const solid = course.obstacles!;
    // 地要平、前面没有别的东西挡着。
    const index = solid.items.findIndex((o) => {
      if (o.snap === undefined || o.snap < 2500) return false;
      const level = Math.abs(course.groundHeightAt(o.x, o.z - 4) - course.groundHeightAt(o.x, o.z)) < 0.35;
      return level && solid.near(o.x, o.z - 3.6).concat(solid.near(o.x, o.z)).every((i) => solid.items[i] === o || Math.hypot(solid.items[i]!.x - o.x, solid.items[i]!.z - o.z + 2) > 6);
    });
    expect(index).toBeGreaterThanOrEqual(0);
    const fast = charge(world, index, 18);
    expect(fast.felled).toBe(true);
    expect(fast.kept).toBeGreaterThan(0.75);
    expect(fast.damage).toBeLessThan(0.1);
    world.present(1);
    world.spawnAtStart();
    expect(solid.isDown(index)).toBe(false);
    expect(charge(world, index, 1.2).felled).toBe(false);
    world.spawnAtStart();
    world.present(1);
    // 画面上也回到原来的样子。
    const o = solid.items[index]!;
    const tree = new Matrix4();
    let found = 0;
    world.scene.traverse((child) => {
      if (!(child instanceof InstancedMesh) || !child.name.startsWith('trees-')) return;
      for (let i = 0; i < child.count; i++) {
        child.getMatrixAt(i, tree);
        if (Math.hypot(tree.elements[12]! - o.x, tree.elements[14]! - o.z) > 0.02) continue;
        found++;
      }
    });
    expect(found).toBe(1);
  });

  it('倒带回去,树又站着', () => {
    const world = new World(new Rng(55), 'rally', { skipCountdown: true, rewind: true });
    const solid = (world as unknown as { course: Course }).course.obstacles!;
    const input = createInputFrame();
    for (let i = 0; i < 120; i++) world.update(input, 1 / 60);
    // 只验「倒的时刻晚于倒回去的时刻」这一条,不用真去撞。
    const index = solid.items.findIndex((o) => o.snap !== undefined);
    solid.fell(index, 1, 0);
    for (let i = 0; i < 60; i++) world.update(input, 1 / 60);
    world.present(1);
    expect(solid.isDown(index)).toBe(true);
    expect(world.pressRewind()).toBe(true);
    world.releaseRewind();
    for (let i = 0; i < 2000 && world.rewinding; i++) {
      world.update(input, 1 / 60);
      world.present(1);
    }
    expect(solid.isDown(index)).toBe(false);
  });
});
