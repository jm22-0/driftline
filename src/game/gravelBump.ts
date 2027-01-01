import { hash } from '../core/hash';
import { clamp, smoothstep } from '../core/mathx';
import { RALLY_ROAD_SURFACE as S } from './tuning';

/** 一维平滑噪声,−1..1。`k` 换一条。 */
function wave(x: number, k: number): number {
  const i = Math.floor(x);
  const t = smoothstep(0, 1, x - i);
  const a = hash(i, k);
  return (a + (hash(i + 1, k) - a) * t) * 2 - 1;
}

/**
 * 砂石路面上比路网网格更细的高低(米,正 = 鼓起来)。每个轮子各按自己的位置问一次,
 * 左右两侧不同步,车身才会摇;只进物理,画面靠路面材质自己的起伏。
 *
 * 波长都不短于 1.7 米:30 m/s 时一个物理步走半米,再短就采不准,会变成随机的抖。
 */
export function gravelBump(arc: number, lateral: number, edge: number): number {
  const side = lateral > 0 ? 1 : 0;
  // 左右两道轮辙各有各的坑洼,中间一米左右过渡。
  const mix = clamp(Math.abs(lateral) / 0.5, 0, 1);
  let sum = 0;
  for (let n = 0; n < S.waves.length; n++) {
    const w = S.waves[n]!;
    const shared = wave(arc / w.length, 11 + n * 7);
    sum += w.height * (0.45 * shared + 0.75 * mix * wave(arc / w.length + 0.37, 12 + n * 7 + side));
  }
  // 坑:一格里最多一个,压得最多的轮辙上才有。
  const cell = Math.floor(arc / S.holeEvery);
  const k = cell * 2 + side;
  if (hash(k, 91) < S.holeShare) {
    const at = (cell + 0.2 + 0.6 * hash(k, 92)) * S.holeEvery;
    const along = (arc - at) / S.holeLength;
    const across = (Math.abs(lateral) - 0.85) / 0.55;
    const r = along * along + across * across;
    if (r < 1) sum -= S.holeDepth * (0.5 + 0.5 * hash(k, 93)) * (1 - r) * (1 - r);
  }
  // 路边堆着被甩出来的碎石,更颠。
  return sum * (1 + S.edgeRough * edge);
}

/** 离开压实的那一段有多远,0 = 轮辙上,1 = 路边的碎石堆里。 */
export function gravelEdge(lateral: number, halfWidth: number): number {
  return smoothstep(S.sweptHalf, halfWidth, Math.abs(lateral));
}
