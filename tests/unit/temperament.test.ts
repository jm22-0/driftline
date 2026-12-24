import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { Rng } from '../../src/core/rng';
import { DRIVERS } from '../../src/game/drivers';
import { initPhysics } from '../../src/game/physics';
import { lapseChance, temperamentOf } from '../../src/game/temperament';
import { World } from '../../src/game/world';

beforeAll(() => initPhysics());

describe('车手的脾气', () => {
  const all = DRIVERS.map((_, i) => temperamentOf(i));

  it('同一个人每次都一样,不同的人拉得开', () => {
    expect(DRIVERS.map((_, i) => temperamentOf(i))).toEqual(all);
    for (const trait of ['guard', 'bold', 'steady', 'corners'] as const) {
      const values = all.map((t) => t[trait]);
      expect(Math.min(...values)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...values)).toBeLessThanOrEqual(1);
      expect(Math.max(...values) - Math.min(...values)).toBeGreaterThan(0.6);
    }
  });

  it('越稳越少犯错,被咬着时更容易犯错', () => {
    const calm = { guard: 0.5, bold: 0.5, corners: 0.5, steady: 1 };
    const shaky = { ...calm, steady: 0 };
    expect(lapseChance(shaky, false)).toBeGreaterThan(lapseChance(calm, false) * 3);
    expect(lapseChance(shaky, true)).toBeGreaterThan(lapseChance(shaky, false));
    expect(lapseChance(shaky, true)).toBeLessThan(0.4);
  });

  it('跑一圈多:有人守内线,有人犯错,重跑一遍一模一样', { timeout: 120_000 }, () => {
    const run = (): { guards: number; lapses: number; where: number[] } => {
      const world = new World(new Rng(325), 'race', { skipCountdown: true });
      const input = createInputFrame();
      const pilots = (world as unknown as { rivalPilots: { guardSide: number; lateSteps: number; liftSteps: number }[] }).rivalPilots;
      const before = pilots.map(() => [false, false]);
      let guards = 0;
      let lapses = 0;
      for (let i = 0; i < 60 * 90; i++) {
        world.update(input, 1 / 60);
        pilots.forEach((p, k) => {
          const now = [p.guardSide !== 0, p.lateSteps + p.liftSteps > 0];
          const old = before[k] ?? [];
          if (now[0] === true && old[0] !== true) guards++;
          if (now[1] === true && old[1] !== true) lapses++;
          before[k] = now;
        });
      }
      return { guards, lapses, where: world.rivals.map((r) => r.arc) };
    };
    const first = run();
    expect(first.guards).toBeGreaterThan(0);
    expect(first.lapses).toBeGreaterThan(0);
    expect(first.lapses).toBeLessThan(25);
    expect(run()).toEqual(first);
  });
});
