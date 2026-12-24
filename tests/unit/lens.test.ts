import { describe, expect, it } from 'vitest';
import { DirectionalLight, PerspectiveCamera, type Vector4 } from 'three';
import { LensPass } from '../../src/gfx/lens';
import { nightBeams } from '../../src/gfx/nightLight';
import { LENS } from '../../src/game/tuning';

type Inside = { lamps: Vector4[]; aimSun(c: PerspectiveCamera): void; aimHeadlights(c: PerspectiveCamera): void };
const inside = (lens: LensPass): Inside => lens as unknown as Inside;

function facing(x: number, y: number, z: number): PerspectiveCamera {
  const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 2000);
  camera.lookAt(x, y, z);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  return camera;
}

describe('镜头', () => {
  it('朝着太阳看才有光晕,背对着、下雨时都没有', () => {
    const sun = new DirectionalLight();
    sun.position.set(0, 30, -100);
    const lens = inside(new LensPass(sun, false, 0));
    lens.aimSun(facing(0, 30, -100));
    expect(lens.lamps[0]?.x).toBeCloseTo(0);
    expect(lens.lamps[0]?.z).toBeCloseTo(LENS.sun);
    lens.aimSun(facing(0, 0, 100));
    expect(lens.lamps[0]?.z).toBe(0);
    const wet = inside(new LensPass(sun, false, 1));
    wet.aimSun(facing(0, 30, -100));
    expect(wet.lamps[0]?.z).toBe(0);
  });

  it('大灯迎面才晃眼,从车后面看不晃', () => {
    const kept = nightBeams.slice();
    nightBeams.fill(0);
    nightBeams.set([0, 0, -20, 1, 0, 0, 1, 0]);
    const lens = inside(new LensPass(new DirectionalLight(), true, 0));
    lens.aimHeadlights(facing(0, 0, -1));
    expect(lens.lamps[0]?.z).toBeCloseTo(LENS.headlight);
    expect(lens.lamps[1]?.z).toBe(0);
    nightBeams[6] = -1;
    lens.aimHeadlights(facing(0, 0, -1));
    expect(lens.lamps[0]?.z).toBe(0);
    nightBeams.set(kept);
  });

  it('曝光只在一个小范围里动', () => {
    expect(LENS.darkest).toBeGreaterThan(0.7);
    expect(LENS.brightest).toBeLessThan(1.5);
    expect(LENS.follow).toBeLessThan(1);
  });
});
