import { describe, expect, it } from 'vitest';
import { firstDriveDue, FirstLap, firstSetup } from '../../src/game/firstDrive';
import { DEFAULT_SETUP } from '../../src/game/setup';

const store = (items: Record<string, string>): Pick<Storage, 'getItem'> => ({ getItem: (key) => items[key] ?? null });

describe('第一次打开直接上车', () => {
  it('只有没玩过的人才有;玩过一次、有存档的都不再来', () => {
    expect(firstDriveDue(store({}))).toBe(true);
    // 菜单自己会存的东西不算玩过。
    expect(firstDriveDue(store({ 'driftline:page': '0', 'driftline:audio': '{}' }))).toBe(true);
    expect(firstDriveDue(store({ 'driftline:first': 'done' }))).toBe(false);
    expect(firstDriveDue(store({ 'driftline:campaign': '{}' }))).toBe(false);
    expect(firstDriveDue(store({ 'driftline:campaign': '{}', 'driftline:first': 'again' }))).toBe(true);
    expect(firstDriveDue(null)).toBe(false);
  });

  it('一圈、没有安全车,驾驶辅助照玩家自己的', () => {
    expect(firstSetup({ ...DEFAULT_SETUP, abs: false })).toMatchObject({ laps: 1, safetyCar: false, abs: false });
  });

  it('一次讲一件事,做到了才讲下一件,讲完就收', () => {
    const lap = new FirstLap();
    const run = (seconds: number, r: Partial<{ speed: number; braking: number; steering: number; running: boolean }>): string | null => {
      for (let t = 0; t < seconds; t += 1 / 60) lap.update({ speed: 0, braking: 0, steering: 0, running: true, ...r }, 1 / 60);
      return lap.coach?.title ?? null;
    };
    expect(run(3, { running: false })).toBeNull();
    expect(run(20, {})).toBe('Go');
    expect(run(1, { speed: 30 })).toBe('Steer');
    expect(run(20, { speed: 30 })).toBe('Steer');
    expect(run(1, { speed: 30, steering: 1 })).toBe('Brake before the corner');
    expect(run(20, { speed: 40, braking: 1 })).toBeNull();
    expect(run(20, { speed: 40 })).toBeNull();
  });
});
