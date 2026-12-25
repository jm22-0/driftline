import { clamp } from '../core/mathx';
import { PIT_AI } from './tuning';

export type TyreKind = 'dry' | 'wet';

/** 抓地乘数。干胎恒为 1:干胎的手感必须和没有这套东西时逐位一样。 */
export function tyreGripScale(kind: TyreKind, damp: number): number {
  if (kind === 'dry') return 1;
  const wet = clamp(damp / PIT_AI.wetFullDamp, 0, 1);
  return 1 - PIT_AI.wetDryLoss + (PIT_AI.wetDryLoss + PIT_AI.wetGripGain) * wet;
}

export function tyreWearScale(kind: TyreKind, damp: number): number {
  if (kind === 'dry') return 1;
  return 1 + PIT_AI.wetDryWear * (1 - clamp(damp / PIT_AI.wetFullDamp, 0, 1));
}

/** 两种胎抓地相等的那个湿度。 */
export const CROSSOVER_DAMP = (PIT_AI.wetFullDamp * PIT_AI.wetDryLoss) / (PIT_AI.wetDryLoss + PIT_AI.wetGripGain);

export function suitedTyre(damp: number): TyreKind {
  return damp > CROSSOVER_DAMP ? 'wet' : 'dry';
}
