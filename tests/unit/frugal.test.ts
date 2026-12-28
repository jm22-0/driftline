import { BufferAttribute, BufferGeometry, Group, Mesh, MeshBasicMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import { forgetOnUpload } from '../../src/gfx/frugal';

describe('手机省内存', () => {
  const mesh = (points: number): Mesh => {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(points * 3).fill(2), 3));
    return new Mesh(geometry, new MeshBasicMaterial());
  };

  it('大模型传给显卡之后扔掉内存里那份,个数和包围球还在', () => {
    const big = mesh(20_000);
    forgetOnUpload(new Group().add(big));
    const at = big.geometry.getAttribute('position') as BufferAttribute;
    expect(at.array.length).toBe(60_000);
    at.onUploadCallback();
    expect(at.array.length).toBe(0);
    // three 按 `count` 画,不看数组还在不在。
    expect(at.count).toBe(20_000);
    expect(big.geometry.boundingSphere?.center.x).toBe(2);
  });

  it('小的留着', () => {
    const small = mesh(30);
    forgetOnUpload(new Group().add(small));
    const at = small.geometry.getAttribute('position') as BufferAttribute;
    at.onUploadCallback();
    expect(at.array.length).toBe(90);
  });
});
