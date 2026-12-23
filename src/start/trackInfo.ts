import { Rng } from '../core/rng';
import { generateTrack } from '../game/trackLayout';

/** 选赛场时要显示的东西:轮廓和几个数。 */
export interface TrackInfo {
  /** 一圈的轮廓:每点 [向东, 向北, 高度],居中,水平最远处为 1,高度同比例。 */
  readonly outline: Float32Array;
  /** 米。 */
  readonly length: number;
  readonly corners: number;
  /** 最高处和最低处差多少米。 */
  readonly climb: number;
  /** 最长的一段直道(米)。 */
  readonly straight: number;
}

/** 转弯半径小于这个(米)算弯,大于它的缓弯不松油门就过去了。 */
const CORNER_RADIUS = 220;
/** 两段弯隔得比这近(米)、方向又一样,算一个弯。 */
const CORNER_GAP = 25;

/**
 * 某条赛道的轮廓和数据。纯计算,不碰 three,选赛场的后台线程里就能算。
 *
 * 随机数取第三个分支,和 `Stage` 造赛道时一样(前两个给了配色和大气)。
 * `tests/unit/start.test.ts` 守着两边不走样。
 */
export function trackInfo(seed: number): TrackInfo {
  const rng = new Rng(seed);
  rng.fork();
  rng.fork();
  const { samples, spacing, totalLength } = generateTrack(rng.fork());
  const n = samples.length;
  const at = (i: number): (typeof samples)[number] => samples[((i % n) + n) % n] as (typeof samples)[number];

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

  const turn = samples.map((_, i) => {
    const [a, b] = [at(i - 1), at(i + 1)];
    return Math.atan2(a.tangentZ * b.tangentX - a.tangentX * b.tangentZ, a.tangentX * b.tangentX + a.tangentZ * b.tangentZ) / (2 * spacing);
  });
  // 从一处直道开始数,免得把起点切断的弯数成两个。
  const start = Math.max(0, turn.findIndex((t) => Math.abs(t) < 1 / CORNER_RADIUS));
  let corners = 0;
  let side = 0;
  let since = Infinity;
  let run = 0;
  let straight = 0;
  for (let k = 0; k < n; k++) {
    const t = turn[(start + k) % n] as number;
    if (Math.abs(t) < 1 / CORNER_RADIUS) {
      since += spacing;
      run += spacing;
      straight = Math.max(straight, run);
      continue;
    }
    if (Math.sign(t) !== side || since > CORNER_GAP) corners++;
    side = Math.sign(t);
    since = 0;
    run = 0;
  }
  return { outline, length: totalLength, corners, climb: y1 - y0, straight };
}
