import {
  BufferGeometry,
  Color,
  DataTexture,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  LatheGeometry,
  LinearFilter,
  LinearMipmapLinearFilter,
  type Material,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  RepeatWrapping,
  ShapeUtils,
  SRGBColorSpace,
  Vector2,
  Vector3,
} from 'three';
import { mergeGeometries, mergeVertices, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { type BodyShape, bodyHalfSection, floorLine, GROUND_Y } from './carBody';
import { Part } from './carShell';
import { type CarStyle, type Graphic, REAR } from './carStyles';

/*
 * 车尾零件:扩散器、排气、车牌、格栅叶片、尾翼和鸭尾。
 *
 * 全部是闭合实体(或旋转体),贴着车壳曲面放样出来 —— 悬空的薄片一眼就假,
 * 撞变形时也要和车壳查同一个位移场。
 */

export type Vec2 = readonly [number, number];

/** 一圈圈点连成的闭合实体,两端封口;朝向按体积符号自动摆正,调用方不用管绕序。 */
export function solid(rings: readonly (readonly Vector3[])[]): BufferGeometry {
  const n = (rings[0] as readonly Vector3[]).length;
  const position: number[] = [];
  const uv: number[] = [];
  for (const ring of rings) {
    for (const p of ring) {
      position.push(p.x, p.y, p.z);
      uv.push(p.x + p.z, p.y + p.z);
    }
  }
  const index: number[] = [];
  for (let i = 0; i + 1 < rings.length; i++) {
    for (let j = 0; j < n; j++) {
      const a = i * n + j;
      const b = i * n + ((j + 1) % n);
      index.push(a, b, a + n, b, b + n, a + n);
    }
  }
  for (const end of [0, rings.length - 1]) {
    const ring = rings[end] as readonly Vector3[];
    // 端面投到面积最大的那个坐标平面上做耳切。
    const normal = new Vector3();
    for (let j = 0; j < n; j++) {
      const a = ring[j] as Vector3;
      const b = ring[(j + 1) % n] as Vector3;
      normal.x += (a.y - b.y) * (a.z + b.z);
      normal.y += (a.z - b.z) * (a.x + b.x);
      normal.z += (a.x - b.x) * (a.y + b.y);
    }
    const [ax, ay, az] = [Math.abs(normal.x), Math.abs(normal.y), Math.abs(normal.z)];
    const flat = ring.map((p) =>
      ax >= ay && ax >= az ? new Vector2(p.y, p.z) : ay >= az ? new Vector2(p.z, p.x) : new Vector2(p.x, p.y),
    );
    const winding = Math.sign(ShapeUtils.area(flat));
    for (const tri of ShapeUtils.triangulateShape(flat, [])) {
      const [a, b, c] = tri as [number, number, number];
      const same = Math.sign(ShapeUtils.area([flat[a] as Vector2, flat[b] as Vector2, flat[c] as Vector2])) === winding;
      // 首端的边要和侧面反向,尾端同向。
      const keep = same === (end !== 0);
      index.push(end * n + a, end * n + (keep ? b : c), end * n + (keep ? c : b));
    }
  }
  let volume = 0;
  const [p, q, r] = [new Vector3(), new Vector3(), new Vector3()];
  for (let t = 0; t < index.length; t += 3) {
    p.fromArray(position, (index[t] as number) * 3);
    q.fromArray(position, (index[t + 1] as number) * 3);
    r.fromArray(position, (index[t + 2] as number) * 3);
    volume += p.dot(q.cross(r));
  }
  if (volume < 0) {
    for (let t = 0; t < index.length; t += 3) {
      const swap = index[t + 1] as number;
      index[t + 1] = index[t + 2] as number;
      index[t + 2] = swap;
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(position, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  return creased(g);
}

/** 棱角处法线断开、弧面处连续;结果仍带索引,变形时才能细分。 */
function creased(g: BufferGeometry): BufferGeometry {
  g.computeVertexNormals();
  const sharp = toCreasedNormals(g, Math.PI / 5);
  const out = mergeVertices(sharp, 1e-5);
  if (sharp !== g) sharp.dispose();
  g.dispose();
  return out;
}

/** 沿 X 放样:每个 x 给一圈 (z, y) 轮廓。 */
export function sweep(xs: readonly number[], profile: (x: number) => readonly Vec2[]): BufferGeometry {
  return solid(xs.map((x) => profile(x).map(([z, y]) => new Vector3(x, y, z))));
}

export function span(a: number, b: number, n: number): number[] {
  return Array.from({ length: n + 1 }, (_, i) => a + ((b - a) * i) / n);
}

/** 侧视轮廓沿 X 拉成一块厚板,两面的边倒角 —— 直角方块在高光下就是「玩具」。 */
export function prism(outline: readonly Vec2[], x0: number, x1: number, bevel = 0.004): BufferGeometry {
  const n = outline.length;
  let area = 0;
  for (let i = 0; i < n; i++) {
    const a = outline[i] as Vec2;
    const b = outline[(i + 1) % n] as Vec2;
    area += a[0] * b[1] - b[0] * a[1];
  }
  const turn = Math.sign(area);
  const inset = outline.map((p, i): Vec2 => {
    const a = outline[(i + n - 1) % n] as Vec2;
    const b = outline[(i + 1) % n] as Vec2;
    const l0 = Math.hypot(p[0] - a[0], p[1] - a[1]) || 1;
    const l1 = Math.hypot(b[0] - p[0], b[1] - p[1]) || 1;
    const nx = -((p[1] - a[1]) / l0 + (b[1] - p[1]) / l1);
    const ny = (p[0] - a[0]) / l0 + (b[0] - p[0]) / l1;
    const l = Math.hypot(nx, ny) || 1;
    return [p[0] + (turn * bevel * nx) / l, p[1] + (turn * bevel * ny) / l];
  });
  const at = (x: number, ring: readonly Vec2[]): Vector3[] => ring.map(([z, y]) => new Vector3(x, y, z));
  return solid([at(x0, inset), at(x0 + bevel, outline), at(x1 - bevel, outline), at(x1, inset)]);
}

/** 折线按给定宽度加厚成一条带子的轮廓(支架用)。 */
function strap(path: readonly Vec2[], width: number): Vec2[] {
  const side = (s: number): Vec2[] =>
    path.map((p, i): Vec2 => {
      const a = path[Math.max(0, i - 1)] as Vec2;
      const b = path[Math.min(path.length - 1, i + 1)] as Vec2;
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [p[0] - (((b[1] - a[1]) / l) * s * width) / 2, p[1] + (((b[0] - a[0]) / l) * s * width) / 2];
    });
  return [...side(1), ...side(-1).reverse()];
}

type Skin = 'trim' | 'paint' | 'tailLamp' | 'steel' | 'carbon' | 'plate';

interface Piece {
  readonly geometry: BufferGeometry;
  readonly skin: Skin;
  readonly shadow?: boolean;
  /** 贴着车壳的薄件,变形时抬起一点。 */
  readonly decal?: boolean;
}

/** 同一种材质的零件并成一个网格,一台车多出来的绘制调用才压得住。 */
function combine(pieces: readonly Piece[]): Piece[] {
  const out: Piece[] = [];
  for (const piece of pieces) {
    const same = (o: Piece): boolean => o.skin === piece.skin && o.shadow === piece.shadow && o.decal === piece.decal;
    if (out.some(same)) continue;
    const batch = pieces.filter(same).map((o) => o.geometry);
    const geometry = batch.length > 1 ? mergeGeometries(batch) : piece.geometry;
    if (geometry === null) throw new Error('车尾零件合并失败');
    if (batch.length > 1) for (const g of batch) g.dispose();
    out.push({ ...piece, geometry });
  }
  return out;
}

/** 车壳在 (x, z) 处的上表面高度。 */
function topAt(shape: BodyShape, x: number, z: number): number {
  const half = bodyHalfSection(shape, z);
  const target = Math.abs(x);
  for (let i = half.length - 1; i > 0; i--) {
    const a = half[i] as Vector2;
    const b = half[i - 1] as Vector2;
    if (b.x >= target) return a.y + ((b.y - a.y) * (target - a.x)) / (b.x - a.x || 1);
  }
  return shape.shoulder(z);
}

/** 尾盖在这个 x 上最靠后、还没开始往下翻的位置。 */
function deckEnd(shape: BodyShape, x: number): number {
  let lo = REAR;
  let hi = REAR + 0.7;
  for (let i = 0; i < 20; i++) {
    const z = (lo + hi) / 2;
    if (z < shape.rearAt(x, topAt(shape, x, z)) + 0.035) lo = z;
    else hi = z;
  }
  return hi;
}

/** 车尾下沿那个深凹槽(扩散器通道),车型表里唯一一个凹得很深的图形。 */
function channel(style: CarStyle): Graphic | undefined {
  return style.back.find((g) => g.part === Part.Trim && (g.recess ?? 0) > 0.15);
}

/** 半边图形(x 从中线起)补成整圈。 */
function fullLoop(half: Graphic['shape']): Vec2[] {
  const side = half.filter((p) => p[0] > 0);
  return [...side, ...side.map((p): Vec2 => [-p[0], p[1]]).reverse()];
}

/**
 * 凹坑四周的一圈斜壁:从车壳表面向坑底收进去。车壳切出来的侧壁是直上直下的,
 * 正后方看过去完全没有面积,有了斜面才有明暗。轮廓坐标是 (x, 离地高度)。
 */
function bezel(shape: BodyShape, outline: readonly Vec2[], outer: number, inner: number, depth: number, floor: number): BufferGeometry {
  const n = outline.length;
  let area = 0;
  for (let i = 0; i < n; i++) {
    const a = outline[i] as Vec2;
    const b = outline[(i + 1) % n] as Vec2;
    area += a[0] * b[1] - b[0] * a[1];
  }
  const turn = Math.sign(area);
  const out = outline.map((p, i): Vec2 => {
    const a = outline[(i + n - 1) % n] as Vec2;
    const b = outline[(i + 1) % n] as Vec2;
    const l0 = Math.hypot(p[0] - a[0], p[1] - a[1]) || 1;
    const l1 = Math.hypot(b[0] - p[0], b[1] - p[1]) || 1;
    const nx = turn * ((p[1] - a[1]) / l0 + (b[1] - p[1]) / l1);
    const ny = -turn * ((p[0] - a[0]) / l0 + (b[0] - p[0]) / l1);
    const l = Math.hypot(nx, ny) || 1;
    return [nx / l, ny / l];
  });
  const rings: Vector3[][] = [];
  for (let i = 0; i <= n; i++) {
    const a = outline[i % n] as Vec2;
    const b = outline[(i + 1) % n] as Vec2;
    const na = out[i % n] as Vec2;
    const nb = out[(i + 1) % n] as Vec2;
    // 长边要分段,才能贴着保险杠的弧面走。
    const steps = i === n ? 1 : Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.07));
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      const nx = na[0] + (nb[0] - na[0]) * t;
      const ny = na[1] + (nb[1] - na[1]) * t;
      const point = (grow: number, dz: number): Vector3 => {
        const x = a[0] + (b[0] - a[0]) * t + nx * grow;
        const y = Math.max(floor, a[1] + (b[1] - a[1]) * t + ny * grow) + GROUND_Y;
        return new Vector3(x, y, shape.rearAt(x, y) + dz);
      };
      rings.push([point(outer, -0.008), point(outer + 0.004, 0.012), point(-inner, depth + 0.006), point(-inner, depth - 0.006), point(outer * 0.3, -0.009)]);
    }
  }
  return solid(rings);
}

/** 扩散器:凹槽里一块向后抬起的导流板,竖鳍从车底长出来、前端斜切,一路伸到保险杠外沿。 */
function diffuser(shape: BodyShape): Piece[] {
  const cavity = channel(shape.style);
  if (cavity === undefined) return [];
  const H = (h: number): number => h + GROUND_Y;
  const floor = (z: number): number => floorLine(z) + GROUND_Y;
  const half = Math.max(...cavity.shape.map((p) => p[0]));
  // 通道两侧的高度(中间给排气让位的台阶不算)。
  const top = Math.min(...cavity.shape.map((p) => p[1]).filter((h) => h > 0.3));
  const shadow = shape.style.wing === 'gt';
  const pieces: Piece[] = [];
  const add = (geometry: BufferGeometry, skin: Skin = 'carbon'): void =>
    void pieces.push({ geometry, skin, shadow: skin === 'carbon' && shadow });
  const fin = (x: number, thickness: number, low: number): void => {
    const end = shape.rearAt(x, H(0.27)) - 0.028;
    const crest = Math.min(0.33, top - 0.04);
    add(
      prism(
        [
          [-1.5, floor(-1.5) + 0.012],
          [end + 0.24, H(0.26)],
          [end + 0.03, H(crest)],
          [end, H(crest - 0.025)],
          [end + 0.008, H(low + 0.03)],
          [end + 0.06, H(low)],
          [end + 0.26, H(low - 0.012)],
          [-1.62, floor(-1.62) - 0.012],
        ],
        x - thickness / 2,
        x + thickness / 2,
      ),
    );
  };
  for (const s of [-1, 1]) {
    fin(s * half * 0.32, 0.018, 0.145);
    fin(s * half * 0.68, 0.018, 0.145);
    fin(s * (half + 0.012), 0.032, 0.165);
  }
  add(
    sweep(span(-half + 0.02, half - 0.02, 20), (x) => {
      const z = shape.rearAt(x, H(0.27));
      return [
        [z + 0.25, H(0.215)],
        [z + 0.13, H(top - 0.08)],
        [z + 0.135, H(top - 0.095)],
        [z + 0.25, H(0.2)],
      ];
    }),
    'trim',
  );
  // 通道口的包边:和保险杠下沿连成一体。
  add(bezel(shape, fullLoop(cavity.shape), 0.022, 0.028, 0.045, 0.232));
  return pieces;
}

/** 尾管端头的颜色顺序:外壁亮钢 → 卷边 → 夹层暗 → 内管烧蓝 → 炭黑。 */
const PIPE_TINTS: readonly (readonly [number, number, number])[] = [
  [165, 167, 172],
  [190, 192, 196],
  [215, 216, 220],
  [150, 150, 160],
  [14, 14, 16],
  [112, 104, 130],
  [58, 76, 122],
  [20, 24, 38],
  [4, 4, 4],
  [2, 2, 2],
];
const PIPE_PROFILE: readonly Vec2[] = [
  [1, -0.3],
  [1, -0.007],
  [0.95, 0],
  [0.87, -0.005],
  [0.85, -0.05],
  [0.77, -0.012],
  [0.72, -0.018],
  [0.7, -0.05],
  [0.69, -0.14],
  [0.02, -0.14],
];

/** 旋转体尾端朝 −Z 摆好,uv 的 v 指到色带上的某一格。 */
function lathe(profile: readonly Vec2[], radius: number, tint: (i: number) => number, segments = 24): BufferGeometry {
  const g = new LatheGeometry(
    profile.map(([r, y]) => new Vector2(r * radius, y)),
    segments,
  );
  const uv = g.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.5, (tint(i % profile.length) + 0.5) / PIPE_TINTS.length);
  g.rotateX(-Math.PI / 2);
  return creased(g);
}

function exhaust(shape: BodyShape): Piece[] {
  const { x: xs, height, radius } = shape.style.exhaust;
  const y = height + GROUND_Y;
  return xs.flatMap((x): Piece[] => {
    // 管口伸出保险杠外沿几厘米,管身一直插到凹槽底。
    const lip = shape.rearAt(x, y) - 0.042;
    const tip = lathe(PIPE_PROFILE, radius, (i) => i);
    tip.translate(x, y, lip);
    // 黑色套圈箍在管口后面,管子才不像是直接插进车里的。
    const collar = lathe(
      [
        [1.0, -0.045],
        [1.2, -0.036],
        [1.24, -0.01],
        [1.14, 0],
        [1.0, -0.006],
      ],
      radius,
      () => 0,
    );
    collar.translate(x, y, lip + 0.024);
    return [
      { geometry: tip, skin: 'steel' },
      { geometry: collar, skin: 'trim' },
    ];
  });
}

/** 图形在某个高度上覆盖的 |x| 区间。 */
function rowSpan(shape: Graphic['shape'], h: number): Vec2 | null {
  const hits: number[] = [];
  for (let i = 0, j = shape.length - 1; i < shape.length; j = i++) {
    const a = shape[i] as Vec2;
    const b = shape[j] as Vec2;
    if (a[1] <= h === b[1] <= h) continue;
    hits.push(a[0] + ((b[0] - a[0]) * (h - a[1])) / (b[1] - a[1]));
  }
  return hits.length < 2 ? null : [Math.min(...hits), Math.max(...hits)];
}

/** 车尾内凹格栅里的横叶片:只有凹进去一块贴图还是平的,叶片的层次才有纵深。 */
function louvres(shape: BodyShape): Piece[] {
  const pieces: Piece[] = [];
  for (const g of shape.style.back) {
    if (g.part !== Part.Grille || g.recess === undefined) continue;
    const hs = g.shape.map((p) => p[1]);
    const low = Math.min(...hs);
    const high = Math.max(...hs);
    const count = Math.max(1, Math.round((high - low) / 0.04));
    const depth = g.recess * 0.3;
    for (let k = 0; k < count; k++) {
      const h = low + ((high - low) * (k + 0.5)) / count;
      const row = rowSpan(g.shape, h);
      if (row === null) continue;
      const [a, b] = [row[0] + (row[0] > 0.01 ? 0.015 : 0), row[1] - 0.015];
      if (b - a < 0.05) continue;
      const ranges: Vec2[] = row[0] <= 0.01 ? [[-b, b]] : [[a, b], [-b, -a]];
      const y = h + GROUND_Y;
      for (const [x0, x1] of ranges) {
        pieces.push({
          skin: 'trim',
          geometry: sweep(span(x0, x1, Math.ceil((x1 - x0) / 0.08)), (x) => {
            const z = shape.rearAt(x, y) + depth;
            return [
              [z, y - 0.006],
              [z + 0.004, y + 0.004],
              [z + 0.03, y + 0.01],
              [z + 0.03, y + 0.002],
            ];
          }),
        });
      }
    }
  }
  return pieces;
}

const PLATE_W = 0.46;
const PLATE_H = 0.11;

function plate(shape: BodyShape): Piece[] {
  // 车型表里对应位置开了一个车漆色的浅坑,车牌跟着它走。
  const pocket = shape.style.back.find((g) => g.part === Part.Paint && g.recess !== undefined);
  if (pocket === undefined) return [];
  const hs = pocket.shape.map((p) => p[1]);
  const y = (Math.min(...hs) + Math.max(...hs)) / 2 + GROUND_Y;
  const recess = pocket.recess ?? 0;
  // 顺着保险杠的坡度斜着贴,下沿才不会陷进车壳;中间鼓出来多少就整体退多少。
  const bottom = shape.rearAt(0, y - PLATE_H / 2);
  const top = shape.rearAt(0, y + PLATE_H / 2);
  const bow = shape.rearAt(0, y) - (bottom + top) / 2;
  const at = (v: number): number => bottom + (top - bottom) * v + Math.min(0, bow) + recess - 0.007;
  const slab = (w: number, grow: number, z0: number, z1: number): BufferGeometry =>
    sweep(span(-w / 2, w / 2, 6), () => [
      [at(0) + z0, y - PLATE_H / 2 - grow],
      [at(1) + z0, y + PLATE_H / 2 + grow],
      [at(1) + z1, y + PLATE_H / 2 + grow],
      [at(0) + z1, y - PLATE_H / 2 - grow],
    ]);
  const face = new BufferGeometry();
  const position: number[] = [];
  const normal: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  const tilt = new Vector3(0, top - bottom, -PLATE_H).normalize();
  for (let j = 0; j <= 1; j++) {
    for (let i = 0; i <= 8; i++) {
      position.push((i / 8 - 0.5) * PLATE_W, y + (j - 0.5) * PLATE_H, at(j) - 0.0015);
      normal.push(0, tilt.y, tilt.z);
      // 从车后看,右手边是 −X。
      uv.push(1 - i / 8, j);
      if (j === 0 && i < 8) index.push(i, i + 9, i + 1, i + 1, i + 9, i + 10);
    }
  }
  face.setAttribute('position', new Float32BufferAttribute(position, 3));
  face.setAttribute('normal', new Float32BufferAttribute(normal, 3));
  face.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  face.setIndex(index);
  const pieces: Piece[] = [
    { geometry: face, skin: 'plate', decal: true },
    { geometry: slab(PLATE_W + 0.016, 0.007, 0, 0.007), skin: 'trim' },
    // 坑口的斜壁用车漆色:上沿背光、下沿受光,正后方也看得出是凹进去的。
    {
      geometry: bezel(shape, fullLoop(pocket.shape), 0.016, 0.024, recess, 0.24),
      skin: 'paint',
      shadow: shape.style.wing === 'roof' || shape.style.wing === 'deck',
    },
  ];
  for (const x of [-0.15, 0.15]) {
    const screw = lathe(
      [
        [1, -0.004],
        [0.8, 0],
        [0.02, 0.001],
      ],
      0.008,
      () => 1,
      10,
    );
    screw.translate(x, y + PLATE_H * 0.36, at(0.86) - 0.0025);
    pieces.push({ geometry: screw, skin: 'steel' });
  }
  // 牌照灯的小凹条:盖在车牌上沿,下面露两颗灯罩。
  const lampY = y + PLATE_H / 2 + 0.02;
  const z = shape.rearAt(0, lampY) + 0.012;
  pieces.push({
    skin: 'trim',
    geometry: sweep(span(-0.12, 0.12, 4), () => [
      [z + 0.01, lampY - 0.01],
      [z - 0.016, lampY - 0.004],
      [z - 0.014, lampY + 0.008],
      [z + 0.01, lampY + 0.012],
    ]),
  });
  for (const x of [-0.07, 0.07]) {
    pieces.push({
      skin: 'steel',
      geometry: sweep([x - 0.02, x + 0.02], () => [
        [z - 0.012, lampY - 0.008],
        [z - 0.002, lampY - 0.01],
        [z - 0.002, lampY - 0.006],
        [z - 0.012, lampY - 0.004],
      ]),
    });
  }
  return pieces;
}

/** 没有尾翼的车:尾盖后沿一道翘起的鸭尾,后立面下面压一道黑缝,正后方看得出是单独一层。 */
function ducktail(shape: BodyShape, rise: number, half: number): Piece[] {
  const taper = (x: number): number => 1 - Math.abs(x / half) ** 3;
  const at = (x: number): { z: number; s: (d: number) => number; lip: number } => {
    const z = deckEnd(shape, x);
    // 两端沉进尾盖里:停在表面上会露出一个翘起的尖角。
    const sunk = 0.03 * (1 - taper(x)) ** 2;
    const s = (d: number): number => topAt(shape, x, z + d) - sunk;
    return { z, s, lip: s(0.02) + rise * taper(x) + 0.002 };
  };
  return [
    {
      skin: 'paint',
      // 按贴面件处理:撞皱时切得细一些、稍微抬起,尾盖才不会从底下顶穿。
      decal: true,
      geometry: sweep(span(-half, half, 28), (x) => {
        const t = taper(x);
        const { z, s, lip } = at(x);
        return [
          [z + 0.2, s(0.2) - 0.008],
          [z + 0.09, s(0.09) + rise * t * 0.35],
          [z - 0.006, lip],
          [z - 0.026, lip - 0.007],
          [z - 0.022, lip - 0.012 - 0.02 * t],
          [z + 0.03, s(0.03) - 0.025],
          [z + 0.12, s(0.12) - 0.02],
        ];
      }),
    },
    {
      skin: 'trim',
      decal: true,
      geometry: sweep(span(-half * 0.94, half * 0.94, 24), (x) => {
        const t = taper(x);
        const { z, lip } = at(x);
        const y = lip - 0.012 - 0.02 * t;
        return [
          [z - 0.016, y + 0.001],
          [z - 0.008, y - 0.014],
          [z + 0.03, y - 0.022],
          [z + 0.03, y + 0.002],
        ];
      }),
    },
  ];
}

/**
 * 倒装翼型(赛车翼吸力面朝下):前缘圆、后缘薄、尾部上翘,后缘带一条格尼襟翼。
 * `lead` 是前缘的 (z, y)。
 */
function wingSection(lead: Vec2, chord: number, pitch: number): Vec2[] {
  const n = 10;
  const upper: Vec2[] = [];
  const lower: Vec2[] = [];
  const place = (t: number, y: number): Vec2 => [
    lead[0] - t * chord * Math.cos(pitch) + y * Math.sin(pitch),
    lead[1] + t * chord * Math.sin(pitch) + y * Math.cos(pitch),
  ];
  for (let i = 0; i <= n; i++) {
    const t = (i / n) ** 1.5;
    const thick = chord * 0.75 * (0.297 * Math.sqrt(t) - 0.126 * t - 0.352 * t * t + 0.284 * t ** 3 - 0.101 * t ** 4);
    const camber = -chord * 0.3 * t * (1 - t);
    upper.push(place(t, camber + thick));
    if (i > 0 && i < n) lower.unshift(place(t, camber - thick));
  }
  upper.push(place(1, 0.022), place(0.975, 0.022), place(0.97, -0.004));
  return [...upper, ...lower];
}

/** 赛车大尾翼:鹅颈支架从上面吊住翼面,下表面保持干净。 */
function gtWing(shape: BodyShape): Piece[] {
  const deckZ = REAR + 0.42;
  const deck = topAt(shape, 0.4, deckZ);
  const y = deck + 0.25;
  const lead = REAR + 0.34;
  const pieces: Piece[] = [];
  const add = (geometry: BufferGeometry): void => void pieces.push({ geometry, skin: 'carbon', shadow: true });
  add(sweep(span(-0.8, 0.8, 14), () => wingSection([lead, y], 0.27, 0.2)));
  for (const s of [-1, 1]) {
    add(
      prism(
        [
          [lead + 0.015, y + 0.028],
          [lead - 0.05, y + 0.052],
          [lead - 0.27, y + 0.088],
          [lead - 0.295, y + 0.07],
          [lead - 0.29, y - 0.03],
          [lead - 0.25, y - 0.066],
          [lead - 0.09, y - 0.07],
          [lead - 0.01, y - 0.03],
        ],
        s * 0.8 - 0.007,
        s * 0.8 + 0.007,
      ),
    );
    add(
      prism(
        strap(
          [
            [deckZ + 0.04, deck - 0.01],
            [deckZ + 0.035, y - 0.03],
            [deckZ + 0.012, y + 0.052],
            [lead - 0.01, y + 0.082],
            [lead - 0.08, y + 0.062],
            [lead - 0.11, y + 0.022],
          ],
          0.034,
        ),
        s * 0.4 - 0.01,
        s * 0.4 + 0.01,
        0.003,
      ),
    );
    add(
      prism(
        [
          [deckZ + 0.11, topAt(shape, 0.4, deckZ + 0.11) - 0.012],
          [deckZ + 0.085, topAt(shape, 0.4, deckZ + 0.085) + 0.018],
          [deckZ - 0.005, deck + 0.022],
          [deckZ - 0.04, topAt(shape, 0.4, deckZ - 0.04) - 0.012],
        ],
        s * 0.4 - 0.03,
        s * 0.4 + 0.03,
        0.006,
      ),
    );
  }
  return pieces;
}

/** 房车尾箱翼:车漆色厚翼片,两端的立柱直接落在尾箱盖上,后缘一条黑胶唇。 */
function deckWing(shape: BodyShape): Piece[] {
  const z = REAR + 0.34;
  const y = topAt(shape, 0.66, z) + 0.14;
  const lead = REAR + 0.36;
  const pieces: Piece[] = [
    { skin: 'paint', shadow: true, geometry: sweep(span(-0.74, 0.74, 14), () => wingSection([lead, y], 0.23, 0.12)) },
    {
      skin: 'trim',
      geometry: sweep(span(-0.73, 0.73, 14), () => [
        [lead - 0.212, y + 0.038],
        [lead - 0.236, y + 0.062],
        [lead - 0.248, y + 0.06],
        [lead - 0.232, y + 0.022],
      ]),
    },
  ];
  for (const s of [-1, 1]) {
    pieces.push({
      skin: 'paint',
      shadow: true,
      geometry: prism(
        [
          [lead + 0.012, y + 0.014],
          [lead - 0.16, y + 0.035],
          [lead - 0.23, y + 0.045],
          [lead - 0.2, topAt(shape, 0.72, lead - 0.2) - 0.015],
          [lead + 0.06, topAt(shape, 0.72, lead + 0.06) - 0.015],
        ],
        s * 0.73 - 0.022,
        s * 0.73 + 0.022,
        0.008,
      ),
    });
  }
  return pieces;
}

/** 掀背的车顶扰流板:从车顶面上顺着长出去,两侧沿后窗边往下包,尾沿嵌高位刹车灯。 */
function roofSpoiler(shape: BodyShape): Piece[] {
  const { roof, style } = shape;
  const front = -1.36;
  const low = style.glass.rear[1];
  const back = low - 0.02;
  const edge = (z: number): number =>
    shape.cabinWidth(z) - style.tumblehome * Math.max(0, roof(z) - Math.min(shape.crown(z), shape.shoulder(z)));
  const half = edge(-1.55) - 0.01;
  const drop = (x: number): number => 0.085 * Math.abs(x / (half + 0.01)) ** 4;
  const tip = roof(front) - 0.042;
  const pieces: Piece[] = [
    {
      skin: 'paint',
      shadow: true,
      geometry: sweep(span(-half, half, 24), (x) => {
        const d = drop(x);
        return [
          [front, roof(front) - d - 0.008],
          [-1.52, roof(-1.52) - d + 0.012],
          [-1.68, tip + 0.022 - d],
          [back, tip - d],
          [back + 0.012, tip - 0.034 - d],
          [-1.74, tip - 0.05 - d],
          [-1.62, roof(-1.62) - d - 0.03],
          [front - 0.06, roof(front - 0.06) - d - 0.04],
        ];
      }),
    },
    {
      skin: 'trim',
      geometry: sweep(span(-0.17, 0.17, 6), () => [
        [back + 0.03, tip - 0.006],
        [back - 0.006, tip - 0.006],
        [back - 0.004, tip - 0.032],
        [back + 0.03, tip - 0.034],
      ]),
    },
    {
      skin: 'tailLamp',
      geometry: sweep(span(-0.14, 0.14, 6), () => [
        [back, tip - 0.013],
        [back - 0.012, tip - 0.014],
        [back - 0.011, tip - 0.025],
        [back, tip - 0.026],
      ]),
    },
  ];
  for (const s of [-1, 1]) {
    const x = s * (half - 0.012);
    pieces.push({
      skin: 'trim',
      geometry: prism(
        [
          [-1.56, roof(-1.56) - drop(x) - 0.012],
          [back + 0.02, tip - drop(x) - 0.016],
          [low - 0.008, roof(-1.79) - drop(x) - 0.03],
          [low + 0.03, roof(-1.82) - drop(x) - 0.05],
          [-1.72, roof(-1.72) - drop(x) - 0.04],
        ],
        x - 0.018,
        x + 0.018,
        0.006,
      ),
    });
  }
  return pieces;
}

function rearPieces(shape: BodyShape): Piece[] {
  const { wing, roof } = shape.style;
  const pieces = [...diffuser(shape), ...exhaust(shape), ...louvres(shape), ...plate(shape)];
  if (wing === 'gt') pieces.push(...gtWing(shape));
  else if (wing === 'deck') pieces.push(...deckWing(shape));
  else if (wing === 'roof') pieces.push(...roofSpoiler(shape));
  // 尾部越翘的车鸭尾越明显;尾盖本来就往下溜的只收一道薄边。
  else pieces.push(...ducktail(shape, (roof[0]?.[1] ?? 1) > 0.94 ? 0.058 : 0.046, 0.66));
  return combine(pieces);
}

/** 5×7 点阵,只放车牌用得到的字。每行一个 5 位掩码。 */
const GLYPHS: Readonly<Record<string, readonly number[]>> = {
  D: [30, 17, 17, 17, 17, 17, 30],
  R: [30, 17, 17, 30, 20, 18, 17],
  F: [31, 16, 16, 30, 16, 16, 16],
  T: [31, 4, 4, 4, 4, 4, 4],
  L: [16, 16, 16, 16, 16, 16, 31],
  '0': [14, 17, 19, 21, 25, 17, 14],
  '1': [4, 12, 4, 4, 4, 4, 14],
  '2': [14, 17, 1, 2, 4, 8, 31],
  '3': [30, 1, 1, 14, 1, 1, 30],
  '4': [2, 6, 10, 18, 31, 2, 2],
  '5': [31, 16, 30, 1, 1, 17, 14],
  '6': [6, 8, 16, 30, 17, 17, 14],
  '7': [31, 1, 2, 4, 8, 8, 8],
  '8': [14, 17, 17, 14, 17, 17, 14],
  '9': [14, 17, 17, 15, 1, 2, 12],
};

function plateTexture(text: string): DataTexture {
  const w = 256;
  const h = 64;
  const data = new Uint8Array(w * h * 4);
  const fill = (x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number): void => {
    for (let y = y0; y < y1; y++) {
      // DataTexture 第一行在下面。
      for (let x = x0; x < x1; x++) data.set([r, g, b, 255], ((h - 1 - y) * w + x) * 4);
    }
  };
  const write = (s: string, x: number, y: number, scale: number, gap: number, tone: number): void => {
    for (const ch of s) {
      GLYPHS[ch]?.forEach((row, j) => {
        for (let i = 0; i < 5; i++) {
          if (row & (16 >> i)) fill(x + i * scale, y + j * scale, x + (i + 1) * scale, y + (j + 1) * scale, tone, tone, tone);
        }
      });
      x += ch === ' ' ? 3 * scale : 5 * scale + gap;
    }
  };
  fill(0, 0, w, h, 28, 28, 30);
  fill(4, 4, w - 4, h - 4, 214, 215, 210);
  fill(4, 4, 30, h - 4, 24, 52, 128);
  write('DL', 8, 42, 2, 2, 220);
  write(text, 44, 14, 5, 5, 22);
  const t = new DataTexture(data, w, h);
  t.colorSpace = SRGBColorSpace;
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

/** 钛合金烧出来的颜色:管口泛蓝,往里过渡到紫和金。 */
const BURNT_TINTS: readonly (readonly [number, number, number])[] = [[196, 150, 92], [92, 104, 190], [128, 92, 168]];

function steelTexture(burnt: boolean): DataTexture {
  const tints = burnt ? [...BURNT_TINTS, ...PIPE_TINTS.slice(BURNT_TINTS.length)] : PIPE_TINTS;
  const data = new Uint8Array(tints.flatMap(([r, g, b]) => [r, g, b, 255]));
  const t = new DataTexture(data, 1, PIPE_TINTS.length);
  t.colorSpace = SRGBColorSpace;
  t.magFilter = LinearFilter;
  t.minFilter = LinearFilter;
  t.needsUpdate = true;
  return t;
}

/** 2×2 斜纹碳布,uv 按米。 */
export function carbonTexture(): DataTexture {
  const n = 32;
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const warp = ((x >> 2) - (y >> 2) + 64) % 4 < 2;
      const along = (((warp ? y : x) & 3) + 0.5) / 4;
      const v = Math.round((warp ? 30 : 17) + 14 * Math.sin(along * Math.PI));
      data.set([v, v, v + 2, 255], (y * n + x) * 4);
    }
  }
  const t = new DataTexture(data, n, n);
  t.colorSpace = SRGBColorSpace;
  t.wrapS = RepeatWrapping;
  t.wrapT = RepeatWrapping;
  t.repeat.set(14, 14);
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

const masters = new WeakMap<CarStyle, readonly Piece[]>();

/** 把车尾零件装上去。 */
export function addRear(
  parent: Group,
  shape: BodyShape,
  shared: { readonly trim: Material; readonly paint: Material; readonly tailLamp: Material },
  hull: Color,
  raceNumber?: number,
): void {
  let list = masters.get(shape.style);
  if (list === undefined) {
    list = rearPieces(shape);
    masters.set(shape.style, list);
  }
  // 车身上印了号就跟着它;幽灵、安全车没有号,从车漆颜色算一个固定的。
  const number = raceNumber ?? 1 + ((hull.getHex() * 7) % 98);
  const made = new Map<Skin, Material>();
  const material = (skin: Skin): Material => {
    if (skin === 'trim' || skin === 'paint' || skin === 'tailLamp') return shared[skin];
    let m = made.get(skin);
    if (m === undefined) {
      if (skin === 'steel') {
        m = new MeshStandardMaterial({ map: steelTexture(shape.style.exhaust.burnt === true), roughness: 0.28, metalness: 0.85, side: DoubleSide });
      } else if (skin === 'carbon') {
        m = new MeshPhysicalMaterial({ map: carbonTexture(), roughness: 0.55, metalness: 0, clearcoat: 0.35, clearcoatRoughness: 0.25, envMapIntensity: 0.55 });
      } else {
        const map = plateTexture(`DRFT ${String(number).padStart(2, '0')}`);
        m = new MeshStandardMaterial({ map, color: new Color(0.8, 0.8, 0.8), roughness: 0.35, metalness: 0.1 });
      }
      made.set(skin, m);
    }
    return m;
  };
  for (const piece of list) {
    const mesh = new Mesh(piece.geometry.clone(), material(piece.skin));
    if (piece.shadow === true) {
      mesh.castShadow = true;
      // 车漆件里有贴在坑口的薄斜壁,接自阴影会出黑色的条纹。
      mesh.receiveShadow = piece.skin !== 'paint';
    }
    if (piece.decal === true) mesh.userData['damage'] = 'decal';
    parent.add(mesh);
  }
}
