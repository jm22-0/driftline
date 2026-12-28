import { Group, Mesh, MeshStandardMaterial, BoxGeometry, type Material, Texture } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { Rng } from '../../src/core/rng';
import { CarReflections } from '../../src/gfx/carReflections';
import { createCraft } from '../../src/gfx/craft';
import { createPalette } from '../../src/gfx/palette';

describe('拆车和扔世界时把显存还回去', () => {
  it('dispose 释放车上每一张贴图', () => {
    const craft = createCraft(new Rng(1), createPalette(new Rng(1)), undefined, null, { number: 7, design: 'Plain' });
    const textures = new Set<Texture>();
    craft.group.traverse((child) => {
      if (!(child instanceof Mesh)) return;
      for (const material of [child.material].flat() as Material[]) {
        for (const value of Object.values(material)) if (value instanceof Texture) textures.add(value);
      }
    });
    const freed = new Set<Texture>();
    for (const t of textures) t.addEventListener('dispose', () => freed.add(t));
    craft.dispose();
    expect(textures.size).toBeGreaterThan(5);
    expect([...textures].filter((t) => !freed.has(t))).toEqual([]);
  });

  it('车漆随场景释放时,倒影的渲染目标跟着释放', () => {
    const car = new Group();
    const paint = new MeshStandardMaterial();
    car.add(new Mesh(new BoxGeometry(), paint));
    const reflections = new CarReflections([car]);
    const dispose = vi.spyOn(reflections, 'dispose');
    paint.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});
