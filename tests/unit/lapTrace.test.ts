import { Quaternion, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { FIXED_DT } from '../../src/core/loop';
import { Rng } from '../../src/core/rng';
import { Course } from '../../src/game/course';
import { Ghost } from '../../src/game/ghost';
import { LapTrace, decodeTrace } from '../../src/game/lapTrace';
import { Physics, initPhysics } from '../../src/game/physics';
import { encodeBytes } from '../../src/game/records';
import { gridPose } from '../../src/game/startGrid';
import { generateTrack } from '../../src/game/trackLayout';
import { Vehicle } from '../../src/game/vehicle';
import { createPalette } from '../../src/gfx/palette';

describe('幽灵的轨迹', () => {
  beforeAll(async () => {
    await initPhysics();
  });

  it('带着速度起录的一圈:幽灵一开始就在动,全程贴着原来的线,存取一遍不变', () => {
    const rng = new Rng(7);
    const layout = generateTrack(rng.fork());
    const course = new Course(layout, rng.fork());
    const player = new Vehicle(course, new Physics());
    const start = gridPose(layout, 0);
    player.reset(start.x, start.z, start.yaw);
    const input = createInputFrame();
    input.throttle = 1;
    for (let i = 0; i < 180; i++) player.update(input, FIXED_DT);
    expect(player.groundSpeed).toBeGreaterThan(20);

    const trace = new LapTrace();
    const path: Vector3[] = [];
    for (let i = 0; i < 300; i++) {
      // 打过去再打回来,别撞墙:撞墙那一步车是一下子弹开的,两格之间插不出来。
      input.steer = i > 80 && i < 110 ? 0.4 : i >= 110 && i < 140 ? -0.4 : 0;
      trace.record(player);
      path.push(player.position.clone());
      player.update(input, FIXED_DT);
      expect(player.wallTangentSpeed).toBe(0);
    }
    const data = decodeTrace(encodeBytes(trace.toArray()));
    if (data === null) throw new Error('存取之后读不出来');
    expect(data).toEqual(trace.toArray());

    const ghost = new Ghost(course, layout, rng.fork(), createPalette(rng.fork()));
    ghost.loadTrace(data);
    ghost.restartLap();
    const seen = new Vector3();
    for (let i = 0; i < 290; i++) {
      ghost.update(FIXED_DT);
      ghost.present(1);
      seen.copy(ghost.craft.group.position);
      // 隔 0.05 秒记一格,中间是插的。
      expect(seen.distanceTo(path[i] as Vector3)).toBeLessThan(0.05);
    }
    // 放完就退场。
    for (let i = 0; i < 30; i++) ghost.update(FIXED_DT);
    ghost.present(1);
    expect(ghost.craft.group.visible).toBe(false);
    ghost.restartLap();
    ghost.present(1);
    expect(ghost.craft.group.visible).toBe(true);
  });

  it('倒带截短之后接着录,格子还对得上', () => {
    const car = { position: new Vector3(), orientation: new Quaternion(), steerAngle: 0 } as unknown as Vehicle;
    const once = new LapTrace();
    const twice = new LapTrace();
    for (let i = 0; i < 100; i++) {
      car.position.x = i;
      once.record(car);
      twice.record(car);
    }
    twice.truncate(41);
    for (let i = 41; i < 100; i++) {
      car.position.x = i;
      twice.record(car);
    }
    expect(twice.toArray()).toEqual(once.toArray());
  });

  it('坏数据读出来是 null', () => {
    expect(decodeTrace('')).toBeNull();
    expect(decodeTrace('不是 base64')).toBeNull();
    expect(decodeTrace(btoa('abc'))).toBeNull();
    expect(decodeTrace(encodeBytes(new Float32Array(8).fill(Number.NaN)))).toBeNull();
  });
});
