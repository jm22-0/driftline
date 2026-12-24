import type { TrackSample } from './trackLayout';

/** 一个编了号的弯。所有「T5」都从这里来:选赛场的平面图、小地图、大弯提示、岗亭。 */
export interface Turn {
  /** 从起跑线数起,1 开始。 */
  readonly number: number;
  /** 拐得最急的那一行,和这个弯的头尾(采样行号;`to` 可能小于 `from`:弯跨过起跑线)。 */
  readonly apex: number;
  readonly from: number;
  readonly to: number;
  readonly right: boolean;
}

/** 转弯半径小于这个(米)算弯,大于它的缓弯不松油门就过去了。 */
const CORNER_RADIUS = 220;
/** 两段弯隔得比这近(米)、方向又一样,算一个弯。 */
const CORNER_GAP = 25;

/** 数弯。顺带给出最长的一段直道(米)。纯计算,后台线程里也用。 */
export function findTurns(samples: readonly TrackSample[], spacing: number): { readonly turns: readonly Turn[]; readonly straight: number } {
  const n = samples.length;
  const at = (i: number): TrackSample => samples[((i % n) + n) % n] as TrackSample;
  const bend = samples.map((_, i) => {
    const [a, b] = [at(i - 1), at(i + 1)];
    return Math.atan2(a.tangentZ * b.tangentX - a.tangentX * b.tangentZ, a.tangentX * b.tangentX + a.tangentZ * b.tangentZ) / (2 * spacing);
  });
  // 从一处直道开始数,免得把起点切断的弯数成两个。
  const start = Math.max(0, bend.findIndex((t) => Math.abs(t) < 1 / CORNER_RADIUS));
  const found: { apex: number; from: number; to: number; side: number }[] = [];
  let since = Infinity;
  let run = 0;
  let straight = 0;
  for (let k = 0; k < n; k++) {
    const row = (start + k) % n;
    const t = bend[row] as number;
    if (Math.abs(t) < 1 / CORNER_RADIUS) {
      since += spacing;
      run += spacing;
      straight = Math.max(straight, run);
      continue;
    }
    const last = found.at(-1);
    if (last === undefined || Math.sign(t) !== last.side || since > CORNER_GAP) found.push({ apex: row, from: row, to: row, side: Math.sign(t) });
    else {
      last.to = row;
      if (Math.abs(t) > Math.abs(bend[last.apex] as number)) last.apex = row;
    }
    since = 0;
    run = 0;
  }
  const turns = found.sort((a, b) => a.apex - b.apex).map(({ apex, from, to, side }, i) => ({ number: i + 1, apex, from, to, right: side < 0 }));
  return { turns, straight };
}
