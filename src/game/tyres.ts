import { clamp } from '../core/mathx';
import { PIT_AI } from './tuning';

export type TyreKind = 'dry' | 'wet';

/**
 * 抓地乘数:胎对路是 1,用错了才扣。以前是用对了加分,雨天全场换上雨胎反而比干路快。
 * 干路上的干胎恰好是 1,手感和没有这套东西时逐位一样。
 */
export function tyreGripScale(kind: TyreKind, damp: number): number {
  const wet = clamp(damp / PIT_AI.wetFullDamp, 0, 1);
  return kind === 'dry' ? 1 - PIT_AI.dryWetLoss * wet : 1 - PIT_AI.wetDryLoss * (1 - wet);
}

export function tyreWearScale(kind: TyreKind, damp: number): number {
  if (kind === 'dry') return 1;
  return 1 + PIT_AI.wetDryWear * (1 - clamp(damp / PIT_AI.wetFullDamp, 0, 1));
}

/** 两种胎抓地相等的那个湿度。 */
export const CROSSOVER_DAMP = (PIT_AI.wetFullDamp * PIT_AI.wetDryLoss) / (PIT_AI.wetDryLoss + PIT_AI.dryWetLoss);

export function suitedTyre(damp: number): TyreKind {
  return damp > CROSSOVER_DAMP ? 'wet' : 'dry';
}
