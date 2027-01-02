import { describe, expect, it } from 'vitest';
import { Clods, puddleAt } from '../../src/gfx/dirtTrail';

const soil = { road: [0.25, 0.21, 0.16], loose: [0.3, 0.27, 0.22] } as const;
const DT = 1 / 60;

describe('泥块', () => {
  it('抛出去会落在地上停住,时间到了消失', () => {
    const clods = new Clods(8, soil, false);
    clods.emit(0, 1, 0, 3, 2, 0, 4, 0.03, 0);
    for (let i = 0; i < 180; i++) clods.step(DT);
    clods.present(0);
    expect(clods.alive).toBe(1);
    const at = clods.mesh.instanceMatrix.array;
    expect(at[13]).toBeGreaterThanOrEqual(0);
    expect(at[13]).toBeLessThan(0.03);
    const stopped = at[12] as number;
    for (let i = 0; i < 30; i++) clods.step(DT);
    clods.present(0);
    expect(Math.abs((clods.mesh.instanceMatrix.array[12] as number) - stopped)).toBeLessThan(0.01);
    for (let i = 0; i < 60; i++) clods.step(DT);
    clods.present(0);
    expect([clods.alive, clods.mesh.visible]).toEqual([0, false]);
  });

  it('放满了就替换最早的,清空之后一块不剩', () => {
    const clods = new Clods(4, soil, true);
    for (let i = 0; i < 9; i++) clods.emit(i, 0.5, 0, 0, 0, 0, 5, 0.02, 0);
    clods.step(DT);
    expect(clods.alive).toBe(4);
    clods.clear();
    clods.present(0);
    expect([clods.alive, clods.mesh.visible]).toEqual([0, false]);
  });
});

describe('水坑在哪', () => {
  it('干的时候没有;越湿水面越大,但总有露出来的地方', () => {
    const share = (wet: number): number => {
      let n = 0;
      for (let i = 0; i < 2000; i++) if (puddleAt((i % 50) * 1.3 - 30, Math.floor(i / 50) * 1.7 - 30, wet) > 0.5) n++;
      return n / 2000;
    };
    expect(share(0)).toBe(0);
    expect(share(0.75)).toBeGreaterThan(share(0.3));
    expect(share(0.75)).toBeGreaterThan(0.2);
    expect(share(0.75)).toBeLessThan(0.95);
  });
});
