import { describe, expect, it } from 'vitest';
import { STAGE_LOOK } from '../../src/game/tuning';
import { wearStage } from '../../src/gfx/stageGround';

describe('赛段越跑越烂', () => {
  it('每跑一趟烂一档,到顶为止;各条赛段各算各的', () => {
    expect(wearStage(5001, false)).toBe(STAGE_LOOK.wearAtStart);
    expect(wearStage(5001, true)).toBeCloseTo(STAGE_LOOK.wearAtStart + STAGE_LOOK.wearPerPass);
    expect(wearStage(6001, false)).toBe(STAGE_LOOK.wearAtStart);
    // 没跑出去就重开,不算一趟。
    expect(wearStage(5001, false)).toBeCloseTo(STAGE_LOOK.wearAtStart + STAGE_LOOK.wearPerPass);
    for (let i = 0; i < 9; i++) wearStage(5001, true);
    expect(wearStage(5001, false)).toBe(1);
  });
});
