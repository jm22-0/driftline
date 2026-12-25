import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/core/rng';
import { generateTrack, type TrackLayout } from '../../src/game/trackLayout';
import { dampAt, type WeatherShift } from '../../src/game/weather';
import { type RoadWetness, localDamp, puddleMask, roadGripScale, roadWetness, wetRoadField } from '../../src/game/wetRoad';
import { WET_ROAD } from '../../src/game/tuning';

const STOP: WeatherShift = { kind: 'stop', at: 50, peak: 0.8 };

function layoutOf(seed: number): TrackLayout {
  return generateTrack(new Rng(seed));
}

/** 整条赛道里找一个离积水都远的点:赛线上、和车道线一样的位置。 */
function dryRow(layout: TrackLayout, lateralOf: (row: number) => number): number {
  const field = wetRoadField(layout);
  for (let row = 0; row < layout.samples.length; row += 7) {
    const arc = layout.samples[row]?.arc ?? 0;
    const lat = lateralOf(row);
    if (field.puddles.every((p) => puddleMask(p, layout.totalLength, arc, lat, 1) === 0)) return row;
  }
  throw new Error('整条赛道上找不到干的点');
}

describe('雨后赛道:赛线、积水、打滑', () => {
  const layout = layoutOf(110);
  const field = wetRoadField(layout);

  it('干的路面上一切都是恰好的 1,湿度和积水都是 0', () => {
    const dry: RoadWetness = { lineDamp: 0, offDamp: 0, fill: 0 };
    roadWetness(dry, 0, null, 0);
    expect(dry).toEqual({ lineDamp: 0, offDamp: 0, fill: 0 });
    for (let row = 0; row < layout.samples.length; row += 97) {
      const s = layout.samples[row];
      expect(roadGripScale(field, layout, s?.arc ?? 0, 0, 40, dry)).toBe(1);
    }
  });

  it('停雨之后赛线先干,线外还湿;线上的湿度永远不高于线外', () => {
    const w: RoadWetness = { lineDamp: 0, offDamp: 0, fill: 0 };
    for (const t of [50, 80, 120, 200, 400]) {
      roadWetness(w, dampAt(STOP, t), STOP, t);
      expect(w.lineDamp).toBeLessThanOrEqual(w.offDamp);
    }
    roadWetness(w, dampAt(STOP, 150), STOP, 150);
    expect(w.lineDamp).toBeLessThan(w.offDamp * 0.7);
    expect(w.lineDamp).toBeGreaterThanOrEqual(0);
    // 离赛线越远越湿;赛线本身最干。
    expect(localDamp(0, w)).toBeCloseTo(w.lineDamp, 9);
    expect(localDamp(WET_ROAD.lineBand[1] + 1, w)).toBe(w.offDamp);
  });

  it('积水只在低洼处:每一处的中心都是局部最低点,并且比周围低', () => {
    expect(field.puddles.length).toBeGreaterThan(0);
    const n = layout.samples.length;
    const reach = Math.round(WET_ROAD.dipReach / layout.spacing);
    for (const p of field.puddles) {
      const row = Math.round(p.arc / layout.spacing) % n;
      const h = layout.samples[row]?.y ?? 0;
      let mean = 0;
      for (let k = -reach; k <= reach; k++) {
        const v = layout.samples[((row + k) % n + n) % n]?.y ?? 0;
        mean += v;
        if (k !== 0) expect(v).toBeGreaterThan(h - 1e-6);
      }
      mean /= 2 * reach + 1;
      expect(mean - h).toBeGreaterThanOrEqual(WET_ROAD.minDip * 0.99);
    }
  });

  it('积水里车速越快抓地越少,慢的时候没有影响', () => {
    const p = field.puddles[0];
    expect(p).toBeDefined();
    if (p === undefined) return;
    const w: RoadWetness = { lineDamp: 0.5, offDamp: 0.8, fill: 1 };
    const slow = roadGripScale(field, layout, p.arc, p.lateral, 10, w);
    const mid = roadGripScale(field, layout, p.arc, p.lateral, 30, w);
    const fast = roadGripScale(field, layout, p.arc, p.lateral, 60, w);
    expect(mid).toBeLessThan(slow);
    expect(fast).toBeLessThan(mid);
    expect(fast).toBeGreaterThanOrEqual(WET_ROAD.aquaFloor * 0.99);
    // 同样的车速、离开积水,就没有打滑的损失。
    const away = roadGripScale(field, layout, p.arc, p.lateral + p.halfLateral * 6, 60, w);
    expect(away).toBeGreaterThan(fast);
  });

  it('赛线上的抓地比线外多,而且只在湿路上', () => {
    const lineLat = (row: number): number => field.line[row] ?? 0;
    const row = dryRow(layout, lineLat);
    const arc = layout.samples[row]?.arc ?? 0;
    const w: RoadWetness = { lineDamp: 0.2, offDamp: 0.8, fill: 0 };
    const on = roadGripScale(field, layout, arc, lineLat(row), 20, w);
    const off = roadGripScale(field, layout, arc, lineLat(row) + WET_ROAD.lineBand[1] + 1, 20, w);
    expect(on).toBeGreaterThan(off);
    expect(off).toBeCloseTo(1, 9);
  });

  it('同一条赛道、同一个时刻,结果逐位相同(没有随机数)', () => {
    const again = wetRoadField(layoutOf(110));
    expect(Array.from(again.packed)).toEqual(Array.from(field.packed));
    expect(Array.from(again.line)).toEqual(Array.from(field.line));
    const w: RoadWetness = { lineDamp: 0.3, offDamp: 0.7, fill: 0.8 };
    const p = field.puddles[0];
    const a = roadGripScale(field, layout, p?.arc ?? 0, p?.lateral ?? 0, 30, w);
    const b = roadGripScale(wetRoadField(layoutOf(110)), layoutOf(110), p?.arc ?? 0, p?.lateral ?? 0, 30, w);
    expect(b).toBe(a);
  });

  it('积水的满度随湿度涨,湿度低的时候没有水', () => {
    const w: RoadWetness = { lineDamp: 0, offDamp: 0, fill: 0 };
    roadWetness(w, 0.3, null, 0);
    expect(w.fill).toBe(0);
    roadWetness(w, 0.8, null, 0);
    expect(w.fill).toBe(1);
    const p = field.puddles[0];
    if (p !== undefined) expect(puddleMask(p, layout.totalLength, p.arc, p.lateral, 0)).toBe(0);
  });
});
