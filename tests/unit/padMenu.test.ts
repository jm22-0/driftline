import { describe, expect, it } from 'vitest';
import { nearest } from '../../src/core/padMenu';

const box = (left: number, top: number, width = 100, height = 30): DOMRect => ({ left, top, width, height }) as DOMRect;

describe('手柄在菜单里移动', () => {
  const grid = [box(0, 0), box(0, 40), box(0, 80), box(600, 40), box(120, 84, 40)];

  it('往下是正下方那个,不跳到另一列', () => {
    expect(nearest(box(0, 0), grid, [0, 1])).toBe(1);
    expect(nearest(box(0, 40), grid, [0, 1])).toBe(2);
  });

  it('往右跨到同一行,往左能回来', () => {
    expect(nearest(box(0, 40), grid, [1, 0])).toBe(4);
    expect(nearest(box(600, 40), grid, [-1, 0])).toBe(1);
  });

  it('那个方向没有了就留在原地', () => {
    expect(nearest(box(0, 0), grid, [0, -1])).toBe(-1);
  });
});
