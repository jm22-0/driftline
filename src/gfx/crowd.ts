import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DataTexture,
  DoubleSide,
  Group,
  InstancedMesh,
  LatheGeometry,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  SRGBColorSpace,
  SphereGeometry,
  Vector2,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Course } from '../game/course';
import { pitRowIndex, type PitLane } from '../game/pitLane';
import { castWith } from './detail';
import { CROWD_MOTION_GLSL, movingShadow, SCENE_MOTION } from './sceneMotion';
import { SignCanvas, textWidth } from './signText';
import type { SurroundingsPlan } from './surroundings';
import { WEAR_GLSL } from './wearGlsl';
import { MARSHAL_FLOOR, MARSHAL_OFFSET, type SideRun, planTrackside } from './trackside';

/*
 * 赛道边的人气:弯道外侧的观众、围栏上的广告围挡、观众区的帐篷和旗杆。
 *
 * 空荡荡的赛道再写实也像「模型场景」—— 真实赛事照片里,弯道外侧永远挤着人、
 * 挂满彩色围挡。这些全部是装饰:不进物理、不消耗世界 RNG(位置走整数哈希),
 * 所以同 seed 的赛道和回放逐位不变。
 */

export function hash01(a: number, b: number, c: number): number {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + Math.imul(c | 0, 1274126177)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** 弯道有多急才值得站人(1/m)。半径 450 米以内。 */
const CORNER_KAPPA = 1 / 450;
/** 观众站位:离路肩外缘多远(米)。围栏在 +0.42,留出一条巡道。 */
const CROWD_NEAR = 3.5;
const CROWD_DEPTH = 6;
/** 每平方米站多少人。真实弯道看台外的草坡大约 1 人 / 2 m²。 */
const CROWD_DENSITY = 0.55;
const MAX_PEOPLE = 6000;
/*
 * 阶梯看台:围挡顶在墙顶上方约 2 米,站在平地上的人会被整个挡住(第一版就是
 * 这样,数据里有两千多人,画面上一个都看不到)。真实弯道的观众都在土坡或
 * 脚手架看台上,一级比一级高。
 */
const STAND_STEPS = 4;
function standStepTop(step: number): number {
  return 1.6 + step * 0.55;
}
const BOARD_LENGTH = 5.6;
const BOARD_HEIGHT = 0.9;
/** 围挡挂在墙顶上方、拦网下部的赛道一侧。 */
const BOARD_OUT = 0.38;
const WALL_TOP = 1.08;

export interface CrowdSpot {
  x: number;
  z: number;
  /** 站立面相对地面的抬高(米):站在看台第几级。 */
  lift: number;
  yaw: number;
  tint: number;
  height: number;
}

export interface CrowdPlan {
  people: CrowdSpot[];
  /** 阶梯看台:每段一个,沿赛道一个采样间距长。 */
  stands: { x: number; z: number; yaw: number; length: number }[];
  /** 广告围挡:中心、朝向(法线朝赛道)、图案编号。 */
  boards: { x: number; y: number; z: number; yaw: number; design: number }[];
  tents: { x: number; z: number; yaw: number; tint: number }[];
  flags: { x: number; z: number; tint: number }[];
  /** 观众区的圆形占位,给树让路。 */
  zones: { x: number; z: number; r: number }[];
  /** 岗亭里的裁判:每个岗亭一到两个人,站在平台上。 */
  marshals: CrowdSpot[];
  /** 左、右两侧哪几行挂了围挡或者有人,后面要立防护网。 */
  lined: readonly [Uint8Array, Uint8Array];
}

/** 每个采样点的有符号曲率(左转为正)。 */
function curvatures(course: Course): Float32Array {
  const s = course.layout.samples;
  const n = s.length;
  const out = new Float32Array(n);
  const reach = Math.max(1, Math.round(12 / course.layout.spacing));
  for (let i = 0; i < n; i++) {
    const a = s[(i - reach + n) % n];
    const b = s[(i + reach) % n];
    if (a === undefined || b === undefined) continue;
    const cross = a.tangentX * b.tangentZ - a.tangentZ * b.tangentX;
    const dot = a.tangentX * b.tangentX + a.tangentZ * b.tangentZ;
    out[i] = Math.atan2(cross, dot) / (2 * reach * course.layout.spacing);
  }
  return out;
}

export function planCrowd(course: Course, pit: PitLane | null, buildings: SurroundingsPlan): CrowdPlan {
  const samples = course.layout.samples;
  const n = samples.length;
  const kappa = curvatures(course);
  const plan: CrowdPlan = { people: [], stands: [], boards: [], tents: [], flags: [], zones: [], marshals: [], lined: [new Uint8Array(n), new Uint8Array(n)] };
  const blockers = [...buildings.offices, ...buildings.sheds, ...buildings.paddock, ...buildings.trucks];
  const blocked = (x: number, z: number): boolean => {
    for (const b of blockers) if (Math.hypot(b.x - x, b.z - z) < Math.hypot(b.w, b.d) / 2 + 3) return true;
    return false;
  };
  const spacing = course.layout.spacing;
  const every = (metres: number): number => Math.max(1, Math.round(metres / spacing));
  // 弯道外侧的大广告牌和看台归 `trackside.ts`。两套都摆的话牌子叠牌子,字被切断。
  const fixed = planTrackside(course, pit);
  const taken = (runs: readonly SideRun[], row: number, side: number): boolean =>
    runs.some((run) => run.side === side && (((row - run.from) % n) + n) % n <= run.to - run.from);
  const seats: { row: number; edge: number; count: number; nx: number; nz: number; yaw: number }[] = [];

  for (let row = 0; row < n; row++) {
    const s = samples[row];
    const k = kappa[row] ?? 0;
    if (s === undefined) continue;
    const corner = Math.abs(k) > CORNER_KAPPA;
    // 起跑直道两侧也挂围挡:发车区是镜头最多的地方。
    const nearStart = Math.min(row, n - row) * spacing < 160;
    /*
     * 直道上也按 150 米一段随机开放观众区:这里的程序化赛道弯都很缓,只认
     * 急弯的话整圈只有两三处有人,开起来依然空荡。
     */
    const segment = Math.floor((row * spacing) / 150);
    const segmentOpen = hash01(segment, 0, 11) < 0.45;
    if (!corner && !nearStart && !segmentOpen) continue;
    // 弯道外侧:曲率左转为正,外侧就是右侧(lateral 负)。lateral 正方向 = (−tz, tx)。
    const segmentSide = hash01(segment, 1, 11) < 0.5 ? -1 : 1;
    const outside = corner ? (k > 0 ? -1 : 1) : segmentSide;
    for (const side of nearStart ? [-1, 1] : [outside]) {
      if (side === 1 && pit !== null && pitRowIndex(pit, row) >= 0) continue;
      const edge = course.edgeAt(row, side);
      const nx = -s.tangentZ * side;
      const nz = s.tangentX * side;
      const yawToTrack = Math.atan2(-nx, -nz);
      plan.lined[side < 0 ? 0 : 1][row] = 1;

      // 围挡:每块板长 5.6 米,大约每块一个采样间距的整数倍。
      const boardEvery = Math.max(1, Math.round(BOARD_LENGTH / spacing));
      if (row % boardEvery === 0 && !taken(fixed.hoardings, row, side)) {
        const bx = s.x + nx * (edge + BOARD_OUT);
        const bz = s.z + nz * (edge + BOARD_OUT);
        const by = course.groundHeightAt(s.x + nx * edge, s.z + nz * edge) + WALL_TOP + 0.05 + BOARD_HEIGHT / 2;
        // 真赛场是一家包下连着的一段,不是一块一家地轮。包多长不一样,偶尔夹一块别家的。
        const slot = Math.floor(row / boardEvery);
        const lease = Math.floor((slot + 3 * hash01(Math.floor(slot / 9), side, 11)) / 5);
        const odd = hash01(slot, side, 12) < 0.12;
        plan.boards.push({ x: bx, y: by, z: bz, yaw: yawToTrack, design: Math.floor(hash01(odd ? row : lease, side, odd ? 7 : 13) * BOARD_DESIGNS.length) });
      }

      // 观众:沿弧长 spacing、深 CROWD_DEPTH 的一条带里随机撒点。
      const zoneMid = edge + CROWD_NEAR + CROWD_DEPTH / 2;
      const zx = s.x + nx * zoneMid;
      const zz = s.z + nz * zoneMid;
      if (blocked(zx, zz) || taken(fixed.stands, row, side)) continue;
      if (row % every(12) === 0) plan.zones.push({ x: zx, z: zz, r: CROWD_DEPTH });
      plan.stands.push({ x: zx, z: zz, yaw: yawToTrack, length: spacing + 0.4 });
      const count = Math.round(
        spacing * CROWD_DEPTH * CROWD_DENSITY * (corner ? Math.min(1.6, Math.abs(k) / CORNER_KAPPA) : 0.7),
      );
      seats.push({ row, edge, count, nx, nz, yaw: yawToTrack });
      // 观众区后面的帐篷与旗杆。
      if (row % every(54) === 0) {
        const d = edge + CROWD_NEAR + CROWD_DEPTH + 4;
        const tx = s.x + nx * d;
        const tz = s.z + nz * d;
        if (!blocked(tx, tz)) {
          plan.tents.push({ x: tx, z: tz, yaw: yawToTrack, tint: hash01(row, side, 8) });
          plan.zones.push({ x: tx, z: tz, r: 5 });
        }
      }
      if (row % every(30) === every(12)) {
        const d = edge + CROWD_NEAR + CROWD_DEPTH * hash01(row, 3, 9);
        plan.flags.push({ x: s.x + nx * d, z: s.z + nz * d, tint: hash01(row, side, 10) });
      }
    }
  }

  // 人数有上限(实例多了画不动)。按比例摊到全场:先到先得的话后半圈的看台全是空的。
  const wanted = seats.reduce((sum, seat) => sum + seat.count, 0);
  const share = Math.min(1, MAX_PEOPLE / Math.max(1, wanted));
  let owed = 0;
  for (const { row, edge, count, nx, nz, yaw } of seats) {
    const s = samples[row];
    if (s === undefined) continue;
    owed += count * share;
    for (let i = 0; owed >= 1; i++, owed--) {
      const along = (hash01(row, i, 1) - 0.5) * spacing;
      // 越靠围栏越密:前排挤、后排稀。
      // 落在某一级台阶的中间,站立面高度跟着那一级走。
      const step = Math.min(STAND_STEPS - 1, Math.floor(Math.pow(hash01(row, i, 2), 1.3) * STAND_STEPS));
      const depth = CROWD_NEAR + (step + 0.3 + 0.4 * hash01(row, i, 6)) * (CROWD_DEPTH / STAND_STEPS);
      plan.people.push({
        x: s.x + s.tangentX * along + nx * (edge + depth),
        z: s.z + s.tangentZ * along + nz * (edge + depth),
        lift: standStepTop(step),
        yaw: yaw + (hash01(row, i, 3) - 0.5) * 1.2,
        tint: hash01(row, i, 4),
        height: 0.92 + 0.16 * hash01(row, i, 5),
      });
    }
  }
  for (const post of fixed.marshals) {
    const s = samples[post.row];
    if (s === undefined) continue;
    const d = post.side * (course.edgeAt(post.row, post.side) + MARSHAL_OFFSET);
    const facing = Math.atan2(post.side * s.tangentZ, -post.side * s.tangentX);
    for (let i = 0; i < 2; i++) {
      const along = (i - 0.5) * 0.8;
      plan.marshals.push({
        x: s.x - s.tangentZ * d + s.tangentX * along,
        z: s.z + s.tangentX * d + s.tangentZ * along,
        lift: MARSHAL_FLOOR,
        yaw: facing + (hash01(post.row, i, 91) - 0.5) * 1.4,
        tint: 0,
        height: 0.98 + 0.08 * hash01(post.row, i, 92),
      });
    }
  }
  return plan;
}

/** 观众衣服颜色:大多是暗色/白色,少量车队色。全是鲜艳色反而像玩具。 */
const SHIRTS: readonly (readonly [number, number, number])[] = [
  [0.85, 0.85, 0.85],
  [0.08, 0.08, 0.09],
  [0.15, 0.2, 0.35],
  [0.5, 0.08, 0.07],
  [0.6, 0.55, 0.45],
  [0.25, 0.3, 0.22],
  [0.75, 0.45, 0.1],
  [0.2, 0.2, 0.22],
];
const FLAG_COLORS: readonly (readonly [number, number, number])[] = [
  [0.7, 0.06, 0.05],
  [0.9, 0.75, 0.1],
  [0.05, 0.25, 0.6],
  [0.9, 0.9, 0.9],
  [0.1, 0.45, 0.2],
  [0.95, 0.4, 0.05],
];

export function pick<T>(list: readonly T[], t: number): T {
  return list[Math.min(list.length - 1, Math.floor(t * list.length))] as T;
}

function paint(g: BufferGeometry, c: readonly [number, number, number]): BufferGeometry {
  const out = g.index === null ? g : g.toNonIndexed();
  const count = out.getAttribute('position').count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) colors.set(c, i * 3);
  out.setAttribute('color', new BufferAttribute(colors, 3));
  out.deleteAttribute('uv');
  return out;
}

/** 顶点属于身体哪一部分。着色器按它决定吃不吃实例色(见 `applyPersonColors`)。 */
const SKIN = 0;
const SHIRT = 1;
const TROUSERS = 2;
const HAIR = 3;

/** 一段肢体:从 a 到 b 的细锥台,4 边、不封口。 */
export function limb(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  ra: number,
  rb: number,
): BufferGeometry {
  const dir = new Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const g = new CylinderGeometry(rb, ra, dir.length(), 4, 1, true);
  g.applyQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), dir.normalize()));
  g.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
  return g;
}

export function zoned(g: BufferGeometry, zone: (x: number, y: number, z: number) => number): BufferGeometry {
  const position = g.getAttribute('position');
  const zones = new Float32Array(position.count);
  for (let i = 0; i < position.count; i++) zones[i] = zone(position.getX(i), position.getY(i), position.getZ(i));
  g.setAttribute('zone', new BufferAttribute(zones, 1));
  g.deleteAttribute('uv');
  return g;
}

/**
 * 一个站着的人,高 ~1.75 米:肩、腰、两腿、两臂、脖子、头发。
 *
 * 原来是「一块方砖当腿、一块方砖当身子、一个球当头」,围栏后面几米就读成积木。
 * 保留索引(顶点共用),约 130 个顶点 —— 比原来展开成三角的方砖版还少。
 *
 * `cheer`:双臂举过头顶。几千人全垂着手像在排队。
 */
export function personGeometry(cheer: boolean): BufferGeometry {
  // 躯干:肩宽腰窄的旋转体,前后压扁。
  const profile: [number, number][] = [
    [0.15, 0.78],
    [0.155, 0.95],
    [0.2, 1.24],
    [0.185, 1.36],
    [0.07, 1.42],
    [0.05, 1.5],
  ];
  const torso = new LatheGeometry(
    profile.map(([x, y]) => new Vector2(x, y)),
    7,
  );
  torso.scale(1.08, 1, 0.62);
  const head = new SphereGeometry(0.105, 8, 6);
  head.scale(0.88, 1.15, 1);
  head.translate(0, 1.58, 0.01);
  const parts = [
    zoned(torso, (_x, y) => (y > 1.4 ? SKIN : SHIRT)),
    // 头顶和后脑是头发,脸朝 +Z(赛道)。
    zoned(head, (_x, y, z) => (y > 1.64 || (z < -0.02 && y > 1.54) ? HAIR : SKIN)),
  ];
  for (const side of [-1, 1]) {
    parts.push(zoned(limb([side * 0.085, 0, 0.01], [side * 0.08, 0.84, 0], 0.055, 0.085), () => TROUSERS));
    const shoulder: [number, number, number] = [side * 0.2, 1.33, 0];
    const elbow: [number, number, number] = cheer ? [side * 0.3, 1.52, 0.04] : [side * 0.25, 1.07, 0.02];
    const hand: [number, number, number] = cheer ? [side * 0.24, 1.86, 0.06] : [side * 0.2, 0.86, 0.13];
    parts.push(zoned(limb(shoulder, elbow, 0.055, 0.045), () => SHIRT));
    parts.push(zoned(limb(elbow, hand, 0.038, 0.032), () => SKIN));
  }
  return mergeGeometries(parts) ?? new BufferGeometry();
}

/**
 * 实例色只染衣服。
 *
 * three 默认把实例色乘到所有顶点上 —— 穿黑衣服的人连脸都是黑的,看台上一片黑球。
 * 肤色、裤子、发色按实例编号另取,不多占实例属性。
 */
function applyPersonColors(material: MeshStandardMaterial, wave: number): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms['uCrowdTime'] = SCENE_MOTION.time;
    shader.uniforms['uCrowdFocus'] = SCENE_MOTION.focus;
    shader.uniforms['uCrowdWave'] = { value: wave };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute float zone;\nuniform float uCrowdTime;\nuniform float uCrowdWave;\nuniform vec3 uCrowdFocus;',
      )
      .replace('#include <begin_vertex>', `#include <begin_vertex>${CROWD_MOTION_GLSL}`)
      .replace(
        '#include <color_vertex>',
        `#include <color_vertex>
#ifdef USE_INSTANCING_COLOR
{
  float who = float(gl_InstanceID);
  float h1 = fract(who * 0.6180340 + 0.13);
  float h2 = fract(who * 0.7548777 + 0.37);
  float h3 = fract(who * 0.5698403 + 0.71);
  if (zone < 0.5) vColor.rgb = mix(vec3(0.14, 0.075, 0.045), vec3(0.56, 0.36, 0.26), sqrt(h1));
  else if (zone > 2.5) vColor.rgb = h2 < 0.2 ? instanceColor.rgb : mix(vec3(0.015, 0.012, 0.01), vec3(0.22, 0.14, 0.07), h2 * h2);
  else if (zone > 1.5) vColor.rgb = h3 < 0.45 ? vec3(0.045, 0.065, 0.12) : mix(vec3(0.03), vec3(0.3, 0.26, 0.2), h3 * h3);
}
#endif`,
      );
  };
  material.customProgramCacheKey = () => 'driftline-crowd-person';
}

const BOARD_TEX_WIDTH = 512;
const BOARD_TEX_ROW = 80;

/**
 * 十二种围挡。**名字全是编的**(赛车通用词),不放任何真实品牌 —— 商标不是我们的。
 * 颜色压过饱和度:户外喷绘会晒褪色,纯色在 bloom 下还会发光。
 */
export const BOARD_DESIGNS: readonly {
  text: string;
  background: readonly [number, number, number];
  ink: readonly [number, number, number];
  accent: readonly [number, number, number];
}[] = [
  { text: 'DRIFTLINE', background: [172, 32, 28], ink: [232, 230, 224], accent: [40, 14, 14] },
  { text: 'SLIPSTREAM', background: [24, 44, 104], ink: [232, 230, 224], accent: [216, 170, 38] },
  { text: 'APEX', background: [26, 27, 30], ink: [224, 96, 30], accent: [200, 200, 196] },
  { text: 'TRACTION', background: [222, 221, 214], ink: [26, 98, 60], accent: [26, 98, 60] },
  { text: 'HAIRPIN', background: [214, 170, 36], ink: [24, 24, 26], accent: [24, 24, 26] },
  { text: 'CHICANE', background: [34, 124, 164], ink: [234, 234, 230], accent: [18, 52, 84] },
  { text: 'PIT STOP', background: [104, 28, 82], ink: [234, 232, 228], accent: [220, 120, 40] },
  { text: 'GRIDLINE', background: [218, 217, 210], ink: [176, 34, 28], accent: [30, 32, 38] },
  { text: 'REDLINE', background: [30, 31, 34], ink: [214, 44, 34], accent: [214, 44, 34] },
  { text: 'PADDOCK', background: [38, 84, 58], ink: [230, 226, 206], accent: [206, 176, 92] },
  { text: 'FULL TANK', background: [226, 112, 34], ink: [240, 238, 232], accent: [60, 24, 12] },
  { text: 'OUTLAP', background: [224, 224, 220], ink: [28, 44, 96], accent: [60, 148, 190] },
];

/** 围挡图集:每行一种,字 + 标志 + 速度斜条。导出给单测。 */
export function boardPixels(): Uint8Array {
  const w = BOARD_TEX_WIDTH;
  const h = BOARD_TEX_ROW;
  const data = new Uint8Array(w * h * BOARD_DESIGNS.length * 4);
  BOARD_DESIGNS.forEach((design, index) => {
    const c = new SignCanvas(data, w, 0, index * h, w, h);
    c.fill(design.background, () => 1);
    // 底边一条细色带。
    c.fill(design.accent, (_x, y) => Math.min(y - 7, 12 - y) + 0.5, { y0: 5, y1: 14 });

    const size = 34;
    const tw = textWidth(design.text, size);
    const left = Math.max(92, (w - tw) / 2 + 10);
    const mid = h / 2 + 4;
    c.text(design.text, left, mid - size / 2, size, 0.2, design.ink);

    // 左边的标志:三种几何图形轮着用,互相错开配色。
    const ex = 48;
    const kind = index % 3;
    const emblem = { x0: ex - 24, x1: ex + 24, y0: mid - 24, y1: mid + 24 };
    c.fill(design.ink, (x, y) => {
      const dx = x - ex;
      const dy = y - mid;
      const radius = Math.hypot(dx, dy);
      if (kind === 0) return Math.min(20 - radius, radius - 13) + 0.5;
      if (kind === 1) return Math.min(18 - Math.abs(dy), 3.4 - Math.abs(((dx + Math.abs(dy) * 0.7 + 60) % 13) - 6.5), 22 - Math.abs(dx)) + 0.5;
      return Math.min(20 - Math.abs(dx) - Math.abs(dy) * 0.9, 20) + 0.5;
    }, emblem);
    if (kind !== 1) c.fill(design.accent, (x, y) => 7 - Math.hypot(x - ex, y - mid) + 0.5, emblem);

    // 右边的速度斜条:越往右越细。字长的那几块放不下就不画。
    if (left + tw < w - 92) {
      for (let k = 0; k < 3; k++) {
        const half = 6.5 - k * 1.8;
        const sx = w - 74 + k * 20;
        c.fill(
          k === 0 ? design.ink : design.accent,
          (x, y) => Math.min(half - Math.abs(x - sx - (y - mid) * 0.45), 17 - Math.abs(y - mid)) + 0.5,
          { x0: sx - half - 11, x1: sx + half + 11, y0: mid - 20, y1: mid + 20 },
        );
      }
    }
    // 布边折线、四角的扣眼、底下溅上去的灰。没有这点旧,板子像刚打印出来贴上去的。
    c.fill([20, 20, 22], (x, y) => 0.5 * (2.2 - Math.min(x, y, w - x, h - y)));
    for (const [gx, gy] of [[9, 20], [9, h - 9], [w - 9, 20], [w - 9, h - 9]] as const) {
      c.fill([150, 150, 148], (x, y) => 2.6 - Math.hypot(x - gx, y - gy), { x0: gx - 4, x1: gx + 4, y0: gy - 4, y1: gy + 4 });
    }
    const streaks = Float64Array.from({ length: w }, (_, x) => hash01(Math.floor(x / 9), index, 71) * 0.6 + hash01(Math.floor(x / 31), index, 72) * 0.4);
    c.fill([112, 100, 84], (x, y) => 0.42 * (streaks[Math.floor(x)] as number) * Math.max(0, 1 - y / 38), { y1: 39 });
  });
  return data;
}

function boardTexture(): DataTexture {
  const t = new DataTexture(boardPixels(), BOARD_TEX_WIDTH, BOARD_TEX_ROW * BOARD_DESIGNS.length);
  t.colorSpace = SRGBColorSpace;
  t.generateMipmaps = true;
  t.minFilter = LinearMipmapLinearFilter;
  // DataTexture 默认是最近邻放大 —— 近处的锯齿方块就是这么来的。
  t.magFilter = LinearFilter;
  // 围挡几乎总是斜着看,没有各向异性字会糊成一条。
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

/** 旗面怎么飘,身体和影子共用。 */
const FLAG_MOTION_GLSL = /* glsl */ `
#ifdef USE_INSTANCING
{
  float out01 = max(transformed.x - 0.04, 0.0) / 1.5;
  float phase = uCrowdTime * 7.0 - transformed.x * 4.2 + instanceMatrix[3].x;
  transformed.z += sin(phase) * 0.2 * out01;
  transformed.y -= 0.16 * out01 * out01 + cos(phase * 0.7) * 0.05 * out01;
}
#endif`;

/**
 * 观众站的土台:真实赛道的弯道外多是一级级的草坡,拿混凝土块或枕木挡边,踩得露出泥。
 * 原来是一整块光板灰台子,人像站在积木上。`turf`:各地草皮的反照率。
 */
function terraceMaterial(turf: readonly [number, number, number]): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ roughness: 0.95, metalness: 0 });
  material.onBeforeCompile = (shader) => {
    shader.uniforms['terraceTurf'] = { value: new Color(...turf) };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTerraceAt;\nvarying vec3 vTerraceLocal;\nvarying vec3 vTerraceFace;\nvarying float vTerraceLong;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vTerraceAt = (modelMatrix * instanceMatrix * vec4(position, 1.0)).xyz;
        vTerraceLong = length(instanceMatrix[0].xyz);
        vTerraceLocal = position;
        vTerraceFace = normal;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform vec3 terraceTurf;
varying vec3 vTerraceAt;
varying vec3 vTerraceLocal;
varying vec3 vTerraceFace;
varying float vTerraceLong;
${WEAR_GLSL}`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  vec2 at = vTerraceAt.xz;
  float px = length(fwidth(at));
  vec3 concrete = vec3(0.3, 0.29, 0.265) * (0.72 + 0.4 * wearNoise(vec2(dot(at, vec2(0.7, 0.71)) * 1.9, vTerraceAt.y * 2.5)));
  if (vTerraceFace.y > 0.5) {
    // 每级前沿 18 厘米是挡边块的顶面,后面是踩秃了一半的草。
    float back = fract((${(CROWD_DEPTH / 2).toFixed(1)} - vTerraceLocal.z) / ${(CROWD_DEPTH / STAND_STEPS).toFixed(2)}) * ${(CROWD_DEPTH / STAND_STEPS).toFixed(2)};
    float worn = smoothstep(0.38, 0.66, wearNoise(at * 0.9) * 0.6 + wearNoise(at * 3.7 + 5.0) * 0.4);
    float fine = 0.7 + 0.6 * mix(wearNoise(at * 21.0), 0.5, smoothstep(0.03, 0.12, px));
    vec3 mud = mix(vec3(0.115, 0.09, 0.062), terraceTurf, 0.25);
    diffuseColor.rgb = mix(terraceTurf, mud, worn) * fine;
    diffuseColor.rgb = mix(concrete, diffuseColor.rgb, smoothstep(0.17, 0.2, back));
  } else {
    diffuseColor.rgb = concrete;
    // 一块块一米二长的挡边,接缝和底下渗出来的水渍。
    if (abs(vTerraceFace.z) > 0.5) diffuseColor.rgb *= 1.0 - 0.6 * thinMark((fract(vTerraceLocal.x * vTerraceLong / 1.2) - 0.5) * 1.2, 0.015);
    diffuseColor.rgb *= 0.62 + 0.38 * smoothstep(0.25, 0.7, wearNoise(vec2(dot(at, vec2(0.7, 0.71)) * 5.0, vTerraceAt.y * 0.7)));
  }
}`,
      );
  };
  return material;
}

/** 台子最高一级背后的扶手:立柱一段两根,横杆两道。 */
function terraceRail(length: number): BufferGeometry {
  const top = standStepTop(STAND_STEPS - 1);
  const parts: BufferGeometry[] = [];
  for (const h of [0.55, 1.05]) parts.push(new BoxGeometry(1, 0.045, 0.045).translate(0, top + h, -CROWD_DEPTH / 2 + 0.06));
  for (const x of [-0.25, 0.25]) parts.push(new BoxGeometry(0.05 / length, 1.05, 0.05).translate(x, top + 0.525, -CROWD_DEPTH / 2 + 0.06));
  return mergeGeometries(parts) ?? new BufferGeometry();
}

/**
 * 赛场边的尖顶帐篷:顶往里收成弧,檐口垂一圈带色边的布,背着赛道那面有围布,里面一张长桌。
 * 原来是一个四棱锥架在四根棍上,离近了像纸折的。
 */
function tentParts(): BufferGeometry[] {
  const half = 1.7;
  const eave = 2.25;
  const roof = new ConeGeometry(half * Math.SQRT2, 1, 4, 7, true).toNonIndexed();
  roof.rotateY(Math.PI / 4);
  const at = roof.getAttribute('position');
  for (let i = 0; i < at.count; i++) {
    const up01 = at.getY(i) + 0.5;
    at.setY(i, eave + 1.25 * (0.45 * up01 + 0.55 * up01 ** 3));
  }
  roof.computeVertexNormals();
  const parts = [paint(roof, [1, 1, 1])];
  for (let k = 0; k < 4; k++) {
    const turn = (g: BufferGeometry): BufferGeometry => g.rotateY((k * Math.PI) / 2);
    parts.push(paint(turn(new PlaneGeometry(half * 2, 0.24).toNonIndexed().translate(0, eave - 0.12, half)), [0.94, 0.94, 0.94]));
    parts.push(paint(turn(new PlaneGeometry(half * 2, 0.05).toNonIndexed().translate(0, eave - 0.265, half)), [0.16, 0.17, 0.2]));
    parts.push(paint(new CylinderGeometry(0.035, 0.035, eave, 6).toNonIndexed().translate(k < 2 ? half : -half, eave / 2, k % 2 === 0 ? half : -half), [0.5, 0.5, 0.52]));
    // 脚上压的配重。
    parts.push(paint(new BoxGeometry(0.34, 0.16, 0.34).toNonIndexed().translate(k < 2 ? half : -half, 0.08, k % 2 === 0 ? half : -half), [0.05, 0.05, 0.055]));
  }
  // 局部 +Z 朝赛道,围布在背面,带几道垂褶。
  const wall = new PlaneGeometry(half * 2, eave - 0.1, 24, 1).toNonIndexed();
  const w = wall.getAttribute('position');
  for (let i = 0; i < w.count; i++) w.setZ(i, 0.035 * Math.sin(w.getX(i) * 11));
  wall.computeVertexNormals();
  parts.push(paint(wall.translate(0, eave / 2, -half + 0.03), [0.86, 0.86, 0.86]));
  parts.push(paint(new BoxGeometry(2.3, 0.72, 0.6).toNonIndexed().translate(0, 0.38, 0.5), [0.1, 0.11, 0.14]));
  parts.push(paint(new BoxGeometry(2.4, 0.03, 0.7).toNonIndexed().translate(0, 0.755, 0.5), [0.7, 0.7, 0.7]));
  return parts;
}

export function createCrowd(course: Course, plan: CrowdPlan, turf: readonly [number, number, number] = [0.06, 0.075, 0.03]): Group {
  const group = new Group();
  group.name = 'crowd';
  // 真显卡上换成精细人物(`fans.ts`)时要用。
  group.userData['people'] = plan.people;
  const m = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const p = new Vector3();
  const sc = new Vector3();
  const col = new Color();

  if (plan.people.length > 0) {
    const cheering = plan.people.map((_, i) => hash01(i, 5, 77) < 0.3);
    for (const cheer of [false, true]) {
      const spots = plan.people.filter((_, i) => cheering[i] === cheer);
      if (spots.length === 0) continue;
      const material = new MeshStandardMaterial({ roughness: 0.85, metalness: 0 });
      applyPersonColors(material, cheer ? 1 : 0.35);
      const people = new InstancedMesh(personGeometry(cheer), material, spots.length);
      people.name = cheer ? 'crowd-people-cheer' : 'crowd-people';
      spots.forEach((s, i) => {
        p.set(s.x, course.groundHeightAt(s.x, s.z) + s.lift, s.z);
        q.setFromAxisAngle(up, s.yaw);
        // 胖瘦也有差别,只差身高的话还是一个模子。
        const girth = 0.92 + 0.26 * hash01(i, cheer ? 1 : 0, 78);
        sc.set(girth, s.height, girth);
        m.compose(p, q, sc);
        people.setMatrixAt(i, m);
        const c = pick(SHIRTS, s.tint);
        const fade = 0.8 + 0.35 * hash01(i, cheer ? 1 : 0, 79);
        people.setColorAt(i, col.setRGB(c[0] * fade, c[1] * fade, c[2] * fade));
      });
      people.castShadow = true;
      // 两种姿势跳的幅度不一样,`wave` 写死在各自的着色器里。
      const wave = cheer ? '1.0' : '0.35';
      people.customDepthMaterial = movingShadow(`person-${wave}`, `const float uCrowdWave = ${wave};`, CROWD_MOTION_GLSL);
      castWith(people, null, 1);
      people.receiveShadow = true;
      people.computeBoundingSphere();
      group.add(people);
    }
  }

  if (plan.marshals.length > 0) {
    const material = new MeshStandardMaterial({ roughness: 0.8, metalness: 0 });
    applyPersonColors(material, 0);
    const marshals = new InstancedMesh(personGeometry(false), material, plan.marshals.length);
    marshals.name = 'marshals';
    plan.marshals.forEach((s, i) => {
      p.set(s.x, course.groundHeightAt(s.x, s.z) + s.lift, s.z);
      q.setFromAxisAngle(up, s.yaw);
      m.compose(p, q, sc.set(1, s.height, 1));
      marshals.setMatrixAt(i, m);
      // 裁判服的橙色。
      marshals.setColorAt(i, col.setRGB(0.85, 0.2, 0.02));
    });
    marshals.castShadow = true;
    marshals.computeBoundingSphere();
    group.add(marshals);
  }

  if (plan.stands.length > 0) {
    // 每段看台 = STAND_STEPS 级实心台阶;一个 InstancedMesh 画完。
    const parts: BufferGeometry[] = [];
    const tread = CROWD_DEPTH / STAND_STEPS;
    for (let k = 0; k < STAND_STEPS; k++) {
      const top = standStepTop(k);
      const b = new BoxGeometry(1, top + 1, tread);
      // 局部 +Z 朝赛道:第 0 级离赛道最近。
      b.translate(0, (top - 1) / 2, CROWD_DEPTH / 2 - (k + 0.5) * tread);
      parts.push(b);
    }
    const standGeo = mergeGeometries(parts) ?? new BufferGeometry();
    const stands = new InstancedMesh(
      standGeo,
      terraceMaterial(turf),
      plan.stands.length,
    );
    stands.name = 'crowd-stands';
    plan.stands.forEach((st, i) => {
      p.set(st.x, course.groundHeightAt(st.x, st.z), st.z);
      q.setFromAxisAngle(up, st.yaw);
      m.compose(p, q, sc.set(st.length, 1, 1));
      stands.setMatrixAt(i, m);
    });
    stands.castShadow = true;
    stands.receiveShadow = true;
    stands.computeBoundingSphere();
    group.add(stands);
    const rails = new InstancedMesh(
      terraceRail(plan.stands[0]?.length ?? 6),
      new MeshStandardMaterial({ color: new Color(0.32, 0.33, 0.34), roughness: 0.5, metalness: 0.6 }),
      plan.stands.length,
    );
    rails.name = 'crowd-rails';
    rails.instanceMatrix = stands.instanceMatrix;
    rails.receiveShadow = true;
    rails.computeBoundingSphere();
    group.add(rails);
  }

  if (plan.boards.length > 0) {
    // 每块板一张四边形,uv 指向图集里的那一格;合并成一个网格一次画完。
    const pos: number[] = [];
    const uv: number[] = [];
    for (const b of plan.boards) {
      const cx = Math.cos(b.yaw);
      const sx = Math.sin(b.yaw);
      const hl = BOARD_LENGTH / 2;
      const hh = BOARD_HEIGHT / 2;
      const v0 = b.design / BOARD_DESIGNS.length;
      const v1 = (b.design + 1) / BOARD_DESIGNS.length;
      const corners: [number, number, number, number][] = [
        [-hl, -hh, 0, v0],
        [hl, -hh, 1, v0],
        [hl, hh, 1, v1],
        [-hl, hh, 0, v1],
      ];
      for (const k of [0, 1, 2, 0, 2, 3]) {
        const [lx, ly, u, v] = corners[k] as [number, number, number, number];
        pos.push(b.x + cx * lx, b.y + ly, b.z - sx * lx);
        uv.push(u, v);
      }
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
    g.computeVertexNormals();
    const boards = new Mesh(
      g,
      new MeshStandardMaterial({ map: boardTexture(), roughness: 0.6, metalness: 0, side: DoubleSide }),
    );
    boards.name = 'crowd-boards';
    boards.receiveShadow = true;
    group.add(boards);
  }

  if (plan.tents.length > 0) {
    const tentGeo = mergeGeometries(tentParts()) ?? new BufferGeometry();
    const tents = new InstancedMesh(
      tentGeo,
      new MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0, side: DoubleSide }),
      plan.tents.length,
    );
    tents.name = 'crowd-tents';
    plan.tents.forEach((t, i) => {
      p.set(t.x, course.groundHeightAt(t.x, t.z), t.z);
      q.setFromAxisAngle(up, t.yaw);
      m.compose(p, q, sc.set(1, 1, 1));
      tents.setMatrixAt(i, m);
      const c = t.tint < 0.6 ? ([0.92, 0.92, 0.9] as const) : pick(FLAG_COLORS, (t.tint - 0.6) / 0.4);
      tents.setColorAt(i, col.setRGB(c[0], c[1], c[2]));
    });
    tents.castShadow = true;
    tents.computeBoundingSphere();
    group.add(tents);
  }

  if (plan.flags.length > 0) {
    const pole = new CylinderGeometry(0.03, 0.03, 4.5, 5);
    pole.translate(0, 2.25, 0);
    // 旗面在着色器里飘:离旗杆越远摆得越开。
    const cloth = new PlaneGeometry(1.5, 0.85, 8, 2).toNonIndexed();
    cloth.translate(0.75, 3.95, 0);
    cloth.deleteAttribute('uv');
    const flagGeo = mergeGeometries([paint(pole, [0.12, 0.12, 0.13]), paint(cloth, [1, 1, 1])]) ?? new BufferGeometry();
    const flagMaterial = new MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0, side: DoubleSide });
    flagMaterial.onBeforeCompile = (shader) => {
      shader.uniforms['uCrowdTime'] = SCENE_MOTION.time;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uCrowdTime;')
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>\n${FLAG_MOTION_GLSL}`,
        );
    };
    flagMaterial.customProgramCacheKey = () => 'driftline-crowd-flag';
    const flags = new InstancedMesh(
      flagGeo,
      flagMaterial,
      plan.flags.length,
    );
    flags.name = 'crowd-flags';
    plan.flags.forEach((f, i) => {
      p.set(f.x, course.groundHeightAt(f.x, f.z), f.z);
      // 同一阵风:朝向差不多,不会各飘各的。
      q.setFromAxisAngle(up, 0.7 + (f.tint - 0.5) * 0.5);
      m.compose(p, q, sc.set(1, 1, 1));
      flags.setMatrixAt(i, m);
      const c = pick(FLAG_COLORS, f.tint);
      flags.setColorAt(i, col.setRGB(c[0], c[1], c[2]));
    });
    flags.castShadow = true;
    flags.customDepthMaterial = movingShadow('flag', '', FLAG_MOTION_GLSL);
    flags.computeBoundingSphere();
    group.add(flags);
  }
  return group;
}
