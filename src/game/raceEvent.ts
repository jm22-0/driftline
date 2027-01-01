import { clamp } from '../core/mathx';
import type { TrackLayout } from './trackLayout';
import { TIMED } from './tuning';

/** 这一场跑什么:只跑正赛、整个比赛周末、或者一个人刷圈速;`school` 是新手教学。 */
export type RaceEvent = 'race' | 'weekend' | 'trial' | 'school';

/** 周末里的一节。除了 `race` 都是计时的:比最快圈,不比谁先到。 */
export type SessionKind = 'race' | 'practice' | 'qualifying' | 'trial' | 'school';

/** 明细页上能选的。教学有自己的入口。 */
export const EVENTS: readonly RaceEvent[] = ['race', 'weekend', 'trial'];

export const EVENT_NAME: Readonly<Record<RaceEvent, string>> = { race: 'Race', weekend: 'Race weekend', trial: 'Time trial', school: 'Driving school' };

/** 场上只有自己。 */
export const isSolo = (event: RaceEvent): boolean => event === 'trial' || event === 'school';

export const SESSION_NAME: Readonly<Record<SessionKind, string>> = { race: 'Race', practice: 'Practice', qualifying: 'Qualifying', trial: 'Time trial', school: 'Lessons' };

export const firstSession = (event: RaceEvent): SessionKind => (event === 'weekend' ? 'practice' : event);

/** 下一节;没有了是 null。 */
export const nextSession = (kind: SessionKind): SessionKind | null => (kind === 'practice' ? 'qualifying' : kind === 'qualifying' ? 'race' : null);

/** 计时的一节最多跑几圈。 */
export const timedLaps = (kind: SessionKind): number => (kind === 'qualifying' ? TIMED.qualifyingLaps : Infinity);

/**
 * 计时的一节,第 `index` 辆车从哪儿开始(弧长,米)。玩家在线前不远处,跑一小段就开始计时;
 * 其余的在玩家前面沿赛道散开。
 * 玩家身后空出一大段:对手快得多,紧跟着起步的话头一圈就要一路让车。
 */
export function rollingArc(length: number, index: number, count: number): number {
  const from = -Math.min(TIMED.rollFrom, length / 2) + (index * length * TIMED.spread) / Math.max(1, count - 1);
  return ((from % length) + length) % length;
}

/** 那个地方的位置和朝向。 */
export function rollingPose(layout: TrackLayout, arc: number): { x: number; z: number; yaw: number } {
  const { samples, spacing } = layout;
  const sample = samples[clamp(Math.round(arc / spacing), 0, samples.length - 1)];
  return sample === undefined ? { x: 0, z: 0, yaw: 0 } : { x: sample.x, z: sample.z, yaw: Math.atan2(sample.tangentX, sample.tangentZ) };
}
