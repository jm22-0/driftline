import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/core/rng';
import { type Corner, cornerAhead, findCorners } from '../../src/game/cornerHints';
import { CURATED_TRACKS } from '../../src/game/curatedTracks';
import { generateTrack } from '../../src/game/trackLayout';
import type { TrackLayout } from '../../src/game/trackLayout';
import { CORNER_HINT } from '../../src/game/tuning';

/** 操场:两条直道,两头各一个 180 度的弯,顺时针(一路右拐)。 */
function oval(radius = 30, straight = 200, spacing = 4): TrackLayout {
  const bend = Math.PI * radius;
  const total = 2 * (straight + bend);
  const count = Math.round(total / spacing);
  const step = total / count;
  const samples = Array.from({ length: count }, (_, i) => {
    let s = i * step;
    const far = s >= straight + bend;
    if (far) s -= straight + bend;
    const flip = far ? -1 : 1;
    const a = Math.max(0, s - straight) / radius;
    const along = Math.min(s, straight) + radius * Math.sin(a);
    const across = radius * (1 - Math.cos(a));
    // 朝 +Z 开的时候右手是 -X。
    return {
      x: (far ? -2 * radius : 0) - across * flip,
      y: 0,
      z: far ? straight - along : along,
      tangentX: -Math.sin(a) * flip,
      tangentZ: Math.cos(a) * flip,
      bank: 0,
      arc: i * step,
    };
  });
  return { samples, spacing: step, totalLength: total } as unknown as TrackLayout;
}

describe('大弯提示', () => {
  it('操场的两头:两个 180 度右弯,箭头先往上再往右拐回来', () => {
    const corners = findCorners(oval());
    expect(corners.map((c) => [c.degrees, c.right])).toEqual([[180, true], [180, true]]);
    const { path } = corners[0] as Corner;
    const n = path.length;
    expect(path[3] as number).toBeLessThan(path[1] as number);
    expect(path[n - 2] as number).toBeGreaterThan(path[0] as number);
    expect(path[n - 1] as number).toBeGreaterThan(path[n - 3] as number);
  });

  it('提前出现,拐过大半收起来;直道上没有', () => {
    const track = oval();
    const corners = findCorners(track);
    const first = corners.reduce((a, b) => (a.start < b.start ? a : b));
    const at = (arc: number, speed = 40): Corner | null => cornerAhead(corners, arc, speed, track.totalLength);
    expect(at(first.start - 40 * CORNER_HINT.seconds - 5)).toBeNull();
    expect(at(first.start - 40 * CORNER_HINT.seconds + 5)).toBe(first);
    expect(at(first.start + 5)).toBe(first);
    expect(at(first.end + 1)).toBeNull();
    // 慢车也得看得见眼前的弯。
    expect(at(first.start - CORNER_HINT.minAhead + 5, 1)).toBe(first);
  });

  it('每条精选赛道:有大弯,度数合理,图案画在框里', () => {
    for (const { seed, name } of CURATED_TRACKS) {
      // `Stage` 造赛道之前给配色和大气各分走一次,少走一次就是另一条赛道。
      const rng = new Rng(seed);
      rng.fork();
      rng.fork();
      const corners = findCorners(generateTrack(rng.fork()));
      expect(corners.length, `${name} ${corners.map((c) => c.degrees).join()}`).toBeGreaterThan(3);
      for (const c of corners) {
        expect(c.degrees).toBeGreaterThanOrEqual(CORNER_HINT.minDegrees);
        expect(c.degrees).toBeLessThanOrEqual(230);
        c.path.forEach((v, i) => expect(Math.abs(v)).toBeLessThanOrEqual((CORNER_HINT.box[i % 2] as number) / 2 + 1e-6));
      }
    }
  });
});
