import { clamp, smoothstep } from '../core/mathx';
import { cornerOutsideSide, rowCurvature } from './corners';
import { type PitLane, pitRowIndex } from './pitLane';
import type { TrackLayout } from './trackLayout';
import { RUNOFF } from './tuning';

/**
 * 弯外的缓冲区:护墙从条带外缘再往外退多少米。返回每行两个数,左、右。
 *
 * 真赛场的弯外都是这样 —— 冲出去先进砂石坑,陷住、减速,够不着墙。越急的弯退得越多。
 * 维修区、主看台那两段不退;赛道绕回来离得近的地方,退到不碰着另一段为止。
 *
 * 只看赛道形状,不取随机数。
 */
export function planRunoff(layout: TrackLayout, pit: PitLane | null, outer: number): Float64Array {
  const { samples, spacing } = layout;
  const n = samples.length;
  const out = new Float64Array(n * 2);
  if ((layout.shape?.gravel ?? 0) > 0) return out;
  const wrap = (row: number): number => ((row % n) + n) % n;
  const rows = (metres: number): number => Math.max(1, Math.round(metres / spacing));
  const sides = cornerOutsideSide({ layout });
  const ease = rows(RUNOFF.ease);

  for (const side of [-1, 1] as const) {
    const want = new Float64Array(n);
    for (let row = 0; row < n; row++) {
      if (sides[row] === side) want[row] = RUNOFF.least + (RUNOFF.most - RUNOFF.least) * smoothstep(RUNOFF.gentle, RUNOFF.sharp, Math.abs(rowCurvature({ layout }, row)));
    }
    // 先往两头多铺一截(出弯那头更长:车是顺着切线冲出去的),后面收边才不会把弯心吃掉。
    const wide = spread(want, 2 * ease + rows(RUNOFF.before), 2 * ease + rows(RUNOFF.after), Math.max);
    for (let row = 0; row < n; row++) {
      if ((wide[row] as number) <= 0) continue;
      wide[row] = Math.min(wide[row] as number, room(layout, pit, row, side, outer, wide[row] as number));
    }
    // 收边:先按最窄的收,再两次平均。墙是斜着退开的,斜得太急车会一头撞上去。
    let edge = spread(wide, 2 * ease, 2 * ease, Math.min);
    for (let pass = 0; pass < 2; pass++) edge = average(edge, ease);
    for (let row = 0; row < n; row++) {
      const value = edge[row] as number;
      out[row * 2 + (side < 0 ? 0 : 1)] = value < 0.05 ? 0 : value;
    }
  }
  return out;

  function spread(values: Float64Array, back: number, ahead: number, pick: (a: number, b: number) => number): Float64Array {
    return values.map((value, row) => {
      let best = value;
      for (let k = -ahead; k <= back; k++) best = pick(best, values[wrap(row + k)] as number);
      return best;
    });
  }

  function average(values: Float64Array, reach: number): Float64Array {
    return values.map((_, row) => {
      let sum = 0;
      for (let k = -reach; k <= reach; k++) sum += values[wrap(row + k)] as number;
      return sum / (2 * reach + 1);
    });
  }
}

/** 这一行最多退得开多少米。 */
function room(layout: TrackLayout, pit: PitLane | null, row: number, side: -1 | 1, outer: number, want: number): number {
  const { samples, spacing } = layout;
  const n = samples.length;
  const from = Math.min(row, n - row) * spacing;
  if (from < RUNOFF.startClear) return 0;
  if (side === 1 && pit !== null && pitRowIndex(pit, row) >= 0) return 0;
  const s = samples[row];
  if (s === undefined) return 0;
  let most = want;
  for (let j = 0; j < n; j++) {
    const other = samples[j];
    const apart = Math.abs(j - row);
    if (other === undefined || Math.min(apart, n - apart) * spacing < RUNOFF.sameStretch) continue;
    const dx = other.x - s.x;
    const dz = other.z - s.z;
    const reach = outer + want + RUNOFF.otherClear;
    if (dx * dx + dz * dz > (reach + outer) ** 2) continue;
    // 另一段路就在这一侧的外面:只退到离它还有 `otherClear`。
    const lateral = side * (dz * s.tangentX - dx * s.tangentZ);
    if (lateral <= 0) continue;
    most = Math.min(most, Math.hypot(dx, dz) - outer - RUNOFF.otherClear);
  }
  return clamp(most, 0, want);
}
