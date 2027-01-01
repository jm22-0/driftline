import { BufferGeometry, type Camera, DirectionalLight, InstancedMesh, type Light, Mesh, MeshBasicMaterial, PerspectiveCamera, Scene, Vector3, type Vector4, type WebGLRenderer } from 'three';
import { describe, expect, it } from 'vitest';
import { SHADOWS, SKY } from '../../src/game/tuning';
import { castWith } from '../../src/gfx/detail';
import { ShadowTiles } from '../../src/gfx/shadowTiles';

/** 照 three 的次序走一遍:清空、取范围、算矩阵。 */
function run(night: boolean, rich: boolean, beams = new Float32Array(64)): { rects: number[][]; cleared: number[][]; lights: Light[] } {
  const sun = new DirectionalLight();
  const tiles = new ShadowTiles(sun, night, rich, beams);
  tiles.place(300, 5, -200, new Vector3(0.5, 0.7, 0.4).normalize());
  const rects: number[][] = [];
  const lights: Light[] = [];
  // 清空的时候剪裁框罩着哪里;没开剪裁就是整张图,记成 0。
  const cleared: number[][] = [];
  let scissor: number[] | null = null;
  let box: number[] = [];
  const renderer = {
    clear: () => void cleared.push(scissor ?? [0, 0, 0, 0]),
    state: { setScissorTest: (on: boolean) => void (scissor = on ? box : null), scissor: (area: Vector4) => void (scissor = box = area.toArray()) },
  };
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
  expect(scissor).toBeNull();
  return { rects, cleared: cleared.map((area) => area.map((v) => v / (rich ? SHADOWS.tileSize : SKY.shadowMapSize))), lights };
}

describe('拼图阴影', () => {
  it('白天三块互不重叠,每块只清自己那一格', () => {
    const { rects, cleared } = run(false, true);
    expect(rects).toHaveLength(3);
    // 清多了会把别的块刚画好的影子擦掉。
    expect(cleared).toEqual(rects);
    rects.forEach(([x = 0, y = 0, w = 0, h = 0], i) => {
      for (const [a = 0, b = 0, c = 0, d = 0] of rects.slice(i + 1)) expect(x + w <= a || a + c <= x || y + h <= b || b + d <= y).toBe(true);
      expect(Math.max(x + w, y + h)).toBeLessThanOrEqual(2);
    });
  });

  it('不分块时只画一遍', () => {
    expect(run(false, false).rects).toHaveLength(1);
    expect(run(true, false).rects).toHaveLength(1);
  });

  it('夜里只有自己的大灯投影:后车的灯不往自己车前投黑斑,撞灭了就没有', () => {
    const beams = new Float32Array(64);
    for (let i = 0; i < 8; i++) beams.set([300 - i * 5, 5, -200, 100, 0, 0, 1, 0], i * 8);
    expect(run(true, true, beams).lights.slice(2).map((light) => light.position.x)).toEqual([300]);
    beams[3] = 0;
    expect(run(true, true, beams).lights).toHaveLength(2);
  });

  it('场上只有自己时:车影每帧画,树影几帧一次、不和最远那块挤在同一帧;传送了马上重画', () => {
    const sun = new DirectionalLight();
    const tiles = new ShadowTiles(sun, false, true, new Float32Array(64), false, true);
    const scene = new Scene();
    const car = new Mesh();
    const tree = new InstancedMesh(new BufferGeometry(), new MeshBasicMaterial(), 1);
    car.castShadow = tree.castShadow = true;
    castWith(car, null, 2, true);
    tree.userData['canopy'] = true;
    scene.add(car, tree);
    const renderer = { clear: () => undefined, state: { setScissorTest: () => undefined, scissor: () => undefined } } as unknown as WebGLRenderer;
    const frame = (x: number): string[] => {
      const drawn: string[] = [];
      tiles.place(x, 0, 0, new Vector3(0.8, 0.3, 0.2).normalize());
      tiles.draw(
        ([light]) => {
          const [left = 0, bottom = 0, , tall = 0] = (light as DirectionalLight).shadow.getViewport(0).toArray();
          // 太阳低,中间那块裁短了。
          if (left === 1) expect(tall).toBeLessThan(0.6);
          drawn.push(`${left === 1 ? 'middle' : bottom === 1 ? 'far' : 'near'}:${car.castShadow ? 'car' : ''}${tree.castShadow ? 'tree' : ''}`);
        },
        renderer,
        scene,
        new PerspectiveCamera() as Camera,
      );
      return drawn;
    };
    expect(frame(0)).toEqual(['near:car', 'middle:tree', 'far:tree']);
    const next = [1, 2, 3, 4, 5, 6].map((x) => frame(x * 0.5));
    for (const drawn of next) {
      expect(drawn[0]).toBe('near:car');
      expect(drawn.length).toBeLessThanOrEqual(2);
    }
    expect(next.filter((d) => d.includes('middle:tree'))).toHaveLength(2);
    expect(next.flat().filter((d) => d === 'far:tree').length).toBeGreaterThan(0);
    expect(frame(300)).toEqual(['near:car', 'middle:tree', 'far:tree']);
  });
});
