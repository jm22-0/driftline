import { beforeAll, describe, expect, it } from 'vitest';
import type { InputFrame } from '../../src/core/input';
import { FIXED_DT } from '../../src/core/loop';
import { Rng } from '../../src/core/rng';
import { StateTape } from '../../src/core/stateTape';
import { Physics, createBodyState, initPhysics } from '../../src/game/physics';
import { REWIND } from '../../src/game/tuning';
import { World } from '../../src/game/world';

beforeAll(initPhysics);

/** 每一步该踩什么,只看是第几步:重跑一遍输入完全一样。 */
function pedals(step: number): InputFrame {
  return { throttle: step % 170 < 140 ? 1 : 0, reverse: 0, steer: Math.sin(step / 40) * 0.12, airBrake: step % 170 > 150 ? 0.6 : 0 };
}

/** 能影响后面怎么跑的东西都写进来。 */
function portrait(world: World): number[] {
  const out: number[] = [];
  for (const car of [world.vehicle, ...world.rivals]) {
    out.push(...car.position.toArray(), ...car.velocity.toArray(), ...car.orientation.toArray(), car.gearbox.rpm, car.fuel.litres);
    out.push(car.condition.tireWear, car.condition.brakeHeat, car.condition.damage, car.steerAngle);
    for (const wheel of car.wheelViews) out.push(wheel.spin, wheel.length, wheel.rollAngle);
  }
  out.push(world.race?.lapTime ?? 0, world.race?.laps ?? 0, world.session?.elapsed ?? 0, ...world.chase.camera.position.toArray());
  for (const row of world.standings?.order ?? []) out.push(row.distance, row.position);
  return out;
}

function rewindAll(world: World, hold: boolean): void {
  expect(world.pressRewind()).toBe(true);
  if (!hold) world.releaseRewind();
  for (let i = 0; i < 2000 && world.rewinding; i++) {
    world.update(pedals(0), FIXED_DT);
    world.present(1);
  }
  expect(world.rewinding).toBe(false);
}

describe('倒带', () => {
  it('倒回去再照样开一遍,和没倒过逐位一样', () => {
    const world = new World(new Rng(110), 'race', { skipCountdown: true, rewind: true });
    const log: number[][] = [];
    const run = (from: number, to: number): void => {
      for (let i = from; i < to; i++) {
        world.update(pedals(i), FIXED_DT);
        world.present(1);
        log[i] = portrait(world);
      }
    };
    run(0, 700);
    const first = log.slice();
    rewindAll(world, false);
    world.present(1);
    const now = portrait(world);
    const at = first.findIndex((p) => p[0] === now[0] && p[2] === now[2]);
    expect((699 - at) * FIXED_DT).toBeCloseTo(REWIND.tap, 1);
    expect(now).toEqual(first[at]);
    run(at + 1, 700);
    for (let i = at + 1; i < 700; i += 50) expect(log[i], `第 ${i} 步`).toEqual(first[i]);
    expect(log[699]).toEqual(first[699]);
  }, 120000);

  it('车身姿态摆回去:平常的转法一位不差,翻滚时也只差最后几位', () => {
    const physics = new Physics();
    const body = physics.createChassis({ mass: 1200, width: 1.8, height: 1, length: 4.2, restitution: 0.1, friction: 0.5 });
    const seen = createBodyState();
    const back = createBodyState();
    const rng = new Rng(9);
    for (let i = 0; i < 800; i++) {
      // 前一半是开车时的转法,后一半是翻车。
      const spin = i < 400 ? 0.6 : 6;
      physics.setVelocity(body, 0, 0, 0, (rng.next() - 0.5) * spin, (rng.next() - 0.5) * spin * 2, (rng.next() - 0.5) * spin);
      physics.step();
      physics.read(body, seen);
      physics.restoreTransform(body, seen.x, seen.y, seen.z, seen.qx, seen.qy, seen.qz, seen.qw);
      physics.read(body, back);
      if (i < 400) expect(back, `第 ${i} 次`).toEqual(seen);
      for (const k of ['qx', 'qy', 'qz', 'qw'] as const) expect(Math.abs(back[k] - seen[k]), `第 ${i} 次 ${k}`).toBeLessThan(5e-7);
    }
  });

  it('按住最多倒 10 秒,撞出来的损伤和掉的零件一起回来;这一圈不再算最佳圈', () => {
    const world = new World(new Rng(110), 'race', { skipCountdown: true, rewind: true });
    for (let i = 0; i < 200; i++) world.update(pedals(i), FIXED_DT);
    world.vehicle.condition.addImpact(40, 1, 0.3);
    for (let i = 200; i < 300; i++) {
      world.update(pedals(i), FIXED_DT);
      world.present(1);
    }
    expect(world.vehicle.condition.damage).toBeGreaterThan(0.3);
    const debris = world.scene.children.find((c) => c.children.some((x) => 'instanceMatrix' in x) && c.name === '');
    const parts = (debris?.children.length ?? 0) - 1;
    expect(parts).toBeGreaterThan(0);
    rewindAll(world, true);
    expect(world.vehicle.condition.damage).toBe(0);
    expect((debris?.children.length ?? 0) - 1).toBe(0);
    expect(world.race?.rewound).toBe(true);
  }, 120000);

  it('刚发车没得倒;重开一场之后倒不回上一场', () => {
    const world = new World(new Rng(110), 'race', { skipCountdown: true, rewind: true });
    expect(world.pressRewind()).toBe(false);
    for (let i = 0; i < 120; i++) world.update(pedals(i), FIXED_DT);
    world.spawnAtStart();
    expect(world.pressRewind()).toBe(false);
  }, 60000);
});

describe('状态磁带', () => {
  it('数、开关、空值、引用、只会变长的数组、类型化数组都退得回去', () => {
    const other = { name: 'b' };
    const thing = { n: 1, on: true, maybe: null as number | null, who: null as object | null, list: [] as number[], bulk: new Float32Array(2), in: { deep: 5 } };
    const tape = new StateTape(4).add(thing);
    tape.record();
    Object.assign(thing, { n: 2.5, on: false, maybe: 7, who: other });
    thing.list.push(1, 2);
    thing.bulk[1] = 3;
    thing.in.deep = 6;
    tape.record();
    tape.load(0);
    expect(thing).toEqual({ n: 1, on: true, maybe: null, who: null, list: [], bulk: new Float32Array(2), in: { deep: 5 } });
    tape.load(1);
    expect(thing.who).toBe(other);
    expect(thing.maybe).toBe(7);
    expect(thing.bulk[1]).toBe(3);
  });

  it('录满了盖掉最早的,退到没有的格子会报错', () => {
    const thing = { n: 0 };
    const tape = new StateTape(3).add(thing);
    for (let i = 0; i < 5; i++) {
      thing.n = i;
      tape.record();
    }
    expect([tape.first, tape.last]).toEqual([2, 4]);
    expect(() => tape.load(1)).toThrow();
    tape.load(2);
    expect(thing.n).toBe(2);
    tape.cut(2);
    expect(tape.last).toBe(2);
  });
});
