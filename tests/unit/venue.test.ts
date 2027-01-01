import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/core/rng';
import { Course } from '../../src/game/course';
import { CURATED_TRACKS } from '../../src/game/curatedTracks';
import { createPitLane } from '../../src/game/pitLane';
import { generateTrack } from '../../src/game/trackLayout';
import { planCrowd } from '../../src/gfx/crowd';
import { standZones } from '../../src/gfx/landscape';
import { paddockZones } from '../../src/gfx/paddock';
import { planSurroundings } from '../../src/gfx/surroundings';
import { createVenue, planVenue } from '../../src/gfx/venue';
import type { Mesh } from 'three';

describe('场边设施', () => {
  for (const { seed, name } of CURATED_TRACKS) {
    it(`${name}:圈上摆得满,不压路面,不压看台和维修区`, () => {
      const rng = new Rng(seed);
      rng.fork();
      rng.fork();
      const layout = generateTrack(rng.fork());
      const pit = createPitLane(layout, layout.halfWidth + 7);
      const course = new Course(layout, rng.fork(), pit);
      const near = planSurroundings(course, pit);
      const zones = [...planCrowd(course, pit, near).zones, ...standZones(course, pit), ...paddockZones(course, pit)];
      const items = planVenue(course, [...near.offices, ...near.sheds, ...near.paddock], zones);
      expect(items.length).toBeGreaterThan(40);
      expect(items.filter((i) => i.kind === 'wheel').length).toBe(1);
      const venue = createVenue(course, items);
      let triangles = 0;
      let closest = Infinity;
      for (const mesh of venue.children as Mesh[]) {
        const p = mesh.geometry.getAttribute('position');
        triangles += p.count / 3;
        for (let i = 0; i < p.count; i += 7) closest = Math.min(closest, course.surfaceEdgeDistance(p.getX(i), p.getZ(i)));
      }
      expect(closest).toBeGreaterThan(3);
      expect(triangles).toBeLessThan(400_000);
      for (const item of items) for (const z of zones) expect(Math.hypot(item.x - z.x, item.z - z.z)).toBeGreaterThan(z.r);
    });
  }
});
