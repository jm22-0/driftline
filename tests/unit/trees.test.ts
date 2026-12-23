import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/core/rng';
import { Course } from '../../src/game/course';
import { createPitLane } from '../../src/game/pitLane';
import { generateTrack } from '../../src/game/trackLayout';
import { TRACK } from '../../src/game/tuning';
import { planTrees, standZones } from '../../src/gfx/landscape';
import { planSurroundings } from '../../src/gfx/surroundings';

function build(seed: number): { course: Course; pit: ReturnType<typeof createPitLane> } {
  const rng = new Rng(seed);
  const layout = generateTrack(rng.fork());
  const pit = createPitLane(layout, layout.halfWidth + TRACK.shoulderWidth);
  return { course: new Course(layout, rng.fork(), pit), pit };
}

describe('树', () => {
  it.each([135, 107, 154])('seed %i:树冠不伸进赛道、维修道、楼房和看台', (seed) => {
    const { course, pit } = build(seed);
    const buildings = planSurroundings(course, pit);
    const stands = standZones(course, pit);
    const trees = planTrees(course, '高原岩地', buildings, stands);
    expect(trees).toEqual(planTrees(course, '高原岩地', buildings, stands));
    for (const t of trees) {
      if (t.far) continue;
      const crown = 3 * t.scale;
      expect(course.surfaceEdgeDistance(t.x, t.z)).toBeGreaterThan(crown);
      for (const z of stands) expect(Math.hypot(z.x - t.x, z.z - t.z)).toBeGreaterThan(z.r + crown);
      for (const b of [...buildings.offices, ...buildings.sheds]) {
        expect(Math.hypot(b.x - t.x, b.z - t.z)).toBeGreaterThan(Math.min(b.w, b.d) / 2 + crown);
      }
    }
  });

  /** 人类三次说「太空」:以前赛道边经常几百米一棵树都没有。 */
  it.each([135, 107, 154])('seed %i:开到哪儿,前方两侧都看得到树', (seed) => {
    const { course, pit } = build(seed);
    const trees = planTrees(course, '荒漠', planSurroundings(course, pit), standZones(course, pit));
    const { samples, spacing } = course.layout;
    let bare = 0;
    const step = Math.round(25 / spacing);
    let stops = 0;
    for (let row = 0; row < samples.length; row += step) {
      const s = samples[row];
      if (s === undefined) continue;
      stops++;
      const sides = [0, 0];
      for (const t of trees) {
        const dx = t.x - s.x;
        const dz = t.z - s.z;
        const ahead = dx * s.tangentX + dz * s.tangentZ;
        const side = dz * s.tangentX - dx * s.tangentZ;
        if (ahead > 0 && ahead < 120 && Math.abs(side) < 70) sides[side > 0 ? 1 : 0]!++;
      }
      if (Math.min(...sides) < 5) bare++;
    }
    expect(bare / stops).toBeLessThan(0.05);
  });
});
