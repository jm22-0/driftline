import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/core/rng';
import { Course } from '../../src/game/course';
import { createPitLane } from '../../src/game/pitLane';
import { generateTrack } from '../../src/game/trackLayout';
import { TRACK } from '../../src/game/tuning';
import { planCrowd } from '../../src/gfx/crowd';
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

describe('赛道边观众与围挡', () => {
  it('弯道外侧有人、有围挡,站在路肩外缘之外,且同 seed 结果一致', () => {
    for (const seed of [42, 7, 1337]) {
      const { course, pit } = build(seed);
      const plan = planCrowd(course, pit, planSurroundings(course, pit));
      expect(plan.people.length).toBeGreaterThan(300);
      expect(plan.boards.length).toBeGreaterThan(40);
      for (const p of plan.people) {
        expect(nearest(course, p.x, p.z)).toBeGreaterThan(course.outerHalfWidth + 2);
      }
      expect(planCrowd(course, pit, planSurroundings(course, pit))).toEqual(plan);
    }
  });
});
