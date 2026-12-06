import {
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DataTexture,
  DoubleSide,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  RGBAFormat,
  RepeatWrapping,
  UnsignedByteType,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Course } from '../game/course';
import { pitRowIndex, type PitLane } from '../game/pitLane';
import type { Palette } from './palette';
import type { SurroundingsPlan } from './surroundings';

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
    return { density: 0.55, conifer: 0.15, leaf: [0.09, 0.1, 0.035], scale: 0.75 };
  }
  if (theme === '火山') {
    return { density: 0.75, conifer: 0.7, leaf: [0.03, 0.05, 0.025], scale: 0.9 };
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
export function planTrees(course: Course, theme: string, buildings: SurroundingsPlan): TreeSpot[] {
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
      let blocked = false;
      for (const b of blockers) {
        if (Math.hypot(b.x - x, b.z - z) < Math.hypot(b.w, b.d) / 2 + 5) {
          blocked = true;
          break;
        }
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

function paint(g: BufferGeometry, c: readonly [number, number, number]): BufferGeometry {
  const out = g.index === null ? g : g.toNonIndexed();
  const n = out.getAttribute('position').count;
  const colors = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    colors[i * 3] = c[0];
    colors[i * 3 + 1] = c[1];
    colors[i * 3 + 2] = c[2];
  }
  out.setAttribute('color', new BufferAttribute(colors, 3));
  // 锥、柱、多面体自带 uv,合并时各部件属性要一致,统一去掉。
  out.deleteAttribute('uv');
  return out;
}

const TRUNK: readonly [number, number, number] = [0.07, 0.05, 0.035];

/** 针叶树:三层错开的锥,高约 11 米。 */
function coniferGeometry(leaf: readonly [number, number, number]): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const trunk = new CylinderGeometry(0.18, 0.28, 3, 6);
  trunk.translate(0, 1.5, 0);
  parts.push(paint(trunk, TRUNK));
  const tiers: [number, number, number][] = [
    [2.6, 4.4, 4.6],
    [2.0, 3.8, 7.0],
    [1.3, 3.2, 9.2],
  ];
  tiers.forEach(([r, h, y], i) => {
    const cone = new ConeGeometry(r, h, 8);
    cone.rotateY(i * 0.7);
    cone.translate(0, y, 0);
    const shade = 1 - i * 0.08;
    parts.push(paint(cone, [leaf[0] * shade, leaf[1] * shade, leaf[2] * shade]));
  });
  return mergeGeometries(parts) ?? new BufferGeometry();
}

/** 阔叶树:两团压扁的多面体树冠,高约 8 米。 */
function broadleafGeometry(leaf: readonly [number, number, number]): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const trunk = new CylinderGeometry(0.2, 0.3, 3.6, 6);
  trunk.translate(0, 1.8, 0);
  parts.push(paint(trunk, TRUNK));
  const crowns: [number, number, number, number][] = [
    [3.0, 0, 5.2, 0],
    [2.2, 1.2, 6.6, 0.6],
    [2.0, -1.0, 6.2, -0.8],
  ];
  crowns.forEach(([r, x, y, z], i) => {
    const blob = new IcosahedronGeometry(r, 1);
    blob.scale(1, 0.78, 1);
    blob.translate(x, y, z);
    const shade = 1.1 - i * 0.12;
    parts.push(paint(blob, [leaf[0] * shade, leaf[1] * shade, leaf[2] * shade]));
  });
  return mergeGeometries(parts) ?? new BufferGeometry();
}

function createTrees(course: Course, palette: Palette, buildings: SurroundingsPlan): Group {
  const group = new Group();
  group.name = 'trees';
  const flora = floraFor(palette.themeName);
  const spots = planTrees(course, palette.themeName, buildings);
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0, flatShading: true });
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

/** 铁丝网贴图:菱形网格,透明底。用 alphaTest 而不是半透明混合 —— 几公里长的透明面排序会闪。 */
export function meshFencePixels(): Uint8Array {
  const n = 32;
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const a = (x + y) % 16;
      const b = (x - y + 32) % 16;
      const wire = a < 2 || b < 2;
      const o = (y * n + x) * 4;
      data[o] = 120;
      data[o + 1] = 124;
      data[o + 2] = 128;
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
      const y = course.groundHeightAt(s.x - s.tangentZ * side * course.outerHalfWidth, s.z + s.tangentX * side * course.outerHalfWidth) + WALL_TOP;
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
    const tex = new DataTexture(meshFencePixels(), 32, 32, RGBAFormat, UnsignedByteType);
    tex.wrapS = RepeatWrapping;
    tex.wrapT = RepeatWrapping;
    tex.generateMipmaps = true;
    tex.minFilter = LinearMipmapLinearFilter;
    tex.magFilter = LinearFilter;
    tex.needsUpdate = true;
    const net = new Mesh(
      g,
      new MeshStandardMaterial({ map: tex, alphaTest: 0.35, side: DoubleSide, roughness: 0.5, metalness: 0.6 }),
    );
    net.name = 'catch-fence-net';
    group.add(net);
  }
  const merged = posts.length > 0 ? mergeGeometries(posts) : null;
  if (merged !== null) {
    const m = new Mesh(merged, new MeshStandardMaterial({ color: 0x5a5d60, roughness: 0.5, metalness: 0.7 }));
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
  group.add(createTrees(course, palette, buildings));
  group.add(createFences(course, pit));
  return group;
}
