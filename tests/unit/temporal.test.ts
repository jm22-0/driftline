import { describe, expect, it } from 'vitest';
import { TEMPORAL } from '../../src/game/tuning';
import { halton } from '../../src/gfx/temporal';

describe('时域抗锯齿的镜头抖动', () => {
  it('一轮下来落点互不重合,平均下来基本没偏', () => {
    const spots = Array.from({ length: TEMPORAL.samples }, (_, i) => [halton(i + 1, 2), halton(i + 1, 3)] as const);
    expect(new Set(spots.map(([x, y]) => `${x.toFixed(6)},${y.toFixed(6)}`)).size).toBe(TEMPORAL.samples);
    for (const axis of [0, 1] as const) {
      for (const spot of spots) {
        expect(spot[axis]).toBeGreaterThan(0);
        expect(spot[axis]).toBeLessThan(1);
      }
      // 平均落点偏离像素中心的话,整个画面会往一边挪。
      expect(Math.abs(spots.reduce((sum, spot) => sum + spot[axis], 0) / spots.length - 0.5)).toBeLessThan(0.08);
    }
  });
});
