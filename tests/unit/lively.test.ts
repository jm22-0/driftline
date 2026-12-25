import { type InstancedMesh, Matrix4, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { Rng } from '../../src/core/rng';
import { initPhysics } from '../../src/game/physics';
import { Stage } from '../../src/game/stage';
import { RACE_FORMAT } from '../../src/game/tuning';
import { World } from '../../src/game/world';
import { SCENE_MOTION } from '../../src/gfx/sceneMotion';

beforeAll(() => initPhysics());

const DT = 1 / 60;

describe('场面', () => {
  it.each([1, 42, 135])('seed %i:发车格上每台车都在路面上,谁也不压着谁', (seed) => {
    const world = new World(new Rng(seed));
    const cars = [world.vehicle, ...world.rivals];
    expect(cars.length).toBe(RACE_FORMAT.rivalCount + 1);
    for (let i = 0; i < cars.length; i++) {
      const a = cars[i];
      if (a === undefined) continue;
      expect(a.looseShare, `seed ${seed} 第 ${i} 台`).toBe(0);
      for (let j = i + 1; j < cars.length; j++) {
        const b = cars[j];
        if (b === undefined) continue;
        expect(a.position.distanceTo(b.position), `seed ${seed} ${i}-${j}`).toBeGreaterThan(5);
      }
    }
  });

  it('观众的时间跟着物理步走:不推进就不动,同样的步数得到同样的时间', () => {
    const run = (): number[] => {
      const world = new World(new Rng(7));
      const input = createInputFrame();
      const seen: number[] = [];
      world.present(0);
      seen.push(SCENE_MOTION.time.value);
      world.present(0);
      seen.push(SCENE_MOTION.time.value);
      for (let i = 0; i < 30; i++) world.update(input, DT);
      world.present(0);
      seen.push(SCENE_MOTION.time.value);
      return seen;
    };
    const a = run();
    expect(a[1]).toBe(a[0]);
    expect((a[2] ?? 0) - (a[0] ?? 0)).toBeCloseTo(0.5, 6);
    expect(run()).toEqual(a);
  });

  it('岗亭里站着裁判,都在护栏外面', () => {
    const stage = new Stage(new Rng(325));
    const course = stage.course;
    if (course === null) throw new Error('没有赛道');
    let marshals: InstancedMesh | null = null;
    stage.trackMesh?.traverse((o) => {
      if (o.name === 'marshals') marshals = o as InstancedMesh;
    });
    expect(marshals).not.toBeNull();
    const mesh = marshals as unknown as InstancedMesh;
    expect(mesh.count).toBeGreaterThan(3);
    const m = new Matrix4();
    const p = new Vector3();
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, m);
      p.setFromMatrixPosition(m);
      expect(course.surfaceEdgeDistance(p.x, p.z)).toBeGreaterThan(0.5);
    }
  });

  it('起步先守住自己那条道,不一窝蜂往走线上挤', () => {
    for (const seed of [7, 42, 135]) {
      const world = new World(new Rng(seed), 'race', { skipCountdown: true });
      const { damp } = (world as unknown as { weather: { damp: number } }).weather;
      const input = createInputFrame();
      const grid = world.rivals.map((r) => r.lateral);
      let bumps = 0;
      for (let i = 0; i < 300; i++) {
        world.update(input, DT);
        for (const rival of world.rivals) if (rival.bumpSpeed > 0.5) bumps++;
      }
      expect(bumps, `seed ${seed}`).toBe(0);
      world.rivals.forEach((rival, i) => {
        expect(Math.abs(rival.lateral - (grid[i] ?? 0)), `seed ${seed} 第 ${i} 台`).toBeLessThan(1);
        // 都是全油门出去的,没有谁还趴在原地。湿路上起步本来就慢。
        expect(rival.groundSpeed, `seed ${seed} 第 ${i} 台`).toBeGreaterThan(damp > 0 ? 30 * rival.gripScale : 30);
      });
    }
  });
});
