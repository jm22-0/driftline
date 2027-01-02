import { plantHash } from '../core/hash';
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  DoubleSide,
  Group,
  InstancedBufferAttribute,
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
import { PLANTS, RUNOFF, STAGE_LOOK, TRACK } from '../game/tuning';
import { vanish } from './detail';
import { grassTint, photoGrass, photoGrassMaterial } from './photoPlants';
import type { Banks } from './stageBank';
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
  /** 半枯的草占多少。 */
  dry: number;
}

function styleFor(theme: string): GrassStyle {
  // 颜色是线性反照率,和地形色板同一量级,只是更绿/更黄,免得草从地面上「浮」出来。
  if (theme === '荒漠') return { density: 0.55, color: [0.2, 0.16, 0.08], height: 0.6, dry: 0.85 };
  if (theme === '火山') return { density: 0.4, color: [0.06, 0.07, 0.035], height: 0.45, dry: 0.3 };
  return { density: 0.9, color: [0.085, 0.11, 0.045], height: 0.6, dry: 0.08 };
}

/** 草叶贴图:一丛从底部中间长出、向两侧散开的细叶,根部暗、叶尖亮。 */
export function grassBladePixels(): Uint8Array {
  const data = new Uint8Array(TEX * TEX * 4);
  for (let i = 0; i < 46; i++) {
    // 根部收拢、叶尖往外散:一丛草是从一小块地里长出来的。根铺满整条底边的话,
    // 三张交叉卡片的底边会在地上露出一个星形的尖角。
    const spread = plantHash(i, 1, 31) - 0.5;
    const root = TEX / 2 + spread * 26;
    const tall = (0.45 + 0.55 * plantHash(i, 2, 31)) * (1 - 0.55 * Math.abs(spread)) * (TEX - 2);
    const lean = spread * 34 + (plantHash(i, 3, 31) - 0.5) * 16;
    const width = 1.2 + plantHash(i, 4, 31) * 1.3;
    const tone = 0.75 + 0.45 * plantHash(i, 5, 31);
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
export function tuftGeometry(): BufferGeometry {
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
  /** 没割过的。 */
  wild?: boolean;
  /** 剪草机推过的:矮,往横里长。 */
  mown?: boolean;
}

/**
 * 离 (x, z) 不到 `reach` 米的那些占地(看台、草坡),依次排 x、z、半径平方。
 *
 * 草是一行一行种的:先按行挑一遍,每一丛就只跟眼前几处比,不用跟全场几百处比。
 */
function discs(zones: readonly { x: number; z: number; r: number }[], x: number, z: number, reach: number): Float64Array {
  return Float64Array.from(zones.filter((zone) => (zone.x - x) ** 2 + (zone.z - z) ** 2 < (zone.r + reach) ** 2).flatMap((zone) => [zone.x, zone.z, zone.r * zone.r]));
}

function within(taken: Float64Array, x: number, z: number): boolean {
  for (let i = 0; i < taken.length; i += 3) {
    const dx = (taken[i] as number) - x;
    const dz = (taken[i + 1] as number) - z;
    if (dx * dx + dz * dz < (taken[i + 2] as number)) return true;
  }
  return false;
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
  const reach = course.outerHalfWidth + RUNOFF.most + BAND_START + BAND_WIDTH + course.layout.spacing;
  samples.forEach((s, row) => {
    const taken = discs(zones, s.x, s.z, reach);
    for (const side of [-1, 1] as const) {
      if (side === 1 && pit !== null && pitRowIndex(pit, row) >= 0) continue;
      for (let k = 0; k < perRow; k++) {
        const seed = row * 64 + (side + 1) * 16 + k;
        // 平方让草往护墙根下集中,远处渐稀 —— 那里本来就被地形和树挡住。
        const t = plantHash(seed, 1, 41);
        if (plantHash(seed, 2, 41) > style.density * (1 - 0.6 * t)) continue;
        const out = BAND_START + t * t * BAND_WIDTH;
        if (out < GRAVEL_WIDTH && plantHash(seed, 9, 41) > WEED_KEEP) continue;
        const d = side * (course.edgeAt(row, side) + out);
        const along = (plantHash(seed, 3, 41) - 0.5) * course.layout.spacing;
        const x = s.x - s.tangentZ * d + s.tangentX * along;
        const z = s.z + s.tangentX * d + s.tangentZ * along;
        // 发卡弯内侧很窄,撒出去的草会落到对面那段路上。
        if (course.surfaceEdgeDistance(x, z) < BAND_START) continue;
        if (within(taken, x, z)) continue;
        spots.push({ x, z, scale: style.height * (0.6 + 0.8 * plantHash(seed, 4, 41)), seed });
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
 * `layer`:再叠一层时换个数,位置就不会和前一层重合。
 *
 * 轮胎墙占着墙根的地方不长;维修道那几行右侧没有墙,也不长。
 */
export function planVerge(course: Course, theme: string, pit: PitLane | null, layer = 0): GrassSpot[] {
  const style = styleFor(theme);
  const spots: GrassSpot[] = [];
  const hit = createGroundHit();
  const perRow = Math.round((VERGE_PER_SIX_METRES * course.layout.spacing) / 6);
  course.layout.samples.forEach((s, row) => {
    for (const side of [-1, 1] as const) {
      if (side === 1 && pit !== null && pitRowIndex(pit, row) >= 0) continue;
      for (let k = 0; k < perRow; k++) {
        const seed = row * 32 + (side + 1) * 8 + k + layer * 1_000_003;
        // 成片地长、成片地秃,而不是均匀一排:密度按二十来米一段变化。
        const patch = plantHash(Math.floor((row * course.layout.spacing) / 24), side, 57);
        if (plantHash(seed, 1, 57) > style.density * (0.25 + 0.75 * patch)) continue;
        const t = plantHash(seed, 2, 57);
        const d = side * (course.edgeAt(row, side) - 0.15 - t * t * VERGE_BAND);
        const along = (plantHash(seed, 3, 57) - 0.5) * course.layout.spacing;
        const x = s.x - s.tangentZ * d + s.tangentX * along;
        const z = s.z + s.tangentX * d + s.tangentZ * along;
        course.sample(x, z, hit);
        if (!hit.onTrack || hit.inPit || (!course.gravel && (hit.softLeft || hit.softRight))) continue;
        if (Math.abs(hit.lateral) < course.edgeAt(row, side) - VERGE_BAND - 0.8) continue;
        spots.push({ x, z, scale: style.height * (0.35 + 0.45 * plantHash(seed, 4, 57)), seed, y: hit.height });
      }
    }
  });
  return spots;
}

/** 护墙内侧的草皮从硬路面外多远开始(米):湿润的赛道一直长到路边,沙漠里只有墙根那一点。 */
export function grassFrom(theme: string): number {
  return theme === '荒漠' ? 4.6 : theme === '火山' ? 1.9 : 0.3;
}

/**
 * 护墙内侧割过的矮草,从碎石边一直到墙根。真实赛道的路边就是这一条草皮,只有一层贴图的话
 * 低机位看过去是一张印着绿色的纸。只给真显卡用。
 */
export function planMown(course: Course, theme: string, pit: PitLane | null): GrassSpot[] {
  const from = grassFrom(theme);
  const style = styleFor(theme);
  const spots: GrassSpot[] = [];
  const hit = createGroundHit();
  const { samples, spacing } = course.layout;
  // 干旱的地方不是草皮,是碎石缝里一丛一丛的枯草,从路边就有。
  const arid = from > 3;
  const inner = course.halfWidth + TRACK.pavedMargin + (arid ? 0.5 : from + 0.1);
  const perRow = Math.round(PLANTS.mownPerMetre * spacing);
  samples.forEach((s, row) => {
    for (const side of [-1, 1] as const) {
      if (side === 1 && pit !== null && pitRowIndex(pit, row) >= 0) continue;
      const edge = course.edgeAt(row, side);
      const width = edge - 0.2 - inner;
      for (let k = 0; k < perRow; k++) {
        const seed = row * 1024 + (side + 1) * 256 + k;
        const t = plantHash(seed, 2, 59);
        if (plantHash(seed, 1, 59) > (arid ? PLANTS.aridVerge * (0.3 + 1.4 * t) * (plantHash(Math.floor((row * spacing) / 5), side, 58) > 0.45 ? 1.5 : 0.35) : style.density)) continue;
        const d = side * (inner + width * t);
        if (course.inTrap(row, side, Math.abs(d))) continue;
        const along = (plantHash(seed, 3, 59) - 0.5) * spacing;
        const x = s.x - s.tangentZ * d + s.tangentX * along;
        const z = s.z + s.tangentX * d + s.tangentZ * along;
        course.sample(x, z, hit);
        // 剪草机推不到路牙根,那一溜总是高一点。红白条外沿的硬边、轮胎墙底下不长。
        if (!hit.onTrack || hit.inPit || hit.loose < 1) continue;
        if ((side < 0 ? hit.softLeft : hit.softRight) && edge - Math.abs(d) < PLANTS.tireWallClear) continue;
        spots.push({ x, z, scale: style.height * (arid ? 0.3 + 0.4 * plantHash(seed, 4, 59) : (0.19 + 0.15 * plantHash(seed, 4, 59)) * (t * width < 0.45 ? 1.7 : 1)), seed: seed * 8 + 3, y: hit.height, mown: !arid });
      }
    }
  });
  return spots;
}

/**
 * 赛段路边和坎上的野草:路肩上一丛丛往路里探,坎顶最密。石坎上只从缝里长出几棵。
 */
export function planBankGrass(course: Course, theme: string, banks: Banks): GrassSpot[] {
  const style = styleFor(theme);
  const spots: GrassSpot[] = [];
  const hit = createGroundHit();
  const { samples, spacing } = course.layout;
  const perRow = Math.round(STAGE_LOOK.bankGrass * spacing * style.density);
  const verge = course.outerHalfWidth - course.halfWidth;
  samples.forEach((s, row) => {
    for (const side of [-1, 1] as const) {
      const rock = banks.rocky(row, side);
      for (let k = 0; k < perRow; k++) {
        const seed = row * 1024 + (side + 1) * 256 + k;
        const along = (plantHash(seed, 1, 441) - 0.5) * spacing;
        const arc = row * spacing + along;
        // 一簇一簇的:两三米一团,中间露土。
        const clump = plantHash(Math.floor(arc / 2.6), side * 7 + Math.floor(plantHash(seed, 2, 441) * 3), 442);
        const onBank = plantHash(seed, 3, 441) < 0.62;
        const t = plantHash(seed, 2, 441);
        const out = onBank ? 0.35 + 4.4 * t : -verge * 0.72 * t ** 1.6;
        if (plantHash(seed, 4, 441) > 0.2 + 0.9 * clump - (onBank ? 0.75 * rock * (out < 3 ? 1 : 0.3) : 0.25 * t)) continue;
        const d = side * (course.outerHalfWidth + out);
        const x = s.x - s.tangentZ * d + s.tangentX * along;
        const z = s.z + s.tangentX * d + s.tangentZ * along;
        let y: number;
        if (onBank) {
          if (course.surfaceEdgeDistance(x, z) < 0.1) continue;
          y = course.groundHeightAt(x, z) - 0.04;
        } else {
          course.sample(x, z, hit);
          if (!hit.onTrack || Math.abs(hit.lateral) < course.halfWidth + 0.35) continue;
          y = hit.height;
        }
        const tall = onBank ? 0.55 + 0.75 * plantHash(seed, 5, 441) : 0.3 + 0.45 * plantHash(seed, 5, 441);
        spots.push({ x, z, y, seed: seed * 8 + 5, scale: style.height * tall * (0.75 + 0.5 * clump), wild: true });
      }
    }
  });
  return spots;
}

/** 图集里的八丛。 */
const TILES = [0, 1, 2, 3, 4, 5, 6, 7];

/** 图集里第几丛:四列两行,前三丛是抽了穗的高草,少放;最后两丛半枯,只长在干的地方。 */
function tuftOf(style: GrassStyle, seed: number): number {
  const pick = plantHash(seed, 10, 41);
  if (style.dry > plantHash(seed, 11, 41)) return pick < 0.5 ? 6 : 7;
  return pick < 0.12 ? Math.floor(pick * 25) : 3 + (Math.floor(pick * 30) % 3);
}

/** 草地按多长一段(米)分块剔除。 */
const TURF_CHUNK = 90;

/**
 * 成片的草地:护墙外几十米铺满,十几万丛。只给真显卡用 —— 软件渲染画不动,也没有照片时没必要。
 * 稀的那一层(`createGrass`)照旧,两层叠在一起。
 */
export function createTurf(
  course: Course,
  theme: string,
  zones: readonly { x: number; z: number; r: number }[],
  shade: (x: number, z: number) => number = () => 0,
  extra: readonly GrassSpot[] = [],
): Group {
  const group = new Group();
  group.name = 'turf';
  const photo = photoGrass();
  if (photo === null) return group;
  const style = styleFor(theme);
  const material = photoGrassMaterial(photo, PLANTS.turfReach);
  const { samples, spacing } = course.layout;
  const perRow = Math.round(PLANTS.turfPerMetre * spacing);
  const chunks = new Map<string, GrassSpot[]>();
  // 最密的地方也长不了这么多:先掷骰子,干旱的赛道上三四成的候选不用再算位置。
  const densest = style.density * 1.2 + 1e-9;
  samples.forEach((s, row) => {
    const near = discs(zones, s.x, s.z, 70 + RUNOFF.most);
    for (const side of [-1, 1] as const) {
      for (let k = 0; k < perRow; k++) {
        const seed = row * 2048 + (side + 1) * 512 + k;
        const roll = plantHash(seed, 3, 67);
        if (roll > densest) continue;
        const t = plantHash(seed, 1, 67);
        const out = GRAVEL_WIDTH * 0.8 + Math.pow(t, 1.3) * PLANTS.turfWidth;
        const d = side * (course.edgeAt(row, side) + out);
        const along = (plantHash(seed, 2, 67) - 0.5) * spacing;
        const x = s.x - s.tangentZ * d + s.tangentX * along;
        const z = s.z + s.tangentX * d + s.tangentZ * along;
        // 一片密一片稀,干的地方秃得多。
        const patch = 0.5 + 0.5 * Math.sin(x * 0.21 + 3 * Math.sin(z * 0.11)) * Math.sin(z * 0.19 + 2 * Math.sin(x * 0.07));
        if (roll > style.density * (0.35 + 0.85 * patch)) continue;
        // 树荫底下草长不密,露出落叶。
        if (plantHash(seed, 7, 67) < shade(x, z) * 1.15 - 0.2) continue;
        if (course.surfaceEdgeDistance(x, z) < GRAVEL_WIDTH * 0.8) continue;
        if (within(near, x, z)) continue;
        const key = `${Math.floor(x / TURF_CHUNK)},${Math.floor(z / TURF_CHUNK)}`;
        const list = chunks.get(key);
        const spot: GrassSpot = { x, z, seed, scale: style.height * (0.55 + 0.6 * plantHash(seed, 4, 67)) };
        if (list === undefined) chunks.set(key, [spot]);
        else list.push(spot);
      }
    }
  });
  for (let layer = 1; layer <= PLANTS.vergeLayers; layer++) {
    for (const spot of planVerge(course, theme, course.pit, layer)) {
      const key = `${Math.floor(spot.x / TURF_CHUNK)},${Math.floor(spot.z / TURF_CHUNK)}`;
      const list = chunks.get(key);
      if (list === undefined) chunks.set(key, [spot]);
      else list.push(spot);
    }
  }
  for (const spot of course.gravel ? extra : planMown(course, theme, course.pit)) {
    const key = `${Math.floor(spot.x / TURF_CHUNK)},${Math.floor(spot.z / TURF_CHUNK)}`;
    const list = chunks.get(key);
    if (list === undefined) chunks.set(key, [spot]);
    else list.push(spot);
  }
  const matrix = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const pos = new Vector3();
  const scl = new Vector3();
  const tint = new Color();
  const tints = TILES.map((tile) => grassTint(tile, style.color, 1));
  for (const list of chunks.values()) {
    const count = list.length;
    const shape = tuftGeometry();
    const tile = new Float32Array(count);
    const mesh = new InstancedMesh(shape, material, count);
    list.forEach(({ x, z, y, seed, scale, wild, mown }, i) => {
      const which = tuftOf(style, seed);
      tile[i] = which;
      const h = scale * (which < 3 ? 1.1 : which < 5 ? 1.25 : 1);
      // 矮草往横里长,才盖得住地。
      const w = h * (mown === true ? 2.8 : which < 3 ? 1 : 1.5);
      matrix.compose(pos.set(x, (y ?? course.groundHeightAt(x, z)) - 0.03, z), q.setFromAxisAngle(up, plantHash(seed, 5, 67) * Math.PI * 2), scl.set(w, h, w));
      mesh.setMatrixAt(i, matrix);
      // 割过的只剩草根那一截,没有发亮的叶尖;不压暗的话在墙的影子里一坨一坨发白。
      const bright = (0.8 + 0.4 * plantHash(seed, 6, 67)) * (y === undefined || wild === true ? 1 : PLANTS.mownShade);
      const [r, g, b] = tints[which] as [number, number, number];
      mesh.setColorAt(i, tint.setRGB(bright * r, bright * g, bright * b));
    });
    shape.setAttribute('grassTile', new InstancedBufferAttribute(tile, 1));
    mesh.name = 'turf';
    mesh.userData['cutout'] = true;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    vanish(mesh, PLANTS.turfReach, false);
    group.add(mesh);
  }
  return group;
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
  const photo = photoGrass();
  const material = photo !== null ? photoGrassMaterial(photo, 0) : new MeshStandardMaterial({
    map: tex,
    color: new Color().setRGB(style.color[0], style.color[1], style.color[2]).multiplyScalar(2.2),
    // 细叶远处 mip 平均后 alpha 掉到阈值以下会闪(铁丝网同样的问题),用哈希保覆盖率。
    alphaHash: true,
    side: DoubleSide,
    roughness: 0.9,
    metalness: 0,
  });
  const shape = tuftGeometry();
  const tile = new Float32Array(Math.max(1, spots.length));
  if (photo !== null) shape.setAttribute('grassTile', new InstancedBufferAttribute(tile, 1));
  const mesh = new InstancedMesh(shape, material, Math.max(1, spots.length));
  mesh.name = 'grass';
  mesh.userData['cutout'] = true;
  const matrix = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const pos = new Vector3();
  const scl = new Vector3();
  const tint = new Color();
  spots.forEach((s, i) => {
    pos.set(s.x, (s.y ?? course.groundHeightAt(s.x, s.z)) - 0.03, s.z);
    q.setFromAxisAngle(up, plantHash(s.seed, 5, 41) * Math.PI * 2);
    const w = s.scale * (1.4 + plantHash(s.seed, 6, 41));
    if (photo === null) scl.set(w, s.scale, w);
    else {
      const which = tuftOf(style, s.seed);
      tile[i] = which;
      // 一格照片里矮草只占下半截,放大一些高度才和原来差不多。
      const h = s.scale * (which < 3 ? 1.15 : which < 5 ? 1.5 : 1.2);
      scl.set(h * (0.9 + 0.35 * plantHash(s.seed, 6, 41)), h, h * (0.9 + 0.35 * plantHash(s.seed, 6, 41)));
    }
    matrix.compose(pos, q, scl);
    mesh.setMatrixAt(i, matrix);
    const v = 0.75 + 0.5 * plantHash(s.seed, 7, 41);
    if (photo !== null) mesh.setColorAt(i, tint.setRGB(...grassTint(tile[i] ?? 0, style.color, v)));
    else mesh.setColorAt(i, tint.setRGB(v, v * (0.95 + 0.1 * plantHash(s.seed, 8, 41)), v * 0.9));
  });
  mesh.count = spots.length;
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  return mesh;
}
