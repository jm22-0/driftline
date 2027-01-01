import { Rng } from '../core/rng';
import { generateTrack, type TrackShape } from '../game/trackLayout';
import { rowCurvature } from '../game/corners';
import { findTurns } from '../game/turns';

/** 选赛场时要显示的东西:轮廓和几个数。 */
export interface TrackInfo {
  /** 一圈的轮廓:每点 [向东, 向北, 高度],居中,水平最远处为 1,高度同比例。 */
  readonly outline: Float32Array;
  /** 米。 */
  readonly length: number;
  readonly corners: number;
  /** 每个弯的弯心在 `outline` 的第几点。 */
  readonly turns: readonly { readonly apex: number; readonly number: number; readonly right: boolean }[];
  /** 最急的那个弯:弯号和半径(米)。 */
  readonly tightest: { readonly number: number; readonly radius: number } | null;
  /** 从上往下看是不是顺时针跑。 */
  readonly clockwise: boolean;
  /** 最高处和最低处差多少米。 */
  readonly climb: number;
  /** 最长的一段直道(米)。 */
  readonly straight: number;
}

/**
 * 某条赛道的轮廓和数据。纯计算,不碰 three,选赛场的后台线程里就能算。
 *
 * 随机数取第三个分支,和 `Stage` 造赛道时一样(前两个给了配色和大气)。
 * `tests/unit/start.test.ts` 守着两边不走样。
 */
export function trackInfo(seed: number, shape?: TrackShape): TrackInfo {
  const rng = new Rng(seed);
  rng.fork();
  rng.fork();
  const layout = generateTrack(rng.fork(), shape);
  const { samples, spacing, totalLength } = layout;
  const n = samples.length;

  let [x0, x1, y0, y1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
  for (const s of samples) {
    x0 = Math.min(x0, s.x);
    x1 = Math.max(x1, s.x);
    y0 = Math.min(y0, s.y);
    y1 = Math.max(y1, s.y);
    z0 = Math.min(z0, s.z);
    z1 = Math.max(z1, s.z);
  }
  const [cx, cz] = [(x0 + x1) / 2, (z0 + z1) / 2];
  const reach = Math.max(...samples.map((s) => Math.hypot(s.x - cx, s.z - cz)));
  const outline = new Float32Array(n * 3);
  // 从上往下看、北在上,x 正方向是西。直接拿 x 当东,画出来的赛道是镜像的。
  samples.forEach((s, i) => outline.set([-(s.x - cx) / reach, (s.z - cz) / reach, (s.y - y0) / reach], i * 3));

  const { turns, straight } = findTurns(samples, spacing);
  let turned = 0;
  let sharpest = 0;
  let sharp = 0;
  for (let i = 0; i < n; i++) {
    const k = rowCurvature({ layout }, i);
    turned += k;
    if (Math.abs(k) > sharpest) {
      sharpest = Math.abs(k);
      sharp = i;
    }
  }
  const slow = turns.find(({ from, to }) => (from <= to ? sharp >= from && sharp <= to : sharp >= from || sharp <= to));
  const tightest = slow === undefined ? null : { number: slow.number, radius: 1 / sharpest };
  return { outline, length: totalLength, corners: turns.length, turns: turns.map(({ apex, number, right }) => ({ apex, number, right })), tightest, clockwise: turned > 0, climb: y1 - y0, straight };
}
