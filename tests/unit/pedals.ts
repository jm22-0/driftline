import type { InputFrame } from '../../src/core/input';

/** 每一步该踩什么,只看是第几步:重跑一遍输入完全一样。 */
export function pedals(step: number): InputFrame {
  return { throttle: step % 170 < 140 ? 1 : 0, reverse: 0, steer: Math.sin(step / 40) * 0.12, airBrake: step % 170 > 150 ? 0.6 : 0 };
}
