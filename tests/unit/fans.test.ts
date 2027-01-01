import { InstancedMesh, LOD, Object3D } from 'three';
import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/core/rng';
import { Course } from '../../src/game/course';
import { createPitLane } from '../../src/game/pitLane';
import { generateTrack } from '../../src/game/trackLayout';
import { CROWD_DETAIL, TRACK } from '../../src/game/tuning';
import { planCrowd } from '../../src/gfx/crowd';
import { lookOf } from '../../src/gfx/detail';
import { chunk, createFans, fillSeats, fillStands, standingFans } from '../../src/gfx/fans';
import { STAND_TIER_RISE } from '../../src/gfx/startFacilities';
import { planSurroundings } from '../../src/gfx/surroundings';

function build(seed: number): { course: Course; pit: ReturnType<typeof createPitLane> } {
  const rng = new Rng(seed);
  const layout = generateTrack(rng.fork());
  const pit = createPitLane(layout, layout.halfWidth + TRACK.shoulderWidth);
  return { course: new Course(layout, rng.fork(), pit), pit };
}

describe('精细观众', () => {
  const { course, pit } = build(110);
  const base = course.outerHalfWidth + 3;
  const stand = fillSeats(course, { rows: [0, 1, 2, 3, 4, 5, 6, 7, 8], side: -1, base, tiers: 4, front: 1.4 }, 7);

  it('椅子在赛道外、一排比一排高,朝着赛道;同样的输入排出同样的人', () => {
    expect(stand.seats.length).toBeGreaterThan(30);
    for (const seat of stand.seats) {
      let near = Infinity;
      let to = [0, 0];
      for (const s of course.layout.samples) {
        const d = Math.hypot(s.x - seat.x, s.z - seat.z);
        if (d < near) [near, to] = [d, [s.x - seat.x, s.z - seat.z]];
      }
      expect(near).toBeGreaterThan(course.outerHalfWidth + 2);
      expect((Math.sin(seat.yaw) * (to[0] ?? 0) + Math.cos(seat.yaw) * (to[1] ?? 0)) / near).toBeGreaterThan(0.9);
    }
    const [low, next] = stand.seats;
    expect((next?.y ?? 0) - (low?.y ?? 0)).toBeCloseTo(STAND_TIER_RISE, 5);
    expect(stand.fans.length / stand.seats.length).toBeGreaterThan(CROWD_DETAIL.taken - 0.12);
    expect(fillSeats(course, { rows: [0, 1, 2, 3, 4, 5, 6, 7, 8], side: -1, base, tiers: 4, front: 1.4 }, 7)).toEqual(stand);
  });

  it('分段一个不丢,每段都有远、中、近三套,人数一样', () => {
    const people = standingFans(course, planCrowd(course, pit, planSurroundings(course, pit)).people);
    expect(chunk(people, CROWD_DETAIL.chunk).flat()).toEqual(people);
    const root = createFans([{ fans: people, seats: [] }, stand]);
    const count = (o: Object3D | undefined): number => {
      let n = 0;
      o?.traverse((c) => (n += c instanceof InstancedMesh ? c.count : 0));
      return n;
    };
    let total = 0;
    for (const child of root.children) {
      if (!(child instanceof LOD) || child.name === 'stand-seats') continue;
      const [near, middle, far] = child.levels;
      expect(count(near?.object)).toBe(count(middle?.object));
      expect(count(near?.object)).toBe(count(far?.object));
      total += count(near?.object);
    }
    expect(total).toBe(people.length + stand.fans.length);
  });

  it('画影子的那一份也知道每个人的节拍', () => {
    const people = standingFans(course, planCrowd(course, pit, planSurroundings(course, pit)).people);
    const root = createFans([{ fans: people.slice(0, 200), seats: [] }]);
    let casters = 0;
    root.traverse((child) => {
      if (!(child instanceof InstancedMesh) || !child.castShadow || child.geometry.getAttribute('who') === undefined) return;
      casters++;
      expect(child.customDepthMaterial).toBeDefined();
      expect(lookOf(child)?.shadow?.getAttribute('who')).toBe(child.geometry.getAttribute('who'));
    });
    expect(casters).toBeGreaterThan(0);
  });

  it('人物模型没加载上就什么都不换', () => {
    const scene = new Object3D();
    const crowd = new Object3D();
    crowd.name = 'crowd';
    scene.add(crowd);
    fillStands(scene, course, null);
    expect(crowd.children).toEqual([]);
  });
});
