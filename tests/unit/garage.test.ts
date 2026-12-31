import { STOCK_BUILD } from '../../src/game/carBuild';
import { describe, expect, it } from 'vitest';
import { carNumber, DRIVERS } from '../../src/game/drivers';
import { CAR_MODELS, carKey, DEFAULT_CAR, DESIGNS, MAX_NUMBER, PAINTS, parseCar } from '../../src/game/garage';
import { RACE_FORMAT } from '../../src/game/tuning';
import { platePixels } from '../../src/gfx/carLivery';
import { ALL_STYLES, cabinShift, rivalStyle } from '../../src/gfx/carStyles';
import { missingGlyphs } from '../../src/gfx/signText';

describe('选车', () => {
  it('每一台都有对应的车型,车型也都选得到', () => {
    expect(CAR_MODELS.map((m) => m.id).sort()).toEqual(Object.keys(ALL_STYLES).sort());
    expect(new Set(CAR_MODELS.map((m) => m.name)).size).toBe(CAR_MODELS.length);
  });

  it('存坏了的、网址里乱写的,哪一项不对就用默认的那一项', () => {
    expect(parseCar(null)).toEqual(DEFAULT_CAR);
    expect(parseCar({ car: 'TANK', paint: '99', number: '0', design: 'x' })).toEqual(DEFAULT_CAR);
    expect(parseCar({ car: 'GT', paint: '3', number: '7', design: 'Sash' })).toEqual({ car: 'GT', paint: 3, number: 7, design: 'Sash', build: STOCK_BUILD });
    expect(parseCar({ car: 'GT', number: 7.5 })).toEqual({ ...DEFAULT_CAR, car: 'GT' });
  });

  it('改任何一项都算换了车:造好的那一份不能接着用', () => {
    const keys = [DEFAULT_CAR, { ...DEFAULT_CAR, car: 'GT' as const }, { ...DEFAULT_CAR, paint: 1 }, { ...DEFAULT_CAR, number: 28 }, { ...DEFAULT_CAR, design: 'Sash' as const }].map(carKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('玩家开哪台,对手里都没有同款,挨着发车的也不重样', () => {
    for (const player of Object.values(ALL_STYLES)) {
      const field = Array.from({ length: RACE_FORMAT.rivalCount }, (_, i) => rivalStyle(i, player));
      expect(field).not.toContain(player);
      for (let i = 1; i < field.length; i++) expect(field[i]).not.toBe(field[i - 1]);
    }
  });

  it('玩家挑什么号,同场都不会撞号', () => {
    for (let player = 1; player <= MAX_NUMBER; player++) {
      const numbers = [player, ...DRIVERS.map((_, i) => carNumber(i, player))];
      expect(new Set(numbers).size).toBe(numbers.length);
    }
  });

  it('号码牌上的数字都画得出来', () => {
    expect(missingGlyphs('0123456789')).toEqual([]);
    const ink = (n: number): number => platePixels(n).filter((v, i) => i % 4 === 1 && v > 128).length;
    for (const n of [1, 27, 48, 99, 163]) expect(ink(n)).toBeGreaterThan(1500);
  });

  it('座舱挪动的幅度不离谱,原来那台一点不动', () => {
    expect(cabinShift(ALL_STYLES['MID']!)).toEqual({ y: 0, z: 0.0, width: 1 });
    for (const style of Object.values(ALL_STYLES)) {
      const { y, z, width } = cabinShift(style);
      expect(Math.abs(y)).toBeLessThan(0.2);
      expect(Math.abs(z)).toBeLessThan(0.35);
      expect(width).toBeGreaterThan(0.9);
    }
  });

  it('拉花和车漆都有名字', () => {
    expect(DESIGNS.length).toBeGreaterThan(1);
    for (const { name, hsl } of PAINTS) {
      expect(name).toMatch(/^[A-Z]/);
      for (const v of hsl) expect(v).toBeGreaterThanOrEqual(0);
    }
  });
});
