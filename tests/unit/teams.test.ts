import { Color } from 'three';
import { describe, expect, it } from 'vitest';
import { PAINTS } from '../../src/game/garage';
import { RACE_FORMAT } from '../../src/game/tuning';
import { teamOf, TEAMS } from '../../src/gfx/teams';

describe('对手的车队涂装', () => {
  it('同场没有两台一样的', () => {
    const player = new Color().setHSL(0.615, 0.84, 0.22);
    const field = Array.from({ length: RACE_FORMAT.rivalCount }, (_, i) => teamOf(i, player));
    expect(new Set(field).size).toBe(field.length);
  });

  it('玩家挑哪种漆,底色最像的那支车队都不上场', () => {
    for (const { hsl } of PAINTS) {
      const player = new Color().setHSL(...hsl);
      const field = Array.from({ length: TEAMS.length - 1 }, (_, i) => teamOf(i, player));
      const missing = TEAMS.filter((team) => !field.includes(team));
      expect(missing).toHaveLength(1);
      const gap = (hex: number): number => {
        const c = new Color(hex);
        return Math.hypot(Math.sqrt(c.r) - Math.sqrt(player.r), Math.sqrt(c.g) - Math.sqrt(player.g), Math.sqrt(c.b) - Math.sqrt(player.b));
      };
      for (const team of field) expect(gap(team.base)).toBeGreaterThanOrEqual(gap((missing[0] as (typeof TEAMS)[number]).base));
    }
  });
});
