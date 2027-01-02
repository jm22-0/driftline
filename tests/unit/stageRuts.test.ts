import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { Rng } from '../../src/core/rng';
import { Course } from '../../src/game/course';
import { createGroundHit } from '../../src/game/groundQuery';
import { initPhysics } from '../../src/game/physics';
import { RacingPilot } from '../../src/game/racingPilot';
import { RALLY_STAGES } from '../../src/game/rallyStages';
import { StageRuts, stageLine } from '../../src/game/stageRuts';
import { RALLY_ROAD, STAGE_RUTS, TRACK } from '../../src/game/tuning';
import { generateTrack } from '../../src/game/trackLayout';
import { World } from '../../src/game/world';

beforeAll(() => initPhysics());

const courseOf = (seed: number): Course => {
  const rng = new Rng(seed);
  rng.fork();
  rng.fork();
  return new Course(generateTrack(rng.fork(), RALLY_ROAD), new Rng(seed), null);
};

const run = (seed: number, wear: number, seconds: number, pace = 1): { world: World; rough: number; off: number } => {
  const world = new World(new Rng(seed), 'rally', { skipCountdown: true });
  const { track, vehicle } = world;
  if (track === null || vehicle.ruts === null) throw new Error('没有赛段');
  vehicle.ruts.setWear(wear);
  const pilot = new RacingPilot(track, pace);
  const input = createInputFrame();
  let rough = 0;
  let off = 0;
  let before = 0;
  let steps = 0;
  for (; steps < 60 * seconds && world.session?.phase !== 'finished'; steps++) {
    pilot.drive(vehicle, input, []);
    world.update(input, 1 / 60);
    const length = vehicle.wheelViews[0]!.length;
    rough += Math.abs(length - before);
    before = length;
    if (!vehicle.onTrack) off++;
  }
  return { world, rough: rough / steps, off };
};

describe('赛段轮辙的手感', () => {
  it('横向和画面用的是同一把尺子:辙不会画在左边、压在右边', () => {
    const course = courseOf(5);
    const { positions, uvs } = course.buildRibbonTriangles();
    const hit = createGroundHit();
    for (let i = 0; i < positions.length / 3; i += 997) {
      const lateral = uvs[i * 2]! * TRACK.textureScale;
      if (Math.abs(lateral) < 0.5 || Math.abs(lateral) > 2.5) continue;
      course.sample(positions[i * 3]!, positions[i * 3 + 2]!, hit);
      // 急弯里最近的那一段可能是旁边一行,差到二三十厘米。
      expect(Math.abs(hit.lateral - lateral)).toBeLessThan(0.35);
    }
  });

  it('辙底最低,两边的坡都把轮子往辙底推;推力随手就能顶住', () => {
    const ruts = new StageRuts(stageLine(courseOf(5)), courseOf(5).layout.spacing);
    ruts.setWear(1);
    for (let arc = 20; arc < 3000; arc += 7.3) {
      const bottom = ruts.centre(arc) + STAGE_RUTS.half;
      ruts.probe(arc, bottom);
      const deepest = ruts.depth;
      expect(Math.abs(ruts.pull)).toBeLessThan(1e-9);
      ruts.probe(arc, bottom - 0.25);
      expect(ruts.pull).toBeGreaterThan(0);
      expect(ruts.depth).toBeLessThan(deepest);
      expect(ruts.pull * STAGE_RUTS.pull).toBeLessThan(0.07);
      ruts.probe(arc, bottom + 0.25);
      expect(ruts.pull).toBeLessThan(0);
    }
  });

  it('第一趟和没有辙逐位一样;烂到头只是更颠一点', () => {
    const fresh = run(5, 0.3, 40);
    const bare = new World(new Rng(5), 'rally', { skipCountdown: true });
    bare.vehicle.ruts = null;
    const pilot = new RacingPilot(bare.track!, 1);
    const input = createInputFrame();
    for (let i = 0; i < 60 * 40; i++) {
      pilot.drive(bare.vehicle, input, []);
      bare.update(input, 1 / 60);
    }
    expect(fresh.world.vehicle.position.toArray()).toEqual(bare.vehicle.position.toArray());
    const worn = run(5, 1, 40);
    expect(worn.rough).toBeGreaterThan(fresh.rough);
    expect(worn.rough).toBeLessThan(fresh.rough * 1.5);
  });

  // 满速的自动驾驶贴着极限过弯,扰动再小也可能冲宽一点,看不出是不是辙的错;留一成余量就和人一样。
  it.each(RALLY_STAGES)('$name 烂到头也跑得完、不会被辙带出路面', ({ seed, target }) => {
    const { world, off } = run(seed, 1, target * 1.3, 0.92);
    expect(world.session?.phase).toBe('finished');
    expect(off).toBe(0);
  });
});
