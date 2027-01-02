import { beforeAll, describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import type { InputFrame } from '../../src/core/input';
import { FIXED_DT } from '../../src/core/loop';
import { Rng } from '../../src/core/rng';
import { initPhysics } from '../../src/game/physics';
import { createGroundHit } from '../../src/game/groundQuery';
import { PosePlayer, PoseTape, createPoseFrame, type PoseSource } from '../../src/game/replay';
import { placeTvSpots } from '../../src/game/replayView';
import { REPLAY_TUNING } from '../../src/game/tuning';
import { World } from '../../src/game/world';
import { pedals } from './pedals';

beforeAll(initPhysics);

function run(world: World, from: number, to: number): void {
  for (let i = from; i < to; i++) world.update(pedals(i), FIXED_DT);
}

function portrait(world: World): number[] {
  const out: number[] = [];
  for (const car of [world.vehicle, ...world.rivals]) {
    out.push(...car.position.toArray(), ...car.velocity.toArray(), ...car.orientation.toArray(), car.gearbox.rpm, car.fuel.litres, car.steerAngle);
    out.push(car.condition.tireWear, car.condition.brakeHeat, car.condition.damage, ...Object.values(car.condition.zones));
    for (const wheel of car.wheelViews) out.push(wheel.spin, wheel.length, wheel.rollAngle);
  }
  out.push(world.race?.lapTime ?? 0, world.session?.elapsed ?? 0, ...world.chase.camera.position.toArray());
  return out;
}

/** 画面上每个节点摆在哪儿、看不看得见。 */
function picture(world: World): unknown[] {
  const out: unknown[] = [];
  for (const group of world.movingGroups) {
    group.traverse((node) => out.push([node.name, node.visible, ...node.position.toArray(), ...node.quaternion.toArray()]));
  }
  out.push(...world.airborne.map((node) => node.visible));
  return out;
}

const build = (options: { replay?: boolean; rewind?: boolean }): World => new World(new Rng(110), 'race', { skipCountdown: true, ...options });

describe('比赛录像', () => {
  it('录不录,跑出来逐位一样', () => {
    const plain = build({});
    const taped = build({ replay: true });
    run(plain, 0, 300);
    run(taped, 0, 300);
    expect(taped.replay?.tape.length).toBeGreaterThan(95);
    expect(portrait(taped)).toEqual(portrait(plain));
  });

  it('刹车灯只认刹车,回放里也一样亮', () => {
    const world = build({ replay: true });
    const pedal = (throttle: number, airBrake: number): InputFrame => ({ ...pedals(0), throttle, airBrake });
    const frame = createPoseFrame();
    for (let i = 0; i < 90; i++) world.update(pedal(1, 0), FIXED_DT);
    expect(world.vehicle.braking).toBe(false);
    for (let i = 0; i < 30; i++) world.update(pedal(0, 1), FIXED_DT);
    expect(world.vehicle.braking).toBe(true);
    const tape = world.replay?.tape as PoseTape;
    const player = new PosePlayer(tape);
    player.sample(1, 0, frame);
    expect(frame.throttle).toBeGreaterThan(0.5);
    player.sample(tape.duration, 0, frame);
    expect(frame.throttle).toBeLessThan(-0.5);
  });

  it('倒带之后磁带截到倒回的那一刻,接着录的是新的走法', () => {
    const world = build({ replay: true, rewind: true });
    const tape = world.replay?.tape as PoseTape;
    run(world, 0, 700);
    const long = tape.length;
    expect(world.pressRewind()).toBe(true);
    world.releaseRewind();
    for (let i = 0; i < 2000 && world.rewinding; i++) {
      world.update(pedals(0), FIXED_DT);
      world.present(1);
    }
    const idle: InputFrame = { throttle: 0, reverse: 0, steer: 0, airBrake: 1 };
    world.update(idle, FIXED_DT);
    expect(tape.length).toBeLessThan(long);
    expect(Math.abs(tape.duration - (world.session?.elapsed ?? 0))).toBeLessThan(1 / tape.hz + 1e-6);
    // 从那一刻起刹车:磁带上每一格都要对得上真的走过的位置。
    const log = new Map<number, number>();
    for (let i = 0; i < 240; i++) {
      world.update(idle, FIXED_DT);
      log.set(Math.round((world.session?.elapsed ?? 0) / FIXED_DT), world.vehicle.position.x);
    }
    const player = new PosePlayer(tape);
    const out = createPoseFrame();
    let checked = 0;
    for (let k = 0; k < tape.length; k++) {
      const x = log.get(k * 3);
      if (x === undefined) continue;
      player.sample(k / tape.hz, 0, out);
      expect(out.position.x).toBeCloseTo(x, 3);
      checked++;
    }
    expect(checked).toBeGreaterThan(70);
  });

  it('看完录像,每辆车和画面原样还回来,真车一下都没动过', () => {
    const world = build({ replay: true, rewind: true });
    run(world, 0, 500);
    world.vehicle.condition.zones.front = 0.9;
    world.rivals[0]!.condition.zones.left = 0.7;
    for (let i = 0; i < 20; i++) world.present(1);
    const before = portrait(world);
    const seen = picture(world);
    const camera = new PerspectiveCamera();
    world.beginReplay(camera);
    expect(world.camera).toBe(camera);
    for (const time of [0, 2, 4.03, 1]) {
      world.replay?.pose(time);
      for (let i = 0; i < 10; i++) world.presentReplay(time, 1);
    }
    expect(world.movingGroups[0]?.position.distanceTo(world.vehicle.position)).toBeGreaterThan(5);
    world.endReplay();
    for (let i = 0; i < 20; i++) world.present(1);
    expect(portrait(world)).toEqual(before);
    expect(picture(world)).toEqual(seen);
    expect(world.camera).not.toBe(camera);
    expect(world.camera).toBe(world.chase.camera);
  });

  it('从赛后那一段进去再出来:停着的车还是原来那样', () => {
    const world = build({ replay: true });
    run(world, 0, 300);
    world.playShow('finish');
    const seen = picture(world);
    world.beginReplay(new PerspectiveCamera());
    world.replay?.pose(3);
    world.presentReplay(3, 0);
    expect(world.movingGroups.slice(0, 1 + world.rivals.length).every((group) => group.visible)).toBe(true);
    world.endReplay();
    expect(picture(world)).toEqual(seen);
    expect(world.showing).toBe('finish');
  });

  it('电视机位都站在墙里侧的缓冲区,不在路面上', () => {
    const world = build({});
    const { track } = world;
    if (track === null) throw new Error('要有赛道');
    const spots = placeTvSpots(track, world.field);
    expect(spots.length).toBeGreaterThan(20);
    const hit = createGroundHit();
    for (const spot of spots) {
      world.field.sample(spot.x, spot.z, hit);
      expect(Math.abs(hit.lateral)).toBeGreaterThan(track.halfWidth);
      expect(hit.lateral).toBeGreaterThan(hit.wallLeft);
      expect(hit.lateral).toBeLessThan(hit.wallRight);
    }
  });
});

describe('磁带的边角', () => {
  const car = (x: number, roll = 0, spin = 0): PoseSource => ({
    position: new Vector3(x, 0, 0), orientation: { x: 0, y: 0, z: 0, w: 1 }, steer: 0, throttle: 0, brake: 0,
    suspension: [0, 0, 0, 0], damage: [], roll: [roll % (Math.PI * 2), 0, 0, 0], spin: [spin, 0, 0, 0],
  });

  it('录满之后倒带还能接着录', () => {
    const tape = new PoseTape(1, 20, 1);
    for (let s = 0; s <= 120; s++) tape.offer(s / 60, [car(s)]);
    expect(tape.full).toBe(true);
    tape.offer(31 / 60, [car(-1)]);
    expect(tape.duration).toBeCloseTo(0.5, 6);
    tape.offer(33 / 60, [car(-2)]);
    const out = createPoseFrame();
    new PosePlayer(tape).sample(0.55, 0, out);
    expect(out.position.x).toBe(-2);
  });

  it('轮子高速滚也按真实圈数插值,瞬移不会被拉成一条线', () => {
    const tape = new PoseTape(1, 20, 1);
    tape.offer(0, [car(0, 0, 180)]);
    tape.offer(0.05, [car(2, 9, 180)]);
    tape.offer(0.1, [car(200, 18, 180)]);
    const player = new PosePlayer(tape);
    const out = createPoseFrame();
    player.sample(0.025, 0, out);
    expect(out.roll[0]).toBeCloseTo(4.5, 4);
    expect(out.speed).toBeCloseTo(40, 4);
    player.sample(0.09, 0, out);
    expect(out.position.x).toBeCloseTo(2, 5);
    expect(REPLAY_TUNING.teleportSpeed).toBeGreaterThan(100);
  });
});
