import { type Camera, DirectionalLight, type Light, PerspectiveCamera, Scene, Vector3, type WebGLRenderer } from 'three';
import { describe, expect, it } from 'vitest';
import { SHADOWS } from '../../src/game/tuning';
import { ShadowTiles } from '../../src/gfx/shadowTiles';

/** 照 three 的次序走一遍:清空、取范围、算矩阵。 */
function run(night: boolean, rich: boolean, beams = new Float32Array(64)): { rects: number[][]; clears: number; lights: Light[] } {
  const sun = new DirectionalLight();
  const tiles = new ShadowTiles(sun, night, rich, beams);
  tiles.place(300, 5, -200, new Vector3(0.5, 0.7, 0.4).normalize());
  const rects: number[][] = [];
  const lights: Light[] = [];
  let clears = 0;
  const renderer = { clear: () => void clears++ };
  const before = renderer.clear;
  tiles.draw(
    ([light]) => {
      if (!(light instanceof DirectionalLight)) throw new Error('应该是一块一块画的');
      renderer.clear();
      light.shadow.updateMatrices(light);
      rects.push(light.shadow.getViewport(0).toArray());
      lights.push(light);
    },
    renderer as unknown as WebGLRenderer,
    new Scene(),
    new PerspectiveCamera() as Camera,
  );
  expect(renderer.clear).toBe(before);
  return { rects, clears, lights };
}

describe('拼图阴影', () => {
  it('白天三块互不重叠,整张图只清一次', () => {
    const { rects, clears } = run(false, true);
    expect(rects).toHaveLength(3);
    expect(clears).toBe(1);
    rects.forEach(([x = 0, y = 0, w = 0, h = 0], i) => {
      for (const [a = 0, b = 0, c = 0, d = 0] of rects.slice(i + 1)) expect(x + w <= a || a + c <= x || y + h <= b || b + d <= y).toBe(true);
      expect(Math.max(x + w, y + h)).toBeLessThanOrEqual(2);
    });
  });

  it('不分块时只画一遍', () => {
    expect(run(false, false).rects).toHaveLength(1);
    expect(run(true, false).rects).toHaveLength(1);
  });

  it('夜里最近的五辆亮着的大灯有影子,撞灭的和太远的没有', () => {
    const beams = new Float32Array(64);
    for (let i = 0; i < 8; i++) beams.set([300 + i * 5, 5, -200, i === 1 ? 0 : 100, 0, 0, 1, 0], i * 8);
    beams[7 * 8] = 300 + SHADOWS.beamWithin + 10;
    const { lights } = run(true, true, beams);
    expect(lights.slice(2).map((light) => light.position.x)).toEqual([300, 310, 315, 320, 325]);
  });
});
