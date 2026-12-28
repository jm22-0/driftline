import { Matrix4, Vector3 } from 'three';
import { buildingHash } from '../core/hash';
import type { Course } from '../game/course';
import type { PitLane } from '../game/pitLane';
import { PIT_AI, PIT_BUILDING } from '../game/tuning';
import type { Tint } from './pile';

/*
 * 维修楼一共几间、哪间归哪一队、指挥台立在哪。纯计算,楼、围场、防护网、人都从这儿拿,不消耗随机数。
 */

const BAY = PIT_BUILDING.bay;

/** 编出来的车队。`paint` 是牌子的底色(sRGB)。第一支是玩家的。 */
export const PIT_TEAMS: readonly { readonly name: string; readonly paint: Tint; readonly ink: Tint }[] = [
  { name: 'DRIFTLINE', paint: [18, 44, 128], ink: [236, 236, 232] },
  { name: 'NORTHLINE', paint: [226, 226, 222], ink: [24, 26, 30] },
  { name: 'KESTREL', paint: [168, 34, 28], ink: [236, 234, 228] },
  { name: 'BOREAS', paint: [24, 104, 100], ink: [236, 236, 232] },
  { name: 'LANTERN GT', paint: [214, 160, 28], ink: [22, 22, 24] },
  { name: 'OUTLAND', paint: [46, 50, 56], ink: [228, 226, 220] },
  { name: 'REDWOOD', paint: [38, 78, 44], ink: [234, 232, 224] },
  { name: 'TEAM AUREL', paint: [92, 42, 118], ink: [236, 234, 232] },
];

const linear = (c: number): number => Math.pow(c / 255, 2.2);
/** 车队的颜色,线性反照率。 */
export const teamPaint = (team: number): Tint => {
  const [r, g, b] = PIT_TEAMS[team % PIT_TEAMS.length]?.paint ?? [128, 128, 128];
  return [linear(r), linear(g), linear(b)];
};

/** 一间车库归谁、开没开门。纯计算,导出给单测和站位的人用。 */
export interface Bay {
  /** 在维修道上的行(不回绕)。 */
  readonly row: number;
  readonly team: number;
  readonly open: boolean;
  /** 这一队的第几间、一共几间。 */
  readonly slot: number;
  readonly slots: number;
}

export function planBays(pit: PitLane): Bay[] {
  const wrap = (row: number): number => ((row % pit.rowCount) + pit.rowCount) % pit.rowCount;
  const stride = Math.max(1, Math.round(BAY / pit.spacing));
  const span = wrap(pit.wallEndRow - pit.wallStartRow);
  const count = Math.max(1, Math.floor(span / stride));
  const box = Math.floor(wrap(pit.boxStartRow - pit.wallStartRow) / stride);
  const boxEnd = Math.ceil((wrap(pit.boxEndRow - pit.wallStartRow) + 1) / stride);
  const bays: Bay[] = [];
  const push = (from: number, to: number, team: number, open: (k: number) => boolean): void => {
    for (let k = from; k < to; k++) bays.push({ row: pit.wallStartRow + k * stride, team, open: open(k), slot: k - from, slots: to - from });
  };
  // 玩家车位前面的几间:三间一队,从后往前排。
  const each = 3;
  let team = 1;
  const next = (): number => 1 + (team++ % (PIT_TEAMS.length - 1));
  const lead = box % each;
  if (lead > 0) push(0, lead, next(), () => false);
  for (let k = lead; k < box; k += each) {
    const t = next();
    push(k, k + each, t, (at) => buildingHash(at, t, 51) < 0.72);
  }
  push(box, boxEnd, 0, () => true);
  /*
   * 后面是对手停车换胎的地方(`PIT_AI.boxFirst`、`boxSpacing`),对着车的那几间一定开着。
   */
  const stops: number[] = [];
  for (let at = (pit.boxEndRow + 1 - pit.wallStartRow) * pit.spacing + PIT_AI.boxFirst; at < span * pit.spacing - PIT_AI.boxLast; at += PIT_AI.boxSpacing) stops.push(at);
  for (let k = boxEnd; k < count; k += each) {
    const t = next();
    push(k, Math.min(count, k + each), t, (at) => {
      const middle = (at + 0.5) * stride * pit.spacing;
      return stops.some((stop) => Math.abs(wrapMetres(stop - middle, pit)) < BAY) || buildingHash(at, t, 51) < 0.6;
    });
  }
  return bays;
}

function wrapMetres(metres: number, pit: PitLane): number {
  const whole = pit.rowCount * pit.spacing;
  return metres - whole * Math.round(metres / whole);
}

/** 局部坐标:原点在维修楼外墙面上那一行,x 沿赛道、z 往外,y = 0 是维修道路面。 */
export function pitFrame(course: Course, pit: PitLane, row: number, out = 0): Matrix4 {
  const samples = course.layout.samples;
  const s = samples[((row % samples.length) + samples.length) % samples.length];
  const m = new Matrix4();
  if (s === undefined) return m;
  const at = (d: number): Vector3 => new Vector3(s.x - s.tangentZ * d, 0, s.z + s.tangentX * d);
  const edge = at(pit.lateralMax - 0.1);
  const origin = at(pit.lateralMax + PIT_BUILDING.setback + out).setY(course.groundHeightAt(edge.x, edge.z));
  return m.makeBasis(new Vector3(s.tangentX, 0, s.tangentZ), new Vector3(0, 1, 0), new Vector3(-s.tangentZ, 0, s.tangentX)).setPosition(origin);
}


/** 指挥台摆在哪几行、归哪一队:每队一座,对着自己的车库。 */
export function planStands(pit: PitLane): { row: number; team: number }[] {
  const out: { row: number; team: number }[] = [];
  for (const bay of planBays(pit)) {
    if (bay.open && bay.slot === Math.floor(bay.slots / 2)) out.push({ row: bay.row, team: bay.team });
  }
  return out;
}
