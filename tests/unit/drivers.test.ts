import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { Commentator, type Mouth } from '../../src/audio/commentator';
import { Rng } from '../../src/core/rng';
import { DRIVERS, FIRST_LINEUP, drawLineup, driverOf, useLineup } from '../../src/game/drivers';
import { racerName } from '../../src/game/hudBoard';
import { RACE_FORMAT } from '../../src/game/tuning';

describe('车手名单', () => {
  afterEach(() => useLineup(FIRST_LINEUP));

  it('名字不重样,旗子都画了', () => {
    const css = readFileSync('src/style.css', 'utf8');
    expect(new Set(DRIVERS.map((d) => d.name)).size).toBe(DRIVERS.length);
    for (const { flag } of DRIVERS) expect(css).toContain(`.flag-${flag} {`);
  });

  it('每场七个不同的人;换个种子就换一批,所有人都有机会上场', () => {
    const seen = new Set<number>();
    const lineups = new Set<string>();
    for (let seed = 0; seed < 40; seed++) {
      const lineup = drawLineup(new Rng(seed));
      expect(lineup).toHaveLength(RACE_FORMAT.rivalCount);
      expect(new Set(lineup).size).toBe(lineup.length);
      lineup.forEach((id) => seen.add(id));
      lineups.add(lineup.join());
    }
    expect(seen.size).toBe(DRIVERS.length);
    expect(lineups.size).toBeGreaterThan(38);
  });

  it('排名表按这一场的阵容认人', () => {
    useLineup([9, 3, 20, 1, 0, 12, 7]);
    expect(racerName('rival0')).toBe('E. Laine');
    expect(racerName('rival6')).toBe('D. de Wit');
    expect(driverOf(2)?.flag).toBe('fr');
  });

  it('解说只提在场的人', () => {
    const lineup = [9, 3, 20, 14, 8, 12, 7];
    const mouth: Mouth = { talking: false, say: () => 2, stop: () => {} };
    const box = new Commentator(mouth, new Rng(3), false, mouth, 110, lineup);
    const heard = new Set<string>();
    box.welcome();
    for (let i = 0; i < 60 * 1800; i++) {
      if (i % 1500 === 0) box.hear({ kind: 'leader', car: (i / 1500) % 7 });
      if (i % 1500 === 700) box.hear({ kind: 'rivalCrash', car: (i / 100) % 7 | 0, hard: 1 });
      box.update(4, true, 1 / 60);
      if (box.caption !== null) heard.add(box.caption.text);
    }
    const all = [...heard].join(' ');
    DRIVERS.forEach(({ surname }, id) => {
      const said = new RegExp(`\\b${surname}\\b`, 'i').test(all);
      expect(said, surname).toBe(lineup.includes(id));
    });
  });
});
