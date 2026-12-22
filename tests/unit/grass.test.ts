import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/core/rng';
import { Course } from '../../src/game/course';
import { createGroundHit } from '../../src/game/groundQuery';
import { createPitLane } from '../../src/game/pitLane';
import { generateTrack } from '../../src/game/trackLayout';
import { TRACK } from '../../src/game/tuning';
import { planCrowd } from '../../src/gfx/crowd';
import { planGrass, planVerge } from '../../src/gfx/grass';
import { planSurroundings } from '../../src/gfx/surroundings';
import { GRAVEL_WIDTH } from '../../src/gfx/terrainMesh';

describe('护墙外草丛', () => {
  it('草都在护墙外、避开看台,数量够、同 seed 一致', () => {
    for (const seed of [42, 7]) {
      const rng = new Rng(seed);
      const layout = generateTrack(rng.fork());
      const pit = createPitLane(layout, layout.halfWidth + TRACK.shoulderWidth);
      const course = new Course(layout, rng.fork(), pit);
      const zones = planCrowd(course, pit, planSurroundings(course, pit)).zones;
      const spots = planGrass(course, '高原岩地', pit, zones);
      expect(spots.length).toBeGreaterThan(5000);
      // 弯道内侧的采样点会离草更近,所以对全部采样点量最近距离。
      for (const s of spots.filter((_, i) => i % 50 === 0)) {
        let best = Infinity;
        for (const p of layout.samples) best = Math.min(best, Math.hypot(p.x - s.x, p.z - s.z));
        expect(best).toBeGreaterThan(course.outerHalfWidth);
      }
      expect(planGrass(course, '高原岩地', pit, zones)).toEqual(spots);
      // 墙根碎石带让出来,只剩零星杂草。
      const inGravel = spots.filter((s) => course.surfaceEdgeDistance(s.x, s.z) < GRAVEL_WIDTH).length;
      expect(inGravel).toBeGreaterThan(0);
      expect(inGravel / spots.length).toBeLessThan(0.05);
    }
  });

  it('墙根矮草都贴着护墙内侧,不长到路面和维修道上,同 seed 一致', () => {
    for (const seed of [42, 7]) {
      const rng = new Rng(seed);
      const layout = generateTrack(rng.fork());
      const pit = createPitLane(layout, layout.halfWidth + TRACK.shoulderWidth);
      const course = new Course(layout, rng.fork(), pit);
      const spots = planVerge(course, '高原岩地', pit);
      expect(spots.length).toBeGreaterThan(500);
      const hit = createGroundHit();
      for (const s of spots) {
        course.sample(s.x, s.z, hit);
        expect(hit.onTrack).toBe(true);
        expect(hit.inPit).toBe(false);
        expect(Math.abs(hit.lateral)).toBeGreaterThan(course.outerHalfWidth - 1.5);
        expect(s.y).toBe(hit.height);
      }
      expect(planVerge(course, '高原岩地', pit)).toEqual(spots);
    }
  });
});
