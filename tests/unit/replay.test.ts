import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { POSE_FIELDS, PosePlayer, PoseTape, ReplayClock, createPoseFrame, type PoseSource } from '../../src/game/replay';
import { TvDirector, type TvShot } from '../../src/game/tvCameras';
import { PhotoCamera, clampPhotoCamera, createPhotoInput, readPhotoKeys } from '../../src/game/photoMode';
import { REPLAY_TUNING } from '../../src/game/tuning';


/** 一辆假车:位置、朝向、输入、悬挂、损伤都是只读的,并冻结,写了就会抛错。 */
function fakeCar(t: number, index: number): PoseSource {
  const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), t * 0.5 + index);
  return Object.freeze({
    position: Object.freeze({ x: index * 10 + t * 20, y: 0.4 + 0.1 * Math.sin(t), z: Math.cos(t) * 30 }),
    orientation: Object.freeze({ x: q.x, y: q.y, z: q.z, w: q.w }),
    steer: Math.sin(t * 2) * 0.5,
    throttle: 0.5 + 0.5 * Math.sin(t),
    brake: 0,
    suspension: Object.freeze([0.3, 0.31, 0.29, 0.3]),
    damage: Object.freeze([0.1 * index, 0, 0, 0, 0]),
    roll: Object.freeze([(t * 150) % (Math.PI * 2), 0, 0, 0]),
    spin: Object.freeze([150, 0, 0, 0]),
  });
}

/** 按 60 Hz 仿真步推进,每步都调用 offer(和 world 里的用法一致)。 */
function recordRace(tape: PoseTape, seconds: number): void {
  const steps = Math.round(seconds * 60);
  for (let s = 0; s <= steps; s++) {
    const t = s / 60;
    const cars = Array.from({ length: tape.cars }, (_, i) => fakeCar(t, i));
    tape.offer(t, cars);
  }
}

describe('PoseTape 与 PosePlayer', () => {
  it('录完再放:取样点上的姿态与原值一致(float32 精度内)', () => {
    const tape = new PoseTape(3, 20, 60);
    recordRace(tape, 4);
    const player = new PosePlayer(tape);
    const out = createPoseFrame();
    for (let car = 0; car < 3; car++) {
      for (const t of [0, 0.5, 1.25, 3.0]) {
        player.sample(t, car, out);
        const want = fakeCar(t, car);
        // 取样点 t 正好落在 20 Hz 的整数帧上时,插值应精确落在该帧
        const onGrid = Math.abs(t * 20 - Math.round(t * 20)) < 1e-9;
        if (onGrid) {
          expect(out.position.x).toBeCloseTo(want.position.x, 3);
          expect(out.position.y).toBeCloseTo(want.position.y, 3);
          expect(out.position.z).toBeCloseTo(want.position.z, 3);
          expect(out.quaternion.x).toBeCloseTo(want.orientation.x, 4);
          expect(out.quaternion.w).toBeCloseTo(want.orientation.w, 4);
          expect(out.steer).toBeCloseTo(want.steer, 4);
          expect(out.suspension[1]).toBeCloseTo(0.31, 4);
          expect(out.damage[0]).toBeCloseTo(want.damage[0] ?? 0, 4);
        }
      }
    }
  });

  it('两个取样点之间是线性插值,朝向是球面插值(单位长度)', () => {
    const tape = new PoseTape(1, 20, 2);
    recordRace(tape, 2);
    const player = new PosePlayer(tape);
    const a = createPoseFrame();
    const b = createPoseFrame();
    player.sample(1.0, 0, a);
    player.sample(1.05, 0, b); // 第 20 帧与 21 帧之间,位置应落在中点附近
    const mid = createPoseFrame();
    player.sample(1.025, 0, mid);
    expect(mid.position.x).toBeCloseTo((a.position.x + b.position.x) / 2, 4);
    expect(mid.quaternion.length()).toBeCloseTo(1, 4);
  });

  it('回放不改动磁带之外的任何东西:源对象冻结,取样前后磁带内容不变', () => {
    const tape = new PoseTape(2, 20, 1);
    recordRace(tape, 1);
    const before = Float32Array.from(tape.data);
    const player = new PosePlayer(tape);
    const out = createPoseFrame();
    for (let t = 0; t < 1; t += 0.013) player.sample(t, 1, out);
    expect(tape.data).toEqual(before);
  });

  it('缓冲有界:满了就停录,长度和内存都不再增长', () => {
    const tape = new PoseTape(4, 20, 2);
    const size = tape.data.length;
    expect(size).toBe(tape.frames * 4 * POSE_FIELDS);
    recordRace(tape, 10);
    expect(tape.full).toBe(true);
    expect(tape.length).toBe(tape.frames);
    expect(tape.data.length).toBe(size);
    const cars = [0, 1, 2, 3].map((i) => fakeCar(99, i));
    expect(tape.offer(99, cars)).toBe(false);
    expect(tape.length).toBe(tape.frames);
  });

  it('默认尺寸够录整场', () => {
    const tape = new PoseTape(8);
    expect(tape.duration).toBe(0);
    expect(tape.frames * tape.hz).toBeGreaterThanOrEqual(REPLAY_TUNING.maxSeconds);
  });
});

describe('ReplayClock', () => {
  it('倍速、暂停、跳转都夹在合法范围内', () => {
    const clock = new ReplayClock(10, 2);
    clock.advance(1);
    expect(clock.time).toBeCloseTo(1, 9);
    clock.setSpeed(0);
    clock.advance(1);
    expect(clock.time).toBeCloseTo(1.25, 9);
    clock.togglePause();
    clock.advance(5);
    expect(clock.time).toBeCloseTo(1.25, 9);
    clock.togglePause();
    clock.skip(-100);
    expect(clock.time).toBe(0);
    clock.skip(REPLAY_TUNING.skipSeconds);
    expect(clock.time).toBe(REPLAY_TUNING.skipSeconds);
    clock.skip(1000);
    expect(clock.ended).toBe(true);
    expect(clock.time).toBe(10);
    // 一个按钮走遍所有档。
    clock.setSpeed(0);
    const seen = REPLAY_TUNING.speeds.map(() => {
      const { speed } = clock;
      clock.nextSpeed();
      return speed;
    });
    expect(seen).toEqual(REPLAY_TUNING.speeds);
    expect(clock.speed).toBe(REPLAY_TUNING.speeds[0]);
  });
});

describe('TvDirector', () => {
  it('镜头永远不低于地面:地形起伏、车跑遍各处', () => {
    const ground = (x: number, z: number): number => 30 * Math.sin(x * 0.05) + 20 * Math.cos(z * 0.07);
    const spots = [
      { x: 0, z: 0 },
      { x: 120, z: 40 },
      { x: -60, z: 90 },
    ];
    const director = new TvDirector(spots, ground);
    const shot: TvShot = { position: new Vector3(), target: new Vector3(), fov: 0 };
    const car = new Vector3();
    for (let i = 0; i < 2000; i++) {
      const t = i / 30;
      car.set(Math.cos(t * 0.3) * 150, ground(Math.cos(t * 0.3) * 150, Math.sin(t * 0.3) * 150) + 0.4, Math.sin(t * 0.3) * 150);
      director.update(t, car, shot);
      expect(shot.position.y).toBeGreaterThanOrEqual(ground(shot.position.x, shot.position.z) + REPLAY_TUNING.tvClearance);
      expect(shot.fov).toBeGreaterThanOrEqual(REPLAY_TUNING.tvFovTight);
      expect(shot.fov).toBeLessThanOrEqual(REPLAY_TUNING.tvFovWide);
    }
  });

  it('到点切换,且不连续两次选同一个机位', () => {
    const director = new TvDirector([{ x: 0, z: 0 }, { x: 10, z: 0 }], () => 0);
    const shot: TvShot = { position: new Vector3(), target: new Vector3(), fov: 0 };
    const car = new Vector3(1, 0, 0);
    director.update(0, car, shot);
    const first = director.spot;
    director.update(REPLAY_TUNING.cutSeconds + 0.1, car, shot);
    expect(director.spot).not.toBe(first);
  });
});

describe('拍照模式的夹紧', () => {
  it('自由相机离地不低于 clearance,墙里退回上一个合法位置', () => {
    const ground = (x: number, z: number): number => 5 + 4 * Math.sin(x * 0.1) * Math.cos(z * 0.1);
    const wall = (x: number): boolean => x > 40 && x < 60;
    const camera = new PhotoCamera(ground, (x, y, z) => wall(x) || y > 500 || z < -1000);
    const car = new Vector3(0, ground(0, 0), 0);
    camera.attach(car, 0.3);
    const input = createPhotoInput();
    const keys = new Set<string>(['KeyW', 'ArrowDown']);
    for (let i = 0; i < 600; i++) {
      if (i % 120 === 0) {
        keys.clear();
        keys.add(i % 240 === 0 ? 'KeyA' : 'KeyD');
        keys.add(i % 360 === 0 ? 'ArrowUp' : 'ArrowDown');
        keys.add('KeyE');
      }
      readPhotoKeys(keys, input);
      input.zoom = i % 90 === 0 ? 1 : 0;
      camera.step(input, 1 / 60);
      expect(camera.position.y).toBeGreaterThanOrEqual(ground(camera.position.x, camera.position.z) + REPLAY_TUNING.photoClearance - 1e-9);
      expect(wall(camera.position.x)).toBe(false);
      expect(camera.fov).toBeGreaterThanOrEqual(REPLAY_TUNING.photoFovMin);
      expect(camera.fov).toBeLessThanOrEqual(REPLAY_TUNING.photoFovMax);
      expect(Math.abs(camera.roll)).toBeLessThanOrEqual(REPLAY_TUNING.photoRollLimit + 1e-9);
    }
  });

  it('滚轮往后拉远、往前拉近,一格只变一点点', () => {
    const camera = new PhotoCamera(() => 0, () => false);
    const car = new Vector3(5, 0.5, 5);
    camera.attach(car, 0);
    const near = camera.position.distanceTo(car);
    camera.zoomBy(1);
    const far = camera.position.distanceTo(car);
    expect(far).toBeGreaterThan(near);
    expect(far).toBeLessThan(near * 1.2);
    camera.zoomBy(-1);
    expect(camera.position.distanceTo(car)).toBeCloseTo(near, 6);
  });

  it('换个地方再拍,车尾顶着墙:镜头在这辆车旁边,不是上一张照片那儿', () => {
    // 车尾后面两米就是墙,高得翻不过去。
    const camera = new PhotoCamera(() => 0, (x) => x > 2);
    camera.attach(new Vector3(-400, 0.5, 0), -Math.PI / 2);
    const car = new Vector3(0, 0.5, 300);
    camera.attach(car, Math.PI / 2);
    expect(camera.position.distanceTo(car)).toBeLessThan(6);
  });

  it('往坡上推,看的那一点跟着地面走,不会钻到地底下', () => {
    const slope = (_x: number, z: number): number => -z * 0.2;
    const camera = new PhotoCamera(slope, () => false);
    camera.attach(new Vector3(0, 0.5, 0), 0);
    const input = createPhotoInput();
    readPhotoKeys(new Set(['KeyW']), input);
    for (let i = 0; i < 300; i++) camera.step(input, 1 / 60);
    expect(camera.target.z).toBeLessThan(-40);
    expect(camera.target.y - slope(camera.target.x, camera.target.z)).toBeCloseTo(0.5, 6);
    readPhotoKeys(new Set(['KeyR']), input);
    camera.step(input, 1 / 60);
    expect(camera.target.y - slope(camera.target.x, camera.target.z)).toBeGreaterThan(0.5);
  });

  it('clampPhotoCamera 直接夹:低于地面抬起,穿墙回退', () => {
    const p = new Vector3(0, -50, 0);
    const fallback = new Vector3(1, 2, 3);
    clampPhotoCamera(p, fallback, () => 10, () => false);
    expect(p.y).toBeCloseTo(10 + REPLAY_TUNING.photoClearance, 9);
    const q = new Vector3(5, 20, 5);
    clampPhotoCamera(q, fallback, () => 0, () => true);
    expect(q.equals(fallback)).toBe(true);
  });
});
