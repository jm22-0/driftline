import { type BufferGeometry, type Group, Mesh } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { Rng } from '../../src/core/rng';
import { CarCondition } from '../../src/game/condition';
import { Course } from '../../src/game/course';
import { createGroundHit } from '../../src/game/groundQuery';
import { Physics, initPhysics } from '../../src/game/physics';
import { generateTrack } from '../../src/game/trackLayout';
import { CAR, RAIL } from '../../src/game/tuning';
import { Vehicle, wallReach } from '../../src/game/vehicle';
import { createBarriers, steelAt } from '../../src/gfx/barriers';
import { BentRails } from '../../src/gfx/bentRails';
import { createPalette } from '../../src/gfx/palette';

/* 钢护栏撞得弯(HANDOFF 第一百八十九节)。 */

const THEME = '高原岩地';

describe('钢护栏', () => {
  let course: Course;
  let barriers: Group;
  let row = -1;
  const hit = createGroundHit();

  beforeAll(async () => {
    await initPhysics();
    const rng = new Rng(110);
    course = new Course(generateTrack(rng.fork()), rng.fork());
    course.layRails((r, side) => steelAt(course, null, THEME, r, side));
    barriers = createBarriers(course, new Rng(3), { ...createPalette(new Rng(110)), themeName: THEME }, null);
    const { samples } = course.layout;
    row = samples.findIndex((s, i) => {
      if (i < 60 || i > samples.length - 60) return false;
      const d = -(course.outerHalfWidth - 1);
      course.sample(s.x - s.tangentZ * d, s.z + s.tangentX * d, hit);
      const later = samples[i + 8];
      return hit.railLeft && later !== undefined && s.tangentX * later.tangentX + s.tangentZ * later.tangentZ > 0.9995;
    });
  });

  /** 车头正对左墙撞上去;返回车、碰上那一步之后越过墙线多少米,以及一秒之后多少。 */
  function crash(kmh: number, watch?: (car: Vehicle) => void): { car: Vehicle; first: number; later: number } {
    const s = course.layout.samples[row];
    if (s === undefined) throw new Error('没有合适的一行');
    const physics = new Physics();
    const car = new Vehicle(course, physics);
    const d = -(course.outerHalfWidth - 2.7);
    // 左墙在 +(tangentZ, −tangentX) 那边。
    car.reset(s.x - s.tangentZ * d, s.z + s.tangentX * d, Math.atan2(s.tangentZ, -s.tangentX));
    const v = kmh / 3.6;
    physics.setVelocity((car as unknown as { body: Parameters<Physics['setVelocity']>[0] }).body, s.tangentZ * v, 0, -s.tangentX * v, 0, 0, 0);
    const over = (): number => {
      course.sample(car.position.x, car.position.z, hit);
      const facing = Math.sin(car.yaw) * hit.tangentZ - Math.cos(car.yaw) * hit.tangentX;
      return hit.wallLeft + wallReach(facing) - hit.lateral;
    };
    const idle = createInputFrame();
    let first = Number.NaN;
    for (let i = 0; i < 240 && Number.isNaN(first); i++) {
      car.update(idle, 1 / 60);
      if (car.wallNormalSpeed > 0) first = over();
      watch?.(car);
    }
    for (let i = 0; i < 90; i++) {
      car.update(idle, 1 / 60);
      watch?.(car);
    }
    return { car, first, later: over() };
  }

  it('撞得狠车陷进去一截,越快越深,之后被推回来', () => {
    const slow = crash(8);
    const middling = crash(40);
    const fast = crash(110);
    expect(slow.first).toBeLessThan(0.02);
    expect(middling.first).toBeGreaterThan(0.12);
    expect(fast.first).toBeGreaterThan(middling.first + 0.15);
    expect(fast.first).toBeLessThanOrEqual(RAIL.most + 0.02);
    expect(fast.later).toBeLessThan(0.02);
  });

  it('梁往外弯,回到撞之前就直回来,重开一局也是', () => {
    const steel = barriers.getObjectByName('steel-barrier') as Group;
    const bent = new BentRails(steel, course);
    const meshes = steel.children.filter((child): child is Mesh<BufferGeometry> => child instanceof Mesh);
    const whole = meshes.map((mesh) => mesh.geometry);
    const changed = (): number => meshes.filter((mesh, i) => mesh.geometry !== whole[i]).length;
    const farthest = (): number => {
      let most = 0;
      for (const mesh of meshes.filter((m, i) => m.geometry !== whole[i])) {
        const p = mesh.geometry.getAttribute('position');
        const n = mesh.geometry.getAttribute('normal');
        for (let i = 0; i < p.count; i++) {
          expect(Math.hypot(n.getX(i), n.getY(i), n.getZ(i))).toBeCloseTo(1, 4);
          course.sample(p.getX(i), p.getZ(i), hit);
          if (Number.isFinite(hit.lateral)) most = Math.max(most, Math.abs(hit.lateral) - course.outerHalfWidth);
        }
      }
      return most;
    };
    bent.record(9);
    crash(8, (car) => bent.update([car]));
    expect(changed()).toBe(0);
    crash(110, (car) => bent.update([car]));
    expect(bent.count).toBeGreaterThan(0);
    expect(changed()).toBeGreaterThan(0);
    // 立柱本来就伸到 0.19 米;弯了之后更远,但不会穿到防护网后面老远。
    expect(farthest()).toBeGreaterThan(0.45);
    expect(farthest()).toBeLessThan(0.75);
    bent.load(9);
    expect(bent.count).toBe(0);
    expect(changed()).toBe(0);
    crash(110, (car) => bent.update([car]));
    bent.clear();
    expect(changed()).toBe(0);
  });

  it('斜着撞上去,先碰到的车角和侧面分着吃', () => {
    const [ahead, aside] = [Math.sin((35 * Math.PI) / 180), Math.cos((35 * Math.PI) / 180)];
    const corner = new CarCondition();
    corner.addImpact(18, ahead, aside, 1, 1.7 / (CAR.bodyLength / 2));
    const flank = new CarCondition();
    flank.addImpact(18, ahead, aside, 1, 0);
    expect(corner.zones.front).toBeCloseTo(corner.zones.left, 1);
    expect(flank.zones.left).toBeGreaterThan(flank.zones.front);
    // 压在一小块上,合起来也坏得更重。
    expect(corner.zones.front + corner.zones.left).toBeGreaterThan(1.2 * (flank.zones.front + flank.zones.left));
    expect(corner.spots.front).toBeGreaterThan(0.8);
    const tail = new CarCondition();
    tail.addImpact(18, 0.1, 1, 1, -0.95);
    expect(tail.zones.rear).toBeGreaterThan(0.4);
  });
});
