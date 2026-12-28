import type { Tint } from './pile';

/** 维修楼门前地坪比维修道高多少(米)。楼、门口的东西都站在这上面。 */
export const PIT_SILL = 0.07;

export interface PitStyle {
  /** 外墙、深色构件、点缀色。线性反照率。 */
  readonly wall: Tint;
  readonly trim: Tint;
  readonly accent: Tint;
}

const PLAIN: PitStyle = { wall: [0.43, 0.43, 0.42], trim: [0.06, 0.065, 0.07], accent: [0.42, 0.03, 0.026] };

/** 每种地貌一套外墙,五条赛道的维修楼才不是同一栋。 */
const STYLES: Readonly<Record<string, PitStyle>> = {
  高原岩地: PLAIN,
  荒漠: { wall: [0.46, 0.38, 0.28], trim: [0.12, 0.09, 0.065], accent: [0.5, 0.2, 0.035] },
  火山: { wall: [0.36, 0.38, 0.4], trim: [0.04, 0.045, 0.055], accent: [0.025, 0.1, 0.32] },
};

export function pitStyle(themeName: string): PitStyle {
  return STYLES[themeName] ?? PLAIN;
}

/** 维修墙顶上那道色带和楼的点缀色是同一个。 */
export function pitAccent(themeName: string): Tint {
  return pitStyle(themeName).accent;
}
