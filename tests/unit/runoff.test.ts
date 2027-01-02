import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { Rng } from '../../src/core/rng';
import { Course } from '../../src/game/course';
import { cornerOutsideSide } from '../../src/game/corners';
import { CURATED_TRACKS } from '../../src/game/curatedTracks';
import { createGroundHit } from '../../src/game/groundQuery';
import { Physics, initPhysics } from '../../src/game/physics';
import { createPitLane, pitRowIndex } from '../../src/game/pitLane';
import { generateTrack } from '../../src/game/trackLayout';
import { RUNOFF, TRACK } from '../../src/game/tuning';
import { Vehicle } from '../../src/game/vehicle';

function build(seed: number): Course {
  const rng = new Rng(seed);
  const track = generateTrack(rng.fork());
  return new Course(track, rng.fork(), createPitLane(track, TRACK.halfWidth + TRACK.shoulderWidth));
}

describe('弯外的缓冲区', () => {
  beforeAll(async () => {
    await initPhysics();
  });

  it.each(CURATED_TRACKS.map(({ seed }) => seed))('赛道 %i 的弯外都有;维修区和发车直道不退;墙斜得不陡,也不碰到另一段路', (seed) => {
    const course = build(seed);
    const { samples, spacing } = course.layout;
    const n = samples.length;
    const outside = cornerOutsideSide(course);
    let widened = 0;
    let corners = 0;
    for (let row = 0; row < n; row++) {
      for (const side of [-1, 1] as const) {
        const extra = course.edgeAt(row, side) - course.outerHalfWidth;
        if (outside[row] === side) {
          corners++;
          if (extra > 2) widened++;
        }
        expect(Math.abs(course.edgeAt(row + 1, side) - course.edgeAt(row, side)) / spacing).toBeLessThan(0.4);
        if (extra === 0) continue;
        expect(extra).toBeLessThanOrEqual(RUNOFF.most);
        expect(Math.min(row, n - row) * spacing).toBeGreaterThan(100);
        if (side === 1 && course.pit !== null) expect(pitRowIndex(course.pit, row)).toBeLessThan(0);
        const s = samples[row]!;
        const d = side * course.edgeAt(row, side);
        const x = s.x - s.tangentZ * d;
        const z = s.z + s.tangentX * d;
        // 几百万对距离,一对断言一次光断言就要半分钟。
        let nearest = Infinity;
        for (let j = 0; j < n; j += 3) {
          const apart = Math.abs(j - row);
          if (Math.min(apart, n - apart) * spacing < RUNOFF.sameStretch) continue;
          nearest = Math.min(nearest, Math.hypot(samples[j]!.x - x, samples[j]!.z - z));
        }
        expect(nearest).toBeGreaterThan(course.outerHalfWidth + 8);
      }
    }
    expect(widened / corners).toBeGreaterThan(0.5);
  });

  it('顶到边上都踩得着地,和画出来的是同一块面', () => {
    const course = build(110);
    const hit = createGroundHit();
    const left = course.buildEdgeLine(-1);
    course.layout.samples.forEach((s, row) => {
      const d = -(course.edgeAt(row, -1) - 0.1);
      course.sample(s.x - s.tangentZ * d, s.z + s.tangentX * d, hit);
      expect(hit.onTrack).toBe(true);
      expect(Math.abs(hit.height - (left[row * 3 + 1] ?? 0))).toBeLessThan(0.12);
    });
  });

  it('120 km/h 冲出去:砂石先把车拖慢,撞墙比没有缓冲区时轻得多', () => {
    const course = build(110);
    const n = course.layout.samples.length;
    let row = 0;
    for (let r = 0; r < n; r++) if (course.edgeAt(r, -1) > course.edgeAt(row, -1)) row = r;
    const s = course.layout.samples[row]!;
    const physics = new Physics();
    const car = new Vehicle(course, physics);
    // 斜 45° 冲向左墙。左是 (tangentZ, −tangentX)。
    const dx = (s.tangentX + s.tangentZ) * Math.SQRT1_2;
    const dz = (s.tangentZ - s.tangentX) * Math.SQRT1_2;
    car.reset(s.x, s.z, Math.atan2(dx, dz));
    const v = 120 / 3.6;
    physics.setVelocity((car as unknown as { body: Parameters<Physics['setVelocity']>[0] }).body, dx * v, 0, dz * v, 0, 0, 0);
    const input = { ...createInputFrame(), airBrake: 1 };
    let hitAt = 0;
    for (let i = 0; i < 600 && hitAt === 0 && car.groundSpeed > 0.5; i++) {
      car.update(input, 1 / 60);
      hitAt = car.wallNormalSpeed;
    }
    expect(hitAt).toBeLessThan(v * Math.SQRT1_2 * 0.75);
  });
});
