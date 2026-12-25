import { describe, expect, it } from 'vitest';
import { StateTape } from '../../src/core/stateTape';
import { TYRE_HEAT } from '../../src/game/tuning';
import { TyreHeat, tyreGripFactor } from '../../src/game/tyreHeat';

const DT = 1 / 60;

/** 按固定步长跑 `seconds` 秒,给定饱和度、车速、刹车、赛道温度、湿度。 */
function run(h: TyreHeat, seconds: number, sat: number, speed: number, brake = 0, track = 35, damp = 0): void {
  for (let i = 0; i < Math.round(seconds / DT); i++) h.update(DT, sat, speed, brake, track, damp);
}

describe('胎温抓地曲线', () => {
  it('窗口内恰好为 1,这就是已验收手感所在的温度', () => {
    for (const c of [TYRE_HEAT.windowLoC, 100, TYRE_HEAT.windowHiC]) expect(tyreGripFactor(c)).toBe(1);
  });

  it('冷到底约 0.93,烧坏约 0.90,两侧都是缓降', () => {
    expect(tyreGripFactor(TYRE_HEAT.stoneColdC)).toBeCloseTo(0.93, 9);
    expect(tyreGripFactor(TYRE_HEAT.overheatC)).toBeCloseTo(0.9, 9);
    expect(tyreGripFactor(-20)).toBeCloseTo(0.93, 9);
    expect(tyreGripFactor(300)).toBeCloseTo(0.9, 9);
    // 冷侧:越暖越抓;热侧:越烧越滑。中间是平的 1。
    let prev = tyreGripFactor(TYRE_HEAT.stoneColdC);
    for (let c = TYRE_HEAT.stoneColdC + 1; c <= TYRE_HEAT.windowLoC; c++) {
      const g = tyreGripFactor(c);
      expect(g).toBeGreaterThanOrEqual(prev);
      prev = g;
    }
    prev = 1;
    for (let c = TYRE_HEAT.windowHiC + 1; c <= TYRE_HEAT.overheatC; c++) {
      const g = tyreGripFactor(c);
      expect(g).toBeLessThanOrEqual(prev);
      prev = g;
    }
    // 窗口两侧各自的斜率要小:一度不超过 0.2%。
    expect(tyreGripFactor(TYRE_HEAT.windowLoC - 1)).toBeGreaterThan(0.998);
    expect(tyreGripFactor(TYRE_HEAT.windowHiC + 1)).toBeGreaterThan(0.997);
  });
});

describe('TyreHeat', () => {
  it('默认是窗口内的温度,直接建的车抓地逐位不变', () => {
    const h = new TyreHeat();
    expect(h.gripScale).toBe(1);
  });

  it('没有暖胎圈的发车约 0.97,暖胎圈之后恰好 1', () => {
    const cool = new TyreHeat();
    cool.startRace(false);
    expect(cool.gripScale).toBeGreaterThan(0.965);
    expect(cool.gripScale).toBeLessThan(0.975);
    const warm = new TyreHeat();
    warm.startRace(true);
    expect(warm.gripScale).toBe(1);
  });

  it('进站换新胎是保温毯温度,损失很小', () => {
    const h = new TyreHeat();
    h.fitFresh();
    expect(h.front).toBe(TYRE_HEAT.blanketC);
    expect(h.gripScale).toBeGreaterThan(0.98);
    expect(h.gripScale).toBeLessThan(1);
  });

  it('冷胎正常过弯(滑移不大)约半圈进窗口', () => {
    const h = new TyreHeat();
    h.startRace(false);
    // 约 40 m/s、饱和度 0.8:一圈约 100 秒,半圈约 50 秒;这里只要 30 秒就该进窗口。
    run(h, 30, 0.8, 40);
    expect(h.front).toBeGreaterThanOrEqual(TYRE_HEAT.windowLoC);
    expect(h.front).toBeLessThanOrEqual(TYRE_HEAT.windowHiC);
  });

  it('饱和度低于阈值不生热,直路慢慢凉回赛道温度', () => {
    const h = new TyreHeat();
    h.startRace(true);
    run(h, 30, 0.3, 40);
    expect(h.front).toBeLessThan(TYRE_HEAT.warmStartC);
  });

  it('10 秒甩尾把胎烧出窗口,长时间甩尾烧到底但不越过 0.90 的下限', () => {
    const h = new TyreHeat();
    h.startRace(true);
    run(h, 10, 1, 40);
    expect(h.front).toBeGreaterThan(TYRE_HEAT.windowHiC);
    expect(tyreGripFactor(h.front)).toBeLessThan(1);
    run(h, 120, 1, 40);
    expect(h.front).toBeGreaterThan(TYRE_HEAT.overheatC - 15);
    expect(h.gripScale).toBeGreaterThanOrEqual(0.9);
  });

  it('雨天路面把胎温拉得更快', () => {
    const dry = new TyreHeat();
    const wet = new TyreHeat();
    dry.front = dry.rear = 140;
    wet.front = wet.rear = 140;
    run(dry, 10, 0, 40, 0, 35, 0);
    run(wet, 10, 0, 40, 0, 35, 1);
    expect(wet.front).toBeLessThan(dry.front);
  });

  it('同样的输入逐步复现出同样的胎温', () => {
    const a = new TyreHeat();
    const b = new TyreHeat();
    a.startRace(false);
    b.startRace(false);
    run(a, 5, 0.9, 30, 0.5);
    run(b, 5, 0.9, 30, 0.5);
    expect(a.front).toBe(b.front);
    expect(a.rear).toBe(b.rear);
  });

  it('状态磁带能退回到录下的胎温', () => {
    const root = { tyres: new TyreHeat() };
    const tape = new StateTape(8);
    tape.add(root);
    root.tyres.startRace(true);
    const saved = tape.record();
    run(root.tyres, 5, 1, 40);
    expect(root.tyres.front).not.toBe(TYRE_HEAT.warmStartC);
    tape.load(saved);
    expect(root.tyres.front).toBe(TYRE_HEAT.warmStartC);
    expect(root.tyres.rear).toBe(TYRE_HEAT.warmStartC);
  });
});


