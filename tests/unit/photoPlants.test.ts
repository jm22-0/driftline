import { readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cardGeometry, grassTint } from '../../src/gfx/photoPlants';

type Card = Parameters<typeof cardGeometry>[0][number];
const root = 'public/models/trees/';
const table = JSON.parse(readFileSync(`${root}trees.json`, 'utf8')) as Record<string, { height: number; cards: Card[] }>;

describe('实拍的树', () => {
  it.each(Object.keys(table))('%s:树冠不超过种树时留的 3.6 米,图都在', (name) => {
    const tree = table[name];
    if (tree === undefined) throw new Error(name);
    for (const kind of ['color', 'mask', 'normal']) expect(statSync(`${root}${name}-${kind}.webp`).size).toBeGreaterThan(1000);
    for (const far of [false, true]) {
      const geometry = cardGeometry(tree.cards, far);
      const position = geometry.getAttribute('position');
      const uv = geometry.getAttribute('uv');
      const groups = new Set<number>();
      let top = 0;
      for (let i = 0; i < position.count; i++) {
        // 种树时按 3.6 米躲开护墙、楼和看台,超出去就会伸进赛道。角上是卡片的方角,没有叶子,单看两个轴。
        expect(Math.abs(position.getX(i))).toBeLessThan(3.6);
        expect(Math.abs(position.getZ(i))).toBeLessThan(3.6);
        top = Math.max(top, position.getY(i));
        expect(uv.getX(i)).toBeGreaterThanOrEqual(0);
        expect(uv.getX(i)).toBeLessThanOrEqual(1);
        expect(uv.getY(i)).toBeGreaterThanOrEqual(0);
        expect(uv.getY(i)).toBeLessThanOrEqual(1);
        groups.add(geometry.getAttribute('cardGroup').getX(i));
      }
      expect(top).toBeCloseTo(tree.height, 0);
      // 三个方向加俯视,少一组就有一个角度看不见树。
      expect([...groups].sort()).toEqual([0, 1, 2, 3]);
    }
  });

  it('不同的草调成同一种草色之后深浅相近', () => {
    const bright = [0, 1, 2, 3, 4, 5, 6, 7].map((tile) => grassTint(tile, [0.1, 0.1, 0.1], 1)[1]);
    expect(Math.max(...bright) / Math.min(...bright)).toBeLessThan(4);
    for (const b of bright) expect(b).toBeGreaterThan(0);
  });
});
