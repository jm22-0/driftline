import { plantHash } from '../core/hash';
import { clamp, lerp, smoothstep } from '../core/mathx';
import type { TerrainNoise } from './terrainNoise';
import type { TrackLayout } from './trackLayout';
import { HILLSIDE } from './tuning';
import { inVillage } from './villages';

/** 地形网格一格多大(米)。画面那张网也用它,所以车轮踩的就是看见的那个面。 */
export const GROUND_CELL = 9;
/** 地形往赛道外面伸多远(米)。 */
export const GROUND_MARGIN = 720;

/** 和地形网格对齐的一张高度表。 */
export interface GroundGrid {
  readonly minX: number;
  readonly minZ: number;
  readonly cols: number;
  readonly rows: number;
  readonly heights: Float64Array;
}

/** 所在三角面上的高度,和画出来的网同一种切法。 */
export function gridHeight(grid: GroundGrid, x: number, z: number): number {
  const gx = clamp((x - grid.minX) / GROUND_CELL, 0, grid.cols - 1e-6);
  const gz = clamp((z - grid.minZ) / GROUND_CELL, 0, grid.rows - 1e-6);
  const ix = Math.floor(gx);
  const iz = Math.floor(gz);
  const u = gx - ix;
  const v = gz - iz;
  const i = iz * (grid.cols + 1) + ix;
  const h = grid.heights;
  const b = h[i + 1] as number;
  const c = h[i + grid.cols + 1] as number;
  if (u + v <= 1) {
    const a = h[i] as number;
    return a + u * (b - a) + v * (c - a);
  }
  const d = h[i + grid.cols + 2] as number;
  return d + (1 - u) * (c - d) + (1 - v) * (b - d);
}

/** 每隔几行取一个路心来定路外的高度:挨着的几行几乎一样高,全取只是慢。 */
const STRIDE = 3;

const swing = (t: number, k: number): number => {
  const i = Math.floor(t);
  return lerp(plantHash(i, 7, k), plantHash(i + 1, 7, k), smoothstep(0, 1, t - i)) * 2 - 1;
};

/** 路外面那道坡:`row` 处往右每米升多少(左边就是降这么多)。山路顺着山腰走,一侧靠山、一侧临坡。 */
export function hillside(layout: TrackLayout, row: number, steep: number): number {
  const { samples, spacing } = layout;
  const n = samples.length;
  const arc = (((row % n) + n) % n) * spacing;
  const ends = smoothstep(HILLSIDE.fromStart, HILLSIDE.fromStart + 90, Math.min(arc, layout.totalLength - arc));
  const s = 0.75 * swing(arc / HILLSIDE.every, 471) + 0.45 * swing(arc / (HILLSIDE.every * 0.37), 472);
  // 村子建在平地上。
  return steep * ends * clamp(s * 1.9, -1, 1) * (1 - inVillage(layout, row));
}

/**
 * 赛段周围的地,一张 9 米的网。附近几段路按远近加权定高度 —— 只认最近的一段的话,两段路中间会裂出一道
 * 和高差一样高的悬崖。
 */
export class WildGround implements GroundGrid {
  readonly minX: number;
  readonly minZ: number;
  readonly cols: number;
  readonly rows: number;
  readonly heights: Float64Array;

  constructor(layout: TrackLayout, noise: TerrainNoise, outer: number, flat: number, fade: number, steep: number) {
    const { samples } = layout;
    let [minX, maxX, minZ, maxZ] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const s of samples) {
      minX = Math.min(minX, s.x);
      maxX = Math.max(maxX, s.x);
      minZ = Math.min(minZ, s.z);
      maxZ = Math.max(maxZ, s.z);
    }
    this.minX = minX - GROUND_MARGIN;
    this.minZ = minZ - GROUND_MARGIN;
    this.cols = Math.ceil((maxX + GROUND_MARGIN - this.minX) / GROUND_CELL);
    this.rows = Math.ceil((maxZ + GROUND_MARGIN - this.minZ) / GROUND_CELL);
    const stride = this.cols + 1;
    const points = stride * (this.rows + 1);
    const near = new Float64Array(points).fill(Infinity);
    const weight = new Float64Array(points);
    const sum = new Float64Array(points);
    const reach = outer + fade;
    for (let row = 0; row < samples.length; row += STRIDE) {
      const s = samples[row];
      if (s === undefined) continue;
      const slope = hillside(layout, row, steep);
      const x0 = Math.max(0, Math.ceil((s.x - reach - this.minX) / GROUND_CELL));
      const x1 = Math.min(this.cols, Math.floor((s.x + reach - this.minX) / GROUND_CELL));
      const z0 = Math.max(0, Math.ceil((s.z - reach - this.minZ) / GROUND_CELL));
      const z1 = Math.min(this.rows, Math.floor((s.z + reach - this.minZ) / GROUND_CELL));
      for (let iz = z0; iz <= z1; iz++) {
        const dz = this.minZ + iz * GROUND_CELL - s.z;
        for (let ix = x0; ix <= x1; ix++) {
          const dx = this.minX + ix * GROUND_CELL - s.x;
          const square = dx * dx + dz * dz;
          if (square > reach * reach) continue;
          const i = iz * stride + ix;
          if (square < (near[i] as number)) near[i] = square;
          const lateral = dz * s.tangentX - dx * s.tangentZ;
          const out = clamp(Math.abs(lateral) - outer, 0, HILLSIDE.width);
          const w = 1 / (square + 9) ** 2;
          weight[i] = (weight[i] as number) + w;
          sum[i] = (sum[i] as number) + w * (s.y + Math.sign(lateral) * slope * out);
        }
      }
    }
    this.heights = new Float64Array(points);
    for (let iz = 0, i = 0; iz <= this.rows; iz++) {
      for (let ix = 0; ix <= this.cols; ix++, i++) {
        const wild = noise.heightAt(this.minX + ix * GROUND_CELL, this.minZ + iz * GROUND_CELL);
        const d = Math.sqrt(near[i] as number);
        const blend = smoothstep(outer + flat, reach, d);
        this.heights[i] = blend >= 1 ? wild : lerp((sum[i] as number) / (weight[i] as number), wild, blend);
      }
    }
  }

  heightAt(x: number, z: number): number {
    return gridHeight(this, x, z);
  }
}

/** 路边那条带(坎、沟、草肩)的面:条带外缘往外 `out` 米处多高。由画面那边的 `Banks` 提供。 */
export interface VergeSurface {
  /** 这条带往外伸到哪儿(米),再外面就是 `WildGround`。 */
  readonly width: number;
  heightAt(row: number, t: number, side: -1 | 1, out: number): number;
}

/** 路外的硬东西:树干、大石头、木头垛。按圆柱算。 */
export interface Obstacle {
  readonly x: number;
  readonly z: number;
  readonly r: number;
  /** 顶有多高(世界坐标)。车飞过去就碰不着。 */
  readonly top: number;
  /** 草捆一类:撞上是软的。 */
  readonly soft?: boolean;
  /** 撞断它要多少能量(焦)。没有这一项的撞不动。 */
  readonly snap?: number;
}

/** 一棵被撞倒的树:什么时候(`ObstacleMap.clock`)、往哪边倒(单位向量)。 */
export interface Felled {
  readonly index: number;
  readonly at: number;
  readonly dx: number;
  readonly dz: number;
}

/** 障碍物按格子分好,每步只看车脚下那一格。 */
export class ObstacleMap {
  private readonly cells = new Map<number, number[]>();
  private readonly down = new Map<number, Felled>();
  /** 画面上的钟(秒),`World` 每步写进来:倒带时才知道哪几棵该重新站起来。 */
  clock = 0;

  constructor(readonly items: readonly Obstacle[]) {
    items.forEach((o, i) => {
      const reach = o.r + ObstacleMap.REACH;
      for (let cx = Math.floor((o.x - reach) / ObstacleMap.CELL); cx <= Math.floor((o.x + reach) / ObstacleMap.CELL); cx++) {
        for (let cz = Math.floor((o.z - reach) / ObstacleMap.CELL); cz <= Math.floor((o.z + reach) / ObstacleMap.CELL); cz++) {
          const key = ObstacleMap.key(cx, cz);
          const list = this.cells.get(key);
          if (list === undefined) this.cells.set(key, [i]);
          else list.push(i);
        }
      }
    });
  }

  /** 车心离它的外皮这么近才可能碰上(米)。 */
  private static readonly REACH = 2.6;
  private static readonly CELL = 8;
  private static key(cx: number, cz: number): number {
    return (cx + 4096) * 8192 + cz + 4096;
  }

  isDown(index: number): boolean {
    return this.down.has(index);
  }

  fell(index: number, dx: number, dz: number): void {
    this.down.set(index, { index, at: this.clock, dx, dz });
  }

  get felled(): ReadonlyMap<number, Felled> {
    return this.down;
  }

  /** 倒带、重开:`clock` 之后倒的都不算。 */
  standUp(clock: number): void {
    this.clock = clock;
    for (const [index, one] of this.down) if (one.at > clock) this.down.delete(index);
  }

  near(x: number, z: number): readonly number[] {
    return this.cells.get(ObstacleMap.key(Math.floor(x / ObstacleMap.CELL), Math.floor(z / ObstacleMap.CELL))) ?? NONE;
  }
}

const NONE: readonly number[] = [];
