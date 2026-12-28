import { type BufferGeometry, Matrix4, Quaternion, Vector3 } from 'three';
import { buildingHash } from '../core/hash';
import type { Course } from '../game/course';
import type { PitLane } from '../game/pitLane';
import { PIT_BUILDING } from '../game/tuning';
import { ALL_FACES, FACE, Pile, rod, type Tint } from './pile';
import { type Bay, pitFrame, planBays, teamPaint } from './pitPlan';
import { boardUv } from './pitSigns';

/*
 * 围场:维修楼背后。每队两辆运输车,车尾朝楼、垂直停成一排,两辆之间撑一顶棚子。
 */

/** 运输车尾离楼背面多远、车厢多长、全长多少、多宽(米)。 */
const ROAD = 7;
const TRAILER = 13.2;
export const TRUCK_LENGTH = 16.2;
export const TRUCK_WIDTH = 2.55;
/** 铺了沥青的院子往外到哪儿。 */
const YARD = 62;

export interface TruckSpot {
  /** 从哪一行的车库起、沿赛道再挪多少米(车厢左缘)。 */
  readonly row: number;
  readonly shift: number;
  readonly team: number;
}

export interface TeamYard {
  readonly trucks: readonly TruckSpot[];
  readonly row: number;
  readonly team: number;
  readonly width: number;
}

/** 每队一块地方,宽度就是它那几间车库。 */
export function planPaddock(pit: PitLane): TeamYard[] {
  return planBays(pit)
    .filter((bay: Bay) => bay.slot === 0 && bay.slots >= 2)
    .map(({ row, team, slots }) => {
      const width = slots * PIT_BUILDING.bay;
      const shifts = [0.9, width - 0.9 - TRUCK_WIDTH];
      return { row, team, width, trucks: shifts.map((shift) => ({ row, shift, team })) };
    });
}

/** 车厢中心的位置和朝向(局部 +z 顺着车身),给树和人让路用。 */
export function truckBoxes(course: Course, pit: PitLane): { x: number; z: number; yaw: number; w: number; d: number; h: number }[] {
  const at = new Vector3();
  return planPaddock(pit).flatMap((yard) =>
    yard.trucks.map(({ row, shift }) => {
      const frame = pitFrame(course, pit, row, PIT_BUILDING.depth + ROAD);
      at.set(shift + TRUCK_WIDTH / 2, 0, TRUCK_LENGTH / 2).applyMatrix4(frame);
      const e = frame.elements;
      return { x: at.x, z: at.z, yaw: Math.atan2(e[8] as number, e[10] as number), w: TRUCK_WIDTH, d: TRUCK_LENGTH, h: 4 };
    }),
  );
}

export interface PaddockPiles {
  /** 地面和划线、车身漆、金属杆、牌子。 */
  readonly yard: Pile;
  readonly fleet: Pile;
  readonly metal: Pile;
  readonly signs: Pile;
}

const DARK: Tint = [0.03, 0.032, 0.036];
const GLASS: Tint = [0.012, 0.015, 0.02];
const SILVER: Tint = [0.42, 0.43, 0.44];

export function raisePaddock(piles: PaddockPiles, course: Course, pit: PitLane, wheel: BufferGeometry, pipe: BufferGeometry): void {
  const { yard, fleet, metal, signs } = piles;
  const all = [yard, fleet, metal, signs];
  const back = PIT_BUILDING.depth;
  for (const bay of planBays(pit)) {
    const frame = pitFrame(course, pit, bay.row);
    for (const pile of all) pile.at(frame);
    const worn = 0.85 + 0.3 * buildingHash(bay.row, 5, 201);
    yard.panel([0, 0.05, back + YARD], [PIT_BUILDING.bay, 0, 0], [0, 0, -YARD], [0.07 * worn, 0.07 * worn, 0.071 * worn], null, [1, 4]);
  }
  const lying = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), new Vector3(1, 0, 0));
  for (const team of planPaddock(pit)) {
    const paint = teamPaint(team.team);
    const pale = paint[0] + paint[1] + paint[2] > 1.2;
    for (const { row, shift } of team.trucks) {
      const frame = pitFrame(course, pit, row, back + ROAD).multiply(new Matrix4().makeTranslation(shift, 0.05, 0));
      for (const pile of all) pile.at(frame);
      const w = TRUCK_WIDTH;
      // 车厢、侧裙、后门的缝、车顶一圈边。
      fleet.box(0, w, 1.05, 3.95, 0, TRAILER, paint);
      fleet.box(-0.01, w + 0.01, 1.05, 1.3, 0.02, TRAILER - 0.02, pale ? DARK : SILVER, FACE.left | FACE.right);
      fleet.box(0.06, w - 0.06, 0.45, 1.05, 4.9, TRAILER - 2.6, DARK, FACE.left | FACE.right | FACE.front | FACE.back);
      fleet.box(w / 2 - 0.01, w / 2 + 0.01, 1.15, 3.85, -0.012, 0, DARK, FACE.front);
      for (const x of [0.25, w - 0.25]) metal.add(pipe, rod([x, 1.15, -0.03], [x, 3.85, -0.03], 0.018), SILVER);
      // 牌子贴图八比一。
      signs.panel([-0.015, 2.05, 2.6], [0, 0, 8], [0, 1, 0], [1, 1, 1], boardUv(team.team));
      signs.panel([w + 0.015, 2.05, 10.6], [0, 0, -8], [0, 1, 0], [1, 1, 1], boardUv(team.team));
      // 牵引车:驾驶室、挡风玻璃、侧窗、保险杠。
      const cab = TRAILER + 0.75;
      fleet.box(0.05, w - 0.05, 0.75, 3.55, cab, TRUCK_LENGTH - 0.15, paint);
      fleet.box(0.02, w - 0.02, 0.45, 0.95, cab, TRUCK_LENGTH, DARK, ALL_FACES & ~FACE.top);
      fleet.box(0.15, w - 0.15, 2.0, 3.05, TRUCK_LENGTH - 0.15, TRUCK_LENGTH - 0.13, GLASS, FACE.back);
      fleet.box(0.04, w - 0.04, 2.05, 2.95, TRUCK_LENGTH - 1.2, TRUCK_LENGTH - 0.3, GLASS, FACE.left | FACE.right);
      fleet.box(0.2, w - 0.2, 0.8, 1.0, TRAILER - 0.4, cab, DARK);
      for (const z of [2.0, 3.3, 4.6, TRAILER + 0.5, TRUCK_LENGTH - 0.75]) {
        for (const x of [0.18, w - 0.18]) fleet.add(wheel, new Matrix4().compose(new Vector3(x, 0.5, z), lying, new Vector3(1.5, 1.15, 1.5)), [0.02, 0.02, 0.021]);
      }
    }
    const [first, second] = team.trucks;
    if (first === undefined || second === undefined) continue;
    // 两辆车之间的棚子:人字顶,四角立杆。
    const x0 = first.shift + TRUCK_WIDTH + 0.1;
    const x1 = second.shift - 0.1;
    if (x1 - x0 < 4) continue;
    const frame = pitFrame(course, pit, team.row, back + ROAD);
    for (const pile of all) pile.at(frame);
    const mid = (x0 + x1) / 2;
    for (const [z0, z1] of [[1, 6.3], [6.4, 11.7]] as const) {
      fleet.quad([[x0, 3.4, z1], [mid, 4.3, z1], [mid, 4.3, z0], [x0, 3.4, z0]], [0.6, 0.6, 0.59], [0, 0, 1, 1]);
      fleet.quad([[mid, 4.3, z1], [x1, 3.4, z1], [x1, 3.4, z0], [mid, 4.3, z0]], [0.6, 0.6, 0.59], [0, 0, 1, 1]);
      fleet.box(x0, x1, 3.1, 3.4, z0, z0 + 0.03, paint);
      fleet.box(x0, x1, 3.1, 3.4, z1 - 0.03, z1, paint);
      for (const x of [x0 + 0.05, x1 - 0.05]) for (const z of [z0 + 0.05, z1 - 0.05]) metal.add(pipe, rod([x, 0.05, z], [x, 3.4, z], 0.035), SILVER);
    }
  }
}

/** 维修楼和围场占的地方:树和草不长在这儿。 */
export function paddockZones(course: Course, pit: PitLane): { x: number; z: number; r: number }[] {
  const { samples, spacing } = course.layout;
  const n = samples.length;
  const step = Math.max(1, Math.round(9 / spacing));
  const span = (((pit.wallEndRow - pit.wallStartRow) % n) + n) % n;
  const zones: { x: number; z: number; r: number }[] = [];
  // 楼尾巴上还有塔台。
  for (let i = 0; i <= span + 2 * step; i += step) {
    const s = samples[(pit.wallStartRow + i) % n];
    if (s === undefined) continue;
    for (let out = 7; out < PIT_BUILDING.depth + YARD; out += 10) {
      const d = pit.lateralMax + out;
      zones.push({ x: s.x - s.tangentZ * d, z: s.z + s.tangentX * d, r: 7 });
    }
  }
  return zones;
}
