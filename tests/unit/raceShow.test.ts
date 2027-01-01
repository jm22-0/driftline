import { PerspectiveCamera, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { FIXED_DT } from '../../src/core/loop';
import { Rng } from '../../src/core/rng';
import { createGroundHit } from '../../src/game/groundQuery';
import { initPhysics } from '../../src/game/physics';
import { filming, gridShot } from '../../src/game/raceShow';
import { CAR, FINISH_SHOW, GRID_SHOW } from '../../src/game/tuning';
import { World } from '../../src/game/world';
import { missingGlyphs } from '../../src/gfx/signText';

beforeAll(() => initPhysics());

const input = createInputFrame();

function lowest(world: World, eye: Vector3): number {
  const hit = createGroundHit();
  world.vehicle['field'].sample(eye.x, eye.z, hit);
  return eye.y - hit.height;
}

describe('赛前赛后的演出', () => {
  it('扫格:比赛停着,镜头不穿车不入地,演完正好落在跟车机位上再倒计时', () => {
    for (const seed of [110, 135]) {
      const world = new World(new Rng(seed), 'race', {});
      world.playShow('grid');
      const start = world.vehicle.position.clone();
      const waiting = world.session?.countdown;
      const last = new Vector3();
      const steps = Math.round(GRID_SHOW.cuts[2] / FIXED_DT);
      for (let i = 0; i < steps - 1; i++) {
        world.update(input, FIXED_DT);
        world.present(1);
        const eye = world.camera.position;
        expect(lowest(world, eye), `${seed} 第 ${i} 步离地`).toBeGreaterThan(0.4);
        for (const car of [world.vehicle, ...world.rivals]) {
          const away = eye.clone().sub(car.position);
          const along = Math.abs(away.x * Math.sin(car.yaw) + away.z * Math.cos(car.yaw));
          const aside = Math.abs(away.x * Math.cos(car.yaw) - away.z * Math.sin(car.yaw));
          expect(along > CAR.bodyLength / 2 + 0.2 || aside > CAR.bodyWidth / 2 + 0.2 || away.y > 1.5, `${seed} 第 ${i} 步穿车`).toBe(true);
        }
        last.copy(eye);
      }
      expect(world.showing).toBe('grid');
      expect(world.session?.countdown).toBe(waiting);
      expect(world.vehicle.position.distanceTo(start)).toBe(0);
      world.update(input, FIXED_DT);
      world.present(1);
      expect(world.showing).toBeNull();
      expect(world.camera.position.distanceTo(last)).toBeLessThan(0.05);
      world.update(input, FIXED_DT);
      expect(world.session?.countdown).toBeLessThan(waiting ?? 0);
    }
  });

  it('名牌从杆位念到玩家,一格不跳,最后收起来', () => {
    const slots = [0, 9, 9, 18, 18, 27, 27, 36];
    const seen: number[] = [];
    for (let t = 0; t < GRID_SHOW.cuts[2]; t += 1 / 60) {
      const slot = filming(t, slots);
      if (seen[seen.length - 1] !== slot) seen.push(slot);
    }
    expect(seen[0]).toBe(0);
    expect(seen.slice(-2)).toEqual([7, -1]);
    expect([...seen.slice(0, -1)].every((s, i, all) => i === 0 || s > (all[i - 1] ?? 0))).toBe(true);
    expect(gridShot(0)).toBe(0);
  });

  it('赛后:前三名的车并排停着,冠军的离镜头最近,别的收起来;重开一局全部复原', () => {
    const world = new World(new Rng(325), 'race', { skipCountdown: true });
    const session = world.session;
    if (session === null) throw new Error('没有赛制');
    ['rival4', 'player', 'rival0'].forEach((id, i) => session.results.push({ id, position: i + 1, time: 200 + i }));
    const before = world.scene.children.length;
    world.playShow('finish');
    const shown = world.movingGroups.map((g) => g.visible);
    expect([shown[0], shown[1], shown[5]]).toEqual([true, true, true]);
    expect(shown.filter(Boolean).length).toBe(3);
    const winner = (world.rivals[4] as (typeof world.rivals)[number]).position;
    const second = world.vehicle.position;
    const [a, b] = FINISH_SHOW.cars;
    expect(winner.distanceTo(second)).toBeCloseTo(Math.hypot(a[0] - b[0], a[1] - b[1]), 0);
    expect(world.camera.position.distanceTo(winner)).toBeLessThan(world.camera.position.distanceTo(second));
    for (let i = 0; i < 600; i++) {
      world.update(input, FIXED_DT);
      world.present(1);
      expect(lowest(world, world.camera.position)).toBeGreaterThan(0.8);
      expect(world.camera).toBeInstanceOf(PerspectiveCamera);
    }
    world.spawnAtStart();
    world.present(1);
    expect(world.showing).toBeNull();
    expect(world.scene.children.length).toBe(before);
    expect(world.movingGroups.slice(0, 8).every((g) => g.visible)).toBe(true);
  });

  it('台子上的字都有字形', () => {
    expect(missingGlyphs('DRIFTLINE GRAND PRIX 123')).toEqual([]);
  });
});
