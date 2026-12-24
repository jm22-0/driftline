import { lerp } from '../core/mathx';
import { TEMPERAMENT } from './tuning';

/** 一个车手的脾气,都是 0..1。 */
export interface Temperament {
  /** 守得多狠:多早、多往内侧靠去挡后面的车。 */
  readonly guard: number;
  /** 超车多敢:隔多远就抽头、并排进弯多晚刹车。 */
  readonly bold: number;
  /** 多稳:越低越常犯错,被人咬着的时候更明显。 */
  readonly steady: number;
  /** 弯里快(1)还是刹车晚(0);两头一增一减,整圈差不多快。 */
  readonly corners: number;
}

/** 0..1,只由两个整数决定。 */
export function toss(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

/** 第 `driver` 号车手的脾气,每场都一样 —— 记得住谁难超、谁会自己犯错。 */
export function temperamentOf(driver: number): Temperament {
  const trait = (channel: number): number => toss(driver * 13 + 5, channel);
  return { guard: trait(1), bold: trait(2), steady: trait(3), corners: trait(4) };
}

/** 进一个弯之前犯不犯错的概率。`pressed` = 后面咬着一辆车。 */
export function lapseChance({ steady }: Temperament, pressed: boolean): number {
  const T = TEMPERAMENT;
  return lerp(T.lapseShaky, T.lapseSteady, steady) * (pressed ? T.lapsePressed : 1);
}
