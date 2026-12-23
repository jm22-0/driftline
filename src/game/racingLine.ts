import { clamp, lerp } from '../core/mathx';
import type { TrackLayout } from './trackLayout';
import { RACING_AI } from './tuning';

/**
 * 整圈的走线:外 → 内 → 外,曲率最小的那条。
 *
 * 原来的「走线」是「曲率过门槛就整段往弯内偏」,在半径一两百米的缓弯里够用;赛道有了
 * 发卡弯之后,那样入弯前就贴在内侧,弯心半径反而最小,车只能推头冲出去。
 *
 * 对手、地上的橡胶痕迹、给玩家看的行车线都读这一份,三样才对得上。
 */
export interface RacingLine {
  /**
   * 每一行离中心线多远(米),**正 = (tangentZ, -tangentX) 那一侧**,和
   * `RacingPilot.aimOffset()` 同一个口径;和 `Course` 的 lateral 符号相反。
   */
  readonly offset: Float32Array;
  /** 走线自己的无符号曲率(1/米)。 */
  readonly curvature: Float32Array;
  /** 中心线的**有符号**曲率(1/米),正 = 弯心在 `offset` 为负的那一侧。离开走线后按它算。 */
  readonly centre: Float32Array;
}

/** 高过任何车能跑到的速度(m/s):直道上「没有限制」用它表示。 */
const SPEED_CEILING = 200;

const cache = new WeakMap<TrackLayout, RacingLine>();

/** 同一份布局只算一次:三辆对手、路面痕迹、行车线共用。 */
export function racingLine(layout: TrackLayout): RacingLine {
  let line = cache.get(layout);
  if (line === undefined) {
    line = solve(layout);
    cache.set(layout, line);
  }
  return line;
}

function solve(layout: TrackLayout): RacingLine {
  const { samples, spacing } = layout;
  const n = samples.length;
  const room = layout.halfWidth - RACING_AI.lineMargin;
  const at = (a: Float64Array, i: number): number => a[((i % a.length) + a.length) % a.length] ?? 0;

  let e = new Float64Array(1);
  let x = new Float64Array(0);
  let z = new Float64Array(0);
  /*
   * 由粗到细:弯曲能量的松弛一遍只能把信息传一两个点远,直接在细网格上解要几千遍。
   * 先在稀的点上把大形状解出来,再加密着修。
   */
  for (const step of RACING_AI.lineSteps) {
    const m = Math.min(n, Math.round((n * spacing) / step));
    const cx = new Float64Array(m);
    const cz = new Float64Array(m);
    const nx = new Float64Array(m);
    const nz = new Float64Array(m);
    const coarse = e;
    e = new Float64Array(m);
    x = new Float64Array(m);
    z = new Float64Array(m);
    for (let i = 0; i < m; i++) {
      const p = (i * n) / m;
      const row = Math.floor(p);
      const t = p - row;
      const s = samples[row];
      const next = samples[(row + 1) % n];
      if (s === undefined || next === undefined) {
        continue;
      }
      cx[i] = lerp(s.x, next.x, t);
      cz[i] = lerp(s.z, next.z, t);
      nx[i] = lerp(s.tangentZ, next.tangentZ, t);
      nz[i] = -lerp(s.tangentX, next.tangentX, t);
      const q = (i * coarse.length) / m;
      e[i] = lerp(at(coarse, Math.floor(q)), at(coarse, Math.floor(q) + 1), q - Math.floor(q));
      x[i] = at(cx, i) + at(nx, i) * at(e, i);
      z[i] = at(cz, i) + at(nz, i) * at(e, i);
    }
    /*
     * 逐点松弛,目标是「弯曲能量」最小:每个点挪到让二阶差分平方和最小的位置
     * (邻点的 4 倍减去隔一个点,除以 6),再投影回法线、夹在路面以内。
     */
    for (let pass = 0; pass < RACING_AI.linePasses; pass++) {
      for (let i = 0; i < m; i++) {
        const tx = (4 * (at(x, i - 1) + at(x, i + 1)) - at(x, i - 2) - at(x, i + 2)) / 6;
        const tz = (4 * (at(z, i - 1) + at(z, i + 1)) - at(z, i - 2) - at(z, i + 2)) / 6;
        const wanted = (tx - at(cx, i)) * at(nx, i) + (tz - at(cz, i)) * at(nz, i);
        const next = clamp(at(e, i) + (wanted - at(e, i)) * RACING_AI.lineRelax, -room, room);
        e[i] = next;
        x[i] = at(cx, i) + at(nx, i) * next;
        z[i] = at(cz, i) + at(nz, i) * next;
      }
    }
  }

  return describe(layout, Float32Array.from(e), x, z);
}

function describe(layout: TrackLayout, offset: Float32Array, x: Float64Array, z: Float64Array): RacingLine {
  const { samples, spacing } = layout;
  const curvature = bend(x, z, spacing).map(Math.abs);
  const centre = bend(
    Float64Array.from(samples, (s) => s.x),
    Float64Array.from(samples, (s) => s.z),
    spacing,
  );
  return { offset, curvature, centre };
}

function hash(a: number, b: number): number {
  let h = (Math.imul(a, 374761393) + Math.imul(b, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * 第 `driver` 号车手自己习惯的走线:照着最快的那条,但入弯收多少、贴不贴弯心、直道靠哪边
 * 都不一样,一圈里也一直在变。只由编号决定,不掷随机数。
 */
export function habitLine(layout: TrackLayout, driver: number): RacingLine {
  const { samples, spacing } = layout;
  const ideal = racingLine(layout);
  const n = samples.length;
  const room = layout.halfWidth - RACING_AI.lineMargin;
  const spans = Math.max(3, Math.round((n * spacing) / RACING_AI.habitSpan));
  const [least, most] = RACING_AI.habitCorner;
  /** 每隔 `habitSpan` 一个数,中间平滑接上;首尾相接。 */
  const vary = (channel: number, row: number): number => {
    const p = (row / n) * spans;
    const i = Math.floor(p);
    const f = p - i;
    return lerp(hash(driver * 7 + channel, i % spans), hash(driver * 7 + channel, (i + 1) % spans), f * f * (3 - 2 * f));
  };
  const offset = new Float32Array(n);
  const x = new Float64Array(n);
  const z = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const s = samples[i];
    if (s === undefined) continue;
    const best = ideal.offset[i] ?? 0;
    const straight = 0.4 + 0.6 * clamp(1 - (ideal.curvature[i] ?? 0) / RACING_AI.passMaxCurvature, 0, 1);
    const own = best * (1 - lerp(least, most, vary(1, i))) + (vary(2, i) * 2 - 1) * RACING_AI.habitDrift * straight;
    const e = clamp(own, -room, room);
    offset[i] = e;
    x[i] = s.x + s.tangentZ * e;
    z[i] = s.z - s.tangentX * e;
  }
  return describe(layout, offset, x, z);
}

/** 闭合折线每个点的有符号曲率(1/米),正 = 往 (−tz, tx) 那一侧弯。 */
function bend(x: Float64Array, z: Float64Array, spacing: number): Float32Array {
  const n = x.length;
  const at = (a: Float64Array, i: number): number => a[((i % n) + n) % n] ?? 0;
  const out = new Float32Array(n);
  const half = Math.max(1, Math.round(RACING_AI.curvatureBase / spacing / 2));
  for (let i = 0; i < n; i++) {
    const ax = at(x, i) - at(x, i - half);
    const az = at(z, i) - at(z, i - half);
    const bx = at(x, i + half) - at(x, i);
    const bz = at(z, i + half) - at(z, i);
    const turn = Math.atan2(ax * bz - az * bx, ax * bx + az * bz);
    out[i] = turn / ((Math.hypot(ax, az) + Math.hypot(bx, bz)) / 2);
  }
  return out;
}

/**
 * 曲率为 `kappa` 的弯最快能过多快(m/s)。
 *
 * 抓地随车速涨(下压力),所以解的是 `v²·κ = a + b·v²`。分母趋零说明下压力涨得比
 * 向心力需求还快,这种弯全油门过。`grip` 同时缩放两项。
 */
export function cornerSpeed(kappa: number, grip: number): number {
  const rest = kappa - RACING_AI.lateralAero * grip;
  return rest > 1e-6 ? Math.sqrt((RACING_AI.lateralAccel * grip) / rest) : Number.POSITIVE_INFINITY;
}


/**
 * 在离中心线 `offset` 米处平行着走,这一行的弯有多急(1/米,无符号)。
 *
 * 走线曲率小是因为它用满了路宽;被挤到一边、或者在别人旁边并排过弯时,跑的就是和
 * 中心线平行的一条弧,在内侧还更急。
 */
export function parallelCurvature(line: RacingLine, row: number, offset: number): number {
  const kappa = line.centre[row] ?? 0;
  return Math.abs(kappa) / Math.max(0.3, 1 + kappa * offset);
}

/**
 * 每一行最快能开多少(m/s):弯速,加上「来得及刹到后面那个弯」的限制。
 *
 * `pace` 同 `RacingPilot` 的 aggression。倒着扫两圈:起点也得接上下一圈的第一个弯。
 */
export function speedProfile(layout: TrackLayout, pace: number): Float32Array {
  const { curvature } = racingLine(layout);
  const n = curvature.length;
  const out = new Float32Array(n);
  const gain = 2 * RACING_AI.brakeAccel * pace * layout.spacing;
  let next: number = SPEED_CEILING;
  for (let i = n * 2 - 1; i >= 0; i--) {
    const row = i % n;
    next = Math.min(cornerSpeed(curvature[row] ?? 0, pace), Math.sqrt(next * next + gain), SPEED_CEILING);
    out[row] = next;
  }
  return out;
}
