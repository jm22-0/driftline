import { BoxGeometry, Group, InstancedMesh, Matrix4, Mesh, SphereGeometry, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { DETAIL } from '../../src/game/tuning';
import { coarser, DetailSwitch, splitInstances } from '../../src/gfx/detail';

describe('远近两种精度', () => {
  it('粗网格面少得多、外形不变,而且和原来的共用顶点', () => {
    const full = new SphereGeometry(1, 96, 64);
    const rough = coarser(full, 0.15);
    expect(rough.getAttribute('position')).toBe(full.getAttribute('position'));
    expect(rough.getIndex()?.count ?? 0).toBeLessThan((full.getIndex()?.count ?? 0) / 5);
    expect(rough.getIndex()?.count ?? 0).toBeGreaterThan(300);
    // 每个面都还在球面附近,没有横穿过去的。
    const index = rough.getIndex();
    const at = rough.getAttribute('position');
    const middle = new Vector3();
    const v = new Vector3();
    for (let i = 0; index !== null && i < index.count; i += 3) {
      middle.set(0, 0, 0);
      for (let c = 0; c < 3; c++) middle.add(v.fromBufferAttribute(at, index.getX(i + c)));
      expect(middle.divideScalar(3).length()).toBeGreaterThan(0.93);
    }
  });

  it('分组(一个网格几种材质)原样保留', () => {
    const rough = coarser(new BoxGeometry(1, 1, 1, 12, 12, 12), 0.25);
    expect(rough.groups.map((g) => g.materialIndex)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(rough.groups.every((g) => g.count > 0)).toBe(true);
  });

  it('按距离换,画完换回来;自己的车不换', () => {
    const car = (): Group => new Group().add(new Mesh(new SphereGeometry(1, 48, 32)));
    const own = car();
    const rival = car();
    const shape = (group: Group): unknown => (group.children[0] as Mesh).geometry;
    const before = shape(rival);
    const detail = new DetailSwitch();
    detail.addCar(own, true);
    detail.addCar(rival, false);
    const seen = [DETAIL.middleFrom - 1, DETAIL.middleFrom + 1, DETAIL.farFrom + 1].map((z) => {
      const eye = new Vector3(0, 0, z);
      const mine = shape(own);
      detail.begin(eye);
      const shown = shape(rival);
      expect(shape(own)).toBe(mine);
      detail.end();
      expect(shape(rival)).toBe(before);
      return shown;
    });
    expect(seen[0]).toBe(before);
    expect(new Set(seen).size).toBe(3);
  });

  it('切开的实例和总账共用内存:往总账里写,对应那一块跟着变', () => {
    const whole = new InstancedMesh(new BoxGeometry(), undefined, 40);
    for (let i = 0; i < 40; i++) whole.setMatrixAt(i, new Matrix4().makeTranslation(i * 5, 0, 0));
    const pieces = splitInstances(whole, 16, 60, 0);
    expect(pieces.reduce((sum, piece) => sum + piece.count, 0)).toBe(40);
    const last = pieces.at(-1) as InstancedMesh;
    const version = last.instanceMatrix.version;
    whole.setMatrixAt(39, new Matrix4().makeTranslation(7, 8, 9));
    whole.instanceMatrix.needsUpdate = true;
    const m = new Matrix4();
    last.getMatrixAt(last.count - 1, m);
    expect(new Vector3().setFromMatrixPosition(m).toArray()).toEqual([7, 8, 9]);
    expect(last.instanceMatrix.version).toBeGreaterThan(version);
  });
});
