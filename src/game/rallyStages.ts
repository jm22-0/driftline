/**
 * 拉力赛段。路由代码生成(`tuning.ts` 的 `RALLY_ROAD`),不是任何真实赛段;从种子 1~70 里挑的三条,
 * 三种地貌各一:照真实拉力地区的砂石路量出来的弯道密度、坡度和每公里爬升去挑(HANDOFF 第二百节)。不进赛季赛历和赛道战绩。
 */
/** 一段路的三种跑法。成绩分开记,目标时间也各有各的。 */
export type Sky = 'day' | 'night' | 'rain';

export const SKIES: readonly Sky[] = ['day', 'night', 'rain'];
export const SKY_NAMES: Readonly<Record<Sky, string>> = { day: 'Day', night: 'Night', rain: 'Rain' };

export const skyOf = (night: boolean, rain: boolean): Sky => (rain ? 'rain' : night ? 'night' : 'day');

export interface RallyStage {
  readonly seed: number;
  readonly name: string;
  /** 路面和景色,显示给玩家。 */
  readonly terrain: string;
  /** 目标时间(秒):AI(难度 1.0)跑完的用时 × `TARGET_MARGIN`。`tests/unit/rally.test.ts` 核对量级。 */
  readonly target: number;
  /** 下雨时 AI 的用时 × `TARGET_MARGIN`。 */
  readonly wet: number;
}

const TARGET_MARGIN = 1.06;
/** 夜里路是一样的,AI 又不靠眼睛,量不出来:按人看不远要早收油给的。 */
const NIGHT_MARGIN = 1.04;

export const RALLY_STAGES: readonly RallyStage[] = [
  { seed: 5, name: 'Tannenweg', terrain: 'Forest gravel', target: 299.7 * TARGET_MARGIN, wet: 311.8 * TARGET_MARGIN },
  { seed: 55, name: 'Red Canyon', terrain: 'Desert gravel', target: 311.1 * TARGET_MARGIN, wet: 332.1 * TARGET_MARGIN },
  { seed: 20, name: 'Ash Ridge', terrain: 'Volcanic gravel', target: 319.1 * TARGET_MARGIN, wet: 352 * TARGET_MARGIN },
];

export const getRallyStage = (seed: number): RallyStage | null => RALLY_STAGES.find((stage) => stage.seed === seed) ?? null;

export function stageTargetOf(seed: number, sky: Sky): number | null {
  const stage = getRallyStage(seed);
  return stage === null ? null : sky === 'rain' ? stage.wet : stage.target * (sky === 'night' ? NIGHT_MARGIN : 1);
}

/** 记成绩的键:白天沿用原来的,夜里和雨里另记。 */
export const skyKey = (pace: string, sky: Sky): string => (sky === 'day' ? pace : `${pace}@${sky}`);
