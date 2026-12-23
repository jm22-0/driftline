import {
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DataTexture,
  DoubleSide,
  Group,
  InstancedMesh,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  RGBAFormat,
  RepeatWrapping,
  SRGBColorSpace,
  UnsignedByteType,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Course } from '../game/course';
import { pitRowIndex, type PitLane } from '../game/pitLane';
import type { Palette } from './palette';
import type { SurroundingsPlan } from './surroundings';
import { createCrowd, planCrowd } from './crowd';
import { crowdSources } from './crowdSources';
import { createGrass } from './grass';

/**
 * 树木和围栏。
 *
 * 人类两次说「赛场太空」。建筑解决了地平线上的轮廓,但近处几十米仍是光秃秃
 * 的地形 —— 真实赛道两侧是成片的树和一圈铁丝防护网,速度感很大一部分来自
 * 近处飞过去的这些竖向的东西。
 *
 * 和建筑同一套规矩:不碰撞(都在护墙外)、**不消耗随机数**(整数哈希)。
 * 树用 InstancedMesh,几千棵两次绘制;围栏整圈合并成两个网格。
 */

function hash01(a: number, b: number, c: number): number {
  let h = (a * 374761393 + b * 668265263 + c * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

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
  const a = hash01(ix, iz, 3);
  const b = hash01(ix + 1, iz, 3);
  const c = hash01(ix, iz + 1, 3);
  const d = hash01(ix + 1, iz + 1, 3);
  return a + (b - a) * sx + (c - a) * sz + (a - b - c + d) * sx * sz;
}

/** 每套主题的植被:密度、针叶树占比、树冠颜色(线性)。 */
interface Flora {
  density: number;
  conifer: number;
  leaf: readonly [number, number, number];
  scale: number;
}

function floraFor(theme: string): Flora {
  if (theme === '荒漠') {
    // 干旱地区:稀疏、矮、偏黄绿的阔叶灌木和小乔木。
    return {
      density: 0.55,
      conifer: 0.15,
      leaf: [0.09, 0.1, 0.035],
      scale: 0.75,
    };
  }
  if (theme === '火山') {
    return {
      density: 0.75,
      conifer: 0.7,
      leaf: [0.03, 0.05, 0.025],
      scale: 0.9,
    };
  }
  return { density: 1, conifer: 0.6, leaf: [0.035, 0.07, 0.03], scale: 1 };
}

/** 赛道采样点的格子索引:几千棵树逐一和上千个采样点比距离太慢。 */
class SampleGrid {
  private readonly cells = new Map<string, number[]>();
  constructor(
    private readonly course: Course,
    private readonly cell: number,
  ) {
    course.layout.samples.forEach((p, i) => {
      const key = `${Math.floor(p.x / cell)},${Math.floor(p.z / cell)}`;
      const list = this.cells.get(key);
      if (list === undefined) this.cells.set(key, [i]);
      else list.push(i);
    });
  }
  /** 到最近采样点的距离;超过 `cap` 就直接返回 `cap`。 */
  distance(x: number, z: number, cap: number): number {
    const reach = Math.ceil(cap / this.cell);
    const cx = Math.floor(x / this.cell);
    const cz = Math.floor(z / this.cell);
    let best = cap * cap;
    for (let dx = -reach; dx <= reach; dx++) {
      for (let dz = -reach; dz <= reach; dz++) {
        const list = this.cells.get(`${cx + dx},${cz + dz}`);
        if (list === undefined) continue;
        for (const i of list) {
          const p = this.course.layout.samples[i];
          if (p === undefined) continue;
          const d = (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z);
          if (d < best) best = d;
        }
      }
    }
    return Math.sqrt(best);
  }
}

export interface TreeSpot {
  x: number;
  z: number;
  scale: number;
  conifer: boolean;
}

/** 树离护墙外缘至少这么远:让开灯柱、广告牌、小看台。 */
const TREE_SETBACK = 9;
const TREE_STEP = 7;
const MAX_TREES = 6000;

/** 树的位置。导出给单测。 */
export function planTrees(
  course: Course,
  theme: string,
  buildings: SurroundingsPlan,
  zones: readonly { x: number; z: number; r: number }[] = [],
): TreeSpot[] {
  const flora = floraFor(theme);
  const grid = new SampleGrid(course, 40);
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
  const margin = 160;
  const blockers = [...buildings.offices, ...buildings.sheds, ...buildings.paddock, ...buildings.trucks];
  const near = course.outerHalfWidth + TREE_SETBACK;
  const trees: TreeSpot[] = [];
  for (let gx = Math.floor((minX - margin) / TREE_STEP); gx * TREE_STEP < maxX + margin; gx++) {
    for (let gz = Math.floor((minZ - margin) / TREE_STEP); gz * TREE_STEP < maxZ + margin; gz++) {
      const x = (gx + hash01(gx, gz, 1)) * TREE_STEP;
      const z = (gz + hash01(gx, gz, 2)) * TREE_STEP;
      // 林子:大尺度噪声决定这片有没有林子,小尺度决定林子边缘的参差。
      const grove = groveNoise(x, z, 90) * 0.75 + groveNoise(x, z, 23) * 0.25;
      const keep = (grove - 0.42) * 2.6 * flora.density;
      if (hash01(gx, gz, 4) > keep) continue;
      const d = grid.distance(x, z, near + 2);
      if (d < near) continue;
      // 维修道比中心线远得多,单看离中心线的距离,树冠会伸到维修道上面。
      if (course.surfaceEdgeDistance(x, z) < 6) continue;
      let blocked = false;
      for (const b of blockers) {
        if (Math.hypot(b.x - x, b.z - z) < Math.hypot(b.w, b.d) / 2 + 5) {
          blocked = true;
          break;
        }
      }
      for (const zn of zones) {
        if (blocked) break;
        if (Math.hypot(zn.x - x, zn.z - z) < zn.r + 2) blocked = true;
      }
      if (blocked) continue;
      trees.push({
        x,
        z,
        scale: flora.scale * (0.7 + 0.6 * hash01(gx, gz, 5)),
        conifer: hash01(gx, gz, 6) < flora.conifer,
      });
      if (trees.length >= MAX_TREES) return trees;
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
    const ang = hash01(i, 1, 21) * Math.PI * 2;
    const rad = Math.sqrt(hash01(i, 2, 21)) * c * 0.82;
    const lx = c + Math.cos(ang) * rad;
    const ly = c + Math.sin(ang) * rad;
    const len = 7 + hash01(i, 3, 21) * 6;
    const wid = len * 0.42;
    const rot = hash01(i, 4, 21) * Math.PI;
    const cr = Math.cos(rot);
    const sr = Math.sin(rot);
    const tone = 0.7 + 0.5 * hash01(i, 5, 21);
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
  const yaw = hash01(seed, 1, 31) * Math.PI * 2;
  const tilt = (hash01(seed, 2, 31) - 0.5) * 1.6;
  const roll = hash01(seed, 3, 31) * Math.PI;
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
function coniferGeometry(leaf: readonly [number, number, number]): BufferGeometry {
  const t = new TreeBuilder();
  t.limb(0, -0.4, 0, 0, 10.5, 0, 0.26, 0.05);
  const cards = 44;
  for (let i = 0; i < cards; i++) {
    const f = i / cards;
    const y = 2.4 + f * 8.4;
    const reach = (1 - f) * 2.7 + 0.35;
    const ang = i * 2.399 + hash01(i, 0, 41);
    const r = reach * (0.55 + 0.45 * hash01(i, 1, 41));
    const cx = Math.sin(ang) * r;
    const cz = Math.cos(ang) * r;
    // 针叶枝向外伸、稍下垂:卡片沿径向铺开,外沿压低。
    const size = 0.9 + reach * 0.35;
    const e1: [number, number, number] = [Math.sin(ang) * size, -0.35 * size, Math.cos(ang) * size];
    const e2: [number, number, number] = [Math.cos(ang) * size * 0.8, 0, -Math.sin(ang) * size * 0.8];
    const shade = 0.55 + 0.45 * (r / (reach + 0.01)) * (0.8 + 0.2 * f);
    t.card(cx, y, cz, e1, e2, 0, y + 0.6, 0, leaf, shade);
    t.card(cx, y, cz, e1, [0, size * 0.7, 0], 0, y + 0.6, 0, leaf, shade * 0.95);
  }
  return t.build();
}

/** 阔叶树:主干分出几根斜枝,枝端各托一团叶簇卡,高约 8 米。 */
function broadleafGeometry(leaf: readonly [number, number, number]): BufferGeometry {
  const t = new TreeBuilder();
  t.limb(0, -0.4, 0, 0, 3.4, 0, 0.3, 0.2);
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
    t.limb(0, 3.2, 0, lx * 0.7, ly - lr * 0.4, lz * 0.7, 0.16, 0.06);
    const n = 9;
    for (let i = 0; i < n; i++) {
      const seed = li * 50 + i;
      // 卡片中心在叶团椭球内,偏向表面:里面多了也看不见,只费三角形。
      const u = hash01(seed, 4, 51) * Math.PI * 2;
      const w = Math.acos(2 * hash01(seed, 5, 51) - 1);
      const rr = lr * (0.55 + 0.45 * hash01(seed, 6, 51));
      const px = lx + Math.sin(w) * Math.cos(u) * rr;
      const py = ly + Math.cos(w) * rr * 0.75;
      const pz = lz + Math.sin(w) * Math.sin(u) * rr;
      const [e1, e2] = randomAxes(seed, 1.25);
      const outward = Math.hypot(px - cx, (py - cy) * 1.3, pz - cz) / 3.4;
      const shade = Math.min(1.1, 0.5 + 0.6 * outward) * (py > cy ? 1.05 : 0.9);
      t.card(px, py, pz, e1, e2, cx, cy, cz, leaf, shade);
    }
  });
  return t.build();
}

function createTrees(
  course: Course,
  palette: Palette,
  buildings: SurroundingsPlan,
  zones: readonly { x: number; z: number; r: number }[],
): Group {
  const group = new Group();
  group.name = 'trees';
  const flora = floraFor(palette.themeName);
  const spots = planTrees(course, palette.themeName, buildings, zones);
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
    roughness: 0.85,
    metalness: 0,
  });
  const matrix = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const pos = new Vector3();
  const scl = new Vector3();
  const tint = new Color();
  for (const conifer of [true, false]) {
    const chosen = spots.filter((s) => s.conifer === conifer);
    if (chosen.length === 0) continue;
    const mesh = new InstancedMesh(
      conifer ? coniferGeometry(flora.leaf) : broadleafGeometry(flora.leaf),
      material,
      chosen.length,
    );
    mesh.name = conifer ? 'trees-conifer' : 'trees-broadleaf';
    chosen.forEach((s, i) => {
      // 埋下去 0.4 米:坡地上树根不能悬空。
      pos.set(s.x, course.groundHeightAt(s.x, s.z) - 0.4, s.z);
      q.setFromAxisAngle(up, hash01(Math.round(s.x), Math.round(s.z), 9) * Math.PI * 2);
      const squash = 0.85 + 0.3 * hash01(Math.round(s.x), Math.round(s.z), 10);
      scl.set(s.scale, s.scale * squash, s.scale);
      matrix.compose(pos, q, scl);
      mesh.setMatrixAt(i, matrix);
      // 每棵树明度差一点:一片林子同一个绿是最假的。
      const v = 0.8 + 0.4 * hash01(Math.round(s.x), Math.round(s.z), 11);
      mesh.setColorAt(i, tint.setRGB(v, v, v * 0.95));
    });
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
  }
  return group;
}

/** 铁丝网贴图:菱形网格,透明底。用 alpha 裁剪(见材质处的 alphaHash)而不是半透明混合 —— 几公里长的透明面排序会闪。 */
export function meshFencePixels(): Uint8Array {
  // 64 像素铺 1.2 米、铁丝 1 像素宽(~2 厘米):原来 32 像素 2 像素宽,近看像 7 厘米粗的白栅栏。
  const n = 64;
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const a = (x + y) % 32;
      const b = (x - y + 64) % 32;
      const wire = a < 1 || b < 1;
      const o = (y * n + x) * 4;
      data[o] = 96;
      data[o + 1] = 99;
      data[o + 2] = 102;
      data[o + 3] = wire ? 255 : 0;
    }
  }
  return data;
}

/** 护墙外沿(离中心线)和墙顶高度,跟 `trackMesh.ts` 的 `WALL_PROFILE` 对齐。 */
const WALL_TOP = 1.08;
const FENCE_OUT = 0.42;
const FENCE_HEIGHT = 2.6;
const POST_EVERY = 3;

/**
 * 护墙顶上的碎片防护网:每 3 米一根立柱,柱间铁丝网,顶端往赛道一侧折一小段。
 * 维修道那一侧的维修区段落不装(那里是开口)。
 */
function createFences(course: Course, pit: PitLane | null): Group {
  const group = new Group();
  group.name = 'catch-fences';
  const samples = course.layout.samples;
  const count = samples.length;
  const spacing = course.layout.spacing;
  const every = Math.max(1, Math.round(POST_EVERY / spacing));
  const netPos: number[] = [];
  const netUv: number[] = [];
  const posts: BufferGeometry[] = [];
  const postTemplate = new CylinderGeometry(0.04, 0.04, FENCE_HEIGHT, 5);
  postTemplate.translate(0, FENCE_HEIGHT / 2, 0);
  for (const side of [-1, 1] as const) {
    let prev: [number, number, number, number] | null = null;
    for (let r = 0; r <= count; r += every) {
      const row = r % count;
      const s = samples[row];
      if (s === undefined) continue;
      if (side === 1 && pit !== null && pitRowIndex(pit, row) >= 0) {
        prev = null;
        continue;
      }
      const d = side * (course.outerHalfWidth + FENCE_OUT);
      const x = s.x - s.tangentZ * d;
      const z = s.z + s.tangentX * d;
      const y =
        course.groundHeightAt(
          s.x - s.tangentZ * side * course.outerHalfWidth,
          s.z + s.tangentX * side * course.outerHalfWidth,
        ) + WALL_TOP;
      const p = postTemplate.clone();
      p.translate(x, y, z);
      posts.push(p);
      if (prev !== null) {
        const [px, py, pz, u0]: [number, number, number, number] = prev;
        const u1: number = u0 + Math.hypot(x - px, z - pz) / 1.2;
        const vTop = FENCE_HEIGHT / 1.2;
        netPos.push(px, py, pz, x, y, z, px, py + FENCE_HEIGHT, pz);
        netPos.push(x, y, z, x, y + FENCE_HEIGHT, z, px, py + FENCE_HEIGHT, pz);
        netUv.push(u0, 0, u1, 0, u0, vTop, u1, 0, u1, vTop, u0, vTop);
        prev = [x, y, z, u1];
      } else {
        prev = [x, y, z, 0];
      }
    }
  }
  if (netPos.length > 0) {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(netPos), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(netUv), 2));
    g.computeVertexNormals();
    const tex = new DataTexture(meshFencePixels(), 64, 64, RGBAFormat, UnsignedByteType);
    tex.wrapS = RepeatWrapping;
    tex.wrapT = RepeatWrapping;
    tex.generateMipmaps = true;
    tex.minFilter = LinearMipmapLinearFilter;
    tex.magFilter = LinearFilter;
    tex.needsUpdate = true;
    const net = new Mesh(
      g,
      new MeshStandardMaterial({
        map: tex,
        /*
         * alphaHash 而不是 alphaTest:远处 mip 把细铁丝的 alpha 平均到 ~0.2,
         * 低于阈值就整片消失、在阈值附近就逐帧闪。哈希按平均 alpha 抖动保留覆盖率,
         * 远处读成一层灰纱(真实照片里远处的铁丝网也是这样),近处 alpha 非 0 即 1,
         * 和 alphaTest 一样锐。仍然不排序,所以不会有透明面排序闪烁。
         */
        alphaHash: true,
        side: DoubleSide,
        // 镀锌铁丝是哑光的;金属度高了会把整片亮天空反射进来,网读成一面白墙。
        roughness: 0.65,
        metalness: 0.35,
      }),
    );
    net.name = 'catch-fence-net';
    group.add(net);
  }
  const merged = posts.length > 0 ? mergeGeometries(posts) : null;
  if (merged !== null) {
    const m = new Mesh(
      merged,
      new MeshStandardMaterial({
        color: 0x5a5d60,
        roughness: 0.5,
        metalness: 0.7,
      }),
    );
    m.name = 'catch-fence-posts';
    m.castShadow = true;
    group.add(m);
  }
  return group;
}

export function createLandscape(
  course: Course,
  palette: Palette,
  pit: PitLane | null,
  buildings: SurroundingsPlan,
): Group {
  const group = new Group();
  group.name = 'landscape';
  const crowd = planCrowd(course, pit, buildings);
  // 给声音用(`findCrowdSources`),省得再规划一遍。
  group.userData['crowdSources'] = crowdSources(course, pit, crowd);
  group.add(createTrees(course, palette, buildings, crowd.zones));
  group.add(createFences(course, pit));
  group.add(createCrowd(course, crowd));
  group.add(createGrass(course, palette.themeName, pit, crowd.zones));
  return group;
}
