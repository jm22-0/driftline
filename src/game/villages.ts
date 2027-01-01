import { clamp, smoothstep } from '../core/mathx';
import type { TrackLayout } from './trackLayout';
import { VILLAGE } from './tuning';

/** 赛段穿过的一处村子:沿路从哪一行到哪一行。 */
export interface VillageSpan {
  readonly from: number;
  readonly to: number;
}

const found = new WeakMap<TrackLayout, readonly VillageSpan[]>();

/**
 * 村子放哪儿:各在赛段三成、七成左右,挑最直、最平、旁边没有另一段路的那一截。
 * 村里两边是墙,放在弯里或者坡坎上,飞出去就是撞房子。
 */
export function villageSpans(layout: TrackLayout): readonly VillageSpan[] {
  const known = found.get(layout);
  if (known !== undefined) return known;
  const { samples, spacing } = layout;
  const n = samples.length;
  const half = Math.round(VILLAGE.length / 2 / spacing);
  const at = (row: number): (typeof samples)[number] => samples[((row % n) + n) % n] as (typeof samples)[number];
  const reach = Math.round(12 / spacing);
  const cost = (mid: number): number => {
    let most = 0;
    let bend = 0;
    let bump = 0;
    let crowded = 0;
    for (let row = mid - half - reach * 2; row <= mid + half + reach * 2; row += 3) {
      const a = at(row - reach);
      const b = at(row);
      const c = at(row + reach);
      const turn = Math.abs(a.tangentX * c.tangentZ - a.tangentZ * c.tangentX);
      most = Math.max(most, turn);
      bend += turn;
      bump = Math.max(bump, Math.abs(a.y - 2 * b.y + c.y));
    }
    for (let row = 0; row < n; row += 4) {
      if (Math.abs(row - mid) < half + VILLAGE.apart / spacing) continue;
      const s = at(row);
      const m = at(mid);
      crowded = Math.max(crowded, 1 - Math.hypot(s.x - m.x, s.z - m.z) / (VILLAGE.length / 2 + VILLAGE.apart));
    }
    const climb = Math.abs(at(mid + half).y - at(mid - half).y) / VILLAGE.length;
    return most * 4 + bend * 0.25 + bump * 1.5 + climb * 4 + Math.max(0, crowded) * 3;
  };
  const spans = VILLAGE.near.map((share) => {
    let best = Math.round(share * n);
    let least = Infinity;
    for (let mid = Math.round((share - VILLAGE.search) * n); mid <= (share + VILLAGE.search) * n; mid += 4) {
      const c = cost(mid);
      if (c < least) [best, least] = [mid, c];
    }
    return { from: best - half, to: best + half };
  });
  found.set(layout, spans);
  return spans;
}

/** 第 `row` 行在不在村里:1 在村里,往外 `VILLAGE.ease` 米渐变到 0。 */
export function inVillage(layout: TrackLayout, row: number): number {
  let most = 0;
  for (const { from, to } of villageSpans(layout)) {
    const outside = Math.max(from - row, row - to, 0) * layout.spacing;
    most = Math.max(most, 1 - smoothstep(0, VILLAGE.ease, outside));
  }
  return clamp(most, 0, 1);
}
