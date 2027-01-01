import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { Rng } from '../../src/core/rng';
import type { Course } from '../../src/game/course';
import { createGroundHit } from '../../src/game/groundQuery';
import { initPhysics } from '../../src/game/physics';
import { RALLY_STAGES } from '../../src/game/rallyStages';
import type { Race } from '../../src/game/race';
import type { TrackLayout } from '../../src/game/trackLayout';
import type { Vehicle } from '../../src/game/vehicle';
import { World } from '../../src/game/world';
import { ObstacleMap } from '../../src/game/wildGround';

interface Site {
  world: World;
  course: Course;
  track: TrackLayout;
  vehicle: Vehicle;
  race: Race;
}

const sites = new Map<number, Site>();
const siteOf = (seed: number): Site => {
  const made = sites.get(seed);
  if (made !== undefined) return made;
  const world = new World(new Rng(seed), 'rally', { skipCountdown: true });
  const { track, vehicle, race } = world;
  const course = (world as unknown as { course: Course | null }).course;
  if (track === null || race === null || course === null) throw new Error('没有赛段');
  const site = { world, course, track, vehicle, race };
  sites.set(seed, site);
  return site;
};

/** 放在第 `row` 行、离中线 `out` 米,车头偏离路的方向 `turn` 弧度。 */
const place = ({ vehicle, track }: Site, row: number, out = 0, turn = 0): void => {
  const s = track.samples[row];
  if (s === undefined) throw new Error('没有这一行');
  vehicle.reset(s.x - s.tangentZ * out, s.z + s.tangentX * out, Math.atan2(s.tangentX, s.tangentZ) + turn);
};

beforeAll(() => initPhysics());

describe('赛段路外', () => {
  it.each(RALLY_STAGES)('$name:从路面横着走到林子里,地面没有台阶', ({ seed }) => {
    const { course, track } = siteOf(seed);
    const hit = createGroundHit();
    let worst = 0;
    for (let row = 20; row < track.samples.length - 20; row += 23) {
      const s = track.samples[row]!;
      for (const side of [-1, 1]) {
        let last = NaN;
        for (let out = 2.5; out < 30; out += 0.05) {
          course.sample(s.x - s.tangentZ * out * side, s.z + s.tangentX * out * side, hit);
          expect(Number.isFinite(hit.height)).toBe(true);
          // 离路边四米以内可能是石坎的立面,本来就陡。
          const beside = Math.abs(course.surfaceEdgeDistance(s.x - s.tangentZ * out * side, s.z + s.tangentX * out * side)) < 4.2;
          if (!Number.isNaN(last) && !beside) worst = Math.max(worst, Math.abs(hit.height - last));
          last = hit.height;
        }
      }
    }
    expect(worst).toBeLessThan(0.15);
  });

  it.each(RALLY_STAGES)('$name:没有看不见的墙;树和石头都不在路上', ({ seed }) => {
    const { course, track } = siteOf(seed);
    const hit = createGroundHit();
    const s = track.samples[300]!;
    course.sample(s.x, s.z, hit);
    expect(hit.wallLeft).toBe(-Infinity);
    expect(hit.wallRight).toBe(Infinity);
    const items = course.obstacles?.items ?? [];
    expect(items.length).toBeGreaterThan(300);
    for (const o of items) expect(course.surfaceEdgeDistance(o.x, o.z) - o.r).toBeGreaterThan(0);
  });

  it('开出路面照样能开,自己能开回来', () => {
    const site = siteOf(55);
    const { world, vehicle, race } = site;
    const before = race.resets;
    // 前面七十多米都没有坎、没有树的一段。
    const { course, track } = site;
    const clear = (row: number, out: number): boolean => {
      for (let k = 0; k < 26; k++) {
        const s = track.samples[row + k]!;
        const [x, z] = [s.x - s.tangentZ * out, s.z + s.tangentX * out];
        if (course.groundHeightAt(x, z) > s.y + 0.3 || course.obstacles!.near(x, z).length > 0) return false;
      }
      const [a, b] = [track.samples[row]!, track.samples[row + 25]!];
      return a.tangentX * b.tangentX + a.tangentZ * b.tangentZ > 0.98;
    };
    const row = track.samples.findIndex((_, i) => i > 30 && i < track.samples.length - 60 && (clear(i, 7.5) || clear(i, -7.5)));
    expect(row).toBeGreaterThan(0);
    place(site, row, clear(row, 7.5) ? 7.5 : -7.5);
    const input = { ...createInputFrame(), throttle: 0.7 };
    for (let i = 0; i < 200; i++) world.update(input, 1 / 60);
    expect(vehicle.groundSpeed).toBeGreaterThan(8);
    expect(vehicle.overturned).toBe(false);
    expect(race.resets).toBe(before);
  });

  it('正对着树开过去会停住,不会穿过去', () => {
    const site = siteOf(5);
    const { world, course, vehicle } = site;
    const tree = course.obstacles!.items.find((o) => {
      const d = course.surfaceEdgeDistance(o.x, o.z);
      return o.r < 0.6 && d > 5 && d < 9;
    })!;
    const hit = createGroundHit();
    course.sample(tree.x, tree.z, hit);
    const s = site.track.samples[hit.segment]!;
    const [dx, dz] = [tree.x - s.x, tree.z - s.z];
    const far = Math.hypot(dx, dz);
    vehicle.reset(s.x, s.z, Math.atan2(dx, dz));
    let hardest = 0;
    let past = -Infinity;
    for (let i = 0; i < 240; i++) {
      world.update({ ...createInputFrame(), throttle: 1 }, 1 / 60);
      hardest = Math.max(hardest, vehicle.wallNormalSpeed);
      past = Math.max(past, ((vehicle.position.x - tree.x) * dx + (vehicle.position.z - tree.z) * dz) / far);
    }
    expect(hardest).toBeGreaterThan(4);
    expect(past).toBeLessThan(0);
  });

  it('困在路外停几秒,放回离开路面的那一段,不是几百米外的检查点', () => {
    const site = siteOf(20);
    const { world, vehicle, race, track } = site;
    place(site, 700);
    for (let i = 0; i < 30; i++) world.update(createInputFrame(), 1 / 60);
    place(site, 702, 12);
    const arc = 702 * track.spacing;
    const before = race.resets;
    for (let i = 0; i < 60 * 9 && race.resets === before; i++) world.update(createInputFrame(), 1 / 60);
    expect(race.resets).toBe(before + 1);
    expect(Math.abs(vehicle.lateral)).toBeLessThan(3);
    expect(Math.abs(vehicle.arc - arc)).toBeLessThan(30);
  });
});

it('障碍物按格子找:挨着的都找得到,远的不来', () => {
  const map = new ObstacleMap([{ x: 7.9, z: 0, r: 0.3, top: 9 }, { x: 60, z: 60, r: 2, top: 3 }]);
  expect(map.near(9, 0)).toContain(0);
  expect(map.near(7, 0)).toContain(0);
  expect(map.near(30, 30)).toHaveLength(0);
});
