import { clamp } from '../core/mathx';
import { rowCurvature } from './corners';
import type { TrackLayout } from './trackLayout';
import { PACE_NOTES } from './tuning';

/** 路书上的一条:一个弯,加上过了它多远是下一个。 */
export interface PaceNote {
  /** 弯从哪里开始、到哪里结束(弧长,米)。 */
  readonly start: number;
  readonly end: number;
  readonly right: boolean;
  /** 0 是发卡弯,1 最急,6 几乎不用收油。 */
  readonly grade: number;
  readonly long: boolean;
  /** 越拐越急。 */
  readonly tightens: boolean;
  /** 弯前有个坡顶,看不见后面。 */
  readonly crest: boolean;
  /** 到下一个弯多少米,取领航员会念的整数;0 是「紧接着」,null 是后面没有了。 */
  readonly then: number | null;
}

/**
 * 从中心线写路书。赛段从 0 米跑到一圈的长度,所以不跨起跑线。
 * 弯按最急的那一段分级,和真实路书的 1~6 级同一个方向:数字越大越快。
 */
export function writePaceNotes(layout: TrackLayout): PaceNote[] {
  const P = PACE_NOTES;
  const { samples, spacing } = layout;
  const n = samples.length;
  const bend = Array.from({ length: n }, (_, row) => rowCurvature({ layout }, row));
  const spans: { from: number; to: number; side: number }[] = [];
  for (let row = 0; row < n; row++) {
    const k = bend[row] ?? 0;
    if (Math.abs(k) < P.curvature) continue;
    const side = Math.sign(k);
    const last = spans.at(-1);
    if (last !== undefined && last.side === side && (row - last.to) * spacing <= P.joinGap) last.to = row;
    else spans.push({ from: row, to: row, side });
  }
  const found = spans.flatMap(({ from, to, side }) => {
    let turned = 0;
    let peak = 0;
    let at = from;
    for (let row = from; row <= to; row++) {
      const k = Math.abs(bend[row] ?? 0);
      turned += k * spacing;
      if (k > peak) [peak, at] = [k, row];
    }
    const degrees = (turned * 180) / Math.PI;
    if (degrees < P.minDegrees) return [];
    const radius = 1 / peak;
    const grade = degrees > P.hairpinDegrees && radius < P.hairpinRadius ? 0 : 1 + P.radii.filter((r) => radius > r).length;
    const length = (to - from) * spacing;
    const early = Math.max(...bend.slice(from, from + Math.max(1, Math.round((to - from) * 0.45))).map(Math.abs));
    return [{
      start: from * spacing,
      end: to * spacing,
      right: side > 0,
      grade,
      long: length > P.longMetres[clamp(grade, 0, 6)]!,
      tightens: (at - from) / Math.max(1, to - from) > 0.6 && peak > early * P.tighten,
      crest: crestBefore(layout, from),
    }];
  });
  return found.map((note, i) => {
    const next = found[i + 1];
    if (next === undefined) return { ...note, then: null };
    const gap = next.start - note.end;
    return { ...note, then: gap < P.into ? 0 : P.calls.reduce((best, call) => (Math.abs(call - gap) < Math.abs(best - gap) ? call : best)) };
  });
}

/** 弯前那一小段有没有坡顶:两头都比中间低出一截。 */
function crestBefore({ samples, spacing }: TrackLayout, row: number): boolean {
  const reach = Math.round(PACE_NOTES.crestReach / spacing);
  for (let k = row - Math.round(PACE_NOTES.crestLook / spacing); k <= row; k++) {
    const [a, b, c] = [samples[k - reach], samples[k], samples[k + reach]];
    if (a !== undefined && b !== undefined && c !== undefined && b.y - (a.y + c.y) / 2 > PACE_NOTES.crestDrop) return true;
  }
  return false;
}

/** 一条路书怎么念:录音的名字,按顺序接着放。 */
export function spoken(note: PaceNote): string[] {
  const out = [`${note.right ? 'right' : 'left'}-${note.grade}`];
  if (note.crest) out.unshift('crest');
  if (note.long) out.push('long');
  if (note.tightens) out.push('tightens');
  if (note.then === null) out.push('finish');
  else out.push(note.then === 0 ? 'into' : `${note.then}`);
  return out;
}

/** 所有用得上的录音。单测拿它核对文件齐不齐。 */
export const PACE_CLIPS: readonly string[] = [
  ...['left', 'right'].flatMap((side) => [0, 1, 2, 3, 4, 5, 6].map((grade) => `${side}-${grade}`)),
  'crest', 'long', 'tightens', 'into', 'finish',
  ...PACE_NOTES.calls.map(String),
];

/**
 * 念到第几条、接下来是哪几条。语音和屏幕上的箭头共用。
 * 往回退了(重开、倒带)就从那儿重新念起。
 */
export class PaceReader {
  /** 下一条要念的。 */
  private next = 0;
  private last = -Infinity;

  constructor(readonly notes: readonly PaceNote[]) {}

  /** 前面第一个还没拐完的弯是第几条。 */
  ahead(arc: number): number {
    const i = this.notes.findIndex((note) => note.end > arc);
    return i < 0 ? this.notes.length : i;
  }

  /** 该念哪一条了,没有就是 null。`busy` 是上一条还没念完。 */
  update(arc: number, speed: number, busy: boolean): PaceNote | null {
    if (arc < this.last - 5 || arc > this.last + 60) this.next = this.ahead(arc);
    this.last = arc;
    // 掉队了:已经进弯的不念,念了反而误导。
    while ((this.notes[this.next]?.start ?? Infinity) < arc + 4) this.next++;
    const note = this.notes[this.next];
    if (busy || note === undefined || note.start - arc > Math.max(PACE_NOTES.minAhead, speed * PACE_NOTES.seconds)) return null;
    this.next++;
    return note;
  }
}
