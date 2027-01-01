import { CURATED_TRACKS } from './curatedTracks';
import { getRallyStage } from './rallyStages';

/** 生涯的三个级别。 */
export const TIERS = ['Clubman', 'National', 'International'] as const;
export type Tier = 0 | 1 | 2;

export interface Leg {
  readonly seed: number;
  readonly night?: boolean;
  /** 只有拉力赛段用:环形赛道的天气跟着赛道走。 */
  readonly rain?: boolean;
}

/** 额外奖金的条件:不撞坏车、单圈跑进目标时间的几倍、拿第一。 */
export type Bonus = { readonly kind: 'clean' } | { readonly kind: 'lap'; readonly within: number } | { readonly kind: 'win' };

export interface CareerEvent {
  readonly id: string;
  readonly tier: Tier;
  readonly name: string;
  /** `series` 是几站累计积分,`rally` 是几段累计时间。 */
  readonly kind: 'race' | 'weekend' | 'series' | 'rally';
  readonly legs: readonly Leg[];
  readonly laps: number;
  /** 前几名算过关。拉力赛不看名次。 */
  readonly place: number;
  /** 拉力赛:总时间在目标的几倍以内算过关。 */
  readonly within?: number;
  /** 对手比平时快慢多少,同 `SETUP.rivals` 的 `aggression`。 */
  readonly pace: number;
  /** 冠军奖金。 */
  readonly prize: number;
  readonly bonus: Bonus;
  /** 级别的最后一场:得赢过劲敌才升级。 */
  readonly final?: boolean;
  /** 拉力赛的车是借的。 */
  readonly loan?: boolean;
}

const clean: Bonus = { kind: 'clean' };
const win: Bonus = { kind: 'win' };
const lap = (within: number): Bonus => ({ kind: 'lap', within });

const [HOHENWALD, CAIRN, ATLAS, MOJAVE, ASO, PEAKS, HEKLA] = CURATED_TRACKS.map(({ seed }) => seed) as [number, number, number, number, number, number, number];
const [TANNENWEG, CANYON, RIDGE] = [5, 55, 20];

type Draft = Omit<CareerEvent, 'tier' | 'legs'> & { readonly legs: readonly (number | Leg)[] };
const tier = (level: Tier, drafts: readonly Draft[]): CareerEvent[] =>
  drafts.map(({ legs, ...rest }) => ({ ...rest, tier: level, legs: legs.map((leg) => (typeof leg === 'number' ? { seed: leg } : leg)) }));
const dark = (seed: number): Leg => ({ seed, night: true });
const wet = (seed: number): Leg => ({ seed, rain: true });

/** 顺序就是开放的顺序。`id` 存在存档里,改了名也不能换。 */
export const CAREER_EVENTS: readonly CareerEvent[] = [
  ...tier(0, [
    { id: 'c1', name: 'First start', kind: 'race', legs: [ASO], laps: 1, place: 6, pace: -0.36, prize: 2600, bonus: clean },
    { id: 'c2', name: 'Desert sprint', kind: 'race', legs: [MOJAVE], laps: 2, place: 6, pace: -0.35, prize: 2800, bonus: lap(1.3) },
    { id: 'c3', name: 'Into the forest', kind: 'race', legs: [HOHENWALD], laps: 2, place: 5, pace: -0.34, prize: 3000, bonus: clean },
    { id: 'c4', name: 'Gravel trial', kind: 'rally', legs: [TANNENWEG], laps: 1, place: 1, within: 1.35, pace: 0, prize: 3000, bonus: clean, loan: true },
    { id: 'c5', name: 'Wet weather cup', kind: 'race', legs: [CAIRN], laps: 2, place: 5, pace: -0.33, prize: 3200, bonus: clean },
    { id: 'c6', name: 'Crater by night', kind: 'race', legs: [dark(ASO)], laps: 3, place: 4, pace: -0.32, prize: 3400, bonus: lap(1.24) },
    { id: 'c7', name: 'Atlas trophy', kind: 'race', legs: [ATLAS], laps: 2, place: 4, pace: -0.31, prize: 3600, bonus: clean },
    { id: 'c8', name: 'Desert night', kind: 'race', legs: [dark(MOJAVE)], laps: 4, place: 3, pace: -0.3, prize: 3800, bonus: win },
    { id: 'c9', name: 'Clubman final', kind: 'race', legs: [HOHENWALD], laps: 3, place: 3, pace: -0.28, prize: 6000, bonus: win, final: true },
  ]),
  ...tier(1, [
    { id: 'n1', name: 'National opener', kind: 'race', legs: [ATLAS], laps: 3, place: 5, pace: -0.24, prize: 6000, bonus: clean },
    { id: 'n12', name: 'Three Peaks classic', kind: 'race', legs: [PEAKS], laps: 3, place: 5, pace: -0.235, prize: 7000, bonus: clean },
    { id: 'n2', name: 'Race weekend at Aso', kind: 'weekend', legs: [ASO], laps: 5, place: 5, pace: -0.23, prize: 7000, bonus: lap(1.14) },
    { id: 'n3', name: 'Forest night', kind: 'race', legs: [dark(HOHENWALD)], laps: 3, place: 4, pace: -0.22, prize: 7000, bonus: clean },
    { id: 'n4', name: 'Canyon rally', kind: 'rally', legs: [CANYON], laps: 1, place: 1, within: 1.2, pace: 0, prize: 8000, bonus: clean },
    { id: 'n5', name: 'Highland storm', kind: 'race', legs: [CAIRN], laps: 4, place: 4, pace: -0.21, prize: 7500, bonus: clean },
    { id: 'n6', name: 'Desert endurance', kind: 'race', legs: [MOJAVE], laps: 10, place: 4, pace: -0.2, prize: 11000, bonus: lap(1.12) },
    { id: 'n7', name: 'Race weekend at Hohenwald', kind: 'weekend', legs: [HOHENWALD], laps: 4, place: 3, pace: -0.18, prize: 9500, bonus: clean },
    { id: 'n8', name: 'Two-day rally', kind: 'rally', legs: [wet(TANNENWEG), dark(RIDGE)], laps: 1, place: 1, within: 1.16, pace: 0, prize: 14000, bonus: clean },
    { id: 'n13', name: 'Iceland grand prix', kind: 'race', legs: [HEKLA], laps: 5, place: 4, pace: -0.175, prize: 10000, bonus: lap(1.14) },
    { id: 'n9', name: 'Atlas by night', kind: 'race', legs: [dark(ATLAS)], laps: 4, place: 3, pace: -0.17, prize: 9500, bonus: clean },
    { id: 'n10', name: 'Crater marathon', kind: 'race', legs: [ASO], laps: 10, place: 3, pace: -0.16, prize: 13000, bonus: win },
    { id: 'n11', name: 'National final', kind: 'weekend', legs: [CAIRN], laps: 5, place: 3, pace: -0.14, prize: 26000, bonus: win, final: true },
  ]),
  ...tier(2, [
    { id: 'i1', name: 'International opener', kind: 'race', legs: [HOHENWALD], laps: 5, place: 5, pace: -0.1, prize: 16000, bonus: clean },
    { id: 'i2', name: 'Race weekend at Mojave', kind: 'weekend', legs: [dark(MOJAVE)], laps: 10, place: 4, pace: -0.09, prize: 21000, bonus: lap(1.02) },
    { id: 'i10', name: 'Race weekend at Three Peaks', kind: 'weekend', legs: [PEAKS], laps: 5, place: 4, pace: -0.085, prize: 24000, bonus: clean },
    { id: 'i3', name: 'Ridge rally', kind: 'rally', legs: [RIDGE, dark(CANYON)], laps: 1, place: 1, within: 1.08, pace: 0, prize: 24000, bonus: clean },
    { id: 'i4', name: 'Highland thousand', kind: 'race', legs: [CAIRN], laps: 10, place: 4, pace: -0.08, prize: 28000, bonus: clean },
    { id: 'i5', name: 'Night tour', kind: 'series', legs: [dark(ASO), dark(ATLAS), dark(HOHENWALD)], laps: 3, place: 3, pace: -0.07, prize: 42000, bonus: win },
    { id: 'i6', name: 'Race weekend at Atlas', kind: 'weekend', legs: [ATLAS], laps: 5, place: 3, pace: -0.06, prize: 26000, bonus: clean },
    { id: 'i7', name: 'World rally', kind: 'rally', legs: [wet(TANNENWEG), dark(CANYON), RIDGE], laps: 1, place: 1, within: 1.04, pace: 0, prize: 45000, bonus: clean },
    { id: 'i11', name: 'Iceland by night', kind: 'race', legs: [dark(HEKLA)], laps: 8, place: 3, pace: -0.055, prize: 32000, bonus: clean },
    { id: 'i8', name: 'Forest endurance', kind: 'race', legs: [HOHENWALD], laps: 10, place: 3, pace: -0.05, prize: 34000, bonus: win },
    { id: 'i9', name: 'World championship', kind: 'series', legs: [HOHENWALD, CAIRN, ATLAS, dark(MOJAVE), PEAKS, HEKLA, ASO], laps: 5, place: 1, pace: -0.04, prize: 120000, bonus: clean, final: true },
  ]),
];

export const eventById = (id: unknown): CareerEvent | null => CAREER_EVENTS.find((event) => event.id === id) ?? null;

export const legName = (leg: Leg): string => CURATED_TRACKS.find(({ seed }) => seed === leg.seed)?.name ?? getRallyStage(leg.seed)?.name ?? '';
