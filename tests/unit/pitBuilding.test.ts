import { Group, Mesh } from 'three';
import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/core/rng';
import { Course } from '../../src/game/course';
import { createPitLane, insidePitLane, type PitLane, rowWithin } from '../../src/game/pitLane';
import { generateTrack } from '../../src/game/trackLayout';
import { PIT_AI, PIT_BUILDING, TRACK } from '../../src/game/tuning';
import { createBarriers, steelAt } from '../../src/gfx/barriers';
import { planCrowd } from '../../src/gfx/crowd';
import { planFences } from '../../src/gfx/fences';
import { planPaddock, truckBoxes } from '../../src/gfx/paddock';
import { createPalette } from '../../src/gfx/palette';
import { createPitBuilding } from '../../src/gfx/pitBuilding';
import { pitCrew } from '../../src/gfx/pitCrew';
import { PIT_TEAMS, planBays, planStands } from '../../src/gfx/pitPlan';
import { missingGlyphs } from '../../src/gfx/signText';
import { planSurroundings } from '../../src/gfx/surroundings';
import { planTrackside } from '../../src/gfx/trackside';

function build(seed: number): { course: Course; pit: PitLane; themeName: string; palette: ReturnType<typeof createPalette> } {
  const rng = new Rng(seed);
  const layout = generateTrack(rng.fork());
  const pit = createPitLane(layout, layout.halfWidth + TRACK.shoulderWidth);
  const course = new Course(layout, rng.fork(), pit);
  const palette = createPalette(rng.fork());
  return { course, pit, palette, themeName: palette.themeName };
}
const wrap = (row: number, count: number): number => ((row % count) + count) % count;

/** 离中心线多远(维修道那侧为正)、弧长。`near` 只在哪几行里找。 */
function locate(course: Course, x: number, z: number, near?: PitLane): { arc: number; lateral: number } {
  const { samples, spacing } = course.layout;
  const from = near === undefined ? 0 : near.entryRow;
  const count = near === undefined ? samples.length : near.laneRowCount;
  let best = Infinity;
  const out = { arc: 0, lateral: 0 };
  for (let i = 0; i < count; i++) {
    const row = wrap(from + i, samples.length);
    const s = samples[row];
    if (s === undefined) continue;
    const dx = x - s.x;
    const dz = z - s.z;
    const d = dx * dx + dz * dz;
    if (d >= best) continue;
    best = d;
    out.arc = row * spacing + dx * s.tangentX + dz * s.tangentZ;
    out.lateral = dz * s.tangentX - dx * s.tangentZ;
  }
  return out;
}

describe('维修楼', () => {
  it('从隔离墙头盖到隔离墙尾,玩家的车位和每个对手停车的地方后面都开着门', () => {
    for (const seed of [110, 107, 135]) {
      const { pit } = build(seed);
      const bays = planBays(pit);
      const metres = wrap(pit.wallEndRow - pit.wallStartRow, pit.rowCount) * pit.spacing;
      expect(bays.length * PIT_BUILDING.bay).toBeGreaterThan(metres - PIT_BUILDING.bay);
      expect(bays.length * PIT_BUILDING.bay).toBeLessThan(metres + 0.1);
      const at = (arc: number): (typeof bays)[number] | undefined => bays.find((bay) => {
        const along = wrap(arc - bay.row * pit.spacing, pit.trackLength);
        return along < PIT_BUILDING.bay;
      });
      for (const bay of bays) if (rowWithin(pit, pit.boxStartRow, pit.boxEndRow, wrap(bay.row, pit.rowCount))) expect(bay).toMatchObject({ team: 0, open: true });
      const end = metres + pit.wallStartRow * pit.spacing - PIT_AI.boxLast;
      let stops = 0;
      for (let arc = (pit.boxEndRow + 1) * pit.spacing + PIT_AI.boxFirst; wrap(end - arc, pit.trackLength) < pit.trackLength / 2; arc += PIT_AI.boxSpacing) {
        expect(at(arc)?.open, `seed ${seed} 停在 ${arc}`).toBe(true);
        stops++;
      }
      expect(stops).toBeGreaterThan(2);
    }
  });

  it('车队名字里没有画不出来的字母', () => {
    for (const { name } of PIT_TEAMS) expect(missingGlyphs(name), name).toEqual([]);
  });

  it('伸到维修道上空的都比车高,只有指挥台的脚贴着隔离墙', () => {
    const { course, pit, themeName } = build(110);
    const group = createPitBuilding(course, pit, themeName);
    let above = 0;
    group.traverse((child) => {
      if (!(child instanceof Mesh)) return;
      const position = child.geometry.getAttribute('position');
      for (let i = 0; i < position.count; i += 3) {
        const x = position.getX(i);
        const z = position.getZ(i);
        const { arc, lateral } = locate(course, x, z, pit);
        if (!insidePitLane(pit, arc, lateral) || lateral < pit.lateralMin + 0.55) continue;
        const up = position.getY(i) - course.groundHeightAt(x, z);
        expect(up, child.name).toBeGreaterThan(1.35);
        above++;
      }
    });
    expect(above).toBeGreaterThan(100);
  });

  it('车队的人只站在车库和指挥台里,不下维修道', () => {
    const { course, pit } = build(110);
    const crew = pitCrew(course, pit);
    expect(crew.length).toBeGreaterThan(planBays(pit).filter((bay) => bay.open).length);
    for (const one of crew) {
      const { arc, lateral } = locate(course, one.x, one.z, pit);
      const lifted = one.y - course.groundHeightAt(one.x, one.z) > 1;
      expect(insidePitLane(pit, arc, lateral) && !lifted).toBe(false);
    }
  });

  it('运输车两两不重叠,也不压到楼', () => {
    const { course, pit } = build(110);
    expect(planPaddock(pit).length).toBeGreaterThan(4);
    const trucks = truckBoxes(course, pit);
    for (const [i, a] of trucks.entries()) {
      expect(locate(course, a.x, a.z, pit).lateral - a.d / 2).toBeGreaterThan(pit.lateralMax + PIT_BUILDING.setback + PIT_BUILDING.depth);
      for (const b of trucks.slice(i + 1)) expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan(a.w + 0.3);
    }
  });
});

describe('护栏', () => {
  it('林间赛道大部分是钢护栏,发车直道和维修区是混凝土;沙漠里全是混凝土', () => {
    const wooded = build(110);
    const n = wooded.course.layout.samples.length;
    const share = (side: -1 | 1): number => Array.from({ length: n }, (_, row) => Number(steelAt(wooded.course, wooded.pit, '高原岩地', row, side))).reduce((a, b) => a + b, 0) / n;
    expect(share(-1)).toBeGreaterThan(0.9);
    expect(share(1)).toBeGreaterThan(0.8);
    expect(steelAt(wooded.course, wooded.pit, '高原岩地', 0, -1)).toBe(false);
    expect(steelAt(wooded.course, wooded.pit, '高原岩地', wooded.pit.wallStartRow + 5, 1)).toBe(false);
    const dry = build(135);
    expect(Array.from({ length: 200 }, (_, row) => steelAt(dry.course, dry.pit, '荒漠', row * 5, -1))).not.toContain(true);
  });

  it('钢护栏整个在条带外缘之外,梁和立柱都朝外贴着,正面朝赛道', () => {
    const { course, pit, palette } = build(110);
    expect(palette.themeName).not.toBe('荒漠');
    const group: Group = createBarriers(course, new Rng(3), palette, pit);
    const rails: Mesh[] = [];
    group.traverse((child) => {
      if (child instanceof Mesh && child.name === 'steel-rail') rails.push(child);
    });
    expect(rails.length).toBeGreaterThan(10);
    for (const rail of rails.filter((_, i) => i % 6 === 0)) {
      const position = rail.geometry.getAttribute('position');
      const normal = rail.geometry.getAttribute('normal');
      const index = rail.geometry.getIndex();
      for (let i = 0; i < position.count; i += 7) {
        // 弯外的护栏跟着缓冲区退开:和那一段自己的墙位比。
        const { arc, lateral } = locate(course, position.getX(i), position.getZ(i));
        const at = arc / course.layout.spacing;
        const edge = course.edgeBetween(Math.floor(at), at - Math.floor(at), lateral);
        expect(Math.abs(lateral)).toBeGreaterThan(edge - 0.08);
        expect(Math.abs(lateral)).toBeLessThan(edge + 0.4);
      }
      for (let t = 0; t + 2 < (index?.count ?? 0); t += 33) {
        const [a, b, c] = [0, 1, 2].map((k) => index?.getX(t + k) ?? 0) as [number, number, number];
        const at = (i: number): [number, number, number] => [position.getX(i), position.getY(i), position.getZ(i)];
        const [p, q, r] = [at(a), at(b), at(c)];
        const u = [q[0] - p[0], q[1] - p[1], q[2] - p[2]] as const;
        const v = [r[0] - p[0], r[1] - p[1], r[2] - p[2]] as const;
        const facing =
          (u[1] * v[2] - u[2] * v[1]) * normal.getX(a) + (u[2] * v[0] - u[0] * v[2]) * normal.getY(a) + (u[0] * v[1] - u[1] * v[0]) * normal.getZ(a);
        expect(facing).toBeGreaterThan(0);
      }
    }
  });
});

describe('防护网', () => {
  it('有人的地方和维修墙有,指挥台那儿留口子,不是一整圈都有', () => {
    for (const seed of [110, 135]) {
      const { course, pit } = build(seed);
      const n = course.layout.samples.length;
      const crowd = planCrowd(course, pit, planSurroundings(course, pit));
      const [left, right] = planFences(course, pit, crowd.lined);
      for (const run of planTrackside(course, pit).stands) {
        const mask = run.side < 0 ? left : right;
        for (let row = run.from; row < run.to; row++) expect(mask[wrap(row, n)], `看台 ${row}`).toBe(1);
      }
      for (let row = 0; row < n; row++) {
        for (const [i, mask] of [left, right].entries()) if (crowd.lined[i]?.[row] === 1) expect(mask[row]).toBe(1);
      }
      for (const stand of planStands(pit)) expect(right[wrap(stand.row, n)]).toBe(0);
      const walled = Array.from({ length: wrap(pit.wallEndRow - pit.wallStartRow, n) }, (_, i) => right[wrap(pit.wallStartRow + i, n)] ?? 0);
      expect(walled.reduce((a, b) => a + b, 0)).toBeGreaterThan(walled.length / 2);
      const covered = (left.reduce((a, b) => a + b, 0) + right.reduce((a, b) => a + b, 0)) / (2 * n);
      expect(covered, `seed ${seed}`).toBeGreaterThan(0.2);
      expect(covered, `seed ${seed}`).toBeLessThan(0.7);
    }
  });
});
