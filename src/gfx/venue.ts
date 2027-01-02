import type { TvUniforms } from './trackTv';
import { BufferGeometry, CylinderGeometry, DoubleSide, Group, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, Quaternion, Vector3 } from 'three';
import { buildingHash } from '../core/hash';
import { EMBANKMENT } from '../game/tuning';
import { bankShare } from './embankments';
import type { Course } from '../game/course';
import { BOARD_DESIGNS, boardPixels } from './crowd';
import { FACE, Pile, rod, type Tint } from './pile';
import { CROWD_TEX_HEIGHT, CROWD_TEX_WIDTH, CROWD_U_PER_METRE, STAND_TIER_RISE, STAND_TIER_RUN, crowdPixels } from './startFacilities';
import { SignCanvas, textWidth } from './signText';
import type { Box } from './surroundings';
import { tiledTexture } from './textures';

/*
 * 比赛日才有的那一圈:接待帐篷、旗杆、立柱广告、转播塔、大屏幕、房车营地、停车场、摩天轮。
 *
 * 人类:「赛场周围有点空空的」。护墙外原来只有树和零星几栋楼,车手的视线高度上大半是天。
 * 全在护墙外、不做碰撞;位置用整数哈希定,**不消耗随机数**。
 */

export type VenueKind = 'tents' | 'marquee' | 'flags' | 'board' | 'tower' | 'screen' | 'camp' | 'parking' | 'wheel' | 'bleachers';

export interface VenueItem extends Box {
  readonly kind: VenueKind;
  readonly key: number;
}

/** 沿赛道多宽、往外多深、多高、离条带外缘至少多远(米)。 */
const SIZE: Record<VenueKind, { w: number; d: number; h: number; out: number }> = {
  tents: { w: 23, d: 6, h: 5, out: 7 },
  marquee: { w: 30, d: 12, h: 6.6, out: 8 },
  flags: { w: 26, d: 1, h: 9, out: 6 },
  board: { w: 13, d: 2, h: 10.5, out: 7.5 },
  tower: { w: 4, d: 4, h: 11, out: 6.5 },
  screen: { w: 15, d: 4, h: 12.5, out: 8 },
  camp: { w: 44, d: 20, h: 3.4, out: 9 },
  parking: { w: 46, d: 14.4, h: 1.6, out: 9 },
  bleachers: { w: 25, d: 8.4, h: 9.6, out: 6.5 },
  wheel: { w: 46, d: 14, h: 47, out: 46 },
};

/** 抽到的先后。排在前面的放不下,就往后找一个放得下的。矮的东西贴着护墙会被墙挡掉,都放第二排。 */
const FRONT: readonly VenueKind[] = ['bleachers', 'tents', 'board', 'flags', 'marquee', 'bleachers', 'tower', 'flags', 'board', 'bleachers', 'screen', 'tents'];
const BACK: readonly VenueKind[] = ['camp', 'parking', 'marquee', 'camp', 'board', 'parking', 'tents'];
/** 一排一排地摆:往外退多少(米,前一个放不下才试后一个)、两处之间留多少空。 */
const RINGS: readonly { mix: readonly VenueKind[]; extra: readonly number[]; gap: readonly [number, number] }[] = [
  { mix: FRONT, extra: [0, 13], gap: [3, 13] },
  { mix: BACK, extra: [24, 34], gap: [8, 48] },
];
/** 离路面边缘至少这么远(米):赛道会绕回来,背后也可能是另一段路。 */
const CLEAR = 5;

interface Zone {
  readonly x: number;
  readonly z: number;
  readonly r: number;
}

/** 四角加四边中点:有一处太靠近路面或者压着别的东西就不放。 */
function outline(box: Box): [number, number][] {
  const c = Math.cos(box.yaw);
  const s = Math.sin(box.yaw);
  const out: [number, number][] = [];
  for (const i of [-1, 0, 1]) {
    for (const k of [-1, 0, 1]) {
      const lx = (i * box.w) / 2;
      const lz = (k * box.d) / 2;
      out.push([box.x + lx * c + lz * s, box.z - lx * s + lz * c]);
    }
  }
  return out;
}

/** 点到盒子(俯视)的距离。 */
function gapTo(box: Box, x: number, z: number): number {
  const c = Math.cos(box.yaw);
  const s = Math.sin(box.yaw);
  const dx = x - box.x;
  const dz = z - box.z;
  return Math.hypot(Math.max(0, Math.abs(dx * c - dz * s) - box.w / 2), Math.max(0, Math.abs(dx * s + dz * c) - box.d / 2));
}

/** 摆放方案。导出给单测。`zones` 是已经占掉的地方(看台、观众、维修区、天桥)。 */
export function planVenue(course: Course, buildings: readonly Box[], zones: readonly Zone[]): VenueItem[] {
  const { samples, spacing } = course.layout;
  const n = samples.length;
  const items: VenueItem[] = [];
  const taken: Zone[] = [...zones, ...buildings.map((b) => ({ x: b.x, z: b.z, r: Math.hypot(b.w, b.d) / 2 }))];

  const attempt = (kind: VenueKind, row: number, side: number, extra: number): boolean => {
    const size = SIZE[kind];
    const s = samples[((row % n) + n) % n];
    if (s === undefined) return false;
    const out = side * (course.edgeAt(row, side) + size.out + extra + size.d / 2);
    const nx = -s.tangentZ * side;
    const nz = s.tangentX * side;
    // 局部 +z 朝外,+x 顺着护墙。
    const box: VenueItem = { kind, key: row * 2 + (side > 0 ? 1 : 0), x: s.x - s.tangentZ * out, z: s.z + s.tangentX * out, yaw: Math.atan2(nx, nz), w: size.w, d: size.d, h: size.h };
    // 一圈全是帐篷和牌子的话,赛道像夹在两道墙里:成段的坡留给草地和树。
    if (kind !== 'wheel' && bankShare(box.x, box.z) > EMBANKMENT.keepClear) return false;
    if (taken.some((t) => gapTo(box, t.x, t.z) < t.r)) return false;
    for (const [x, z] of outline(box)) {
      if (course.surfaceEdgeDistance(x, z) < CLEAR) return false;
      if (items.some((other) => gapTo(other, x, z) < 3)) return false;
    }
    // 反过来也要问一遍:小的可能整个落在大的两个角中间。
    if (items.some((other) => outline(other).some(([x, z]) => gapTo(box, x, z) < 3))) return false;
    // 太陡的地方摆不平。
    const heights = outline(box).map(([x, z]) => course.groundHeightAt(x, z));
    if (Math.max(...heights) - Math.min(...heights) > (kind === 'wheel' ? 5 : 2.4)) return false;
    items.push(box);
    return true;
  };

  // 摩天轮全场一座,从发车区往后找第一处放得下的。
  wheel: for (let row = Math.round(90 / spacing); row < n; row += Math.round(30 / spacing)) {
    for (const side of [-1, 1]) for (const extra of [0, 20]) if (attempt('wheel', row, side, extra)) break wheel;
  }

  RINGS.forEach(({ mix, extra, gap }, ring) => {
    for (const side of [-1, 1]) {
      let at = side > 0 ? 20 : 0;
      while (at < n * spacing) {
        const row = Math.round(at / spacing);
        const first = Math.floor(buildingHash(row, side, 301 + ring * 10) * mix.length);
        let placed: VenueKind | null = null;
        for (let k = 0; k < mix.length && placed === null; k++) {
          const kind = mix[(first + k) % mix.length] as VenueKind;
          // `at` 是这一处的起点,位置按中点算。
          const middle = Math.round((at + SIZE[kind].w / 2) / spacing);
          if (extra.some((out) => attempt(kind, middle, side, out))) placed = kind;
        }
        at += placed === null ? 12 : SIZE[placed].w + gap[0] + (gap[1] - gap[0]) * buildingHash(row, side, 302 + ring * 10);
      }
    }
  });
  return items;
}

const WHITE: Tint = [0.66, 0.66, 0.64];
const STEEL: Tint = [0.34, 0.35, 0.36];
const DARK: Tint = [0.025, 0.026, 0.03];
const GLASS: Tint = [0.02, 0.026, 0.034];
/** 帐篷的帆布、旗子:压过饱和度,晒过的。 */
const CLOTHS: readonly Tint[] = [WHITE, WHITE, [0.42, 0.05, 0.045], [0.04, 0.09, 0.26], [0.55, 0.36, 0.04], [0.05, 0.19, 0.11]];
/** 停车场里白、银、灰、黑占大半,和真的停车场一样。 */
const PAINTS: readonly Tint[] = [[0.62, 0.62, 0.61], [0.6, 0.6, 0.59], [0.3, 0.31, 0.32], [0.14, 0.145, 0.15], [0.02, 0.02, 0.022], [0.025, 0.025, 0.03], [0.03, 0.06, 0.16], [0.28, 0.025, 0.02], [0.1, 0.13, 0.1]];

const pickOf = <T,>(list: readonly T[], t: number): T => list[Math.min(list.length - 1, Math.floor(t * list.length))] as T;

interface Piles {
  readonly paint: Pile;
  readonly cloth: Pile;
  readonly metal: Pile;
  readonly signs: Pile;
  readonly screen: Pile;
  readonly seats: Pile;
}

/** 临时看台几排、第一排多高(米)。 */
const BLEACHERS = { tiers: 9, front: 1.9 } as const;

/** 一座独立的看台:中心、朝向、地面高度、第一排离中心多远。给精细版观众排座位用。 */
export interface Bleacher {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly w: number;
  readonly half: number;
  readonly tiers: number;
  readonly front: number;
}

const SCREEN = { width: 384, height: 216 } as const;

/** 大屏幕上放的画面:名次塔加一行字。导出给单测。 */
export function venueScreenPixels(): Uint8Array {
  const { width: w, height: h } = SCREEN;
  const data = new Uint8Array(w * h * 4);
  const c = new SignCanvas(data, w, 0, 0, w, h);
  c.fill([14, 22, 40], () => 1);
  c.fill([120, 30, 28], (_x, y) => y - (h - 34));
  c.text('DRIFTLINE', 14, h - 26, 18, 0.2, [214, 214, 210]);
  for (let i = 0; i < 8; i++) {
    const y = h - 58 - i * 19;
    c.fill(i % 2 === 0 ? [30, 40, 62] : [24, 33, 53], () => 1, { x0: 10, x1: 150, y0: y, y1: y + 17 });
    c.text(String(i + 1), 16, y + 3, 11, 0.2, [214, 214, 210], 0);
    c.fill([150, 156, 168], () => 1, { x0: 40, x1: 40 + 46 + 40 * buildingHash(i, 1, 303), y0: y + 6, y1: y + 11 });
  }
  // 右边是转播画面的大致明暗:天、树、路、一辆车。
  const x0 = 164;
  c.fill([126, 146, 166], () => 1, { x0, y0: 104, y1: h - 42 });
  c.fill([42, 58, 36], (x, y) => 118 + 16 * buildingHash(Math.floor(x / 9), 0, 304) - y, { x0, y0: 84, y1: 140 });
  c.fill([66, 67, 70], () => 1, { x0, y0: 8, y1: 88 });
  c.fill([176, 40, 32], (x, y) => 1 - Math.hypot((x - 282) / 44, (y - 54) / 17), { x0: 230, x1: 334, y0: 30, y1: 80 });
  c.fill([18, 20, 24], (x, y) => (1 - Math.hypot((x - 282) / 26, (y - 68) / 10)) * 4, { x0: 250, x1: 314, y0: 58, y1: 80 });
  c.text('LIVE', w - 16 - textWidth('LIVE', 14), h - 24, 14, 0.2, [226, 226, 222]);
  return data;
}

const boardUvOf = (design: number): [number, number, number, number] => {
  const rows = BOARD_DESIGNS.length;
  return [0, design / rows, 1, (design + 1) / rows];
};

/** 一辆轿车或旅行车,车头朝 +z。 */
function parkCar(piles: Piles, wheel: BufferGeometry, tint: Tint, estate: boolean): void {
  const { paint } = piles;
  const w = 0.89;
  const side: [number, number][] = [[-2.15, 0.3], [-2.2, 0.72], [-2.08, 0.94], [1.0, 0.95], [2.02, 0.74], [2.14, 0.5], [2.1, 0.28]];
  const strip = (line: readonly [number, number][], half0: number, half1: number, tone: (i: number) => Tint): void => {
    for (let i = 0; i + 1 < line.length; i++) {
      const [za, ya] = line[i] as [number, number];
      const [zb, yb] = line[i + 1] as [number, number];
      const a = ya > 1 ? half1 : half0;
      const b = yb > 1 ? half1 : half0;
      paint.quad([[-a, ya, za], [-b, yb, zb], [b, yb, zb], [a, ya, za]], tone(i), [0, 0, 1, 1]);
    }
  };
  strip(side, w, w, () => tint);
  for (const x of [-w, w]) {
    // 侧面拆成三块四边形:尾、中、头。
    for (const [a, b, c, d] of [[0, 1, 2, 2], [0, 2, 3, 6], [3, 4, 5, 6]] as const) {
      const at = (i: number): Tint => [x, (side[i] as [number, number])[1], (side[i] as [number, number])[0]];
      paint.quad(x > 0 ? [at(a), at(b), at(c), at(d)] : [at(d), at(c), at(b), at(a)], tint, [0, 0, 1, 1]);
    }
  }
  const back = estate ? -1.9 : -1.15;
  const roof: [number, number][] = [[-2.0, 0.93], [back, 1.43], [0.1, 1.46], [0.98, 0.94]];
  strip(roof, 0.8, 0.62, (i) => (i === 1 ? tint : GLASS));
  for (const x of [-1, 1]) {
    const low = 0.8 * x;
    const high = 0.62 * x;
    const ring: [Tint, Tint, Tint, Tint] = [[low, 0.93, -2.0], [high, 1.43, back], [high, 1.46, 0.1], [low, 0.94, 0.98]];
    paint.quad(x > 0 ? ring : [ring[3], ring[2], ring[1], ring[0]], GLASS, [0, 0, 1, 1]);
  }
  const lying = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), new Vector3(1, 0, 0));
  for (const z of [-1.35, 1.35]) for (const x of [-0.8, 0.8]) paint.add(wheel, new Matrix4().compose(new Vector3(x, 0.32, z), lying, new Vector3(0.32, 0.22, 0.32)), DARK);
  paint.box(-0.75, 0.75, 0.55, 0.68, 2.08, 2.13, [0.5, 0.5, 0.5], FACE.back);
  paint.box(-0.8, 0.8, 0.66, 0.78, -2.225, -2.19, [0.25, 0.012, 0.01], FACE.front);
}

/** 房车:白方盒子、一条深色窗带、额头伸出来的那种,旁边撑着雨棚。 */
function parkCamper(piles: Piles, wheel: BufferGeometry, key: number): void {
  const { paint, cloth, metal } = piles;
  const stripe = pickOf(PAINTS, buildingHash(key, 2, 305));
  paint.box(-1.12, 1.12, 0.5, 2.95, -3.3, 1.7, WHITE);
  paint.box(-1.1, 1.1, 1.95, 2.9, 1.7, 2.7, WHITE);
  paint.box(-1.0, 1.0, 0.5, 1.5, 1.7, 3.5, WHITE);
  paint.quad([[0.98, 1.5, 3.1], [0.98, 1.98, 2.5], [-0.98, 1.98, 2.5], [-0.98, 1.5, 3.1]], GLASS, [0, 0, 1, 1]);
  paint.box(-1.135, 1.135, 1.75, 2.35, -2.6, -0.9, GLASS, FACE.left | FACE.right);
  paint.box(-1.135, 1.135, 1.75, 2.35, -0.2, 1.1, GLASS, FACE.left | FACE.right);
  paint.box(-1.13, 1.13, 1.15, 1.32, -3.3, 1.7, stripe, FACE.left | FACE.right);
  paint.box(-0.7, 0.7, 1.7, 2.3, -3.32, -3.3, GLASS, FACE.front);
  const lying = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), new Vector3(1, 0, 0));
  for (const z of [-1.9, 2.5]) for (const x of [-0.95, 0.95]) paint.add(wheel, new Matrix4().compose(new Vector3(x, 0.36, z), lying, new Vector3(0.36, 0.24, 0.36)), DARK);
  if (buildingHash(key, 3, 306) < 0.6) {
    const tint = pickOf(CLOTHS, buildingHash(key, 4, 307));
    cloth.box(1.12, 3.5, 2.42, 2.47, -2.9, 0.9, tint);
    for (const z of [-2.85, 0.85]) metal.box(3.42, 3.47, 0, 2.43, z - 0.025, z + 0.025, STEEL);
  }
}

/** 尖顶帐篷,五米见方。 */
function pitchTent(piles: Piles, pipe: BufferGeometry, x: number, z: number, tint: Tint): void {
  const h = 2.4;
  const top: Tint = [x, 4.9, z];
  const ring: Tint[] = [[x - 2.5, h, z - 2.5], [x + 2.5, h, z - 2.5], [x + 2.5, h, z + 2.5], [x - 2.5, h, z + 2.5]];
  for (let i = 0; i < 4; i++) {
    const a = ring[i] as Tint;
    const b = ring[(i + 1) % 4] as Tint;
    // 帆布绷出来的凹弧:先缓后陡,两段。
    const lift = (p: Tint): Tint => [x + (p[0] - x) * 0.42, h + 0.95, z + (p[2] - z) * 0.42];
    piles.cloth.quad([b, a, lift(a), lift(b)], tint, [0, 0, 1, 1]);
    piles.cloth.quad([lift(b), lift(a), top, top], tint, [0, 0, 1, 1]);
    const drop = (p: Tint): Tint => [p[0], h - 0.35, p[2]];
    piles.cloth.quad([drop(b), drop(a), a, b], tint, [0, 0, 1, 1]);
    piles.metal.add(pipe, rod([a[0], -0.5, a[2]], a, 0.045), STEEL);
  }
}

function truss(piles: Piles, pipe: BufferGeometry, x: number, z: number, top: number, wide = 0.5): void {
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, k]) => [x + ((i as number) * wide) / 2, z + ((k as number) * wide) / 2] as const);
  corners.forEach(([ax, az], i) => {
    const [bx, bz] = corners[(i + 1) % 4] as readonly [number, number];
    piles.metal.add(pipe, rod([ax, -1, az], [ax, top, az], 0.035), STEEL);
    for (let y = 0; y + wide * 1.6 <= top; y += wide * 1.6) piles.metal.add(pipe, rod([ax, y, az], [bx, y + wide * 1.6, bz], 0.02), STEEL);
  });
}

function raise(piles: Piles, item: VenueItem, pipe: BufferGeometry, wheel: BufferGeometry, place: (lx: number, lz: number, turn: number) => Matrix4): void {
  const { paint, cloth, metal, signs, screen, seats } = piles;
  const roll = (k: number): number => buildingHash(item.key, k, 308);
  const { w, d, h } = item;
  const all = [paint, cloth, metal, signs, screen, seats];
  const stand = (lx: number, lz: number, turn = 0): void => {
    const frame = place(lx, lz, turn);
    for (const pile of all) pile.at(frame);
  };
  stand(0, 0);
  switch (item.kind) {
    case 'tents': {
      const tint = pickOf(CLOTHS, roll(1));
      for (let i = 0; i < 4; i++) {
        stand(-w / 2 + 2.9 + i * 5.7, 0);
        pitchTent(piles, pipe, 0, 0, roll(2) < 0.5 || i % 2 === 0 ? tint : WHITE);
        // 摊位:柜台和后墙。
        cloth.box(-2.45, 2.45, 0, 2.3, 2.42, 2.46, WHITE);
        paint.box(-2.2, 2.2, -0.3, 1.05, -2.3, -1.7, i % 2 === 0 ? tint : DARK);
      }
      break;
    }
    case 'marquee': {
      const eaves = 4;
      const mid = d / 2;
      paint.box(-w / 2, w / 2, -1.5, 0.35, -mid, mid, [0.24, 0.24, 0.235]);
      // 朝赛道一面通高玻璃,其余是白篷布。
      paint.box(-w / 2 + 0.1, w / 2 - 0.1, 0.35, eaves, -mid + 0.1, mid - 0.1, GLASS, FACE.front);
      cloth.box(-w / 2 + 0.1, w / 2 - 0.1, 0.35, eaves, -mid + 0.1, mid - 0.1, WHITE, FACE.left | FACE.right | FACE.back);
      for (let x = -w / 2 + 0.1; x <= w / 2; x += 4.97) metal.box(x - 0.07, x + 0.07, 0.35, eaves, -mid, -mid + 0.14, [0.6, 0.6, 0.6]);
      metal.box(-w / 2, w / 2, 2.55, 2.63, -mid + 0.02, -mid + 0.1, [0.6, 0.6, 0.6]);
      const o = 0.35;
      cloth.quad([[w / 2 + o, eaves, -mid - o], [-w / 2 - o, eaves, -mid - o], [-w / 2 - o, h, 0], [w / 2 + o, h, 0]], WHITE, [0, 0, 1, 1]);
      cloth.quad([[-w / 2 - o, eaves, mid + o], [w / 2 + o, eaves, mid + o], [w / 2 + o, h, 0], [-w / 2 - o, h, 0]], WHITE, [0, 0, 1, 1]);
      for (const x of [-1, 1]) {
        const at = x * (w / 2 + 0.1);
        const a: Tint = [at, eaves, -mid];
        const b: Tint = [at, eaves, mid];
        const c: Tint = [at, h - 0.05, 0];
        cloth.quad(x > 0 ? [b, a, c, c] : [a, b, c, c], WHITE, [0, 0, 1, 1]);
      }
      const design = Math.floor(roll(3) * BOARD_DESIGNS.length);
      for (const x of [-w / 4, w / 4]) signs.panel([x + 3.2, eaves - 0.55, -mid - 0.37], [-6.4, 0, 0], [0, 1, 0], [1, 1, 1], boardUvOf(design));
      break;
    }
    case 'bleachers': {
      // 脚手架搭的临时看台:踏面和踢面合起来占人群贴图里的一排,和主看台同一个比例。
      const { tiers, front } = BLEACHERS;
      const run = STAND_TIER_RUN;
      const rise = STAND_TIER_RISE;
      const z0 = -d / 2;
      const u0 = Math.floor(roll(1) * 32) / 32;
      const u1 = u0 + w * CROWD_U_PER_METRE;
      for (let i = 0; i < tiers; i++) {
        const y = front + i * rise;
        const v = (i + Math.floor(roll(2) * 4)) / 4;
        seats.panel([w / 2, y, z0 + i * run], [-w, 0, 0], [0, 0, run], [1, 1, 1], [u1, v, u0, v + 0.45 / 4]);
        seats.panel([w / 2, y, z0 + (i + 1) * run], [-w, 0, 0], [0, rise, 0], [1, 1, 1], [u1, v + 0.45 / 4, u0, v + 0.25]);
      }
      const top = front + tiers * rise;
      cloth.box(-w / 2, w / 2, 0.2, front, z0 - 0.03, z0, pickOf(CLOTHS.slice(2), roll(3)));
      signs.panel([w / 2 - 3, 0.5, z0 - 0.05], [-6.4, 0, 0], [0, 1, 0], [1, 1, 1], boardUvOf(Math.floor(roll(4) * BOARD_DESIGNS.length)));
      signs.panel([-w / 2 + 9.4, 0.5, z0 - 0.05], [-6.4, 0, 0], [0, 1, 0], [1, 1, 1], boardUvOf(Math.floor(roll(5) * BOARD_DESIGNS.length)));
      const back = z0 + tiers * run;
      const roofed = roll(6) < 0.55;
      const eaves = top + 2.7;
      for (let k = 0; k <= 5; k++) {
        const x = -w / 2 + (w * k) / 5;
        metal.add(pipe, rod([x, -1.5, back], [x, roofed ? eaves : top + 1.1, back], 0.06), STEEL);
        metal.add(pipe, rod([x, -1.5, z0 + 0.1], [x, front, z0 + 0.1], 0.05), STEEL);
        metal.add(pipe, rod([x, -1.5, 0], [x, (front + top) / 2, 0], 0.05), STEEL);
        metal.add(pipe, rod([x, 0, z0 + 0.1], [x, top, back], 0.04), STEEL);
        if (k < 5) metal.add(pipe, rod([x, 0, back], [x + w / 5, top, back], 0.035), STEEL);
        if (roofed) metal.add(pipe, rod([x, eaves, back], [x, eaves + 0.6, z0 - 0.6], 0.06), STEEL);
      }
      for (const y of [0.55, 1.1]) metal.add(pipe, rod([-w / 2, top + y, back], [w / 2, top + y, back], 0.03), STEEL);
      for (const x of [-w / 2, w / 2]) for (const y of [0.55, 1.1]) metal.add(pipe, rod([x, front + y, z0], [x, top + y, back], 0.03), STEEL);
      if (roofed) cloth.quad([[w / 2 + 0.3, eaves + 0.66, z0 - 0.7], [-w / 2 - 0.3, eaves + 0.66, z0 - 0.7], [-w / 2 - 0.3, eaves + 0.06, back + 0.2], [w / 2 + 0.3, eaves + 0.06, back + 0.2]], WHITE, [0, 0, 1, 1]);
      break;
    }
    case 'flags': {
      const main = Math.floor(roll(1) * BOARD_DESIGNS.length);
      const second = (main + 3 + Math.floor(roll(2) * 4)) % BOARD_DESIGNS.length;
      for (let i = 0; i < 6; i++) {
        stand(-w / 2 + 1 + i * 4.8, 0);
        metal.add(pipe, rod([0, -1, 0], [0, h, 0], 0.045), [0.55, 0.55, 0.55]);
        // 刀旗:上端收成一道弧,赞助商的字竖着印,背面透过来是反的。
        const [u0, v0, u1, v1] = boardUvOf(i % 2 === 0 ? main : second);
        const [foot, tall, wide, steps] = [h - 6.3, 6.15, 1.12, 14];
        const width = (t: number): number => wide * Math.sqrt(Math.max(0, 1 - Math.max(0, (t - 0.78) / 0.22) ** 2));
        const sway = (t: number): number => 0.16 * Math.sin(t * 7 + roll(10 + i) * 6) + 0.12 * t;
        for (let k = 0; k < steps; k++) {
          const [a, b] = [k / steps, (k + 1) / steps];
          const [wa, wb] = [width(a), width(b)];
          const u = (t: number): number => u0 + (u1 - u0) * t;
          const edge = v0 + ((v1 - v0) * (wa + wb)) / 2 / wide;
          const [ya, yb] = [foot + tall * a, foot + tall * b];
          const near: [Tint, Tint] = [[0.05, ya, 0], [0.05, yb, 0]];
          const far: [Tint, Tint] = [[0.05 + wa, ya, sway(a)], [0.05 + wb, yb, sway(b)]];
          signs.quad([near[0], near[1], far[1], far[0]], [1, 1, 1], [u(a), v0, u(b), edge]);
          signs.quad([far[0], far[1], near[1], near[0]], [1, 1, 1], [u(a), edge, u(b), v0]);
        }
      }
      break;
    }
    case 'board': {
      for (const x of [-w / 3, w / 3]) metal.box(x - 0.2, x + 0.2, -1.5, h - 0.3, 0.15, 0.55, STEEL);
      paint.box(-w / 2 - 0.12, w / 2 + 0.12, h - 6.25, h + 0.12, 0, 0.14, DARK);
      // 图集一行六比一:三行叠起来是一块十三米乘六米的大牌子,上下两行同一家。
      const main = Math.floor(roll(1) * BOARD_DESIGNS.length);
      for (let i = 0; i < 3; i++) signs.panel([w / 2, h - 6.1 + i * 2.03, -0.01], [-w, 0, 0], [0, 2.03, 0], [1, 1, 1], boardUvOf(i === 1 ? (main + 3) % BOARD_DESIGNS.length : main));
      metal.box(-w / 2, w / 2, h - 6.45, h - 6.38, -0.8, 0, STEEL);
      break;
    }
    case 'tower': {
      const deck = 6.4;
      truss(piles, pipe, 0, 0, deck, 2.6);
      paint.box(-1.7, 1.7, deck, deck + 0.14, -1.7, 1.7, [0.2, 0.17, 0.12]);
      for (const [a, b] of [[[-1.65, -1.65], [1.65, -1.65]], [[1.65, -1.65], [1.65, 1.65]], [[1.65, 1.65], [-1.65, 1.65]], [[-1.65, 1.65], [-1.65, -1.65]]] as const) {
        for (const y of [0.6, 1.1]) metal.add(pipe, rod([a[0], deck + y, a[1]], [b[0], deck + y, b[1]], 0.025), STEEL);
        metal.add(pipe, rod([a[0], deck, a[1]], [a[0], deck + 3.1, a[1]], 0.035), STEEL);
      }
      cloth.box(-1.85, 1.85, deck + 3.1, deck + 3.16, -1.85, 1.85, WHITE);
      // 架子外面绷一圈防风布,不然远看平台像悬在空中。
      // 布上印着赞助商,上下各露一截脚手架。
      const sponsor = Math.floor(roll(1) * BOARD_DESIGNS.length);
      const [r, g, b] = (BOARD_DESIGNS[sponsor] ?? BOARD_DESIGNS[0]!).background;
      const scrim: Tint = [(r / 255) ** 2.2, (g / 255) ** 2.2, (b / 255) ** 2.2];
      const [low, high] = [1.3, deck - 1];
      cloth.box(-1.34, 1.34, low, high, -1.34, 1.34, scrim, FACE.front | FACE.left | FACE.right);
      for (let y = low + 0.3; y < high - 0.5; y += 0.95) {
        signs.panel([1.34, y, -1.35], [-2.68, 0, 0], [0, 0.42, 0], [1, 1, 1], boardUvOf(sponsor));
        signs.panel([-1.35, y, -1.34], [0, 0, 2.68], [0, 0.42, 0], [1, 1, 1], boardUvOf(sponsor));
        signs.panel([1.35, y, 1.34], [0, 0, -2.68], [0, 0.42, 0], [1, 1, 1], boardUvOf(sponsor));
      }
      cloth.box(-1.68, 1.68, deck + 0.14, deck + 1.05, -1.7, -1.68, [0.05, 0.06, 0.09]);
      // 摄像机:云台、机身、长镜头、遮光罩。
      metal.add(pipe, rod([0, deck, -0.7], [0, deck + 1.45, -0.7], 0.07), DARK);
      paint.box(-0.17, 0.17, deck + 1.45, deck + 1.85, -0.95, -0.25, DARK);
      paint.box(-0.13, 0.13, deck + 1.5, deck + 1.8, -1.6, -0.95, DARK);
      break;
    }
    case 'screen': {
      for (const x of [-w / 2 + 0.6, w / 2 - 0.6]) truss(piles, pipe, x, 1, h, 0.9);
      metal.box(-w / 2, w / 2, h - 0.5, h, 0.8, 1.2, STEEL);
      paint.box(-6.6, 6.6, h - 8.1, h - 0.5, 0.1, 0.7, DARK);
      screen.panel([6.4, h - 7.9, 0.08], [-12.8, 0, 0], [0, 7.2, 0], [1, 1, 1], [0, 0, 1, 1]);
      // 底下是压重的水箱和发电机,外面围一圈印了赞助商的布。
      const sponsor = Math.floor(roll(1) * BOARD_DESIGNS.length);
      const [r, g, b] = (BOARD_DESIGNS[sponsor] ?? BOARD_DESIGNS[0]!).background;
      cloth.box(-6.5, 6.5, -1, 2.3, 0.2, 2.2, [(r / 255) ** 2.2, (g / 255) ** 2.2, (b / 255) ** 2.2]);
      for (const x of [0.15, 6.45]) signs.panel([x, 0.8, 0.18], [-6.3, 0, 0], [0, 0.98, 0], [1, 1, 1], boardUvOf(sponsor));
      break;
    }
    case 'camp': {
      for (let j = 0; j < 2; j++) {
        for (let i = 0; i < 8; i++) {
          const k = i * 2 + j;
          if (roll(20 + k) < 0.14) continue;
          stand(-w / 2 + 3 + i * 5.45, -d / 2 + 4.2 + j * 10.5, (roll(40 + k) < 0.5 ? 0 : Math.PI) + (roll(60 + k) - 0.5) * 0.22);
          if (roll(80 + k) < 0.66) parkCamper(piles, wheel, item.key * 31 + k);
          else pitchTent(piles, pipe, 0, 0, pickOf(CLOTHS, roll(100 + k)));
        }
      }
      // 营地里总有人插一面大旗。
      stand(w * (roll(5) - 0.5) * 0.7, 0);
      metal.add(pipe, rod([0, -1, 0], [0, 7.5, 0], 0.035), STEEL);
      cloth.quad([[2.1, 6.1, 0.3], [0, 6.1, 0], [0, 7.4, 0], [2.1, 7.35, 0.2]], pickOf(CLOTHS.slice(2), roll(6)), [0, 0, 1, 1]);
      break;
    }
    case 'parking': {
      for (let j = 0; j < 2; j++) {
        for (let i = 0; i < 17; i++) {
          const k = i * 3 + j;
          if (roll(200 + k) < 0.1) continue;
          stand(-w / 2 + 1.4 + i * 2.7, -d / 2 + 2.6 + j * 8.6, (roll(300 + k) < 0.7 ? 0 : Math.PI) + (roll(400 + k) - 0.5) * 0.05);
          parkCar(piles, wheel, pickOf(PAINTS, roll(500 + k)), roll(600 + k) < 0.5);
        }
      }
      break;
    }
    case 'wheel': {
      const radius = 21;
      const hub = h - radius - 3;
      for (const z of [-3.4, 3.4]) {
        for (const x of [-9.5, 9.5]) metal.add(pipe, rod([x, -2, z * 1.7], [0, hub, z * 0.6], 0.38), WHITE);
      }
      metal.add(pipe, rod([0, hub, -3], [0, hub, 3], 0.7), STEEL);
      const count = 24;
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2;
        const b = ((i + 1) / count) * Math.PI * 2;
        const on = (angle: number, r: number, z: number): Tint => [Math.cos(angle) * r, hub + Math.sin(angle) * r, z];
        for (const z of [-1.1, 1.1]) {
          metal.add(pipe, rod(on(a, radius, z), on(b, radius, z), 0.13), WHITE);
          metal.add(pipe, rod(on(a, radius - 2, z), on(b, radius - 2, z), 0.07), WHITE);
          metal.add(pipe, rod(on(a, radius - 2, z), on(b, radius, z), 0.06), WHITE);
          metal.add(pipe, rod([0, hub, z * 1.6], on(a, radius, z), 0.035), STEEL);
        }
        const [cx, cy] = on(a, radius, 0);
        const tint = pickOf(CLOTHS.slice(2), ((i % 4) + 0.5) / 4);
        metal.add(pipe, rod([cx, cy, -1.1], [cx, cy, 1.1], 0.06), STEEL);
        paint.box(cx - 0.85, cx + 0.85, cy - 2.3, cy - 1.5, -0.8, 0.8, tint);
        paint.box(cx - 0.82, cx + 0.82, cy - 1.5, cy - 0.65, -0.77, 0.77, GLASS);
        paint.box(cx - 0.9, cx + 0.9, cy - 0.65, cy - 0.45, -0.85, 0.85, tint);
      }
      paint.box(-8, 8, -2, 0.9, -5, 5, [0.2, 0.2, 0.2]);
      break;
    }
  }
}

/** 左边是画好的名次塔,右边换成 `trackTv.ts` 拍的实时画面;还没拍到时露出画的那一版。 */
function screenMaterial(): MeshBasicMaterial {
  const material = new MeshBasicMaterial({ map: tiledTexture(venueScreenPixels(), SCREEN.width, SCREEN.height) });
  const tv: TvUniforms = { tvShot: { value: null }, tvOn: { value: 0 } };
  material.userData['tv'] = tv;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, tv);
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', 'uniform sampler2D tvShot;\nuniform float tvOn;\nvoid main() {')
      .replace(
        '#include <map_fragment>',
        /* glsl */ `#include <map_fragment>
        {
          vec2 shot = (vMapUv - vec2(0.42, 0.04)) / vec2(0.565, 0.79);
          vec2 inside = step(abs(shot - 0.5), vec2(0.5));
          vec3 live = min(texture2D(tvShot, vec2(0.5 + (shot.x - 0.5) * 0.72, shot.y)).rgb, vec3(3.0));
          diffuseColor.rgb = mix(diffuseColor.rgb, live, inside.x * inside.y * tvOn);
        }`,
      );
  };
  material.customProgramCacheKey = () => 'driftline-track-screen';
  return material;
}

/** 一块多大(米)。分块是为了转过头去的那些不画:整圈合成一个网格的话每帧全要过一遍。 */
const CHUNK = 450;

export function createVenue(course: Course, items: readonly VenueItem[]): Group {
  const group = new Group();
  group.name = 'venue';
  const pipe = new CylinderGeometry(1, 1, 1, 4, 1, true);
  const wheel = new CylinderGeometry(1, 1, 1, 6);
  const looks: Record<keyof Piles, MeshStandardMaterial | MeshBasicMaterial> = {
    paint: new MeshStandardMaterial({ vertexColors: true, roughness: 0.32, metalness: 0 }),
    // 帆布两面都看得见:旗子、棚顶。
    cloth: new MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0, side: DoubleSide }),
    metal: new MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.4 }),
    signs: new MeshStandardMaterial({ map: tiledTexture(boardPixels(), 512, 80 * BOARD_DESIGNS.length), roughness: 0.6 }),
    screen: screenMaterial(),
    seats: new MeshStandardMaterial({ map: tiledTexture(crowdPixels(), CROWD_TEX_WIDTH, CROWD_TEX_HEIGHT), roughness: 0.9, side: DoubleSide }),
  };
  const chunks = new Map<string, Piles>();
  for (const item of items) {
    const key = `${Math.floor(item.x / CHUNK)},${Math.floor(item.z / CHUNK)}`;
    let piles = chunks.get(key);
    if (piles === undefined) chunks.set(key, (piles = { paint: new Pile(), cloth: new Pile(), metal: new Pile(), signs: new Pile(), screen: new Pile(), seats: new Pile() }));
    const c = Math.cos(item.yaw);
    const s = Math.sin(item.yaw);
    raise(piles, item, pipe, wheel, (lx, lz, turn) => {
      const x = item.x + lx * c + lz * s;
      const z = item.z - lx * s + lz * c;
      return new Matrix4().makeRotationY(item.yaw + turn).setPosition(x, course.groundHeightAt(x, z), z);
    });
  }
  pipe.dispose();
  wheel.dispose();
  for (const piles of chunks.values()) {
    for (const name of Object.keys(looks) as (keyof Piles)[]) {
      if (piles[name].empty) continue;
      const mesh = new Mesh(piles[name].geometry(), looks[name]);
      mesh.name = `venue-${name}`;
      mesh.castShadow = name !== 'signs' && name !== 'screen';
      mesh.receiveShadow = true;
      group.add(mesh);
    }
  }
  group.userData['bleachers'] = items
    .filter((item) => item.kind === 'bleachers')
    .map((item) => ({ x: item.x, y: course.groundHeightAt(item.x, item.z), z: item.z, yaw: item.yaw, w: item.w, half: item.d / 2, ...BLEACHERS })) satisfies Bleacher[];
  group.userData['screens'] = items
    .filter((item) => item.kind === 'screen')
    .map((item) => new Vector3(item.x, course.groundHeightAt(item.x, item.z) + item.h - 4.3, item.z));
  return group;
}

/** 给树和草让出来的地方。大块的拆成几个圆,不然一圈空地。 */
export function venueZones(items: readonly VenueItem[]): { x: number; z: number; r: number }[] {
  return items.flatMap((item) => {
    const r = Math.max(2.5, item.d / 2);
    const count = Math.max(1, Math.round(item.w / (r * 1.6)));
    return Array.from({ length: count }, (_, i) => {
      const lx = ((i + 0.5) / count - 0.5) * item.w;
      return { x: item.x + lx * Math.cos(item.yaw), z: item.z - lx * Math.sin(item.yaw), r };
    });
  });
}
