import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshStandardMaterial,
  NoColorSpace,
} from "three";
import type { Course } from "../game/course";
import type { PitLane } from "../game/pitLane";
import { GARAGE_DEPTH, GARAGE_SETBACK, tiledTexture } from "./startFacilities";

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

function hash01(a: number, b: number, c: number): number {
  let h = (a * 374761393 + b * 668265263 + c * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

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
    const grain = (hash01(x, y, 3) - 0.5) * 12;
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
      const tint = 0.9 + 0.2 * hash01(pane, 0, 7);
      out[0] = 96 * tint;
      out[1] = 116 * tint;
      out[2] = 132 * tint;
      out[3] = 0.05 + hash01(pane, 1, 7) * 0.06;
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
function pushBox(
  course: Course,
  box: Box,
  sink: number,
  pos: number[],
  uv: number[],
): void {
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
  const world = corners.map(
    ([lx, lz]) => [box.x + lx * c + lz * s, box.z - lx * s + lz * c] as const,
  );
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
  const roof = (i: number): readonly [number, number] =>
    world[i] as readonly [number, number];
  for (const [i, j, k] of [
    [0, 2, 1],
    [0, 3, 2],
  ] as const) {
    pos.push(
      roof(i)[0],
      y1,
      roof(i)[1],
      roof(j)[0],
      y1,
      roof(j)[1],
      roof(k)[0],
      y1,
      roof(k)[1],
    );
    uv.push(0.005, 0.5, 0.005, 0.5, 0.005, 0.5);
  }
}

function geometryOf(
  pos: number[],
  uv: number[],
  colors?: number[],
): BufferGeometry | null {
  if (pos.length === 0) {
    return null;
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(pos), 3));
  if (uv.length > 0) {
    g.setAttribute("uv", new BufferAttribute(new Float32Array(uv), 2));
  }
  if (colors !== undefined) {
    g.setAttribute("color", new BufferAttribute(new Float32Array(colors), 3));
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
  /** 围场里的接待楼和塔台:故意贴着车库背后,不受「离赛道够远」的限制。 */
  readonly paddock: Box[];
}

/** 每隔多少米试着放一个片区。 */
const CLUSTER_EVERY = 100;
/** 建筑离护墙外缘至少这么远:让开看台、广告牌、灯柱那一圈。 */
const MIN_SETBACK = 32;

/** 摆放方案。导出给单测:不画任何东西,只算位置。 */
export function planSurroundings(
  course: Course,
  pit: PitLane | null,
): SurroundingsPlan {
  const samples = course.layout.samples;
  const count = samples.length;
  const placed: Box[] = [];
  const offices: Box[] = [];
  const sheds: Box[] = [];
  const trucks: Box[] = [];
  const paddock: Box[] = [];
  const clear = (box: Box): boolean => {
    const radius = Math.hypot(box.w, box.d) / 2;
    if (
      distanceToTrack(course, box.x, box.z) <
      course.outerHalfWidth + MIN_SETBACK + radius
    ) {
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

  // 围场:维修区车库背后,车队运输车顺着车库排成两列,一头是接待楼。
  if (pit !== null) {
    const span =
      (((pit.boxEndRow - pit.boxStartRow) % pit.rowCount) + pit.rowCount) %
      pit.rowCount;
    const back = pit.lateralMax + GARAGE_SETBACK + GARAGE_DEPTH;
    const step = Math.max(1, Math.round(5 / course.layout.spacing));
    for (let i = 0; i <= span; i += step) {
      const sample = samples[(pit.boxStartRow + i) % count];
      if (sample === undefined) continue;
      const yaw = Math.atan2(sample.tangentX, sample.tangentZ);
      for (const [lane, out] of [
        [0, back + 9],
        [1, back + 21],
      ] as const) {
        if (hash01(i, lane, 7) < 0.22) continue;
        const truck: Box = {
          x: sample.x - sample.tangentZ * out,
          z: sample.z + sample.tangentX * out,
          // 车头朝向随机一半顺一半逆,真实围场就是这么乱停的。
          yaw: yaw + (hash01(i, lane, 9) < 0.5 ? 0 : Math.PI),
          w: 2.5,
          d: 16.5,
          h: 4,
        };
        trucks.push(truck);
      }
    }
    const mid = samples[(pit.boxStartRow + Math.round(span / 2)) % count];
    if (mid !== undefined) {
      const out = back + 40;
      const hospitality: Box = {
        x: mid.x - mid.tangentZ * out,
        z: mid.z + mid.tangentX * out,
        yaw: Math.atan2(mid.tangentX, mid.tangentZ) + Math.PI / 2,
        w: Math.min(60, span * course.layout.spacing * 0.8),
        d: 14,
        h: STOREY * 3,
      };
      paddock.push(hospitality);
      placed.push(hospitality);
    }
    // 塔台:车库末端,高出周围一截,赛道上远远就能看到。
    const end = samples[(pit.boxEndRow + 3) % count];
    if (end !== undefined) {
      const out = back + 12;
      const tower: Box = {
        x: end.x - end.tangentZ * out,
        z: end.z + end.tangentX * out,
        yaw: Math.atan2(end.tangentX, end.tangentZ),
        w: 9,
        d: 9,
        h: STOREY * 6,
      };
      paddock.push(tower);
      placed.push(tower);
    }
    // 围场整片算占用,散布的楼别插进来。
    for (const t of trucks) placed.push({ ...t, w: 6, d: 18 });
  }

  /*
   * 散布的楼按**片区**放,不按等距放。第一版每隔 70 米一栋、离赛道一样远,
   * 俯瞰是一圈整整齐齐的珠子 —— 一眼就是程序摆的。真实赛道周边是几块成片的
   * 园区(物流、厂房、办公),片区之间是空地。
   */
  const clusterStride = Math.max(
    1,
    Math.round(CLUSTER_EVERY / course.layout.spacing),
  );
  for (let r = Math.round(clusterStride / 2); r < count; r += clusterStride) {
    const sample = samples[r];
    if (sample === undefined) continue;
    const side: -1 | 1 = hash01(r, 0, 21) < 0.5 ? -1 : 1;
    if (hash01(r, side, 22) < 0.1) continue;
    const industrial = hash01(r, side, 23) < 0.55;
    const out =
      course.outerHalfWidth + MIN_SETBACK + 20 + 50 * hash01(r, side, 24);
    const cx = sample.x - sample.tangentZ * side * out;
    const cz = sample.z + sample.tangentX * side * out;
    const yaw =
      Math.atan2(sample.tangentX, sample.tangentZ) +
      (hash01(r, side, 25) - 0.5) * 0.6;
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    // lx 沿片区朝向(大致顺着赛道),lz 往远离赛道的方向排。
    const cols = 3 + Math.floor(3 * hash01(r, side, 26));
    const rowsN = 1 + Math.floor(3 * hash01(r, side, 27));
    const pitch = industrial ? 42 : 30;
    for (let i = 0; i < cols; i++) {
      for (let j = 0; j < rowsN; j++) {
        const k = i * 7 + j;
        if (hash01(r, k, 28) < 0.25) continue;
        const office = industrial
          ? hash01(r, k, 29) < 0.2
          : hash01(r, k, 29) < 0.8;
        const w = office
          ? 14 + 14 * hash01(r, k, 30)
          : 22 + 16 * hash01(r, k, 30);
        const d = office
          ? 12 + 8 * hash01(r, k, 31)
          : 16 + 14 * hash01(r, k, 31);
        const h = office
          ? STOREY * (2 + Math.floor(5 * hash01(r, k, 32)))
          : 6 + 5 * hash01(r, k, 32);
        // 片区内的局部网格:沿赛道方向排列,带一点错位,不是完美棋盘。
        const lx = (i - (cols - 1) / 2) * pitch + (hash01(r, k, 33) - 0.5) * 6;
        const lz = j * pitch * side + (hash01(r, k, 34) - 0.5) * 6;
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

/**
 * 运输车:拖挂车厢 + 车头,顶点色。车厢涂几种车队色,车头统一深色。
 * `box.d` 是全长,车头占前 3.2 米。
 */
function pushTruck(
  course: Course,
  box: Box,
  index: number,
  pos: number[],
  colors: number[],
): void {
  const liveries: readonly (readonly [number, number, number])[] = [
    [0.82, 0.82, 0.84],
    [0.08, 0.09, 0.1],
    [0.55, 0.06, 0.05],
    [0.06, 0.16, 0.42],
    [0.72, 0.62, 0.12],
  ];
  const livery = liveries[
    Math.floor(hash01(index, 3, 11) * liveries.length)
  ] as readonly [number, number, number];
  const c = Math.cos(box.yaw);
  const s = Math.sin(box.yaw);
  const part = (
    offset: number,
    length: number,
    height: number,
    lift: number,
    color: readonly number[],
  ): void => {
    const start = pos.length;
    const uv: number[] = [];
    pushBox(
      course,
      {
        x: box.x + offset * s,
        z: box.z + offset * c,
        yaw: box.yaw,
        w: box.w,
        d: length,
        h: height,
      },
      0.3 - lift,
      pos,
      uv,
    );
    // 抬离地面:车厢底下是轮子那一层空隙,不是贴地的方块。
    for (let i = start; i < pos.length; i += 3) {
      const y = pos[i + 1] as number;
      pos[i + 1] = y + lift;
      colors.push(color[0] as number, color[1] as number, color[2] as number);
    }
  };
  const half = box.d / 2;
  part(-1.6, box.d - 3.2, 3.0, 1.0, livery);
  part(half - 1.6, 3.0, 2.8, 0.6, [0.12, 0.12, 0.13]);
  // 车厢底下的轮组:一条深色的矮带,读出「车」而不是「集装箱」。
  part(-half + 3, 4, 0.9, 0.05, [0.03, 0.03, 0.03]);
  part(half - 2, 2, 0.9, 0.05, [0.03, 0.03, 0.03]);
}

export function createSurroundings(course: Course, pit: PitLane | null): Group {
  const group = new Group();
  group.name = "surroundings";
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
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  build(
    [...plan.offices, ...plan.paddock],
    officeFacade(),
    "surroundings-offices",
  );
  build(plan.sheds, shedFacade(), "surroundings-sheds");

  const pos: number[] = [];
  const colors: number[] = [];
  plan.trucks.forEach((truck, i) => pushTruck(course, truck, i, pos, colors));
  const g = geometryOf(pos, [], colors);
  if (g !== null) {
    const mesh = new Mesh(
      g,
      new MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.4,
        metalness: 0.3,
        side: DoubleSide,
      }),
    );
    mesh.name = "paddock-trucks";
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}
