import { buildingHash } from '../core/hash';
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  SphereGeometry,
  Vector3,
} from 'three';
import { precast } from './precast';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Lamp } from './nightLight';
import type { Course } from '../game/course';
import type { PitLane } from '../game/pitLane';
import type { Palette } from './palette';
import { createPitBuilding } from './pitBuilding';
import { SignCanvas, textWidth } from './signText';
import { tiledTexture } from './textures';

/**
 * 起跑直道上的设施:主看台、发车龙门架和起跑灯,维修楼(`pitBuilding.ts`)。
 *
 * 全部立在护墙**外面**,所以不做碰撞 —— 车到不了那儿。全部**不消耗随机数**:
 * 人群的颜色用整数哈希算,不走注入的 PRNG(那会改动 `World` 里后面所有东西拿到的
 * 随机序列)。
 *
 * 造型是这一类东西里程序化做得像的那一半:看台、龙门架都是方盒子和台阶。
 * 人群近看是贴图,不是一个个人 —— CLAUDE.md 说的那条天花板。
 */

/** 龙门架立在起跑线前方多远(米)。24 米:追尾机位起步时灯在画面上方,不出框。 */
const GANTRY_DISTANCE = 24;
/** 横梁下沿离路面多高(米)。 */
const GANTRY_CLEARANCE = 6.2;
const GANTRY_BEAM = 0.5;
const BANNER_WIDTH = 12;
const GANTRY_POST = 0.4;
/** 立柱中心离条带外缘多远(米):正好落在护墙的厚度里(0.55 米),不占路肩也不占维修道。 */
const GANTRY_POST_OFFSET = 0.28;
export const START_LAMP_COUNT = 5;
const LAMP_RADIUS = 0.24;
const LAMP_SPACING = 0.75;

/**
 * 主看台:起跑线后 / 前各多远(米)。
 *
 * 原来大致居中。但 `alignStartAwayFromSun()` 让太阳在起跑方向
 * 背后,影子朝前落 —— 看台后半截的影子正好盖在发车格上,seed 42 起步画面
 * 偏暗(第八十三节)。整体往前挪:发车格在起跑线**后面**,看台只留 12 米在
 * 后面,影子就落到发车格前方去了。
 */
export const STAND_BEFORE = 12;
/** 量了 21 条真赛道(Overture 建筑轮廓):每条最大的那座看台,长的中位数约 220 米、进深二十几米。 */
export const STAND_AFTER = 198;
/** 看台前沿离条带外缘多远(米)。护墙厚 0.55,再留一条走道。 */
export const STAND_SETBACK = 3;
/** 下层、上层各几排;中间一条横走道,上层从一堵有出入口的墙上面开始。 */
const LOWER_TIERS = 9;
const UPPER_TIERS = 13;
const WALKWAY = 2.4;
const WALKWAY_WALL = 2.3;
export const STAND_TIER_RUN = 0.85;
export const STAND_TIER_RISE = 0.5;
const LOWER_DEPTH = LOWER_TIERS * STAND_TIER_RUN;
const UPPER_OUT = LOWER_DEPTH + WALKWAY;
export const STAND_DEPTH = UPPER_OUT + UPPER_TIERS * STAND_TIER_RUN;
/** 第一排座位离地多高(米):要高过护墙(1.08 米),不然第一排看的是墙。 */
const STAND_FRONT_HEIGHT = 1.4;
const LOWER_TOP = STAND_FRONT_HEIGHT + LOWER_TIERS * STAND_TIER_RISE;
const UPPER_FRONT = LOWER_TOP + WALKWAY_WALL;
const STAND_TOP = UPPER_FRONT + UPPER_TIERS * STAND_TIER_RISE;
/** 顶棚后沿多高;前沿伸到走道上面就停,下层露天。 */
const STAND_ROOF = STAND_TOP + 3.2;
const ROOF_FRONT = LOWER_DEPTH - 1.5;
const ROOF_RISE = 1.1;
/** 地形不平:结构往地面以下多埋这么深,免得悬空露缝。 */
export const SKIRT = 3;

export const CROWD_TEX_WIDTH = 1024;
export const CROWD_TEX_HEIGHT = 512;
/** 贴图横向几个座位(一个 0.5 米)、纵向几排。横向 16 米才重复一次。 */
const CROWD_SEATS = 32;
const CROWD_ROWS = 4;
/** 沿看台方向每米走多少 u。 */
export const CROWD_U_PER_METRE = 1 / (CROWD_SEATS * 0.5);

/** 衣服颜色(sRGB)。大多是灰、藏青、白,少量亮色。 */
const CROWD_SHIRTS: readonly (readonly [number, number, number])[] = [
  [176, 176, 172],
  [52, 54, 58],
  [58, 70, 98],
  [134, 46, 42],
  [150, 138, 118],
  [82, 92, 74],
  [168, 122, 58],
  [98, 116, 138],
];

/**
 * 人群贴图:每个座位一个坐着的人(头、发、肩、手臂、腿),约八成上座。导出给单测。
 *
 * 颜色故意压得不饱和:远处的人群在照片里是一片带噪点的灰彩色,不是彩纸屑。
 *
 * 一排里 fy < 0.45 贴在台阶踏面上(腿),以上贴在 0.5 米高的踢面上(上身和头),
 * 所以形状按「踢面 0.55 份 = 0.5 米」的比例画,头才是圆的。
 */
export function crowdPixels(): Uint8Array {
  const data = new Uint8Array(CROWD_TEX_WIDTH * CROWD_TEX_HEIGHT * 4);
  const seatWidth = CROWD_TEX_WIDTH / CROWD_SEATS;
  const rowHeight = CROWD_TEX_HEIGHT / CROWD_ROWS;
  for (let row = 0; row < CROWD_ROWS; row++) {
    for (let seat = 0; seat < CROWD_SEATS; seat++) {
      const occupied = buildingHash(seat, row, 1) < 0.88;
      const tone = buildingHash(seat, row, 2);
      const light = 0.8 + buildingHash(seat, row, 4) * 0.5;
      const shirt = CROWD_SHIRTS[Math.floor(buildingHash(seat, row, 3) * CROWD_SHIRTS.length)] ?? [120, 120, 120];
      const dark = buildingHash(seat, row, 5);
      const capped = buildingHash(seat, row, 6) < 0.25;
      // 坐姿各不相同:左右歪一点、高矮差一点。
      const lean = (buildingHash(seat, row, 7) - 0.5) * 0.3;
      const tall = (buildingHash(seat, row, 8) - 0.5) * 0.09;
      for (let py = 0; py < rowHeight; py++) {
        for (let px = 0; px < seatWidth; px++) {
          const fx = (px + 0.5) / seatWidth - 0.5;
          const fy = (py + 0.5) / rowHeight;
          let r = 46;
          let g = 50;
          let b = 58;
          if (occupied) {
            const hx = (fx - lean) / 0.17;
            const hy = (fy - 0.86 - tall) / 0.115;
            const shoulder = 0.75 + tall;
            // 肩线往两边溜下去,不是一条平顶。
            const bodyTop = shoulder - 1.1 * (fx - lean * 0.6) * (fx - lean * 0.6);
            const half = fy > 0.45 ? 0.4 : 0.32;
            if (hx * hx + hy * hy < 1) {
              const hair = hy > 0.3 + 0.35 * (1 - Math.abs(hx));
              if (hair && capped) {
                [r, g, b] = [shirt[0] * 0.9, shirt[1] * 0.9, shirt[2] * 0.9];
              } else if (hair) {
                [r, g, b] = [34 + dark * 70, 28 + dark * 48, 24 + dark * 26];
              } else {
                const shade = 1 - 0.18 * Math.abs(hx) - 0.12 * Math.max(0, -hy);
                [r, g, b] = [(96 + tone * 104) * shade, (68 + tone * 82) * shade, (52 + tone * 66) * shade];
              }
            } else if (fy < bodyTop && Math.abs(fx - lean * 0.4) < half) {
              if (fy > 0.4) {
                // 手臂和身子之间一道暗缝,衣服中间亮两侧暗。
                const arm = Math.abs(Math.abs(fx - lean * 0.4) - 0.27) < 0.022 && fy < shoulder - 0.08;
                const shade = light * (arm ? 0.62 : 1.05 - 0.7 * fx * fx * 2);
                [r, g, b] = [shirt[0] * shade, shirt[1] * shade, shirt[2] * shade];
              } else if (fy > 0.08 && Math.abs(fx) > 0.035) {
                const denim = dark < 0.5;
                const shade = 0.7 + 0.8 * fy;
                [r, g, b] = denim ? [44 * shade, 54 * shade, 78 * shade] : [62 * shade, 58 * shade, 54 * shade];
              }
            }
          }
          const o = ((row * rowHeight + py) * CROWD_TEX_WIDTH + seat * seatWidth + px) * 4;
          data[o] = r;
          data[o + 1] = g;
          data[o + 2] = b;
          data[o + 3] = 255;
        }
      }
    }
  }
  return data;
}

/** 剖面上的一个点:`out` 从基线向外(米),`up` 从基线地面向上(米),`v` 是贴图纵坐标。 */
export interface ProfilePoint {
  out: number;
  up: number;
  v: number;
}

/**
 * 把一个横截面沿赛道扫出来。
 *
 * `rows` 是**不回绕**的行号(可以是负数,看台从起跑线后面开始);`side` 是
 * `Course` 的横向符号;`baseOut(row)` 是剖面基线离中心线多远。每一段剖面线出
 * 一条四边形带,法线用面法线 —— 这些都是折面结构,不要平滑。
 *
 * `uPerMetre` 为 0 时这一带的 u 固定在 `uConstant`(指向贴图里的一块纯色)。
 */
export function sweep(
  course: Course,
  rows: readonly number[],
  side: -1 | 1,
  baseOut: (row: number) => number,
  profile: readonly ProfilePoint[],
  uPerMetre: number,
  uConstant = 0,
): BufferGeometry {
  const samples = course.layout.samples;
  const count = samples.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const ring = (row: number): { x: number; y: number; z: number }[] => {
    const sample = samples[((row % count) + count) % count];
    if (sample === undefined) {
      return [];
    }
    const base = side * baseOut(row);
    const bx = sample.x - sample.tangentZ * base;
    const bz = sample.z + sample.tangentX * base;
    const by = course.groundHeightAt(bx, bz);
    return profile.map((point) => {
      const d = base + side * point.out;
      return { x: sample.x - sample.tangentZ * d, y: by + point.up, z: sample.z + sample.tangentX * d };
    });
  };
  for (let i = 0; i + 1 < rows.length; i++) {
    const a = ring(rows[i] ?? 0);
    const b = ring(rows[i + 1] ?? 0);
    for (let j = 0; j + 1 < profile.length; j++) {
      const p00 = a[j];
      const p01 = a[j + 1];
      const p10 = b[j];
      const p11 = b[j + 1];
      const v0 = profile[j]?.v ?? 0;
      const v1 = profile[j + 1]?.v ?? 0;
      // 每一排错开一截,不然前后几排的人头对成一列列的点阵。踏面和踢面是同一个人,错开的量要一样。
      const shift = buildingHash(Math.floor((v0 + v1) * 0.5 * CROWD_ROWS + 1e-4), 0, 9);
      const u0 = uPerMetre === 0 ? uConstant : i * course.layout.spacing * uPerMetre + shift;
      const u1 = uPerMetre === 0 ? uConstant : (i + 1) * course.layout.spacing * uPerMetre + shift;
      if (p00 === undefined || p01 === undefined || p10 === undefined || p11 === undefined) {
        continue;
      }
      positions.push(p00.x, p00.y, p00.z, p01.x, p01.y, p01.z, p10.x, p10.y, p10.z);
      positions.push(p10.x, p10.y, p10.z, p01.x, p01.y, p01.z, p11.x, p11.y, p11.z);
      uvs.push(u0, v0, u0, v1, u1, v0, u1, v0, u0, v1, u1, v1);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  geometry.computeVertexNormals();
  return geometry;
}

function rowRange(from: number, to: number): number[] {
  const rows: number[] = [];
  for (let row = from; row <= to; row++) {
    rows.push(row);
  }
  return rows;
}

/** 两点之间一根圆钢管。 */
function tube(a: Vector3, b: Vector3, radius: number, sides = 5): BufferGeometry {
  const dir = b.clone().sub(a);
  const g = new CylinderGeometry(radius, radius, dir.length(), sides, 1, true);
  g.applyQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), dir.normalize()));
  const mid = a.clone().add(b).multiplyScalar(0.5);
  g.translate(mid.x, mid.y, mid.z);
  return g;
}

/**
 * 方形截面的舞台桁架,沿 +X 从 0 到 `length`:四根主管 + 四个面上的斜撑。
 * 真实赛道的龙门架都是租来的这种铝桁架,不是一根实心方钢。
 */
export function trussGeometry(length: number, size: number, chord = 0.035, brace = 0.017): BufferGeometry {
  const half = size / 2;
  const parts: BufferGeometry[] = [];
  const corners = [
    [-half, -half],
    [-half, half],
    [half, half],
    [half, -half],
  ] as const;
  for (const [y, z] of corners) {
    parts.push(tube(new Vector3(0, y, z), new Vector3(length, y, z), chord, 6));
  }
  const bays = Math.max(1, Math.round(length / (size * 1.25)));
  for (let i = 0; i < bays; i++) {
    const x0 = (length * i) / bays;
    const x1 = (length * (i + 1)) / bays;
    corners.forEach(([y0, z0], k) => {
      const [y1, z1] = corners[(k + 1) % 4] ?? [0, 0];
      const flip = (i + k) % 2 === 0;
      parts.push(
        tube(new Vector3(x0, flip ? y0 : y1, flip ? z0 : z1), new Vector3(x1, flip ? y1 : y0, flip ? z1 : z0), brace, 4),
      );
    });
  }
  return mergeGeometries(parts) ?? new BufferGeometry();
}

const BANNER_TEX_WIDTH = 1024;
const BANNER_TEX_HEIGHT = 128;

/** 龙门架上的横幅:游戏自己的名字,两头黑白格。导出给单测。 */
export function bannerPixels(): Uint8Array {
  const w = BANNER_TEX_WIDTH;
  const h = BANNER_TEX_HEIGHT;
  const data = new Uint8Array(w * h * 4);
  const canvas = new SignCanvas(data, w, 0, 0, w, h);
  canvas.fill([26, 28, 33], () => 1);
  canvas.fill([214, 212, 204], (x, y) => {
    const fromEnd = Math.min(x, w - x);
    if (fromEnd > 128) return 0;
    return (Math.floor(fromEnd / 32) + Math.floor(y / 32)) % 2 === 0 ? 1 : 0;
  });
  const size = 66;
  canvas.text('DRIFTLINE', (w - textWidth('DRIFTLINE', size)) / 2, (h - size) / 2, size, 0.2, [226, 224, 216]);
  canvas.fill([172, 40, 30], (x, y) => (Math.min(x, w - x) > 128 ? Math.min(y - 8, 15 - y) + 0.5 : 0));
  return data;
}

/** 上层看台下面那堵墙上的出入口:观众从后面的楼梯穿出来,约二十米一个。 */
function standDoors(course: Course, rows: readonly number[]): BufferGeometry {
  const { samples, spacing } = course.layout;
  const every = Math.max(1, Math.round(20 / spacing));
  const parts: BufferGeometry[] = [];
  for (let i = Math.floor(every / 2); i < rows.length; i += every) {
    const s = samples[(((rows[i] ?? 0) % samples.length) + samples.length) % samples.length];
    if (s === undefined) continue;
    const base = course.outerHalfWidth + STAND_SETBACK;
    const ground = course.groundHeightAt(s.x + s.tangentZ * base, s.z - s.tangentX * base);
    const d = base + UPPER_OUT - 0.02;
    const door = new PlaneGeometry(2.2, 2.05);
    // 平面朝 +Z,转到朝着赛道(横向正的那一侧)。
    door.rotateY(Math.atan2(-s.tangentZ, s.tangentX));
    door.translate(s.x + s.tangentZ * d, ground + LOWER_TOP + 1.03, s.z - s.tangentX * d);
    parts.push(door);
  }
  return mergeGeometries(parts) ?? new BufferGeometry();
}

/** 顶棚下面的挑梁:每个采样行一榀,后面带立柱。没有它顶棚就是一块悬空的板。 */
function roofFrames(course: Course, rows: readonly number[]): BufferGeometry {
  const samples = course.layout.samples;
  const parts: BufferGeometry[] = [];
  for (const row of rows) {
    const sample = samples[((row % samples.length) + samples.length) % samples.length];
    if (sample === undefined) continue;
    const base = course.outerHalfWidth + STAND_SETBACK;
    const at = (out: number, up: number): Vector3 => {
      const d = -(base + out);
      return new Vector3(sample.x - sample.tangentZ * d, up, sample.z + sample.tangentX * d);
    };
    const foot = at(0, 0);
    const ground = course.groundHeightAt(foot.x, foot.z);
    const point = (out: number, up: number): Vector3 => at(out, ground + up);
    // 顶棚从后墙到前沿抬高 1.1 米,上弦贴着它走。
    const under = (out: number): number => STAND_ROOF + (ROOF_RISE * (STAND_DEPTH + 0.4 - out)) / (STAND_DEPTH + 0.4 - ROOF_FRONT) - 0.12;
    const back = STAND_DEPTH + 0.2;
    const tip = ROOF_FRONT + 0.15;
    const inner = ROOF_FRONT + 2.7;
    parts.push(tube(point(back, under(back)), point(tip, under(tip)), 0.1));
    parts.push(tube(point(back, under(back) - 1.6), point(inner, under(inner) - 0.05), 0.08));
    parts.push(tube(point(back - 0.3, -SKIRT), point(back - 0.3, under(back)), 0.11, 6));
    for (let k = 0; k < 6; k++) {
      const o0 = back - ((back - inner) * k) / 6;
      const o1 = back - ((back - inner) * (k + 0.5)) / 6;
      const lower = (o: number): number => under(o) - 0.05 - (1.55 * (o - inner)) / (back - inner);
      parts.push(tube(point(o0, lower(o0)), point(o1, under(o1)), 0.035, 4));
    }
  }
  return mergeGeometries(parts) ?? new BufferGeometry();
}

/** 一段看台的座位怎么排:哪几个采样行、哪一侧、第一排离中线多远、几排、第一排多高。 */
export interface Seating {
  readonly rows: readonly number[];
  readonly side: -1 | 1;
  readonly base: number | ((row: number) => number);
  readonly tiers: number;
  readonly front: number;
  /** 第一排从 `base` 再往外多远;高度仍然从 `base` 那儿的地面算。 */
  readonly out?: number;
}

/** 一段台阶的剖面。`v` 从第几排起算:人群贴图纵向四排一循环。 */
export function tierProfile(out: number, front: number, count: number, first = 0): ProfilePoint[] {
  const points: ProfilePoint[] = [];
  for (let i = 0; i <= count; i++) {
    const up = front + i * STAND_TIER_RISE;
    points.push({ out: out + i * STAND_TIER_RUN, up, v: (first + i) / CROWD_ROWS });
    if (i < count) points.push({ out: out + (i + 1) * STAND_TIER_RUN, up, v: (first + i + 0.45) / CROWD_ROWS });
  }
  return points;
}

/** 看台一头的山墙:剖面往下一直封到地里。不封的话,从旁边开过来正好看进台阶底下。 */
export function standEnd(course: Course, row: number, side: -1 | 1, base: number, profile: readonly ProfilePoint[]): BufferGeometry {
  const { samples } = course.layout;
  const s = samples[((row % samples.length) + samples.length) % samples.length];
  const positions: number[] = [];
  if (s !== undefined) {
    const foot = course.groundHeightAt(s.x - s.tangentZ * side * base, s.z + s.tangentX * side * base);
    const at = (out: number, up: number): [number, number, number] => {
      const d = side * (base + out);
      return [s.x - s.tangentZ * d, foot + up, s.z + s.tangentX * d];
    };
    profile.forEach((a, i) => {
      const b = profile[i + 1];
      if (b === undefined || b.out <= a.out) return;
      positions.push(...at(a.out, -SKIRT), ...at(b.out, -SKIRT), ...at(b.out, b.up), ...at(a.out, -SKIRT), ...at(b.out, b.up), ...at(a.out, a.up));
    });
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array((positions.length / 3) * 2), 2));
  geometry.computeVertexNormals();
  return geometry;
}

function createGrandstand(course: Course, palette: Palette): Group {
  const group = new Group();
  group.name = 'grandstand';
  const rows = rowRange(
    -Math.round(STAND_BEFORE / course.layout.spacing),
    Math.round(STAND_AFTER / course.layout.spacing),
  );
  const baseOut = (): number => course.outerHalfWidth + STAND_SETBACK;

  // 座位区:一级一级的台阶,每级的踏面 + 踢面占人群贴图里的一排。
  const lower = tierProfile(0, STAND_FRONT_HEIGHT, LOWER_TIERS);
  const upper = tierProfile(UPPER_OUT, UPPER_FRONT, UPPER_TIERS, LOWER_TIERS);
  const crowd = new Mesh(
    mergeGeometries([sweep(course, rows, -1, baseOut, lower, CROWD_U_PER_METRE), sweep(course, rows, -1, baseOut, upper, CROWD_U_PER_METRE)]) ?? new BufferGeometry(),
    new MeshStandardMaterial({
      map: tiledTexture(crowdPixels(), CROWD_TEX_WIDTH, CROWD_TEX_HEIGHT),
      roughness: 0.9,
      side: DoubleSide,
    }),
  );
  crowd.name = 'grandstand-crowd';
  crowd.userData['seating'] = [
    { rows, side: -1, base: baseOut(), tiers: LOWER_TIERS, front: STAND_FRONT_HEIGHT },
    { rows, side: -1, base: baseOut(), tiers: UPPER_TIERS, front: UPPER_FRONT, out: UPPER_OUT },
  ] satisfies Seating[];
  crowd.receiveShadow = true;
  group.add(crowd);

  // 结构:前墙、后墙、挑出去的顶棚(上下两面);走道和它后面那堵墙单独一条。
  const shell: ProfilePoint[] = [
    { out: 0, up: STAND_FRONT_HEIGHT, v: 0 },
    { out: 0, up: -SKIRT, v: 0 },
    { out: STAND_DEPTH + 0.4, up: -SKIRT, v: 0 },
    { out: STAND_DEPTH + 0.4, up: STAND_ROOF, v: 0 },
    { out: ROOF_FRONT, up: STAND_ROOF + ROOF_RISE, v: 0 },
    { out: ROOF_FRONT, up: STAND_ROOF + ROOF_RISE + 0.25, v: 0 },
    { out: STAND_DEPTH + 0.4, up: STAND_ROOF + 0.25, v: 0 },
  ];
  const walkway: ProfilePoint[] = [
    { out: LOWER_DEPTH, up: LOWER_TOP, v: 0 },
    { out: UPPER_OUT, up: LOWER_TOP, v: 0 },
    { out: UPPER_OUT, up: UPPER_FRONT, v: 0 },
  ];
  const first = rows[0] ?? 0;
  const last = rows[rows.length - 1] ?? 0;
  const walls = mergeGeometries([
    sweep(course, rows, -1, baseOut, shell, 0),
    sweep(course, rows, -1, baseOut, walkway, 0),
    ...[first, last].map((row) => standEnd(course, row, -1, baseOut(), [...lower, ...walkway.slice(1), ...upper])),
  ]);
  const structure = new Mesh(
    walls ?? new BufferGeometry(),
    precast(new MeshStandardMaterial({ color: palette.wallCap, roughness: 0.85, side: DoubleSide })),
  );
  structure.name = 'grandstand-structure';
  structure.castShadow = true;
  structure.receiveShadow = true;
  group.add(structure);

  const frames = new Mesh(
    roofFrames(course, rows.filter((_, i) => i % 2 === 0)),
    new MeshStandardMaterial({ color: 0x8d9196, roughness: 0.5, metalness: 0.6 }),
  );
  frames.name = 'grandstand-frames';
  frames.castShadow = true;
  frames.receiveShadow = true;
  group.add(frames);

  const doors = new Mesh(standDoors(course, rows), new MeshStandardMaterial({ color: 0x0b0c0d, roughness: 0.9 }));
  doors.name = 'grandstand-doors';
  group.add(doors);
  return group;
}

const LAMP_OFF = new Color(0x1a0303);
const LAMP_ON = new Color(0xff1a10);

function createGantry(course: Course): Group {
  const group = new Group();
  group.name = 'start-gantry';
  const sample = course.layout.samples[Math.round(GANTRY_DISTANCE / course.layout.spacing)];
  if (sample === undefined) {
    return group;
  }
  const yaw = Math.atan2(sample.tangentX, sample.tangentZ);
  const reach = course.outerHalfWidth + GANTRY_POST_OFFSET;
  const steel = new MeshStandardMaterial({ color: 0x9a9ea3, roughness: 0.42, metalness: 0.75 });
  const beamY = sample.y + GANTRY_CLEARANCE + GANTRY_BEAM / 2;

  for (const side of [-1, 1] as const) {
    const d = side * reach;
    const x = sample.x - sample.tangentZ * d;
    const z = sample.z + sample.tangentX * d;
    const ground = course.groundHeightAt(x, z);
    const height = beamY + GANTRY_BEAM / 2 - ground + 1;
    // 桁架沿 +X 建,立起来就是立柱。
    const post = new Mesh(trussGeometry(height, GANTRY_POST).rotateZ(Math.PI / 2), steel);
    post.position.set(x, ground - 1, z);
    post.rotation.y = yaw;
    post.castShadow = true;
    group.add(post);
  }

  // 盒子的 X 轴转过 yaw 之后正好横跨赛道。
  const beamLength = reach * 2 + GANTRY_POST;
  const beam = new Mesh(trussGeometry(beamLength, GANTRY_BEAM).translate(-beamLength / 2, 0, 0), steel);
  beam.position.set(sample.x, beamY, sample.z);
  beam.rotation.y = yaw;
  beam.castShadow = true;
  group.add(beam);

  // 横幅立在横梁上面,正反两面都有字。
  const bannerMaterial = new MeshStandardMaterial({
    map: tiledTexture(bannerPixels(), BANNER_TEX_WIDTH, BANNER_TEX_HEIGHT),
    roughness: 0.7,
  });
  for (const facing of [0, Math.PI]) {
    const banner = new Mesh(new PlaneGeometry(BANNER_WIDTH, BANNER_WIDTH / 8), bannerMaterial);
    banner.name = 'start-banner';
    banner.rotation.y = yaw + facing;
    const lift = facing === 0 ? 0.03 : -0.03;
    banner.position.set(
      sample.x + sample.tangentX * lift,
      beamY + GANTRY_BEAM / 2 + BANNER_WIDTH / 16,
      sample.z + sample.tangentZ * lift,
    );
    banner.castShadow = true;
    group.add(banner);
  }

  // 灯箱挂在横梁下面,正面朝着发车格(负的切线方向)。
  const panelWidth = LAMP_SPACING * (START_LAMP_COUNT - 1) + 1.1;
  const panelY = beamY - GANTRY_BEAM / 2 - 0.45;
  const panel = new Mesh(
    new BoxGeometry(panelWidth, 0.9, 0.3),
    new MeshStandardMaterial({ color: 0x0c0d0f, roughness: 0.7 }),
  );
  panel.position.set(sample.x, panelY, sample.z);
  panel.rotation.y = yaw;
  group.add(panel);

  const lamps: MeshStandardMaterial[] = [];
  const lampGeometry = new SphereGeometry(LAMP_RADIUS, 12, 8);
  for (let i = 0; i < START_LAMP_COUNT; i++) {
    const across = (i - (START_LAMP_COUNT - 1) / 2) * LAMP_SPACING;
    const material = new MeshStandardMaterial({
      color: LAMP_OFF,
      emissive: LAMP_ON,
      emissiveIntensity: 0,
      roughness: 0.3,
    });
    const lamp = new Mesh(lampGeometry, material);
    lamp.position.set(
      sample.x - sample.tangentZ * across - sample.tangentX * 0.17,
      panelY,
      sample.z + sample.tangentX * across - sample.tangentZ * 0.17,
    );
    group.add(lamp);
    lamps.push(material);
  }
  group.userData['lamps'] = lamps;
  return group;
}

/** 起跑灯的材质,按从左到右的顺序。没有龙门架(平地场)时是空数组。 */
export function findStartLamps(root: Group | null): MeshStandardMaterial[] {
  const gantry = root?.getObjectByName('start-gantry');
  const lamps: unknown = gantry?.userData['lamps'];
  return Array.isArray(lamps) ? (lamps as MeshStandardMaterial[]) : [];
}

/**
 * 倒计时还剩 `remaining` 秒(共 `total` 秒)时该亮几盏。
 *
 * 和真实的发车程序一样:灯一盏一盏亮起来,全亮之后**一起灭**就是发车。
 * 所以倒计时走完(`remaining` ≤ 0)返回 0,不是 5。
 */
export function startLampsLit(remaining: number, total: number): number {
  if (remaining <= 0 || total <= 0) {
    return 0;
  }
  const elapsed = Math.min(1, Math.max(0, 1 - remaining / total));
  return Math.min(START_LAMP_COUNT, Math.floor(elapsed * START_LAMP_COUNT) + 1);
}

/** 点亮前 `lit` 盏。每步调用,不分配。 */
export function setStartLamps(lamps: readonly MeshStandardMaterial[], lit: number): void {
  for (let i = 0; i < lamps.length; i++) {
    const lamp = lamps[i];
    if (lamp !== undefined) {
      // 亮度给到 bloom 阈值以上,灯才会有一圈光晕。
      lamp.emissiveIntensity = i < lit ? 4 : 0;
    }
  }
}

/** 夜赛:看台顶棚前沿一排投光灯、顶棚底下照观众的灯、维修楼檐口的灯。 */
export function startLamps(course: Course, pit: PitLane | null): Lamp[] {
  const lamps: Lamp[] = [];
  const samples = course.layout.samples;
  const add = (row: number, lateral: number, up: number, power: number): void => {
    const s = samples[((row % samples.length) + samples.length) % samples.length];
    if (s === undefined) return;
    const x = s.x - s.tangentZ * lateral;
    const z = s.z + s.tangentX * lateral;
    lamps.push({ x, y: course.groundHeightAt(x, z) + up, z, power });
  };
  const every = Math.max(1, Math.round(11 / course.layout.spacing));
  const base = course.outerHalfWidth + STAND_SETBACK;
  const last = Math.round(STAND_AFTER / course.layout.spacing);
  for (let row = -Math.round(STAND_BEFORE / course.layout.spacing) + 1; row < last; row += every) {
    add(row, -(base + ROOF_FRONT + 0.1), STAND_ROOF + 0.95, 4);
    add(row, -(base + UPPER_OUT + 4), STAND_ROOF + 0.3, 0.9);
  }
  if (pit !== null) {
    // 维修楼屋檐前沿的灯,照维修道。
    const span = (((pit.wallEndRow - pit.wallStartRow) % pit.rowCount) + pit.rowCount) % pit.rowCount;
    for (let i = 1; i < span; i += every) add(pit.wallStartRow + i, pit.lateralMax - 0.2, 7.4, 1.6);
  }
  return lamps;
}

export function createStartFacilities(course: Course, palette: Palette, pit: PitLane | null): Group {
  const group = new Group();
  group.name = 'start-facilities';
  group.add(createGrandstand(course, palette));
  group.add(createGantry(course));
  if (pit !== null) group.add(createPitBuilding(course, pit, palette.themeName));
  return group;
}
