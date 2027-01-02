import type { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/core/rng';
import { CURATED_TRACKS } from '../../src/game/curatedTracks';
import { SKY } from '../../src/game/tuning';
import { Atmosphere } from '../../src/gfx/atmosphere';
import { skyLookOf } from '../../src/gfx/skyPhoto';

describe('每条赛道自己的天', () => {
  it('晴天的太阳比天光强:影子才是实的', () => {
    for (const { seed } of CURATED_TRACKS) {
      const look = skyLookOf(seed);
      const sun = SKY.sunIntensity * Math.sin(((look.elevation ?? 0) * Math.PI) / 180);
      const sky = look.ground[1] * Math.PI;
      expect(sun / sky, String(seed)).toBeGreaterThan(1.1);
    }
  });

  it('换天只换画面:推路温的仰角和太阳的方位都不动', () => {
    const plain = new Atmosphere(new Rng(7));
    const day = new Atmosphere(new Rng(7));
    day.setSky(skyLookOf(110));
    expect(day.sunElevation).toBe(plain.sunElevation);
    const flat = (v: Vector3): number => Math.atan2(v.z, v.x);
    expect(flat(day.sunDirection)).toBeCloseTo(flat(plain.sunDirection), 9);
    expect(day.sunDirection.length()).toBeCloseTo(1, 9);
    expect(day.sunDirection.y).toBeGreaterThan(plain.sunDirection.y);
  });

  it('夜里和下雨不换', () => {
    for (const sky of [new Atmosphere(new Rng(7), true), new Atmosphere(new Rng(7), false, 0.8)]) {
      const before = sky.sunDirection.clone();
      sky.setSky(skyLookOf(110));
      expect(sky.sunDirection.equals(before)).toBe(true);
    }
  });
});
