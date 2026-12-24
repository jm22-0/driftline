import { Mesh, MeshStandardMaterial } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { Rng } from '../../src/core/rng';
import { initPhysics } from '../../src/game/physics';
import { Stage } from '../../src/game/stage';
import { RAIN } from '../../src/game/tuning';
import { forecastRain, rainOf } from '../../src/game/weather';
import { World } from '../../src/game/world';

beforeAll(initPhysics);

describe('下雨', () => {
  it('提前算的雨和世界里真正的湿度是同一场', () => {
    const seeds = [107, 110, 135];
    for (const seed of seeds) {
      const rng = new Rng(seed);
      const stage = new Stage(rng, 'race', false, forecastRain(seed));
      const world = new World(rng, 'race', {}, stage);
      expect(world.rainfall).toBeCloseTo(rainOf(world.weather.damp), 10);
      expect(world.rainfall > 0).toBe(seed !== 110);
      expect(world.scene.getObjectByName('windscreen') !== undefined).toBe(seed !== 110);
    }
  });

  it('潮湿不等于下雨;再湿也不超过 1', () => {
    expect(rainOf(0)).toBe(0);
    expect(rainOf(RAIN.fromDamp - 0.01)).toBe(0);
    expect(rainOf(1)).toBeLessThanOrEqual(1);
  });

  it('路面积水,别的淋湿,都赶在第一次画之前打好标记', () => {
    const stage = new Stage(new Rng(107), 'race', false, 1);
    const dry = new Stage(new Rng(107), 'race', false, 0);
    const marks = (s: Stage): string[] => {
      const found = new Set<string>();
      s.scene.traverse((o) => {
        if (o instanceof Mesh && o.material instanceof MeshStandardMaterial) for (const d of Object.keys(o.material.defines ?? {})) if (d.startsWith('RAIN')) found.add(d);
      });
      return [...found].sort();
    };
    expect(marks(stage)).toEqual(['RAIN_ROAD', 'RAIN_SOAK']);
    expect(marks(dry)).toEqual([]);
  });
});
