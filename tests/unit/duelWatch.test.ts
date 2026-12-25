import { describe, expect, it } from 'vitest';
import { type DuelCar, DuelWatch } from '../../src/game/duelWatch';

const car = (arc: number, lateral: number, groundSpeed = 50): DuelCar => ({ arc, lateral, groundSpeed, inPit: false });

/** 对手相对玩家从 `from` 米走到 `to` 米。 */
function run(watch: DuelWatch, from: number, to: number, seconds: number, rivalLateral: number, inside: number, braking: boolean): (string | null)[] {
  const seen: (string | null)[] = [];
  const steps = Math.round(seconds * 60);
  for (let i = 0; i <= steps; i++) {
    // 玩家在终点线前后:弧长绕回去也得算对。
    const player = 4995 + i * 0.1;
    watch.update(1 / 60, car(player % 5000, 0), [car((player + from + ((to - from) * i) / steps + 5000) % 5000, rivalLateral)], 5000, inside, braking);
    if (watch.duel !== seen[seen.length - 1]) seen.push(watch.duel);
  }
  return seen.filter((d) => d !== null);
}

describe('身边的缠斗', () => {
  // 内侧在 +1 那边时,横向坐标小的那辆在内侧。
  it('从后面追上来、刹车时占着内侧:扎内线;在外侧就是对方守住了', () => {
    expect(run(new DuelWatch(), 8, 0, 2, 3, 1, true)).toEqual(['insidePass']);
    expect(run(new DuelWatch(), 8, 0, 2, -3, 1, true)).toEqual(['defendInside']);
  });

  it('对手从后面来,内外反过来算', () => {
    expect(run(new DuelWatch(), -8, 0, 2, -3, 1, true)).toEqual(['insidePass']);
    expect(run(new DuelWatch(), -8, 0, 2, 3, 1, true)).toEqual(['defendInside']);
  });

  it('并排了一阵又掉回去:没超成;超过去了就不说', () => {
    const watch = new DuelWatch();
    run(watch, 8, 1, 2, 3, 0, false);
    expect(run(watch, 1, 12, 2, 3, 0, false)).toEqual(['failedPass']);
    const done = new DuelWatch();
    run(done, 8, 0, 2, 3, 0, false);
    expect(run(done, 0, -12, 2, 3, 0, false)).toEqual([]);
  });

  it('直道上不踩刹车的并排、跟在正后面、发车就并着的,都不算', () => {
    expect(run(new DuelWatch(), 8, 0, 2, 3, 0, false)).toEqual([]);
    expect(run(new DuelWatch(), 8, 3, 2, 0.5, 1, true)).toEqual([]);
    expect(run(new DuelWatch(), 0, 0, 2, 3, 1, true)).toEqual([]);
  });
});
