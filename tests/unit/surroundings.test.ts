import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/core/rng';
import { Course } from '../../src/game/course';
import { createPitLane } from '../../src/game/pitLane';
import { generateTrack } from '../../src/game/trackLayout';
import { TRACK } from '../../src/game/tuning';
import { planSurroundings } from '../../src/gfx/surroundings';

function build(seed: number): { course: Course; pit: ReturnType<typeof createPitLane> } {
  const rng = new Rng(seed);
  const layout = generateTrack(rng.fork());
  const pit = createPitLane(layout, layout.halfWidth + TRACK.shoulderWidth);
  return { course: new Course(layout, rng.fork(), pit), pit };
}

function nearest(course: Course, x: number, z: number): number {
  let best = Infinity;
  for (const p of course.layout.samples) best = Math.min(best, Math.hypot(p.x - x, p.z - z));
  return best;
}

describe('赛场外建筑群', () => {
  for (const seed of [42, 7, 1337]) {
    it(`seed ${seed}:有楼、离赛道够远、彼此不重叠、同 seed 结果相同`, () => {
      const { course, pit } = build(seed);
      const plan = planSurroundings(course, pit);
      const buildings = [...plan.offices, ...plan.sheds];
      // 「太空」是这次要解决的问题:每条赛道至少要有一批楼。
      expect(buildings.length).toBeGreaterThan(10);
      for (const b of buildings) {
        // 楼的任何一角都不能伸到护墙外 30 米以内(看台、广告牌那一圈)。
        expect(nearest(course, b.x, b.z) - Math.hypot(b.w, b.d) / 2).toBeGreaterThan(course.outerHalfWidth + 30);
      }
      for (let i = 0; i < buildings.length; i++) {
        for (let j = i + 1; j < buildings.length; j++) {
          const a = buildings[i]!;
          const b = buildings[j]!;
          expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan((Math.hypot(a.w, a.d) + Math.hypot(b.w, b.d)) / 2);
        }
      }
      expect(planSurroundings(course, pit)).toEqual(plan);
    });
  }
});
