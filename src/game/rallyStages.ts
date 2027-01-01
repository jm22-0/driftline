/**
 * 拉力赛段。路由代码生成(`tuning.ts` 的 `RALLY_ROAD`),不是任何真实赛段;从种子 1~16 里挑的三条,
 * 三种地貌各一。不进赛季赛历和赛道战绩。
 */
export interface RallyStage {
  readonly seed: number;
  readonly name: string;
  /** 路面和景色,显示给玩家。 */
  readonly terrain: string;
  /** 目标时间(秒):AI(难度 1.0)跑完的用时 × `TARGET_MARGIN`。`tests/unit/rally.test.ts` 核对量级。 */
  readonly target: number;
}

const TARGET_MARGIN = 1.06;

export const RALLY_STAGES: readonly RallyStage[] = [
  { seed: 4, name: 'Tannenweg', terrain: 'Forest gravel', target: 297.2 * TARGET_MARGIN },
  { seed: 14, name: 'Red Canyon', terrain: 'Desert gravel', target: 268.5 * TARGET_MARGIN },
  { seed: 8, name: 'Ash Ridge', terrain: 'Volcanic gravel', target: 253.2 * TARGET_MARGIN },
];

export const getRallyStage = (seed: number): RallyStage | null => RALLY_STAGES.find((stage) => stage.seed === seed) ?? null;
