import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  DoubleSide,
  InstancedMesh,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  MeshStandardMaterial,
  Quaternion,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
  Vector3,
} from 'three';
import type { Course } from '../game/course';
import { createGroundHit } from '../game/groundQuery';
import { pitRowIndex, type PitLane } from '../game/pitLane';
import { GRAVEL_WIDTH } from './terrainMesh';

/*
 * 护墙外的草丛。
 *
 * 照片和程序化画面差得最明显的一处是「地面是一张平贴图」:真实路边几十米内
 * 全是有高度的草,低太阳下它们自己投影、逆光发亮,地平面因此有了质感和尺度。
 * 这里用交叉的草叶卡片(和树叶同一套做法)沿赛道两侧撒一圈,越靠近护墙越密。
 *
 * 和树/建筑同一套规矩:不碰撞、**不消耗随机数**(整数哈希),同 seed 不变。
 */

const TEX = 64;
/** 草带从护墙外多远开始、延伸多宽(米)。 */
const BAND_START = 1.2;
const BAND_WIDTH = 70;
/** 碎石带里还留下多少草:真实的墙根总有零星杂草,一棵不剩反而像地毯接缝。 */
const WEED_KEEP = 0.12;
/** 每个赛道采样行、每一侧最多几丛。 */
const PER_SIX_METRES = 40;

interface GrassStyle {
  density: number;
  color: readonly [number, number, number];
  height: number;
}

function styleFor(theme: string): GrassStyle {
  // 颜色是线性反照率,和地形色板同一量级,只是更绿/更黄,免得草从地面上「浮」出来。
  if (theme === '荒漠') return { density: 0.55, color: [0.2, 0.16, 0.08], height: 0.6 };
  if (theme === '火山') return { density: 0.4, color: [0.06, 0.07, 0.035], height: 0.45 };
  return { density: 0.9, color: [0.085, 0.11, 0.045], height: 0.6 };
}

function hash01(a: number, b: number, c: number): number {
  let h = (a * 374761393 + b * 668265263 + c * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** 草叶贴图:一丛从底部中间长出、向两侧散开的细叶,根部暗、叶尖亮。 */
export function grassBladePixels(): Uint8Array {
  const data = new Uint8Array(TEX * TEX * 4);
  for (let i = 0; i < 46; i++) {
    // 根部收拢、叶尖往外散:一丛草是从一小块地里长出来的。根铺满整条底边的话,
    // 三张交叉卡片的底边会在地上露出一个星形的尖角。
    const spread = hash01(i, 1, 31) - 0.5;
    const root = TEX / 2 + spread * 26;
    const tall = (0.45 + 0.55 * hash01(i, 2, 31)) * (1 - 0.55 * Math.abs(spread)) * (TEX - 2);
    const lean = spread * 34 + (hash01(i, 3, 31) - 0.5) * 16;
    const width = 1.2 + hash01(i, 4, 31) * 1.3;
    const tone = 0.75 + 0.45 * hash01(i, 5, 31);
    for (let y = 0; y < tall; y++) {
      const t = y / tall;
      const cx = root + lean * t * t;
      const w = width * (1 - t * 0.85);
      for (let x = Math.floor(cx - w - 1); x <= cx + w + 1; x++) {
        if (x < 0 || x >= TEX) continue;
        if (Math.abs(x - cx) > w) continue;
        // 纹理 v=0 在底部:DataTexture 第 0 行对应 uv.y=0。
        const o = (y * TEX + x) * 4;
        const lum = Math.min(255, Math.round(255 * tone * (0.45 + 0.6 * t)));
        data[o] = lum;
        data[o + 1] = lum;
        data[o + 2] = lum;
        data[o + 3] = 255;
      }
    }
  }
  return data;
}

/** 三张交叉卡片,宽 1、高 1,底边在 y=0。 */
function tuftGeometry(): BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const normal: number[] = [];
  for (let k = 0; k < 3; k++) {
    const a = (k * Math.PI) / 3;
    const cx = Math.cos(a) * 0.5;
    const cz = Math.sin(a) * 0.5;
    pos.push(-cx, 0, -cz, cx, 0, cz, cx, 1, cz, -cx, 0, -cz, cx, 1, cz, -cx, 1, -cz);
    uv.push(0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1);
    // 法线朝上偏:草丛受光应该像地面一样跟着太阳高度走,而不是像一块竖着的板。
    for (let v = 0; v < 6; v++) normal.push(0, 1, 0);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(normal), 3));
  return g;
}

export interface GrassSpot {
  x: number;
  z: number;
  scale: number;
  seed: number;
  /** 长在路肩条带上的草要用条带的高度,不是地形的。 */
  y?: number;
}

export function planGrass(
  course: Course,
  theme: string,
  pit: PitLane | null,
  zones: readonly { x: number; z: number; r: number }[],
): GrassSpot[] {
  const style = styleFor(theme);
  const samples = course.layout.samples;
  const spots: GrassSpot[] = [];
  const perRow = Math.round((PER_SIX_METRES * course.layout.spacing) / 6);
  samples.forEach((s, row) => {
    for (const side of [-1, 1] as const) {
      if (side === 1 && pit !== null && pitRowIndex(pit, row) >= 0) continue;
      for (let k = 0; k < perRow; k++) {
        const seed = row * 64 + (side + 1) * 16 + k;
        // 平方让草往护墙根下集中,远处渐稀 —— 那里本来就被地形和树挡住。
        const t = hash01(seed, 1, 41);
        if (hash01(seed, 2, 41) > style.density * (1 - 0.6 * t)) continue;
        const out = BAND_START + t * t * BAND_WIDTH;
        if (out < GRAVEL_WIDTH && hash01(seed, 9, 41) > WEED_KEEP) continue;
        const d = side * (course.outerHalfWidth + out);
        const along = (hash01(seed, 3, 41) - 0.5) * course.layout.spacing;
        const x = s.x - s.tangentZ * d + s.tangentX * along;
        const z = s.z + s.tangentX * d + s.tangentZ * along;
        // 发卡弯内侧很窄,撒出去的草会落到对面那段路上。
        if (course.surfaceEdgeDistance(x, z) < BAND_START) continue;
        if (zones.some((zone) => (zone.x - x) ** 2 + (zone.z - z) ** 2 < zone.r * zone.r)) continue;
        spots.push({ x, z, scale: style.height * (0.6 + 0.8 * hash01(seed, 4, 41)), seed });
      }
    }
  });
  return spots;
}

/** 护墙**内侧**墙根那一条杂草的宽度(米)。 */
const VERGE_BAND = 1.1;
const VERGE_PER_SIX_METRES = 9;

/**
 * 护墙内侧墙根的矮草。追尾视角里护墙外的地面基本被墙挡住,墙内这一条才是
 * 玩家真正看得见的草。纯装饰:不碰撞,贴墙根 1 米,正常跑不到。
 *
 * 轮胎墙占着墙根的地方不长;维修道那几行右侧没有墙,也不长。
 */
export function planVerge(course: Course, theme: string, pit: PitLane | null): GrassSpot[] {
  const style = styleFor(theme);
  const spots: GrassSpot[] = [];
  const hit = createGroundHit();
  const perRow = Math.round((VERGE_PER_SIX_METRES * course.layout.spacing) / 6);
  course.layout.samples.forEach((s, row) => {
    for (const side of [-1, 1] as const) {
      if (side === 1 && pit !== null && pitRowIndex(pit, row) >= 0) continue;
      for (let k = 0; k < perRow; k++) {
        const seed = row * 32 + (side + 1) * 8 + k;
        // 成片地长、成片地秃,而不是均匀一排:密度按二十来米一段变化。
        const patch = hash01(Math.floor((row * course.layout.spacing) / 24), side, 57);
        if (hash01(seed, 1, 57) > style.density * (0.25 + 0.75 * patch)) continue;
        const t = hash01(seed, 2, 57);
        const d = side * (course.outerHalfWidth - 0.15 - t * t * VERGE_BAND);
        const along = (hash01(seed, 3, 57) - 0.5) * course.layout.spacing;
        const x = s.x - s.tangentZ * d + s.tangentX * along;
        const z = s.z + s.tangentX * d + s.tangentZ * along;
        course.sample(x, z, hit);
        if (!hit.onTrack || hit.inPit || hit.softLeft || hit.softRight) continue;
        if (Math.abs(hit.lateral) < course.outerHalfWidth - VERGE_BAND - 0.3) continue;
        spots.push({ x, z, scale: style.height * (0.35 + 0.45 * hash01(seed, 4, 57)), seed, y: hit.height });
      }
    }
  });
  return spots;
}

export function createGrass(
  course: Course,
  theme: string,
  pit: PitLane | null,
  zones: readonly { x: number; z: number; r: number }[],
): InstancedMesh {
  const style = styleFor(theme);
  const spots = [...planGrass(course, theme, pit, zones), ...planVerge(course, theme, pit)];
  const tex = new DataTexture(grassBladePixels(), TEX, TEX, RGBAFormat, UnsignedByteType);
  tex.colorSpace = SRGBColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.needsUpdate = true;
  const material = new MeshStandardMaterial({
    map: tex,
    color: new Color().setRGB(style.color[0], style.color[1], style.color[2]).multiplyScalar(2.2),
    // 细叶远处 mip 平均后 alpha 掉到阈值以下会闪(铁丝网同样的问题),用哈希保覆盖率。
    alphaHash: true,
    side: DoubleSide,
    roughness: 0.9,
    metalness: 0,
  });
  const mesh = new InstancedMesh(tuftGeometry(), material, Math.max(1, spots.length));
  mesh.name = 'grass';
  const matrix = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const pos = new Vector3();
  const scl = new Vector3();
  const tint = new Color();
  spots.forEach((s, i) => {
    pos.set(s.x, (s.y ?? course.groundHeightAt(s.x, s.z)) - 0.03, s.z);
    q.setFromAxisAngle(up, hash01(s.seed, 5, 41) * Math.PI * 2);
    const w = s.scale * (1.4 + hash01(s.seed, 6, 41));
    scl.set(w, s.scale, w);
    matrix.compose(pos, q, scl);
    mesh.setMatrixAt(i, matrix);
    const v = 0.75 + 0.5 * hash01(s.seed, 7, 41);
    mesh.setColorAt(i, tint.setRGB(v, v * (0.95 + 0.1 * hash01(s.seed, 8, 41)), v * 0.9));
  });
  mesh.count = spots.length;
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  return mesh;
}
