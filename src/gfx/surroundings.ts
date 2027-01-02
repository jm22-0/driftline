import { WEAR_GLSL } from './wearGlsl';
import { buildingHash } from '../core/hash';
import { BufferAttribute, BufferGeometry, DoubleSide, Group, Mesh, MeshStandardMaterial, NoColorSpace } from 'three';
import type { Course } from '../game/course';
import type { PitLane } from '../game/pitLane';
import { PIT_BUILDING, RUNOFF } from '../game/tuning';
import { truckBoxes } from './paddock';
import { tiledTexture } from './textures';

/**
 * 赛场外的建筑群:围场(车队运输车 + 接待楼 + 塔台)和散布在赛道周边的
 * 办公楼、厂房。
 *
 * 人类原话「这个赛场太空了」。真实赛道外面从来不是荒地:围场里停满车队的
 * 大货车,周围是赛道自己的办公楼、媒体中心、仓库。这些东西离赛道几十米,
 * **只负责让地平线以下不再是一片空地**,所以:
 *
 * - 不做碰撞:全部在护墙外很远的地方,车到不了。
 * - **不消耗随机数**:位置和尺寸用整数哈希定,不走注入的 PRNG —— 动了 PRNG
 *   序列,后面的地形、配色、天气全会跟着变。
 * - 整个建筑群合并成三个网格(玻璃楼、厂房、运输车),三次绘制。
 *
 * 造型是方盒子 —— 建筑本来就是方盒子,这一类是程序化做得像的那一半。
 * 真实感靠立面贴图(按米铺,窗户尺寸在哪栋楼上都一样)和阴影。
 */

/** 立面贴图一格代表的尺寸(米):一个开间宽、一层楼高。 */
const BAY = 3.6;
const STOREY = 3.5;
const TEX = 64;

/**
 * 一张立面的两张贴图:颜色(sRGB)与粗糙度/金属度(线性,G = 粗糙度、B = 金属度,
 * three 的 `roughnessMap`/`metalnessMap` 读这两个通道)。
 *
 * 只有颜色贴图时整面墙同一个粗糙度,玻璃和墙一样哑,楼就像纸壳子。玻璃要光滑、
 * 高金属度,才会把烘好的天空环境贴图反射出来 —— 写实感几乎全靠这一下。
 */
export interface Facade {
  color: Uint8Array;
  surface: Uint8Array;
}

function facade(paint: (x: number, y: number, out: number[]) => void): Facade {
  const color = new Uint8Array(TEX * TEX * 4);
  const surface = new Uint8Array(TEX * TEX * 4);
  const px = [0, 0, 0, 0, 0];
  for (let y = 0; y < TEX; y++) {
    for (let x = 0; x < TEX; x++) {
      paint(x, y, px);
      const o = (y * TEX + x) * 4;
      color[o] = px[0] ?? 0;
      color[o + 1] = px[1] ?? 0;
      color[o + 2] = px[2] ?? 0;
      color[o + 3] = 255;
      surface[o] = 255;
      surface[o + 1] = Math.round((px[3] ?? 1) * 255);
      surface[o + 2] = Math.round((px[4] ?? 0) * 255);
      surface[o + 3] = 255;
    }
  }
  return { color, surface };
}

/**
 * 办公楼立面:一层一条通长玻璃带,竖框分格,楼板线是浅色的实墙。
 * 最左一列是纯墙色,屋顶的 UV 指过去。三块玻璃色调与百叶各不相同,
 * 免得整面墙是同一块镜子。
 */
export function officeFacade(): Facade {
  return facade((x, y, out) => {
    const v = y / TEX;
    // 墙:清水混凝土,带一点颗粒。
    const grain = (buildingHash(x, y, 3) - 0.5) * 12;
    out[0] = 168 + grain;
    out[1] = 165 + grain;
    out[2] = 158 + grain;
    out[3] = 0.85;
    out[4] = 0;
    if (x > 1 && v > 0.22 && v < 0.94) {
      if (x % 21 === 0) {
        // 铝合金竖框。
        out[0] = 120;
        out[1] = 124;
        out[2] = 128;
        out[3] = 0.35;
        out[4] = 1;
        return;
      }
      const pane = Math.floor(x / 21);
      /*
       * 镀膜玻璃。金属度工作流里金属的反射率就是底色,底色太暗玻璃就是一块黑板
       * (第一版就是这样,远看黑白相间像斑马);取中灰蓝,天空反射才出得来。
       * 三块玻璃色调与粗糙度各差一点,免得整面墙是同一块镜子。
       */
      const tint = 0.9 + 0.2 * buildingHash(pane, 0, 7);
      out[0] = 104 * tint;
      out[1] = 114 * tint;
      out[2] = 122 * tint;
      out[3] = 0.05 + buildingHash(pane, 1, 7) * 0.06;
      out[4] = 0.85;
    }
  });
}

/** 厂房立面:竖向压型钢板的波纹,底部一条深色勒脚,偶尔一扇高窗。 */
export function shedFacade(): Facade {
  return facade((x, y, out) => {
    const v = y / TEX;
    const rib = x % 8 < 2 ? -14 : 0;
    // 压型钢板:彩涂层,半哑光,略带金属感;波纹的阴面更粗糙。
    out[0] = 150 + rib;
    out[1] = 154 + rib;
    out[2] = 156 + rib;
    out[3] = rib < 0 ? 0.55 : 0.4;
    out[4] = 0.5;
    if (v < 0.1) {
      out[0] = 70;
      out[1] = 70;
      out[2] = 72;
      out[3] = 0.9;
      out[4] = 0;
    } else if (v > 0.7 && v < 0.86 && x > 20 && x < 44) {
      out[0] = 96;
      out[1] = 116;
      out[2] = 132;
      out[3] = 0.08;
      out[4] = 0.85;
    }
  });
}

/** 一个方盒子:中心 (x, z),朝向 `yaw`(局部 +Z 朝赛道),宽 w(沿局部 X)、深 d、高 h。 */
export interface Box {
  x: number;
  z: number;
  yaw: number;
  w: number;
  d: number;
  h: number;
}

/**
 * 往数组里写一个盒子。墙面 UV 按米铺(一格 = 一个开间 × 一层),屋顶 UV
 * 指向贴图最左一列纯墙色。底面埋进地下 `sink` 米 —— 坡地上盒子底边不能悬空。
 */
function pushBox(course: Course, box: Box, sink: number, pos: number[], uv: number[]): void {
  const c = Math.cos(box.yaw);
  const s = Math.sin(box.yaw);
  const hw = box.w / 2;
  const hd = box.d / 2;
  const corners: [number, number][] = [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd],
  ];
  const world = corners.map(([lx, lz]) => [box.x + lx * c + lz * s, box.z - lx * s + lz * c] as const);
  let low = Number.POSITIVE_INFINITY;
  for (const [wx, wz] of world) {
    low = Math.min(low, course.groundHeightAt(wx, wz));
  }
  low = Math.min(low, course.groundHeightAt(box.x, box.z));
  const y0 = low - sink;
  const y1 = low + box.h;
  const vTop = (y1 - y0) / STOREY;
  const lengths = [box.w, box.d, box.w, box.d];
  for (let i = 0; i < 4; i++) {
    const a = world[i] as readonly [number, number];
    const b = world[(i + 1) % 4] as readonly [number, number];
    const u1 = (lengths[i] as number) / BAY;
    // 外法线朝外:四个角按顺时针(从上往下看)排,三角形 (a0, b0, a1) 朝外。
    pos.push(a[0], y0, a[1], b[0], y0, b[1], a[0], y1, a[1]);
    pos.push(b[0], y0, b[1], b[0], y1, b[1], a[0], y1, a[1]);
    uv.push(0.05, 0, u1, 0, 0.05, vTop, u1, 0, u1, vTop, 0.05, vTop);
  }
  const roof = (i: number): readonly [number, number] => world[i] as readonly [number, number];
  for (const [i, j, k] of [
    [0, 2, 1],
    [0, 3, 2],
  ] as const) {
    pos.push(roof(i)[0], y1, roof(i)[1], roof(j)[0], y1, roof(j)[1], roof(k)[0], y1, roof(k)[1]);
    uv.push(0.005, 0.5, 0.005, 0.5, 0.005, 0.5);
  }
}

function geometryOf(pos: number[], uv: number[]): BufferGeometry | null {
  if (pos.length === 0) {
    return null;
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  if (uv.length > 0) {
    g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  }
  g.computeVertexNormals();
  return g;
}

/** 离赛道中心线最近的距离(米)。逐采样点暴力算:只在开局跑几十次。 */
function distanceToTrack(course: Course, x: number, z: number): number {
  let best = Number.POSITIVE_INFINITY;
  for (const p of course.layout.samples) {
    const d = (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z);
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}

export interface SurroundingsPlan {
  readonly offices: Box[];
  readonly sheds: Box[];
  readonly trucks: Box[];
  /** 围场里的接待楼:故意贴着车库背后,不受「离赛道够远」的限制。 */
  readonly paddock: Box[];
}

/** 每隔多少米试着放一个片区。 */
const CLUSTER_EVERY = 100;
/** 建筑离护墙外缘至少这么远:让开看台、广告牌、灯柱那一圈。 */
const MIN_SETBACK = 32;

/** 摆放方案。导出给单测:不画任何东西,只算位置。 */
export function planSurroundings(course: Course, pit: PitLane | null): SurroundingsPlan {
  const samples = course.layout.samples;
  const count = samples.length;
  const placed: Box[] = [];
  const offices: Box[] = [];
  const sheds: Box[] = [];
  const trucks: Box[] = [];
  const paddock: Box[] = [];
  const clear = (box: Box): boolean => {
    const radius = Math.hypot(box.w, box.d) / 2;
    if (distanceToTrack(course, box.x, box.z) < course.outerHalfWidth + RUNOFF.most + MIN_SETBACK + radius) {
      return false;
    }
    for (const other of placed) {
      const r2 = Math.hypot(other.w, other.d) / 2;
      if (Math.hypot(other.x - box.x, other.z - box.z) < radius + r2 + 6) {
        return false;
      }
    }
    return true;
  };

  // 围场:维修楼背后,车队的运输车停成一排(`paddock.ts`),再往外是接待楼。
  if (pit !== null) {
    trucks.push(...truckBoxes(course, pit));
    const span = (((pit.wallEndRow - pit.wallStartRow) % pit.rowCount) + pit.rowCount) % pit.rowCount;
    const mid = samples[(pit.wallStartRow + Math.round(span / 2)) % count];
    if (mid !== undefined) {
      const out = pit.lateralMax + PIT_BUILDING.setback + PIT_BUILDING.depth + 44;
      const hospitality: Box = {
        x: mid.x - mid.tangentZ * out,
        z: mid.z + mid.tangentX * out,
        yaw: Math.atan2(mid.tangentX, mid.tangentZ) + Math.PI / 2,
        w: 60,
        d: 14,
        h: STOREY * 3,
      };
      paddock.push(hospitality);
      placed.push(hospitality);
    }
    // 围场整片算占用,散布的楼别插进来。
    placed.push(...trucks);
  }

  /*
   * 散布的楼按**片区**放,不按等距放。第一版每隔 70 米一栋、离赛道一样远,
   * 俯瞰是一圈整整齐齐的珠子 —— 一眼就是程序摆的。真实赛道周边是几块成片的
   * 园区(物流、厂房、办公),片区之间是空地。
   */
  const clusterStride = Math.max(1, Math.round(CLUSTER_EVERY / course.layout.spacing));
  for (let r = Math.round(clusterStride / 2); r < count; r += clusterStride) {
    const sample = samples[r];
    if (sample === undefined) continue;
    const side: -1 | 1 = buildingHash(r, 0, 21) < 0.5 ? -1 : 1;
    if (buildingHash(r, side, 22) < 0.1) continue;
    const industrial = buildingHash(r, side, 23) < 0.55;
    const out = course.edgeAt(r, side) + MIN_SETBACK + 20 + 50 * buildingHash(r, side, 24);
    const cx = sample.x - sample.tangentZ * side * out;
    const cz = sample.z + sample.tangentX * side * out;
    const yaw = Math.atan2(sample.tangentX, sample.tangentZ) + (buildingHash(r, side, 25) - 0.5) * 0.6;
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    // lx 沿片区朝向(大致顺着赛道),lz 往远离赛道的方向排。
    const cols = 3 + Math.floor(3 * buildingHash(r, side, 26));
    const rowsN = 1 + Math.floor(3 * buildingHash(r, side, 27));
    const pitch = industrial ? 42 : 30;
    for (let i = 0; i < cols; i++) {
      for (let j = 0; j < rowsN; j++) {
        const k = i * 7 + j;
        if (buildingHash(r, k, 28) < 0.25) continue;
        const office = industrial ? buildingHash(r, k, 29) < 0.2 : buildingHash(r, k, 29) < 0.8;
        const w = office ? 14 + 14 * buildingHash(r, k, 30) : 22 + 16 * buildingHash(r, k, 30);
        const d = office ? 12 + 8 * buildingHash(r, k, 31) : 16 + 14 * buildingHash(r, k, 31);
        const h = office ? STOREY * (2 + Math.floor(5 * buildingHash(r, k, 32))) : 6 + 5 * buildingHash(r, k, 32);
        // 片区内的局部网格:沿赛道方向排列,带一点错位,不是完美棋盘。
        const lx = (i - (cols - 1) / 2) * pitch + (buildingHash(r, k, 33) - 0.5) * 6;
        const lz = j * pitch * side + (buildingHash(r, k, 34) - 0.5) * 6;
        const box: Box = {
          x: cx + lx * sin - lz * sample.tangentZ,
          z: cz + lx * cos + lz * sample.tangentX,
          yaw: yaw + Math.PI / 2,
          w,
          d,
          h,
        };
        if (clear(box)) {
          (office ? offices : sheds).push(box);
          placed.push(box);
        }
      }
    }
  }
  return { offices, sheds, trucks, paddock };
}

/*
 * 每扇窗各过各的:有的百叶放到一半,有的屋里暗、有的透着光。贴图一格一格重复,
 * 没有这层,楼面就是从上到下一样的蓝条纹。格子的算法和夜里开灯那段(`nightBuildings.ts`)一致。
 */
const WINDOWS = /* glsl */ `
float officeBlind = 0.0;
{
  vec2 cell = vec2(floor(vMapUv.x * 3.0476), floor(vMapUv.y));
  vec2 at = vec2(fract(vMapUv.x * 3.0476), fract(vMapUv.y));
  vec2 block = floor((cameraPosition - vViewPosition * mat3(viewMatrix)).xz / 60.0);
  vec2 id = cell + block * 7.0;
  float pane = step(0.05, at.x) * step(0.24, at.y) * step(at.y, 0.92) * step(0.02, vMapUv.x);
  float drop = wearHash(id + 3.0) < 0.42 ? 0.2 + 0.5 * wearHash(id + 11.0) : 0.0;
  officeBlind = pane * step(0.92 - drop, at.y);
  // 叶片一条条的横缝,远了就糊成一片。
  float slat = mix(0.82 + 0.18 * step(0.35, fract(at.y * 34.0)), 0.88, smoothstep(0.1, 0.4, fwidth(at.y * 34.0)));
  float room = 0.4 + 0.75 * wearHash(id + 29.0);
  diffuseColor.rgb = mix(diffuseColor.rgb * mix(1.0, room, pane), vec3(0.5, 0.485, 0.45) * slat * (0.75 + 0.3 * wearHash(id + 41.0)), officeBlind);
  // 清水混凝土上往下淌的雨痕。
  float streak = wearNoise(vec2(vMapUv.x * 9.0, vMapUv.y * 0.35)) * 0.6 + wearNoise(vec2(vMapUv.x * 31.0, vMapUv.y * 0.8)) * 0.4;
  diffuseColor.rgb *= 1.0 - 0.38 * (1.0 - pane) * smoothstep(0.45, 0.8, streak);
}`;

export function createSurroundings(course: Course, pit: PitLane | null): Group {
  const group = new Group();
  group.name = 'surroundings';
  const plan = planSurroundings(course, pit);

  const build = (boxes: readonly Box[], look: Facade, name: string): void => {
    const pos: number[] = [];
    const uv: number[] = [];
    for (const box of boxes) pushBox(course, box, 1.5, pos, uv);
    const g = geometryOf(pos, uv);
    if (g === null) return;
    const surface = tiledTexture(look.surface, TEX, TEX);
    surface.colorSpace = NoColorSpace;
    const mesh = new Mesh(
      g,
      new MeshStandardMaterial({
        map: tiledTexture(look.color, TEX, TEX),
        roughnessMap: surface,
        metalnessMap: surface,
        roughness: 1,
        metalness: 1,
        side: DoubleSide,
      }),
    );
    mesh.name = name;
    if (name === 'surroundings-offices') {
      mesh.material.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', `#include <common>\n${WEAR_GLSL}`)
          .replace('#include <map_fragment>', `#include <map_fragment>\n${WINDOWS}`)
          .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.6, officeBlind);')
          .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor *= 1.0 - officeBlind;');
      };
    }
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  build([...plan.offices, ...plan.paddock], officeFacade(), 'surroundings-offices');
  build(plan.sheds, shedFacade(), 'surroundings-sheds');
  return group;
}
