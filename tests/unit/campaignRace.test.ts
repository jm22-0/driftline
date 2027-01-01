import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCampaign, newCampaign, paceKey, saveCampaign, taskFor } from '../../src/game/campaign';
import { eventById } from '../../src/game/campaignEvents';
import { settleTask } from '../../src/game/campaignRace';
import { STOCK_BUILD } from '../../src/game/carBuild';
import type { RaceResult } from '../../src/game/raceSession';

const store = new Map<string, string>();

beforeEach(() => {
  store.clear();
  vi.stubGlobal('window', { localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value), removeItem: (key: string) => void store.delete(key) } });
});

/** 玩家第 `place` 名的一份成绩单。 */
const finish = (place: number): RaceResult[] => {
  const ids = Array.from({ length: 7 }, (_, i) => `rival${i}`);
  ids.splice(place - 1, 0, 'player');
  return ids.map((id, i) => ({ id, position: i + 1, time: 100 + i }));
};

describe('生涯结算', () => {
  const event = eventById('c1');
  if (event === null) throw new Error('赛历里没有 c1');

  it('冲线就记账并存盘,画面上的余额就是存下来的钱', () => {
    saveCampaign(newCampaign());
    const before = loadCampaign().money;
    const result = settleTask(taskFor(loadCampaign(), event, 1), finish(1), { damage: 0, lapRatio: 1 });
    expect(result.verdict).toContain('Event passed');
    expect(loadCampaign().money).toBeGreaterThan(before);
    expect(result.balance).toBe(`${loadCampaign().money.toLocaleString('en-US')} cr`);
  });

  it('没过也有钱,但比过了少', () => {
    saveCampaign(newCampaign());
    const before = loadCampaign().money;
    const result = settleTask(taskFor(loadCampaign(), event, 1), finish(8), { damage: 0.5, lapRatio: Infinity });
    expect(result.verdict).toContain('Not passed');
    const lost = loadCampaign().money - before;
    saveCampaign(newCampaign());
    settleTask(taskFor(loadCampaign(), event, 1), finish(1), { damage: 0.5, lapRatio: Infinity });
    expect(lost).toBeGreaterThan(0);
    expect(loadCampaign().money - before).toBeGreaterThan(lost);
  });

  it('慢一档的车圈速另外记,单场赛的纪录不变', () => {
    expect(paceKey('HATCH', STOCK_BUILD, true)).not.toBe(paceKey('HATCH', STOCK_BUILD, false));
  });
});
