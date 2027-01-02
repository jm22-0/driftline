import { Color } from 'three';

/** 一支车队的整车涂装。三种颜色都是 sRGB,画的时候转线性。 */
export interface Team {
  readonly base: number;
  readonly second: number;
  readonly third: number;
  /** `carLivery.ts` 里的第几种图案。 */
  readonly pattern: number;
  /** 底色是素色漆,不掺金属片。 */
  readonly solid: boolean;
}

/**
 * 对手们的车队,全是编的。原来七台车是七个纯色(紫、青、荧光绿),并排一停像一盒玩具车;
 * 真赛场上底色多半是白、黑、灰、藏青,鲜艳的颜色是大块图案,一眼先认图案再认颜色。
 */
export const TEAMS: readonly Team[] = [
  { base: 0xe9e9e4, second: 0x14264f, third: 0xd9531e, pattern: 0, solid: true },
  { base: 0x101214, second: 0xc7921f, third: 0xe6e4dc, pattern: 2, solid: false },
  { base: 0xa3131a, second: 0xe8e6e0, third: 0x14161a, pattern: 1, solid: true },
  { base: 0x8d9398, second: 0x0f6b62, third: 0x101214, pattern: 3, solid: false },
  { base: 0xe6e6e2, second: 0x1d5a2f, third: 0x9ab51f, pattern: 2, solid: true },
  { base: 0x13244a, second: 0xdcdcd6, third: 0x5aa0c8, pattern: 0, solid: false },
  { base: 0xd6a012, second: 0x16181b, third: 0xe6e4dc, pattern: 3, solid: true },
  { base: 0x17191c, second: 0xb3161c, third: 0x9a9fa3, pattern: 1, solid: false },
  { base: 0xdfe3e6, second: 0xb5161d, third: 0x16181b, pattern: 3, solid: true },
];

const a = new Color();

/** 对手 `index` 开哪支车队的车。和玩家车色最像的那一支不上场,剩下的按顺序排。 */
export function teamOf(index: number, player: Color): Team {
  const distance = (team: Team): number => {
    a.setHex(team.base);
    return Math.hypot(Math.sqrt(a.r) - Math.sqrt(player.r), Math.sqrt(a.g) - Math.sqrt(player.g), Math.sqrt(a.b) - Math.sqrt(player.b));
  };
  const skipped = TEAMS.reduce((best, team) => (distance(team) < distance(best) ? team : best));
  const rest = TEAMS.filter((team) => team !== skipped);
  return rest[index % rest.length] as Team;
}
