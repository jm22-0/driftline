import { plantHash } from '../core/hash';
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  DoubleSide,
  Group,
  InstancedMesh,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  MeshStandardMaterial,
  type Object3D,
  Quaternion,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
  Vector3,
} from 'three';
import type { Steps } from '../core/steps';
import type { Course } from '../game/course';
import { paddockZones } from './paddock';
import type { PitLane } from '../game/pitLane';
import type { Palette } from './palette';
import type { SurroundingsPlan } from './surroundings';
import { createCrowd, planCrowd } from './crowd';
import { crowdSources } from './crowdSources';
import { createFences, planFences } from './fences';
import { createGrass, createTurf } from './grass';
import { cardGeometry, photoTrees, treeMaterials, type TreeName } from './photoPlants';
import { PLANTS, STAGE_CLEARING, RUNOFF } from '../game/tuning';
import { smoothstep } from '../core/mathx';
import { createGroundHit } from '../game/groundQuery';
import { meadowTint } from './groundDetail';
import { canopyOf, type WoodlandSite } from './woodland';
import { STAND_AFTER, STAND_BEFORE, STAND_DEPTH, STAND_SETBACK } from './startFacilities';
import { bridgeRow } from './trackBridge';
import { createVenue, planVenue, venueZones } from './venue';
import { CORNER_STAND_DEPTH, CORNER_STAND_SETBACK, planTrackside } from './trackside';

/**
 * 树木和围栏。
 *
 * 人类两次说「赛场太空」。建筑解决了地平线上的轮廓,但近处几十米仍是光秃秃
 * 的地形 —— 真实赛道两侧是成片的树和一圈铁丝防护网,速度感很大一部分来自
 * 近处飞过去的这些竖向的东西。
 *
 * 和建筑同一套规矩:不碰撞(都在护墙外)、**不消耗随机数**(整数哈希)。
 * 树用 InstancedMesh,按区域分块;围栏整圈合并成两个网格。
 */

/** 平滑值噪声(0..1),格距 `cell` 米。用来把树聚成林子而不是均匀撒胡椒面。 */
function groveNoise(x: number, z: number, cell: number): number {
  const gx = x / cell;
  const gz = z / cell;
  const ix = Math.floor(gx);
  const iz = Math.floor(gz);
  const fx = gx - ix;
  const fz = gz - iz;
  const sx = fx * fx * (3 - 2 * fx);
  const sz = fz * fz * (3 - 2 * fz);
  const a = plantHash(ix, iz, 3);
  const b = plantHash(ix + 1, iz, 3);
  const c = plantHash(ix, iz + 1, 3);
  const d = plantHash(ix + 1, iz + 1, 3);
  return a + (b - a) * sx + (c - a) * sz + (a - b - c + d) * sx * sz;
}

/** 每套主题的植被:密度、针叶树占比、树冠颜色(线性)。 */
interface Flora {
  /** 赛道两侧林带有多密(0..1)。 */
  belt: number;
  /** 再往外的林子:噪声高过它才长树,越小林子越大。 */
  grove: number;
  conifer: number;
  leaf: readonly [number, number, number];
  scale: number;
  /** 实拍的树用哪几种:针叶、阔叶各轮着来。 */
  needles: readonly TreeName[];
  leaves: readonly TreeName[];
}

function floraFor(theme: string, stage = false, barren = false): Flora {
  if (barren) return { belt: 0.3, grove: 0.62, conifer: 0, leaf: [0.055, 0.082, 0.032], scale: 0.5, needles: ['spruce'], leaves: ['ash'] };
  // 拉力赛段不浇水也不修剪:峡谷里只有零星的矮树,林道是两堵针叶林。
  if (stage && theme === '荒漠') return { belt: 0.14, grove: 0.66, conifer: 0, leaf: [0.085, 0.09, 0.04], scale: 0.62, needles: ['spruce'], leaves: ['olive'] };
  if (stage && theme !== '火山') return { belt: 0.96, grove: 0.3, conifer: 0.86, leaf: [0.05, 0.088, 0.036], scale: 1.55, needles: ['spruce', 'fir', 'spruce'], leaves: ['ash'] };
  if (theme === '荒漠') {
    // 干旱地区:矮一些、偏黄绿,阔叶为主;赛道边那一圈按「种出来、浇着水的」算,所以并不稀。
    return { belt: 0.6, grove: 0.46, conifer: 0.2, leaf: [0.1, 0.115, 0.04], scale: 1.0, needles: ['spruce'], leaves: ['olive', 'jacaranda', 'olive'] };
  }
  if (theme === '火山') {
    return { belt: 0.85, grove: 0.28, conifer: 0.7, leaf: [0.04, 0.068, 0.032], scale: 1.25, needles: ['spruce', 'fir'], leaves: ['ash', 'olive'] };
  }
  return { belt: 0.92, grove: 0.2, conifer: 0.6, leaf: [0.046, 0.09, 0.036], scale: 1.4, needles: ['fir', 'spruce'], leaves: ['ash', 'jacaranda', 'ash'] };
}

/**
 * 到赛道中心线的距离,先按 10 米一格盖章存成一张图:几万个候选点逐一去找最近的
 * 采样点太慢。值取格子里最近的可能距离,只用来分远近,贴边那一圈另外精确算。
 */
class TrackDistance {
  static readonly CELL = 10;
  static readonly REACH = 90;
  private readonly cells: Float64Array;
  private readonly x0: number;
  private readonly z0: number;
  private readonly cols: number;
  private readonly rows: number;
  constructor(course: Course) {
    const { CELL, REACH } = TrackDistance;
    const { samples } = course.layout;
    const span = Math.ceil(REACH / CELL);
    let [x0, x1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const p of samples) {
      x0 = Math.min(x0, Math.floor(p.x / CELL));
      x1 = Math.max(x1, Math.floor(p.x / CELL));
      z0 = Math.min(z0, Math.floor(p.z / CELL));
      z1 = Math.max(z1, Math.floor(p.z / CELL));
    }
    this.x0 = x0 - span;
    this.z0 = z0 - span;
    this.cols = x1 - x0 + span * 2 + 1;
    this.rows = z1 - z0 + span * 2 + 1;
    const cells = new Float64Array(this.cols * this.rows).fill(Infinity);
    this.cells = cells;
    for (const p of samples) {
      const cx = Math.floor(p.x / CELL);
      const cz = Math.floor(p.z / CELL);
      for (let i = cx - span; i <= cx + span; i++) {
        for (let k = cz - span; k <= cz + span; k++) {
          const d = Math.hypot((i + 0.5) * CELL - p.x, (k + 0.5) * CELL - p.z);
          if (d > REACH) continue;
          const cell = (i - this.x0) * this.rows + k - this.z0;
          if (d < (cells[cell] as number)) cells[cell] = d;
        }
      }
    }
  }
  /** 超过 `REACH` 就是 Infinity。 */
  at(x: number, z: number): number {
    const i = Math.floor(x / TrackDistance.CELL) - this.x0;
    const k = Math.floor(z / TrackDistance.CELL) - this.z0;
    return i < 0 || k < 0 || i >= this.cols || k >= this.rows ? Infinity : (this.cells[i * this.rows + k] as number);
  }
}

export interface TreeSpot {
  x: number;
  z: number;
  scale: number;
  conifer: boolean;
  /** 离赛道远,用卡片少的那一版。 */
  far: boolean;
}

const clearingHit = createGroundHit();

/** 赛段的树离路边多远:两边砍出几米的空当(真实林道要走木材车、要晒干路面),急弯外侧再让开一块。 */
function stageClearing(course: Course, x: number, z: number, crown: number, roll: number): number {
  const C = STAGE_CLEARING;
  course.sample(x, z, clearingHit);
  const { samples, spacing } = course.layout;
  const n = samples.length;
  const k = Math.round(C.look / spacing);
  const row = clearingHit.segment;
  const a = samples[(row - k + n) % n];
  const b = samples[(row + k) % n];
  // 正数 = 往右手边拐,弯外在左。
  const turn = a === undefined || b === undefined ? 0 : a.tangentX * b.tangentZ - a.tangentZ * b.tangentX;
  const outside = Math.max(0, -turn * Math.sign(clearingHit.lateral));
  return C.base + C.ragged * roll + C.corner * smoothstep(0.15, 0.6, outside) + crown * 0.2;
}

/** 树冠外沿离护墙至少这么远:让开灯柱、广告牌、围栏。 */
const CROWN_CLEARANCE = 4;
/** 两种树放大前的树冠半径(米)。 */
const CROWN_RADIUS = 3.6;
const TREE_STEP = 7;
/** 赛道两侧林带多宽(米,从护墙往外)。三四排树,开过去看不穿就够。 */
const BELT_WIDTH = 34;
/** 林带再往外的林子密这么多:地平线上一棵棵分开站、中间漏出天的树,看着像插上去的。只给本来就有成片林子的地方。 */
const FAR_FILL = 0.3;
const FILL_FROM = 44;
/** 林子往赛道外铺多远。开车时地平线就在这一圈,太近的话树后面又是空的。 */
const TREE_MARGIN = 420;

/**
 * 树的位置。导出给单测。
 *
 * 两部分:沿护墙外一圈**连续的林带**,偶尔留个豁口;再往外是**成片的林子**,一直铺到
 * 地平线。只有后一种的时候,赛道边经常一棵树都没有,画面大半是天。
 */
export function planTrees(
  course: Course,
  theme: string,
  buildings: SurroundingsPlan,
  zones: readonly { x: number; z: number; r: number }[] = [],
): TreeSpot[] {
  const flora = floraFor(theme, course.gravel, course.barren);
  const track = new TrackDistance(course);
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of course.layout.samples) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z);
    maxZ = Math.max(maxZ, p.z);
  }
  const blockers = [
    ...[...buildings.offices, ...buildings.sheds, ...buildings.paddock, ...buildings.trucks].map((b) => ({
      x: b.x,
      z: b.z,
      r: Math.hypot(b.w, b.d) / 2 + 1,
    })),
    ...zones,
  ];
  const widest = CROWN_RADIUS * flora.scale * 1.3 + TREE_STEP;
  const farGrove = flora.grove - (flora.grove < 0.35 && !course.gravel ? FAR_FILL : 0);
  const wall = course.outerHalfWidth;
  const trees: TreeSpot[] = [];
  for (let gx = Math.floor((minX - TREE_MARGIN) / TREE_STEP); gx * TREE_STEP < maxX + TREE_MARGIN; gx++) {
    // 几万棵树、几百处要躲的:先挑出这一竖条够得着的,剩不了几处。
    const near = blockers.filter((b) => Math.abs(b.x - gx * TREE_STEP) < b.r + widest);
    for (let gz = Math.floor((minZ - TREE_MARGIN) / TREE_STEP); gz * TREE_STEP < maxZ + TREE_MARGIN; gz++) {
      const x = (gx + plantHash(gx, gz, 1)) * TREE_STEP;
      const z = (gz + plantHash(gx, gz, 2)) * TREE_STEP;
      const d = track.at(x, z);
      const inBelt = d < wall + BELT_WIDTH;
      const roll = plantHash(gx, gz, 4);
      let keep: number;
      if (inBelt) {
        keep = groveNoise(x + 911, z - 377, 38) < 0.24 ? 0.12 : flora.belt;
      } else {
        if (roll > 0.75) continue;
        const from = d > wall + FILL_FROM ? farGrove : flora.grove;
        // 林子:大尺度噪声决定这片有没有林子,小尺度决定林子边缘的参差。
        // 小尺度最多再添四分之一:添满了也不长树的地方占大半,不用再算它。
        const broad = groveNoise(x, z, 90) * 0.75;
        if (roll > (broad + 0.25 + 1e-9 - from) * 3.2) continue;
        const grove = broad + groveNoise(x, z, 23) * 0.25;
        keep = Math.min(0.75, (grove - from) * 3.2);
      }
      if (roll > keep) continue;
      const scale = flora.scale * (0.7 + 0.6 * plantHash(gx, gz, 5));
      const crown = CROWN_RADIUS * scale;
      // 量的是到路面(含维修道)外缘的距离:维修道比中心线远得多,树冠会伸到上面去。
      if (d < wall + 40 + RUNOFF.most && course.surfaceEdgeDistance(x, z) < (course.gravel ? stageClearing(course, x, z, crown, plantHash(gx, gz, 7)) : crown + CROWN_CLEARANCE)) continue;
      let blocked = false;
      for (const b of near) {
        const reach = b.r + crown;
        if (Math.abs(b.x - x) < reach && Math.abs(b.z - z) < reach && Math.hypot(b.x - x, b.z - z) < reach) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      trees.push({ x, z, scale, conifer: plantHash(gx, gz, 6) < flora.conifer, far: d > TrackDistance.REACH });
    }
  }
  return trees;
}

const TRUNK: readonly [number, number, number] = [0.12, 0.09, 0.07];
const LEAF_TEX = 128;

/**
 * 叶簇贴图:几十片小叶子散在一张卡上,带透明。
 *
 * 实心多面体做树冠,轮廓是光滑的球、受光是一刀切的明暗面 —— 这就是「棒棒糖树」。
 * 真树冠是成千上万片叶子,轮廓破碎、透光。程序化里性价比最高的近似是一堆
 * alpha 测试的叶簇卡片:轮廓立刻变碎,卡片之间漏出天空和枝干。
 */
export function leafClusterPixels(): Uint8Array {
  const data = new Uint8Array(LEAF_TEX * LEAF_TEX * 4);
  const c = LEAF_TEX / 2;
  for (let i = 0; i < 70; i++) {
    // 叶子越靠卡片中心越密,边缘稀疏,卡片本身的方形轮廓就看不出来。
    const ang = plantHash(i, 1, 21) * Math.PI * 2;
    const rad = Math.sqrt(plantHash(i, 2, 21)) * c * 0.82;
    const lx = c + Math.cos(ang) * rad;
    const ly = c + Math.sin(ang) * rad;
    const len = 7 + plantHash(i, 3, 21) * 6;
    const wid = len * 0.42;
    const rot = plantHash(i, 4, 21) * Math.PI;
    const cr = Math.cos(rot);
    const sr = Math.sin(rot);
    const tone = 0.7 + 0.5 * plantHash(i, 5, 21);
    const r0 = Math.ceil(len);
    for (let y = Math.floor(ly - r0); y <= ly + r0; y++) {
      for (let x = Math.floor(lx - r0); x <= lx + r0; x++) {
        if (x < 0 || y < 0 || x >= LEAF_TEX || y >= LEAF_TEX) continue;
        const dx = x - lx;
        const dy = y - ly;
        const u = (dx * cr + dy * sr) / len;
        const v = (-dx * sr + dy * cr) / wid;
        const d = u * u + v * v;
        if (d > 1) continue;
        const o = (y * LEAF_TEX + x) * 4;
        // 叶脉一侧略亮,另一侧略暗:近看有一点体积。
        const side = v > 0 ? 1.08 : 0.92;
        const lum = Math.round(255 * tone * side * (0.85 + 0.15 * (1 - d)));
        data[o] = Math.min(255, lum);
        data[o + 1] = Math.min(255, lum);
        data[o + 2] = Math.min(255, lum);
        data[o + 3] = 255;
      }
    }
  }
  return data;
}

/**
 * 累积一棵树的三角形。卡片的法线不用面法线,而是**从树冠中心往外**:整团树冠像
 * 一个毛茸茸的球那样受光,而不是几十张亮暗交错的纸片。顶点色里压低内部卡片的
 * 亮度,当作树冠自遮挡。
 */
class TreeBuilder {
  readonly pos: number[] = [];
  readonly nrm: number[] = [];
  readonly col: number[] = [];
  readonly uv: number[] = [];

  /** 一根枝干:从 a 到 b 的六棱柱,uv 指向贴图里没有叶子的角(透明会被测掉,所以单独给 1,1 之外不用)。 */
  limb(ax: number, ay: number, az: number, bx: number, by: number, bz: number, r0: number, r1: number): void {
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    // 构造与枝干方向正交的两个轴。
    const fx = dx / len;
    const fy = dy / len;
    const fz = dz / len;
    let px = -fz;
    let py = 0;
    let pz = fx;
    const pl = Math.hypot(px, pz);
    if (pl < 1e-4) {
      px = 1;
      pz = 0;
    } else {
      px /= pl;
      pz /= pl;
    }
    const qx = fy * pz - fz * py;
    const qy = fz * px - fx * pz;
    const qz = fx * py - fy * px;
    const sides = 6;
    for (let i = 0; i < sides; i++) {
      const t0 = (i / sides) * Math.PI * 2;
      const t1 = ((i + 1) / sides) * Math.PI * 2;
      const n0x = Math.cos(t0) * px + Math.sin(t0) * qx;
      const n0y = Math.cos(t0) * py + Math.sin(t0) * qy;
      const n0z = Math.cos(t0) * pz + Math.sin(t0) * qz;
      const n1x = Math.cos(t1) * px + Math.sin(t1) * qx;
      const n1y = Math.cos(t1) * py + Math.sin(t1) * qy;
      const n1z = Math.cos(t1) * pz + Math.sin(t1) * qz;
      const quad = [
        [ax + n0x * r0, ay + n0y * r0, az + n0z * r0, n0x, n0y, n0z],
        [ax + n1x * r0, ay + n1y * r0, az + n1z * r0, n1x, n1y, n1z],
        [bx + n1x * r1, by + n1y * r1, bz + n1z * r1, n1x, n1y, n1z],
        [bx + n0x * r1, by + n0y * r1, bz + n0z * r1, n0x, n0y, n0z],
      ];
      for (const k of [0, 1, 2, 0, 2, 3]) {
        const v = quad[k] ?? [0, 0, 0, 0, 1, 0];
        this.pos.push(v[0] ?? 0, v[1] ?? 0, v[2] ?? 0);
        this.nrm.push(v[3] ?? 0, v[4] ?? 0, v[5] ?? 0);
        this.col.push(TRUNK[0], TRUNK[1], TRUNK[2]);
        // 贴图正中一定是叶子(不透明),拿它当树皮的「实心」采样点,颜色全靠顶点色。
        this.uv.push(0.5, 0.5);
      }
    }
  }

  /** 一张叶簇卡:中心 c、两条半轴 e1/e2、法线从 (ox,oy,oz) 指向卡片中心。 */
  card(
    cx: number,
    cy: number,
    cz: number,
    e1: readonly [number, number, number],
    e2: readonly [number, number, number],
    ox: number,
    oy: number,
    oz: number,
    leaf: readonly [number, number, number],
    shade: number,
  ): void {
    let nx = cx - ox;
    let ny = (cy - oy) * 1.3 + 0.4;
    let nz = cz - oz;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl;
    ny /= nl;
    nz /= nl;
    const corners: [number, number, number, number][] = [
      [-1, -1, 0, 0],
      [1, -1, 1, 0],
      [1, 1, 1, 1],
      [-1, 1, 0, 1],
    ];
    for (const k of [0, 1, 2, 0, 2, 3]) {
      const c = corners[k] ?? [0, 0, 0, 0];
      this.pos.push(
        cx + e1[0] * c[0] + e2[0] * c[1],
        cy + e1[1] * c[0] + e2[1] * c[1],
        cz + e1[2] * c[0] + e2[2] * c[1],
      );
      this.nrm.push(nx, ny, nz);
      this.col.push(leaf[0] * shade, leaf[1] * shade, leaf[2] * shade);
      this.uv.push(c[2], c[3]);
    }
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nrm), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(this.uv), 2));
    return g;
  }
}

/** 随机朝向的一对正交半轴,长 `size`。 */
function randomAxes(seed: number, size: number): [[number, number, number], [number, number, number]] {
  const yaw = plantHash(seed, 1, 31) * Math.PI * 2;
  const tilt = (plantHash(seed, 2, 31) - 0.5) * 1.6;
  const roll = plantHash(seed, 3, 31) * Math.PI;
  const fx = Math.cos(tilt) * Math.sin(yaw);
  const fy = Math.sin(tilt);
  const fz = Math.cos(tilt) * Math.cos(yaw);
  let ax = fz;
  let az = -fx;
  const al = Math.hypot(ax, az) || 1;
  ax /= al;
  az /= al;
  const bx = fy * az;
  const by = fz * ax - fx * az;
  const bz = -fy * ax;
  const cr = Math.cos(roll) * size;
  const sr = Math.sin(roll) * size;
  return [
    [ax * cr + bx * sr, by * sr, az * cr + bz * sr],
    [-ax * sr + bx * cr, by * cr, -az * sr + bz * cr],
  ];
}

/** 针叶树:主干贯穿,四周一层层下垂的叶簇卡,越往上越窄,高约 11 米。 */
function coniferGeometry(leaf: readonly [number, number, number], far: boolean): BufferGeometry {
  const t = new TreeBuilder();
  if (!far) t.limb(0, -0.4, 0, 0, 10.5, 0, 0.26, 0.05);
  // 远处的树只有几个像素宽,卡片少而大,轮廓一样。
  const cards = far ? 11 : 44;
  const grow = far ? 1.7 : 1;
  for (let i = 0; i < cards; i++) {
    const f = i / cards;
    const y = 2.4 + f * 8.4;
    const reach = (1 - f) * 2.7 + 0.35;
    const ang = i * 2.399 + plantHash(i, 0, 41);
    const r = reach * (0.55 + 0.45 * plantHash(i, 1, 41));
    const cx = Math.sin(ang) * r;
    const cz = Math.cos(ang) * r;
    // 针叶枝向外伸、稍下垂:卡片沿径向铺开,外沿压低。
    const size = (0.9 + reach * 0.35) * grow;
    const e1: [number, number, number] = [Math.sin(ang) * size, -0.35 * size, Math.cos(ang) * size];
    const e2: [number, number, number] = [Math.cos(ang) * size * 0.8, 0, -Math.sin(ang) * size * 0.8];
    const shade = 0.55 + 0.45 * (r / (reach + 0.01)) * (0.8 + 0.2 * f);
    if (!far) t.card(cx, y, cz, e1, e2, 0, y + 0.6, 0, leaf, shade);
    t.card(cx, y, cz, e1, [0, size * 0.7, 0], 0, y + 0.6, 0, leaf, shade * 0.95);
  }
  return t.build();
}

/** 阔叶树:主干分出几根斜枝,枝端各托一团叶簇卡,高约 8 米。 */
function broadleafGeometry(leaf: readonly [number, number, number], far: boolean): BufferGeometry {
  const t = new TreeBuilder();
  if (!far) t.limb(0, -0.4, 0, 0, 3.4, 0, 0.3, 0.2);
  const lobes: [number, number, number, number][] = [
    [0, 6.0, 0, 2.6],
    [1.7, 5.2, 0.6, 2.0],
    [-1.4, 5.4, -1.0, 2.0],
    [0.4, 5.0, -1.8, 1.8],
    [-0.6, 7.0, 1.0, 1.7],
  ];
  const cx = 0;
  const cy = 5.8;
  const cz = 0;
  lobes.forEach(([lx, ly, lz, lr], li) => {
    if (!far) t.limb(0, 3.2, 0, lx * 0.7, ly - lr * 0.4, lz * 0.7, 0.16, 0.06);
    const n = far ? 3 : 9;
    for (let i = 0; i < n; i++) {
      const seed = li * 50 + i;
      // 卡片中心在叶团椭球内,偏向表面:里面多了也看不见,只费三角形。
      const u = plantHash(seed, 4, 51) * Math.PI * 2;
      const w = Math.acos(2 * plantHash(seed, 5, 51) - 1);
      const rr = lr * (0.55 + 0.45 * plantHash(seed, 6, 51));
      const px = lx + Math.sin(w) * Math.cos(u) * rr;
      const py = ly + Math.cos(w) * rr * 0.75;
      const pz = lz + Math.sin(w) * Math.sin(u) * rr;
      const [e1, e2] = randomAxes(seed, far ? 2.1 : 1.25);
      const outward = Math.hypot(px - cx, (py - cy) * 1.3, pz - cz) / 3.4;
      const shade = Math.min(1.1, 0.5 + 0.6 * outward) * (py > cy ? 1.05 : 0.9);
      t.card(px, py, pz, e1, e2, cx, cy, cz, leaf, shade);
    }
  });
  return t.build();
}

/** 树按多大的方块(米)分开剔除。 */
const TREE_CHUNK = 220;

export function createTrees(
  course: Course,
  palette: Palette,
  buildings: SurroundingsPlan,
  zones: readonly { x: number; z: number; r: number }[],
): Group {
  const group = new Group();
  group.name = 'trees';
  const flora = floraFor(palette.themeName, course.gravel, course.barren);
  const spots = planTrees(course, palette.themeName, buildings, zones);
  const site: WoodlandSite = { course, theme: palette.themeName, trees: spots, zones };
  group.userData['woodland'] = site;
  const leafTex = new DataTexture(leafClusterPixels(), LEAF_TEX, LEAF_TEX, RGBAFormat, UnsignedByteType);
  leafTex.colorSpace = SRGBColorSpace;
  leafTex.generateMipmaps = true;
  leafTex.minFilter = LinearMipmapLinearFilter;
  leafTex.magFilter = LinearFilter;
  leafTex.needsUpdate = true;
  // alphaTest 而不是透明混合:几千棵树上万张卡,排序混合既慢又会穿插出错。
  const material = new MeshStandardMaterial({
    map: leafTex,
    vertexColors: true,
    alphaTest: 0.5,
    side: DoubleSide,
    roughness: 0.95,
    metalness: 0,
  });
  /*
   * 双面材质会把背面卡片的法线翻过去。树冠的法线是「从树心往外」摆好的,翻了之后
   * 朝着人的卡片有一半按背光算,整棵树一块黑一块白,像剪纸。所以翻完再翻回来。
   */
  material.onBeforeCompile = (shader): void => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_begin>',
      `#include <normal_fragment_begin>
      normal *= faceDirection;
      nonPerturbedNormal = normal;`,
    ).replace(
      '#include <lights_physical_fragment>',
      // 叶片贴着掠射角时菲涅耳反射会把整片叶子刷白;成团的叶子互相遮挡,没有那种镜面。
      `#include <lights_physical_fragment>
      material.specularColor *= 0.35;
      material.specularColorBlended *= 0.35;
      material.specularF90 = 0.1;`,
    ).replace(
      '#include <lights_fragment_end>',
      // 叶子透光:背着太阳的一侧也有从另一面透过来的光,不补的话逆光的树是一团黑。
      `#include <lights_fragment_end>
      reflectedLight.indirectDiffuse *= 1.8;`,
    );
  };
  const matrix = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const pos = new Vector3();
  const scl = new Vector3();
  const tint = new Color();
  /*
   * 按区域分块,一块一个 InstancedMesh:InstancedMesh 只能整个剔除,全图一个的话
   * 背后和远处的树每帧也照画。
   */
  const photos = photoTrees();
  const looks = new Map<TreeName, ReturnType<typeof treeMaterials>>();
  const speciesOf = (s: TreeSpot): TreeName => {
    const list = s.conifer ? flora.needles : flora.leaves;
    return list[Math.floor(plantHash(Math.round(s.x), Math.round(s.z), 13) * list.length) % list.length] ?? 'ash';
  };
  const chunks = new Map<string, TreeSpot[]>();
  for (const s of spots) {
    const kind = photos === null ? s.conifer : speciesOf(s);
    const key = `${Math.floor(s.x / TREE_CHUNK)},${Math.floor(s.z / TREE_CHUNK)},${kind},${s.far}`;
    const list = chunks.get(key);
    if (list === undefined) chunks.set(key, [s]);
    else list.push(s);
  }
  const shapes = new Map<string, BufferGeometry>();
  for (const chosen of chunks.values()) {
    const first = chosen[0];
    if (first === undefined) continue;
    const { conifer, far } = first;
    const species = speciesOf(first);
    const photo = photos?.get(species);
    const kind = `trees-${photo !== undefined ? species : conifer ? 'conifer' : 'broadleaf'}${far ? '-far' : ''}`;
    const shape = shapes.get(kind) ?? (photo !== undefined ? cardGeometry(photo.cards, far) : (conifer ? coniferGeometry : broadleafGeometry)(flora.leaf, far));
    shapes.set(kind, shape);
    const look = photo === undefined ? undefined : (looks.get(species) ?? treeMaterials(photo, conifer));
    if (look !== undefined) looks.set(species, look);
    const mesh = new InstancedMesh(shape, look?.look ?? material, chosen.length);
    if (look !== undefined) mesh.customDepthMaterial = look.shadow;
    mesh.userData['cutout'] = true;
    mesh.userData['canopy'] = true;
    // 照片往各地原来定好的叶色靠,照片自己的冷暖留一部分。
    const pull = [0, 1, 2].map((c) => (photo === undefined ? 1 : Math.pow((flora.leaf[c] ?? 1) / (photo.mean[c] ?? 1), PLANTS.tint)));
    const [pullR = 1, pullG = 1, pullB = 1] = pull;
    mesh.name = kind;
    chosen.forEach((s, i) => {
      // 埋下去 0.4 米:坡地上树根不能悬空。
      pos.set(s.x, course.groundHeightAt(s.x, s.z) - 0.4, s.z);
      q.setFromAxisAngle(up, plantHash(Math.round(s.x), Math.round(s.z), 9) * Math.PI * 2);
      const squash = 0.85 + 0.3 * plantHash(Math.round(s.x), Math.round(s.z), 10);
      scl.set(s.scale, s.scale * squash, s.scale);
      matrix.compose(pos, q, scl);
      mesh.setMatrixAt(i, matrix);
      // 每棵树明度和冷暖差一点:一片林子同一个绿是最假的。
      const v = (photo === undefined ? 1 : PLANTS.leafShade) * (0.8 + 0.4 * plantHash(Math.round(s.x), Math.round(s.z), 11));
      const warm = plantHash(Math.round(s.x), Math.round(s.z), 12) - 0.5;
      // 照片自己已经有枯有绿,只轻轻错开。
      const shift = photo === undefined ? 0.5 : 0.22;
      mesh.setColorAt(i, tint.setRGB(v * (1 + warm * shift) * pullR, v * pullG, v * (0.95 - warm * 0.3) * pullB));
    });
    // 远处那圈在阴影贴图的范围之外,投了也看不见。
    mesh.castShadow = !far;
    mesh.receiveShadow = !far;
    mesh.computeBoundingSphere();
    group.add(mesh);
  }
  return group;
}

/** 主看台和弯道看台的占位:树冠不能长进看台里。 */
export function standZones(course: Course, pit: PitLane | null): { x: number; z: number; r: number }[] {
  const samples = course.layout.samples;
  const n = samples.length;
  const spacing = course.layout.spacing;
  const zones: { x: number; z: number; r: number }[] = [];
  const add = (from: number, to: number, side: number, setback: number, depth: number): void => {
    const step = Math.max(1, Math.round(depth / 2 / spacing));
    const put = (row: number): void => {
      const s = samples[((row % n) + n) % n];
      if (s === undefined) return;
      const out = side * (course.edgeAt(row, side) + setback + depth / 2);
      zones.push({ x: s.x - s.tangentZ * out, z: s.z + s.tangentX * out, r: depth * 0.75 });
    };
    for (let row = from; row < to; row += step) put(row);
    put(to);
  };
  // 主看台在维修区对面。
  add(-Math.ceil(STAND_BEFORE / spacing), Math.ceil(STAND_AFTER / spacing), -1, STAND_SETBACK, STAND_DEPTH);
  for (const run of planTrackside(course, pit).stands) {
    add(run.from, run.to, run.side, CORNER_STAND_SETBACK, CORNER_STAND_DEPTH);
  }
  return zones;
}

export function* landscapeSteps(
  course: Course,
  palette: Palette,
  pit: PitLane | null,
  buildings: SurroundingsPlan,
): Steps<Group> {
  const group = new Group();
  group.name = 'landscape';
  const crowd = planCrowd(course, pit, buildings);
  // 给声音用(`findCrowdSources`),省得再规划一遍。
  group.userData['crowdSources'] = crowdSources(course, pit, crowd);
  const paddock = pit === null ? [] : paddockZones(course, pit);
  const busy = [...crowd.zones, ...standZones(course, pit), ...paddock];
  const bridge = bridgeRow(course, pit);
  const under = bridge === null ? undefined : course.layout.samples[bridge];
  // 天桥两头的桥塔。
  if (under !== undefined) {
    for (const side of [-1, 1]) {
      const out = side * (course.outerHalfWidth + 3);
      busy.push({ x: under.x - under.tangentZ * out, z: under.z + under.tangentX * out, r: 5 });
    }
  }
  const venue = planVenue(course, [...buildings.offices, ...buildings.sheds, ...buildings.paddock], busy);
  const built = [...busy, ...venueZones(venue)];
  group.add(createVenue(course, venue));
  yield;
  const trees = createTrees(course, palette, buildings, built);
  group.userData['woodland'] = trees.userData['woodland'];
  group.add(trees);
  yield;
  group.add(createFences(course, pit, palette.themeName, planFences(course, pit, crowd.lined)));
  yield;
  const ground = palette.terrainSurface.base;
  const meadow = meadowTint(palette.themeName);
  group.add(createCrowd(course, crowd, [(ground[0] ?? 0) * meadow[0] * 0.75, (ground[1] ?? 0) * meadow[1] * 0.75, (ground[2] ?? 0) * meadow[2] * 0.75]));
  yield;
  group.add(createGrass(course, palette.themeName, pit, [...crowd.zones, ...paddock, ...venueZones(venue)]));
  // 造的时候还不知道是不是真显卡,留给 `thickenGrass()`。
  group.userData['turf'] = (shade?: (x: number, z: number) => number): Group => createTurf(course, palette.themeName, built, shade);
  return group;
}

/** 铺上成片的草地。几十万个三角形,软件渲染时别叫。 */
export function thickenGrass(scene: Object3D): void {
  const landscape = scene.getObjectByName('landscape');
  const make = landscape?.userData['turf'] as ((shade?: (x: number, z: number) => number) => Group) | undefined;
  if (landscape === undefined || make === undefined || landscape.getObjectByName('turf') !== undefined) return;
  const canopy = canopyOf(landscape, scene.getObjectByName('terrain'));
  landscape.add(make(canopy === null ? undefined : (x, z) => canopy.at(x, z)));
}
