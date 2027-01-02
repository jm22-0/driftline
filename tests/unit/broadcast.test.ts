import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { Broadcast, RUNDOWN, type ShotKind, type Subject } from '../../src/game/broadcast';
import { createPoseFrame } from '../../src/game/replay';
import { TvDirector, type TvShot } from '../../src/game/tvCameras';
import { beamBlocks, findBeamBlocks, setBeam } from '../../src/gfx/nightLight';
import { blurShare } from '../../src/gfx/depthOfField';

const spots = Array.from({ length: 40 }, (_, i) => ({ x: i % 2 === 0 ? 9 : -9, z: i * 100 }));
const shoot = (crowded: boolean): { kinds: ShotKind[]; lowest: number } => {
  const show = new Broadcast(new TvDirector(spots, () => 0));
  const shot: TvShot = { position: new Vector3(), target: new Vector3(), fov: 0 };
  const car = createPoseFrame();
  const subject: Subject = { car, heading: new Vector3(0, 0, 1) };
  const kinds: ShotKind[] = [];
  let lowest = Infinity;
  let cuts = -1;
  for (let t = 0; t < 100; t += 1 / 30) {
    car.position.set(0, 0.5, t * 35);
    car.speed = 35;
    show.update(t, subject, new Vector3(0, 0.5, t * 35 + 49), crowded, shot);
    lowest = Math.min(lowest, shot.position.y);
    expect(shot.fov).toBeGreaterThan(3);
    expect(shot.fov).toBeLessThan(75);
    if (show.cuts !== cuts && show.kind !== kinds.at(-1)) kinds.push(show.kind);
    cuts = show.cuts;
  }
  return { kinds, lowest };
};

describe('回放转播', () => {
  it('一分多钟里九种镜头都出现过,没有一个钻进地里', () => {
    const { kinds, lowest } = shoot(false);
    expect(new Set(kinds)).toEqual(new Set(RUNDOWN));
    expect(lowest).toBeGreaterThan(0.3);
  });

  it('旁边有车时跟拍车不进去', () => {
    const { kinds } = shoot(true);
    expect(kinds).not.toContain('lead');
    expect(kinds).not.toContain('side');
  });
});

it('景深:长焦把背景虚掉,广角前后都清楚,对焦的那一点不虚', () => {
  expect(blurShare(6, 60, 60, 2.8)).toBe(0);
  expect(blurShare(6, 60, 200, 2.8)).toBeGreaterThan(0.008);
  expect(blurShare(60, 6, 200, 2.8)).toBeLessThan(0.002);
});

it('车灯:正前方最近的车会挡光,后面的和旁边远处的不算', () => {
  const ahead = new Quaternion();
  const cars = [[0, 0], [0, 12], [1, 30], [0, -10], [40, 20], [-1, 50], [0, 70]] as const;
  cars.forEach(([x, z], i) => setBeam(i, new Vector3(x, 0.5, z), ahead, 1));
  findBeamBlocks(cars.length);
  expect([...beamBlocks.subarray(0, 3)]).toEqual([1, 2, 5]);
  expect([...beamBlocks.subarray(6 * 4, 6 * 4 + 3)]).toEqual([-1, -1, -1]);
});
