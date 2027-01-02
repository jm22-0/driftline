import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { Rng } from '../../src/core/rng';
import { Course } from '../../src/game/course';
import { createGroundHit } from '../../src/game/groundQuery';
import { kerbProfile } from '../../src/game/kerb';
import { initPhysics, Physics } from '../../src/game/physics';
import { createPitLane } from '../../src/game/pitLane';
import { generateTrack } from '../../src/game/trackLayout';
import { EMBANKMENT, KERB } from '../../src/game/tuning';
import { Vehicle } from '../../src/game/vehicle';
import { planEmbankments } from '../../src/gfx/embankments';
import { raisedKerbs } from '../../src/gfx/kerbMesh';

/* 抬起来的路缘和护墙外的土坡(HANDOFF 第二百一十四节)。 */

const hit = createGroundHit();
let course: Course;

beforeAll(async () => {
  await initPhysics();
  const rng = new Rng(110);
  const layout = generateTrack(rng.fork());
  const pit = createPitLane(layout, layout.halfWidth + 7);
  course = new Course(layout, rng.fork(), pit);
  course.layRelief(planEmbankments(course, pit));
});

describe('路缘', () => {
  it('剖面从路面起、落回地面,中间不断开', () => {
    expect(kerbProfile(0)).toBe(0);
    expect(kerbProfile(KERB.foot)).toBe(0);
    for (let d = 0; d < 1.4; d += 0.01) expect(Math.abs(kerbProfile(d + 0.01) - kerbProfile(d))).toBeLessThan(0.006);
  });

  it('看见的坡就是压到的坡', () => {
    const mesh = raisedKerbs(course);
    expect(mesh.kerb.length).toBeGreaterThan(1000);
    let worst = 0;
    for (let i = 0; i < mesh.kerb.length; i += 7) {
      const y = mesh.positions[i * 3 + 1] as number;
      course.sample(mesh.positions[i * 3] as number, mesh.positions[i * 3 + 2] as number, hit);
      if (Math.abs(hit.lateral) < course.halfWidth + 0.1 || Math.abs(hit.lateral) > course.halfWidth + 1.1) continue;
      const off = Math.abs(hit.height + hit.kerb - y);
      worst = Math.max(worst, off);
    }
    expect(worst).toBeLessThan(0.03);
  });

  it('骑着路缘开会颠,但不弹飞、也不甩出去', () => {
    const { samples } = course.layout;
    // 一段长一点的路缘,正好有一侧轮子压在上面。
    const row = samples.findIndex((_, i) => i > 30 && i < samples.length - 30 && course.kerbs.slice(i, i + 14).every((k) => k === 1));
    const run = (lateral: number): { rough: number; share: number; air: number; slip: number } => {
      const s = samples[row]!;
      const physics = new Physics();
      const car = new Vehicle(course, physics);
      car.reset(s.x - s.tangentZ * lateral, s.z + s.tangentX * lateral, Math.atan2(s.tangentX, s.tangentZ));
      physics.setVelocity((car as unknown as { body: Parameters<Physics['setVelocity']>[0] }).body, s.tangentX * 30, 0, s.tangentZ * 30, 0, 0, 0);
      const out = { rough: 0, share: 0, air: 0, slip: 0 };
      let before = 0;
      for (let i = 0; i < 45; i++) {
        car.update(createInputFrame(), 1 / 60);
        // 车身上下的速度变得多厉害,就是坐在车里感觉到的颠。
        if (i > 12) out.rough += Math.abs(car.velocity.y - before);
        before = car.velocity.y;
        out.share = Math.max(out.share, car.kerbShare);
        out.air += car.grounded ? 0 : 1;
        out.slip = Math.max(out.slip, Math.abs(car.lateralSpeed));
      }
      return out;
    };
    const road = run(0);
    const kerb = run(course.halfWidth - 0.1);
    expect(road.share).toBe(0);
    expect(kerb.share).toBeGreaterThan(0.3);
    expect(kerb.rough).toBeGreaterThan(road.rough * 1.5);
    expect(kerb.air).toBe(0);
    expect(kerb.slip).toBeLessThan(1.5);
  });
});

describe('护墙外的土坡', () => {
  it('不伸进路面,墙外确实有几米高的坡', () => {
    let top = 0;
    for (const s of course.layout.samples) {
      for (const side of [-1, 1]) {
        const base = s.y;
        const at = (out: number): number => {
          const d = side * (course.outerHalfWidth + out);
          return course.groundHeightAt(s.x - s.tangentZ * d, s.z + s.tangentX * d) - base;
        };
        expect(Math.abs(at(-0.5))).toBeLessThan(0.3);
        top = Math.max(top, at(EMBANKMENT.crest + 8));
      }
    }
    expect(top).toBeGreaterThan(4);
  });
});
