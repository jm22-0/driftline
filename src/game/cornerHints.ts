import { rowCurvature } from './corners';
import type { TrackLayout } from './trackLayout';
import { CORNER_HINT } from './tuning';

/** 一个值得提示的大弯。 */
export interface Corner {
  /** 从哪儿开始拐、拐完在哪儿(弧长,米)。`end` 可能小于 `start`:弯跨过起跑线。 */
  readonly start: number;
  readonly end: number;
  /** 车头一共转过多少度,5 度一档。 */
  readonly degrees: number;
  readonly right: boolean;
  /** 弯的样子:x, y 成对,进弯方向朝上(y 往下是正),已经缩放到 `CORNER_HINT.box` 里。 */
  readonly path: readonly number[];
}

/**
 * 从中心线找出大弯。同一个方向连着拐、中间直道很短的算一个弯;
 * 度数是进弯到出弯车头真正转过的角度,形状就是那一段中心线。
 */
export function findCorners(layout: TrackLayout): Corner[] {
  const { samples, spacing } = layout;
  const count = samples.length;
  const C = CORNER_HINT;
  const side = Array.from({ length: count }, (_, i) => {
    const k = rowCurvature({ layout }, i);
    return Math.abs(k) < C.curvature ? 0 : Math.sign(k);
  });
  // 从一段直道上开始找,跨起跑线的弯才不会切成两半。
  const origin = side.findIndex((s, i) => s === 0 && side[(i + count - 1) % count] === 0);
  if (origin < 0) return [];
  const spans: { from: number; to: number; side: number }[] = [];
  for (let i = 0; i < count; i++) {
    const s = side[(origin + i) % count] as number;
    if (s === 0) continue;
    const last = spans.at(-1);
    if (last !== undefined && last.side === s && (i - last.to) * spacing <= C.joinGap) last.to = i;
    else spans.push({ from: i, to: i, side: s });
  }
  const corners: Corner[] = [];
  for (const span of spans) {
    let turned = 0;
    for (let i = span.from; i <= span.to; i++) turned += rowCurvature({ layout }, (origin + i) % count) * spacing;
    const degrees = Math.round(Math.abs(turned) / (Math.PI / 180) / 5) * 5;
    if (degrees < C.minDegrees) continue;
    corners.push({
      start: ((origin + span.from) % count) * spacing,
      end: ((origin + span.to) % count) * spacing,
      degrees,
      right: span.side > 0,
      path: outline(layout, origin + span.from, origin + span.to),
    });
  }
  return corners;
}

function outline(layout: TrackLayout, from: number, to: number): number[] {
  const { samples, spacing } = layout;
  const count = samples.length;
  const lead = Math.round(CORNER_HINT.lead / spacing);
  const at = (i: number): TrackLayout['samples'][number] => samples[((i % count) + count) % count] as TrackLayout['samples'][number];
  const origin = at(from);
  const { tangentX: fx, tangentZ: fz } = origin;
  const points: number[] = [];
  for (let i = from - lead; i <= to + lead; i++) {
    const p = at(i);
    const dx = p.x - origin.x;
    const dz = p.z - origin.z;
    // 右手边是 (-tangentZ, tangentX),和 `Course` 同一个约定。
    points.push(dx * -fz + dz * fx, -(dx * fx + dz * fz));
  }
  let [minX, maxX, minY, maxY] = [Infinity, -Infinity, Infinity, -Infinity];
  for (let i = 0; i < points.length; i += 2) {
    minX = Math.min(minX, points[i] as number);
    maxX = Math.max(maxX, points[i] as number);
    minY = Math.min(minY, points[i + 1] as number);
    maxY = Math.max(maxY, points[i + 1] as number);
  }
  const [width, height] = CORNER_HINT.box;
  const scale = Math.min(width / Math.max(1, maxX - minX), height / Math.max(1, maxY - minY));
  return points.map((v, i) => (i % 2 === 0 ? (v - (minX + maxX) / 2) * scale : (v - (minY + maxY) / 2) * scale));
}

/** 现在该提示哪个弯,没有就是 null。`arc` 是车在赛道上的位置,`speed` 米/秒。 */
export function cornerAhead(corners: readonly Corner[], arc: number, speed: number, total: number): Corner | null {
  const C = CORNER_HINT;
  const see = Math.min(C.maxAhead, Math.max(C.minAhead, speed * C.seconds));
  let best: Corner | null = null;
  let nearest = Infinity;
  for (const corner of corners) {
    const length = (corner.end - corner.start + total) % total;
    const into = (arc - corner.start + total) % total;
    // 弯里拐过大半就收起来,下一个弯才轮得上。
    const inside = into <= length * C.hideAfter;
    const ahead = inside ? 0 : (corner.start - arc + total) % total;
    if (ahead <= see && ahead < nearest) {
      nearest = ahead;
      best = corner;
    }
  }
  return best;
}
