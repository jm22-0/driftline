import { hash } from '../core/hash';
import { clamp, lerp, smoothstep } from '../core/mathx';
import { racingLine } from './racingLine';
import type { TrackLayout } from './trackLayout';
import { WEATHER, WEATHER_SHIFT, WET_ROAD } from './tuning';
import type { WeatherShift } from './weather';

/**
 * 雨后的路面:赛线先干,线外留着水;低洼处积水,车开进去会浮。
 *
 * ## 为什么视觉和抓地要走同一组函数
 *
 * 两边各算一份,迟早对不上:画面上湿的地方开起来不滑,或者开起来滑的地方看着是干的。
 * 所以湿度分布、积水位置、打滑量都从这里出,着色器只是把这里算好的几个数读进去。
 *
 * ## 为什么赛线先干
 *
 * 赛线被轮胎反复压过,水被挤到两边、并且蒸发得快;线外没人压,水留得久。所以线上的
 * 湿度是独立的一条时间曲线,停雨之后它比线外降得快得多(见 `WET_ROAD.lineDryRatio`)。
 *
 * ## 为什么积水只在低洼处
 *
 * 水往低处流、在低洼积住。低洼用赛道自己的高度算(局部最低、并且比周围低得够多),
 * 哪个低洼真的积水由编号的哈希决定 —— 只看赛道本身,不掷随机数、不动任何既有的随机流,
 * 所以干的比赛逐位不变。
 *
 * 赛道坐标的横向口径和 `Course` 的 lateral 一致(与 `racingLine().offset` 相反号,
 * 见 `wetRoadField()`)。
 */

/** 一处积水:沿路的弧长中心、横向中心、半长、半宽(米)。椭圆,满水时的大小。 */
export interface Puddle {
  readonly arc: number;
  readonly lateral: number;
  readonly halfArc: number;
  readonly halfLateral: number;
}

/** 只由赛道决定、算一次的部分。 */
export interface WetRoadField {
  /** 每一行赛线的横向位置(米,`Course` 的 lateral 口径)。 */
  readonly line: Float32Array;
  readonly puddles: readonly Puddle[];
  /** 积水按 (弧长, 横向, 半长, 半宽) 打包,给着色器的 `uPuddles` 用;没有的那几格半长为 0。 */
  readonly packed: Float32Array;
}

/**
 * 某一时刻的湿度:赛线上的、线外的、积水的满度(`fill`)。
 * 可变对象,由 `roadWetness()` 原地改,每步不新分配。
 */
export interface RoadWetness {
  lineDamp: number;
  offDamp: number;
  fill: number;
}

const cache = new WeakMap<TrackLayout, WetRoadField>();

export function wetRoadField(layout: TrackLayout): WetRoadField {
  let field = cache.get(layout);
  if (field === undefined) {
    const puddles = placePuddles(layout);
    const packed = new Float32Array(WET_ROAD.maxPuddles * 4);
    puddles.forEach((p, i) => {
      packed[i * 4] = p.arc;
      packed[i * 4 + 1] = p.lateral;
      packed[i * 4 + 2] = p.halfArc;
      packed[i * 4 + 3] = p.halfLateral;
    });
    // 赛线偏移的符号与 `Course` 的 lateral 相反,和 `rubberLine()` 一样翻一次。
    field = { line: Float32Array.from(racingLine(layout).offset, (v) => -v), puddles, packed };
    cache.set(layout, field);
  }
  return field;
}

/** 低洼处选出积水。只看高度和哈希,同一条赛道永远选出同一批。 */
function placePuddles(layout: TrackLayout): Puddle[] {
  const { samples, spacing, totalLength, halfWidth } = layout;
  const n = samples.length;
  if (n === 0) return [];
  const reach = Math.max(1, Math.round(WET_ROAD.dipReach / spacing));
  const height = (i: number): number => samples[((i % n) + n) % n]?.y ?? 0;
  const candidates: { row: number; dip: number }[] = [];
  for (let i = 0; i < n; i++) {
    const h = height(i);
    let lowest = true;
    let sum = 0;
    for (let k = -reach; k <= reach; k++) {
      const v = height(i + k);
      sum += v;
      if (k !== 0 && v <= h) lowest = false;
    }
    const dip = sum / (2 * reach + 1) - h;
    if (lowest && dip >= WET_ROAD.minDip) candidates.push({ row: i, dip });
  }
  candidates.sort((a, b) => b.dip - a.dip || a.row - b.row);

  const picked: Puddle[] = [];
  for (const c of candidates) {
    if (picked.length >= WET_ROAD.maxPuddles) break;
    if (hash(c.row, 7) >= WET_ROAD.puddleChance) continue;
    const arc = samples[c.row]?.arc ?? 0;
    if (picked.some((p) => arcGap(p.arc, arc, totalLength) < WET_ROAD.puddleGap)) continue;
    picked.push({
      arc,
      lateral: (hash(c.row, 11) * 2 - 1) * halfWidth * 0.6,
      halfArc: lerp(WET_ROAD.halfArc[0], WET_ROAD.halfArc[1], hash(c.row, 12)),
      halfLateral: Math.min(halfWidth * 0.5, lerp(WET_ROAD.halfLateral[0], WET_ROAD.halfLateral[1], hash(c.row, 13))),
    });
  }
  return picked;
}

/** 绕圈的弧长差(米)。 */
function arcGap(a: number, b: number, length: number): number {
  const d = a - b;
  return Math.abs(d - length * Math.round(d / length));
}

/** 积水的满度:路面湿度到 `puddleFrom` 才开始积,到 `puddleFull` 积满。 */
export function puddleFill(damp: number): number {
  return smoothstep(WET_ROAD.puddleFrom, WET_ROAD.puddleFull, damp);
}

/**
 * 一处积水在某点的覆盖度 0..1。椭圆边缘软化;满度低时整个椭圆按满度缩小,水是干一圈一圈退的。
 * 着色器里的 `puddleMask` 是这一行的镜像,改这里要同步改那边。
 */
export function puddleMask(p: Puddle, length: number, arc: number, lateral: number, fill: number): number {
  if (fill <= 0) return 0;
  const d = arc - p.arc;
  const dx = (d - length * Math.round(d / length)) / p.halfArc;
  const dy = (lateral - p.lateral) / p.halfLateral;
  const e = Math.hypot(dx, dy) / fill;
  return 1 - smoothstep(0.7, 1, e);
}

/** 当前湿度。`damp` 是路面整体的湿度(`Weather.damp`),`shift` 为 null 时是没有变天的湿路。 */
export function roadWetness(out: RoadWetness, damp: number, shift: WeatherShift | null, seconds: number): void {
  out.offDamp = damp;
  out.fill = puddleFill(damp);
  if (shift === null || shift.kind === 'start') {
    out.lineDamp = damp * (1 - WET_ROAD.lineDryShare);
    return;
  }
  // 停雨之后赛线按更短的时间常数干;线外仍是整体的那条曲线。
  const late = Math.max(0, seconds - shift.at - WEATHER_SHIFT.lag);
  const dried = shift.peak * Math.exp(-late / (WEATHER_SHIFT.drying * WET_ROAD.lineDryRatio));
  out.lineDamp = Math.min(damp, dried);
}

/** 离赛线 `lineDist` 米的那一点湿度:赛线上是 `lineDamp`,离得远了过渡到 `offDamp`。 */
export function localDamp(lineDist: number, w: RoadWetness): number {
  const [near, far] = WET_ROAD.lineBand;
  return w.lineDamp + (w.offDamp - w.lineDamp) * smoothstep(near, far, lineDist);
}

/**
 * 一辆车此刻的侧向抓地乘数,乘在 `weatherGripScale` 后面。
 *
 * - 线上比线外多抓:用同一条 `dampGripLoss` 的斜率算「线上的湿度」与「线外的湿度」之比,
 *   线外那一档恰好是 1,所以干路和没有赛线效果的湿路都不变。
 * - 积水:车速过了 `aquaFrom` 开始浮。只看车心在不在积水里(整车一个值,不分轮子)。
 *
 * 干的时候直接返回 1,和没有这套系统时逐位一样。
 */
export function roadGripScale(
  field: WetRoadField,
  layout: TrackLayout,
  arc: number,
  lateral: number,
  speed: number,
  w: RoadWetness,
): number {
  if (w.offDamp <= 0) return 1;
  const n = layout.samples.length;
  const row = ((Math.floor(arc / layout.spacing) % n) + n) % n;
  const local = localDamp(Math.abs(lateral - (field.line[row] ?? 0)), w);
  const L = WEATHER.dampGripLoss;
  const line = (1 - L * local) / (1 - L * w.offDamp);
  let depth = 0;
  for (const p of field.puddles) {
    depth = Math.max(depth, puddleMask(p, layout.totalLength, arc, lateral, w.fill));
  }
  const floats = clamp((speed - WET_ROAD.aquaFrom) / (WET_ROAD.aquaFull - WET_ROAD.aquaFrom), 0, 1);
  const aqua = depth * floats * WET_ROAD.aquaLoss;
  return line * Math.max(WET_ROAD.aquaFloor, 1 - aqua);
}
