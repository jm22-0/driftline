import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/core/rng';
import { Course } from '../../src/game/course';
import { createPitLane } from '../../src/game/pitLane';
import { generateTrack } from '../../src/game/trackLayout';
import { TRACK } from '../../src/game/tuning';
import { planTrees, standZones } from '../../src/gfx/landscape';
import { planSurroundings } from '../../src/gfx/surroundings';
import { GRAVEL_WIDTH } from '../../src/gfx/terrainMesh';
import { Canopy, planWoodland } from '../../src/gfx/woodland';

const rng = new Rng(110);
const layout = generateTrack(rng.fork());
const pit = createPitLane(layout, layout.halfWidth + TRACK.shoulderWidth);
const course = new Course(layout, rng.fork(), pit);
const zones = standZones(course, pit);
const trees = planTrees(course, '高原岩地', planSurroundings(course, pit), zones);

describe('林子里的地面', () => {
  const plan = planWoodland(course, '高原岩地', trees, zones);

  it('植物和倒木都在碎石带外、不进看台,而且挨着树;同样的输入排出同样的结果', () => {
    expect(plan.plants.length).toBeGreaterThan(5000);
    expect(plan.wood.length).toBeGreaterThan(200);
    const near = trees.filter((t) => !t.far);
    for (const p of [...plan.plants.filter((_, i) => i % 40 === 0), ...plan.wood]) {
      expect(course.surfaceEdgeDistance(p.x, p.z)).toBeGreaterThan(GRAVEL_WIDTH);
      expect(zones.every((o) => Math.hypot(o.x - p.x, o.z - p.z) > o.r)).toBe(true);
      expect(Math.min(...near.map((t) => Math.hypot(t.x - p.x, t.z - p.z)))).toBeLessThan(12);
    }
    expect(planWoodland(course, '高原岩地', trees, zones)).toEqual(plan);
  });

  it('荒漠里没有蕨', () => {
    expect(planWoodland(course, '荒漠', trees, zones).plants.every((p) => p.tile > 3)).toBe(true);
  });

  it('遮盖图:树下是暗的,离树远的地方是 0,图外面也是 0', () => {
    const canopy = new Canopy([{ x: 10, z: -20, scale: 1, conifer: true, far: false }], -500, -500, 1000, 1000);
    expect(canopy.at(10, -20)).toBeGreaterThan(0.7);
    expect(canopy.at(10, -8)).toBe(0);
    expect(canopy.at(900, 0)).toBe(0);
  });
});
