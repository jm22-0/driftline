import type { TrackLayout } from './trackLayout';

/** 只需要布局。`Course` 天然满足这个形状,`Course` 自己构造时也能传 `{ layout }`。 */
export interface HasLayout {
  readonly layout: TrackLayout;
}

/**
 * 弯道判定。原来在 `gfx/corners.ts`,第八十五节搬到 game 层:轮胎墙要参与碰撞,
 * `Course` 得用它,而 game 层不该反过来依赖 gfx。
 *
 * 「这一行算不算在弯里」—— 路肩红白条和刹车距离牌共用的一个判断。
 *
 * 门槛 0.005(半径 200 米)。原先按真实赛道的直觉取了 0.008(半径 125 米),
 * 量下来生成器出的赛道以高速弯为主:0.008 时每圈只有 3~6% 的长度有路肩,
 * seed 7 整圈一处都没有。0.005 时是 10~21%,和「一圈里几个弯有路肩」的观感
 * 对得上。
 */
const CORNER_CURVATURE = 0.005;
/** 估曲率用前后各多远(米)。24 米基线,和 `RACING_AI.curvatureBase` 同一量级。 */
const CURVATURE_REACH = 12;
/** 弯的两头各多算多远(米):入弯前、出弯后那几米车也会压到路肩。 */
const CORNER_EXTEND = 6;

function rowsFor(course: HasLayout, metres: number): number {
  return Math.max(1, Math.round(metres / course.layout.spacing));
}

/**
 * 中心线在第 `row` 行的有符号曲率(1/米)。
 *
 * **正值 = 朝 `Course` 的横向正方向拐**(`Course` 里 `right = (-tangentZ, tangentX)`,
 * 也是条带 UV 的横向正方向)。
 */
export function rowCurvature(course: HasLayout, row: number): number {
  const samples = course.layout.samples;
  const count = samples.length;
  const reach = rowsFor(course, CURVATURE_REACH);
  const a = samples[(((row - reach) % count) + count) % count];
  const b = samples[(row + reach) % count];
  if (a === undefined || b === undefined) {
    return 0;
  }
  const cross = a.tangentX * b.tangentZ - a.tangentZ * b.tangentX;
  const dot = a.tangentX * b.tangentX + a.tangentZ * b.tangentZ;
  return Math.atan2(cross, dot) / (2 * reach * course.layout.spacing);
}

/**
 * 每一行在不在弯里(1 / 0)。曲率过门槛的行,向前后各扩 `CORNER_EXTEND` —— 入弯前、
 * 出弯后那几米车也会用到路肩。
 */
export function cornerRowMask(course: HasLayout): Float32Array {
  const count = course.layout.samples.length;
  const sharp = new Uint8Array(count);
  for (let row = 0; row < count; row++) {
    sharp[row] = Math.abs(rowCurvature(course, row)) >= CORNER_CURVATURE ? 1 : 0;
  }
  const mask = new Float32Array(count);
  const extend = rowsFor(course, CORNER_EXTEND);
  for (let row = 0; row < count; row++) {
    for (let k = -extend; k <= extend; k++) {
      if ((sharp[(((row + k) % count) + count) % count] ?? 0) !== 0) {
        mask[row] = 1;
        break;
      }
    }
  }
  return mask;
}

/**
 * 每一行的「弯道外侧」是哪一边:`Course` 的横向符号,不在弯里是 0。
 *
 * 外侧 = 车冲出去会去的那一边,真实赛道的看台和广告牌都摆在那儿。
 * `cornerRowMask()` 向前后扩出来的那几行自己的曲率还没起来,符号是噪声,
 * 所以跟着最近的过门槛的那一行走。
 */
export function cornerOutsideSide(course: HasLayout): Int8Array {
  const count = course.layout.samples.length;
  const mask = cornerRowMask(course);
  const side = new Int8Array(count);
  for (let row = 0; row < count; row++) {
    const k = rowCurvature(course, row);
    if (Math.abs(k) >= CORNER_CURVATURE) {
      side[row] = k > 0 ? -1 : 1;
    }
  }
  const out = new Int8Array(count);
  const extend = rowsFor(course, CORNER_EXTEND);
  for (let row = 0; row < count; row++) {
    if ((mask[row] ?? 0) === 0) {
      continue;
    }
    for (let k = 0; k <= extend && out[row] === 0; k++) {
      const next = side[(row + k) % count] ?? 0;
      const previous = side[(row - k + count) % count] ?? 0;
      out[row] = next !== 0 ? next : previous;
    }
  }
  return out;
}
