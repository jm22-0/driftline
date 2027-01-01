import { describe, expect, it } from 'vitest';
import { CALENDAR, fieldOf, isOver, lineupOf, newSeason, parseSeason, PLAYER, pointsFor, record, type Season, standings } from '../../src/game/season';

const run = (season: Season, round: number, playerAt: number, finished = 8): Season => {
  const order = [...lineupOf(season, round)];
  order.splice(playerAt - 1, 0, PLAYER);
  return record(season, round, { order, finished });
};

describe('赛季', () => {
  it('一季都是同样七个人,发车顺序每站不同', () => {
    const season = newSeason(12345);
    const field = [...fieldOf(season)].sort();
    expect(new Set(field).size).toBe(7);
    const grids = CALENDAR.map((_, i) => lineupOf(season, i));
    for (const grid of grids) expect([...grid].sort()).toEqual(field);
    expect(new Set(grids.map(String)).size).toBeGreaterThan(2);
    expect(lineupOf(season, 2)).toEqual(lineupOf(newSeason(12345), 2));
  });

  it('强的人一季下来平均排得靠前,但不会包揽', () => {
    let steady = 0;
    let swept = 0;
    for (let draw = 1; draw <= 200; draw++) {
      const season = newSeason(draw);
      const poles = CALENDAR.map((_, i) => lineupOf(season, i)[0]);
      if (new Set(poles).size < CALENDAR.length) steady++;
      if (new Set(poles).size === 1) swept++;
    }
    expect(steady).toBeGreaterThan(120);
    // 七站、七个对手,七站七个不同的杆位几乎不会出现,所以「不包揽」直接数。
    expect(swept).toBeLessThan(20);
  });

  it('没冲线的不得分', () => {
    const season = run(newSeason(5), 0, 8, 7);
    expect(pointsFor(season.results[0]!, PLAYER)).toBe(0);
    expect(pointsFor(season.results[0]!, season.results[0]!.order[0]!)).toBe(25);
  });

  it('每站全胜就是总冠军;跑完不再往下记', () => {
    let season = newSeason(7);
    CALENDAR.forEach((_, i) => (season = run(season, i, 1)));
    expect(isOver(season)).toBe(true);
    expect(standings(season)[0]).toMatchObject({ driver: PLAYER, points: 25 * CALENDAR.length, wins: CALENDAR.length, before: 1 });
    expect(record(season, CALENDAR.length, season.results[0]!)).toBe(season);
  });

  it('重跑一站以最后一次为准,不会多算一站', () => {
    const once = run(newSeason(7), 0, 8);
    const twice = run(once, 0, 1);
    expect(twice.results).toHaveLength(1);
    expect(standings(twice)[0]?.driver).toBe(PLAYER);
  });

  it('同分比冠军数', () => {
    // 25 + 8 = 18 + 15。
    const season = newSeason(9);
    const [a, b, ...rest] = [PLAYER, ...fieldOf(season)] as [number, number, ...number[]];
    const [c, d, e, f, g, h] = rest as [number, number, number, number, number, number];
    const s = record(record(season, 0, { order: [a, b, c, d, e, f, g, h], finished: 8 }), 1, { order: [c, d, b, e, f, a, g, h], finished: 8 });
    const rows = standings(s);
    const at = (driver: number): number => rows.findIndex((row) => row.driver === driver);
    expect(rows[at(a)]?.points).toBe(33);
    expect(rows[at(b)]?.points).toBe(33);
    expect(at(a)).toBeLessThan(at(b));
  });

  it('存盘读得回来;坏数据当没有', () => {
    const season = run(newSeason(77), 0, 3);
    const calendar = CALENDAR.map(({ seed, night }) => `${seed}${night ? 'n' : ''}`).join(' ');
    const saved = JSON.parse(JSON.stringify({ ...season, calendar })) as Record<string, unknown>;
    expect(parseSeason(saved)).toEqual(season);
    // 2027-01 之前只有五站,跑到一半的接着跑。
    expect(parseSeason({ ...saved, calendar: calendar.split(' ').slice(0, 5).join(' ') })).toEqual(season);
    for (const bad of [null, 3, {}, { ...saved, draw: -1 }, { ...saved, calendar: '1 2' }, { ...saved, results: [{ order: [1, 1], finished: 2 }] }, { ...saved, results: 'x' }]) {
      expect(parseSeason(bad)).toBeNull();
    }
  });
});
