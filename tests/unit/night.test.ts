import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/core/rng';
import { Stage } from '../../src/game/stage';
import { NIGHT } from '../../src/game/tuning';
import { FloodMap, floodAt } from '../../src/gfx/nightLight';
import { lampShare, trackLamps } from '../../src/gfx/trackside';

describe('夜赛', () => {
  it('同一个种子,白天和夜里是同一条赛道、同一个起点,后面的随机数也接得上', () => {
    const [a, b] = [new Rng(110), new Rng(110)];
    const day = new Stage(a);
    const night = new Stage(b, 'race', true);
    expect(night.track?.samples).toEqual(day.track?.samples);
    expect(night.atmosphere.sunElevation).toBe(day.atmosphere.sunElevation);
    expect(b.next()).toBe(a.next());
    expect(day.scene.getObjectByName('lamp-glow')).toBeUndefined();
    expect(night.scene.getObjectByName('lamp-glow')).toBeDefined();
  });

  for (const seed of [110, 107, 135, 325, 154]) {
    it(`seed ${seed}:起终点一带处处有光,出去以后直道是黑的、弯里有灯,灯不立在路上`, () => {
      const { course, pitLane, track } = new Stage(new Rng(seed), 'race', true);
      if (course === null || track === null) throw new Error('没有赛道');
      const lamps = trackLamps(course, pitLane);
      let dark = 0;
      let corners = 0;
      track.samples.forEach((s, row) => {
        const share = lampShare(course, row);
        const light = lamps.reduce((sum, l) => sum + floodAt(l, Math.hypot(l.x - s.x, l.z - s.z), l.y - s.y), 0);
        if (share === 1) expect(light).toBeGreaterThan(NIGHT.fillBelow * 0.5);
        if (light < 0.02) dark++;
        if (share === NIGHT.cornerShare && light > 0.1) corners++;
      });
      // 大灯要有事可做:至少三成的路一点灯光都没有。
      expect(dark / track.samples.length).toBeGreaterThan(0.3);
      expect(corners).toBeGreaterThan(10);
      for (const lamp of lamps.filter((l) => l.mast === true)) {
        const near = Math.min(...track.samples.map((s) => Math.hypot(s.x - lamp.x, s.z - lamp.z)));
        expect(near).toBeGreaterThan(course.outerHalfWidth + 0.9);
      }
    }, 30_000);
  }

  it('光照图:灯底下最亮,方向指回灯,影子也从那边来', () => {
    const map = new FloodMap([{ x: 10, y: 9, z: 0, power: 1 }, { x: 200, y: 9, z: 0, power: 1 }], () => 0);
    const data = map.texture.image.data as Uint8Array;
    const size = NIGHT.mapSize;
    const at = (x: number, z: number): number[] => {
      const i = Math.floor((x - map.area.x) * map.area.z * size);
      const j = Math.floor((z - map.area.y) * map.area.w * size);
      return [...data.subarray((j * size + i) * 4, (j * size + i) * 4 + 4)];
    };
    const under = at(10, 0);
    const beside = at(0, 0);
    expect(under[3]).toBeGreaterThan(245);
    expect(beside[3]).toBeLessThan(under[3] as number);
    expect(beside[0]).toBeGreaterThan(190);
    expect(at(105, 0)[3]).toBe(0);
    const from = new Vector3();
    map.shadowFrom(0, 0, 0, from);
    expect(from.x).toBeGreaterThan(0.5);
    expect(from.y).toBeGreaterThanOrEqual(0.44);
    expect(from.length()).toBeCloseTo(1, 5);
  });
});
