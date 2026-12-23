import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { Rng } from '../../src/core/rng';
import { Course } from '../../src/game/course';
import { createGroundHit } from '../../src/game/groundQuery';
import { Physics, initPhysics } from '../../src/game/physics';
import { createPitLane } from '../../src/game/pitLane';
import { generateTrack } from '../../src/game/trackLayout';
import { CAR, TRACK } from '../../src/game/tuning';
import { Vehicle, contactOffset, wallReach } from '../../src/game/vehicle';

/*
 * 撞墙的反应(HANDOFF 第一百二十七节)。人类原话:「并不是像一个塑料弹开来一样的……
 * 不同地方不同速度反应不同」。改之前撞哪里、多快都按 0.25 弹回来,车身一点不转。
 */

const RAD = Math.PI / 180;

describe('撞墙的反应', () => {
  let course: Course;
  /** 左侧是混凝土墙、前后都够直的一行。 */
  let straight = -1;
  const hit = createGroundHit();

  beforeAll(async () => {
    await initPhysics();
    const rng = new Rng(42);
    const layout = generateTrack(rng.fork());
    course = new Course(layout, rng.fork(), createPitLane(layout, layout.halfWidth + TRACK.shoulderWidth));
    const rows = layout.samples;
    let least = 1;
    for (let row = 20; row < rows.length - 20; row++) {
      let bend = 0;
      for (let k = -8; k < 14; k++) {
        const a = rows[row + k];
        const b = rows[row + k + 1];
        if (a && b) bend = Math.max(bend, Math.abs(a.tangentX * b.tangentZ - a.tangentZ * b.tangentX));
      }
      const s = rows[row];
      if (!s) continue;
      const d = course.outerHalfWidth - 2;
      course.sample(s.x + s.tangentZ * d, s.z - s.tangentX * d, hit);
      if (bend < least && !hit.softLeft && hit.wallLeft === -course.outerHalfWidth) {
        least = bend;
        straight = row;
      }
    }
  });

  /**
   * 以 `kmh` 的速度、和墙成 `deg` 度撞上左墙;`turn` 是车头相对行进方向的偏角
   * (0 车头先到,180 车尾先到)。返回撞上那一刻的反弹比例和随后 1 秒里车头转了多少度。
   */
  function crash(
    kmh: number,
    deg: number,
    turn = 0,
  ): { bounce: number; turned: number; spin: number; kept: number; hop: number; nod: number; back: number } {
    const s = course.layout.samples[straight];
    if (s === undefined) throw new Error('采样点缺失');
    const v = kmh / 3.6;
    const along = Math.atan2(s.tangentX, s.tangentZ);
    const heading = along + deg * RAD;
    const yaw = heading + turn * RAD;
    const lateral = -course.outerHalfWidth + wallReach(Math.sin(yaw - along)) + 0.4;
    const physics = new Physics();
    const car = new Vehicle(course, physics);
    car.reset(s.x - s.tangentZ * lateral, s.z + s.tangentX * lateral, yaw);
    physics.setVelocity((car as unknown as { body: Parameters<Physics['setVelocity']>[0] }).body, Math.sin(heading) * v, 0, Math.cos(heading) * v, 0, 0, 0);
    const input = createInputFrame();
    let bounce = -1;
    let turned = 0;
    let spin = 0;
    let kept = 0;
    let hop = 0;
    let nod = 0;
    let back = 0;
    let rest = 0;
    let before = car.yaw;
    for (let i = 0, since = -1; i < 240 && since < 60; i++) {
      car.update(input, 1 / 60);
      const step = Math.atan2(Math.sin(car.yaw - before), Math.cos(car.yaw - before));
      before = car.yaw;
      if (since < 0 && car.wallNormalSpeed > 0) {
        since = 0;
        rest = car.position.y;
        course.sample(car.position.x, car.position.z, hit);
        const out = car.velocity.x * -hit.tangentZ + car.velocity.z * hit.tangentX;
        bounce = out / (v * Math.sin(deg * RAD));
      }
      if (since >= 0) {
        since++;
        const q = car.orientation;
        hop = Math.max(hop, car.position.y - rest);
        // 正 = 车头朝下。
        nod = Math.max(nod, Math.asin(2 * (q.w * q.x - q.y * q.z)) / RAD);
        back = Math.max(back, car.velocity.x * -hit.tangentZ + car.velocity.z * hit.tangentX);
        turned += step / RAD;
        spin = Math.max(spin, Math.abs(car.yawRate) / RAD);
        if (since === 30) kept = car.groundSpeed / v;
      }
    }
    expect(bounce, '得真的撞上墙').not.toBe(-1);
    return { bounce, turned, spin, kept, hop, nod, back };
  }

  it('受力点:整面贴上时正对质心,只碰一个角时落在那个角上', () => {
    const at = { forward: 0, left: 0 };
    contactOffset(1, 0, 0.1, at);
    expect(at.left).toBeCloseTo(0, 9);
    contactOffset(0, 1, 0.1, at);
    expect(at.forward).toBeCloseTo(0, 9);
    expect(at.left).toBeCloseTo(CAR.halfWidth, 9);
    contactOffset(Math.sin(0.6), Math.cos(0.6), 0.05, at);
    expect(at.forward).toBeGreaterThan(1);
    expect(at.left).toBeGreaterThan(0.5);
  });

  it('越快弹得越少:正撞 15 km/h 还弹一点,60 km/h 以上几乎不弹', () => {
    const [slow, mid, fast] = [crash(15, 90), crash(60, 90), crash(140, 90)];
    expect(slow.bounce).toBeGreaterThan(0.1);
    expect(mid.bounce).toBeLessThan(0.05);
    expect(fast.bounce).toBeLessThan(mid.bounce);
  });

  it('正撞不转,斜着撞到车头一角会被拨向和墙平行', () => {
    expect(Math.abs(crash(60, 90).turned)).toBeLessThan(3);
    // 左墙在左边:车头朝左扎(yaw 为正),拨顺就是往右转(负)。
    expect(crash(60, 30).turned).toBeLessThan(-15);
    const fast = crash(140, 30);
    expect(fast.turned).toBeLessThan(-15);
    expect(fast.kept, '被拨顺之后贴着墙滑出去').toBeGreaterThan(0.5);
  });

  it('撞的地方不同,转法不同;再狠也不会拧得比一秒一圈快', () => {
    const nose = crash(100, 30);
    const side = crash(100, 30, -90);
    const drift = crash(100, 30, -40);
    expect(Math.abs(nose.turned - side.turned)).toBeGreaterThan(60);
    expect(Math.abs(nose.turned - drift.turned)).toBeGreaterThan(60);
    for (const kmh of [60, 140, 200]) {
      for (const turn of [0, -40, -90, 180]) expect(crash(kmh, 30, turn).spin).toBeLessThan(380);
    }
  });

  it('狠狠正撞:车头往下扎、车尾翘起、离地,再弹回来一小段;不会翻过去', () => {
    const hard = crash(140, 90);
    expect(hard.nod).toBeGreaterThan(9);
    expect(hard.nod).toBeLessThan(35);
    expect(hard.hop).toBeGreaterThan(0.15);
    expect(hard.hop).toBeLessThan(0.8);
    expect(hard.back).toBeGreaterThan(0.4);
  });

  it('轻轻蹭墙不颠', () => {
    const light = crash(60, 10);
    expect(light.nod).toBeLessThan(3);
    expect(light.hop).toBeLessThan(0.03);
  });

  it('贴着墙磨比正常开慢得多', () => {
    const run = (steer: number): number => {
      const s = course.layout.samples[straight];
      if (s === undefined) throw new Error('采样点缺失');
      const car = new Vehicle(course, new Physics());
      const lateral = -course.outerHalfWidth + CAR.halfWidth + 0.05;
      car.reset(s.x - s.tangentZ * lateral, s.z + s.tangentX * lateral, Math.atan2(s.tangentX, s.tangentZ));
      const input = createInputFrame();
      input.throttle = 1;
      input.steer = steer;
      for (let i = 0; i < 150; i++) car.update(input, 1 / 60);
      return car.groundSpeed;
    };
    const [a, b] = [run(1), run(-1)];
    expect(Math.min(a, b)).toBeLessThan(run(0) * 0.8);
  });
});
