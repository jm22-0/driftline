import { clamp, lerp, smoothstep } from '../core/mathx';
import type { Rng } from '../core/rng';
import { cornerRowMask } from './corners';
import type { GroundHit, GroundQuery } from './groundQuery';
import { type PitLane, pitLaneWidthAt, pitRowIndex, pitWallAtRow } from './pitLane';
import { TerrainNoise } from './terrainNoise';
import type { TrackLayout, TrackSample, TrackShape } from './trackLayout';
import { hillside, type Obstacle, ObstacleMap, type VergeSurface, WildGround, gridHeight, type GroundGrid } from './wildGround';
import { planTireWalls, tireWallShare } from './tireWalls';
import { kerbProfile, kerbShare } from './kerb';
import { planRunoff } from './runoff';
import { KERB, LOOSE_GROUND, RALLY, RUNOFF, TIRE_WALL, TRACK } from './tuning';

const normalScratch = new Float32Array(3);

/** 横向分档数。条带每一段被切成这么多列,列数越多侧倾越平滑。 */
const LATERAL_DIVISIONS = 10;
/**
 * 维修道的横向分档数。
 *
 * 比主条带少,因为维修道**没有侧倾**(它在条带外缘之外,高度走的是地形压平
 * 那条曲线),不需要靠列数去逼近一个倾斜面。6 档 = 2 米一格,够把「快车道 /
 * 车位」这条分界画在格子边上。
 */
const PIT_LATERAL_DIVISIONS = 6;
/** 空间索引的格子边长(米)。 */
const INDEX_CELL = 24;
/** 赛段路外求坡度的步子(米)。 */
const WILD_STEP = 0.25;
/** 路边那条带从外缘往外多远开始和地形网叠着(米),和 `terrainMesh.ts` 裁掉地形的那条线对齐。 */
export const VERGE_MEETS = 4.2;
/** `segments` 里一段占几个数。 */
const SEGMENT_STRIDE = 5;
/** 路面查询用的近索引覆盖半径(米)。就是原来的压平半径,路面查询的行为一点不变。 */
const NEAR_INDEX_PAD = 130;

/**
 * 起跑线归零窗口(米)。**单位是米,不是段长的比例 —— 这一条是修出来的。**
 *
 * 交付的第一版写的是 `(1 - bestT) * spacing <= spacing * 0.5`,化简就是
 * `bestT >= 0.5`,也就是把**最后一整段的后半段(约 3 米)**全部 clamp 成 0。
 * 那不是「紧贴起跑线」,而是把终点线前 3 米的赛道和起跑线变得不可区分。
 * 实测 seed 1(spacing 6.004 m):−3.05 m 处 arc = 3071.017,−2.99 m 处 arc = 0.000
 * —— **终点线前 3 米有一个 3071 米的跳变,每一圈正常前进都会经过。**
 *
 * 原缺陷只在车退到起跑线后方时才触发(罕见),那一版等于把罕见 bug 换成了
 * 必然 bug。取 0.05 m:比要修的场景(悬挂沉降、起步前后抖动,量级 1e-5 ~ 1e-2 m)
 * 大一个数量级,又远小于段长,正常行驶永远碰不到。
 */
const ARC_LINE_EPSILON = 0.05;

/**
 * `surfaceEdgeDistance()` 在空间索引覆盖范围之外的返回值。索引向外铺了
 * `terrainFlattenRadius`(360 米),所以这只出现在离路面很远的地方。
 */
export const FAR_FROM_SURFACE = 1e4;

/** `Course.survey()` 填的那几样。 */
export interface GroundSurvey {
  height: number;
  corridor: number;
  edge: number;
  onTrack: boolean;
}

/**
 * 赛道 + 赛道外地形,合成一个统一的向下查询。
 *
 * **条带部分是物理与渲染的共享真相**,做法和 M1 的高度场一样:预先算好一张
 * 顶点网格(行 = 中心线采样,列 = 横向分档),渲染网格和 `sample()` 都吃这张表,
 * 而且 `sample()` 返回的是所在三角面的**精确平面高度和面法线** —— 车贴合的面
 * 就是屏幕上那个面。带侧倾之后这一点尤其重要:用 4 米格点的高度场表达 26 米宽
 * 的侧倾条带,只有 6 个格子横跨,倾角会被量化成台阶。
 *
 * 赛道外的地形是噪声函数 + 有限差分法线,**没有做到面级精确**。那里是出界区,
 * 踩上去会被重置回检查点,不值得为它多维护一张网格。
 */
export class Course implements GroundQuery {
  readonly layout: TrackLayout;
  readonly halfWidth: number;
  /** 含路肩的外缘半宽。超出它就算离开条带。 */
  readonly outerHalfWidth: number;

  /** 维修道。`null` = 这条赛道没有维修道(测试里造一个裸 `Course` 时)。 */
  readonly pit: PitLane | null;
  /** 每一行哪一侧有轮胎墙,见 `planTireWalls()`。画面读的也是这张表。 */
  readonly tireWalls: Int8Array;

  /** 每一行有没有路肩红白条(0 / 1)。画面读的也是这张表。 */
  readonly kerbs: Float32Array;

  /** 每行两个数,左、右:护墙从条带外缘再往外退多少米(`runoff.ts`)。 */
  readonly runoff: Float64Array;

  private readonly terrain: TerrainNoise;
  private readonly rows: number;
  private readonly columns = LATERAL_DIVISIONS + 1;
  readonly lateralStep: number;

  private readonly vx: Float64Array;
  private readonly vy: Float64Array;
  private readonly vz: Float64Array;

  /**
   * 维修道的顶点网格。行 = 入口起算的第几行,列 = 横向分档,和主条带一个套路:
   * **物理查询的面 == 渲染出来的面**,两边吃同一张表。
   */
  private readonly pitColumns = PIT_LATERAL_DIVISIONS + 1;
  private readonly px: Float64Array;
  private readonly py: Float64Array;
  private readonly pz: Float64Array;

  // 空间索引:CSR 结构,cellStart[c]..cellStart[c+1] 是落在格子 c 里的行号。
  private readonly gridMinX: number;
  private readonly gridMinZ: number;
  private readonly gridCols: number;
  private readonly gridRows: number;
  private readonly cellStart: Int32Array;
  private readonly cellItems: Int32Array;
  /*
   * 第二套索引,只给走廊压平(`groundHeightAt`)用,覆盖整个 360 米压平半径。
   *
   * 不能只用一套大索引:每格候选段数跟覆盖半径成正比,半径从 130 放到 360 之后
   * `sample()` —— 每帧几十次、路面上的查询 —— 慢了将近一倍(course.test 的
   * 「查询够快」实测比值 17 → 59)。路面查询只需要近处的段,所以近索引保持原来
   * 的 130 米,远的那套只在墙外地形高度上用。
   */
  private readonly farCellStart: Int32Array;
  private readonly farCellItems: Int32Array;
  /**
   * 每一段中心线的起点、方向、长度平方,依次排。找最近段是全局最热的循环(造一次场景
   * 几十万次,跑起来每辆车每步几十次),从采样对象里逐个取要慢好几倍。
   */
  private readonly segments: Float64Array;

  /**
   * `pit` 是可选的:传进来就在条带外缘之外再铺一条维修道。
   *
   * **它不消耗随机数**(`createPitLane()` 只看长度和宽度),所以加不加维修道
   * 都不会动 `World` 里 `rng.fork()` 的取用顺序 —— 同一个 seed 还是同一条赛道。
   */
  /** 每行两个数,左、右:是不是钢护栏。没告诉过就全是混凝土墙。 */
  private readonly rails: Uint8Array;

  private readonly shape: TrackShape;
  /** 整条路都是砂石(拉力赛段)。 */
  readonly gravel: boolean;
  /** 当地几乎不长大树:又湿又冷的火山地,只有矮桦树丛(冰岛)。 */
  barren = false;

  /** 赛段路外的地:能开上去。环形赛道路外只是布景,是 `null`。 */
  readonly wild: WildGround | null;
  private verge: VergeSurface | null = null;
  private solid: ObstacleMap | null = null;
  private relief: GroundGrid | null = null;

  constructor(layout: TrackLayout, rng: Rng, pit: PitLane | null = null) {
    this.layout = layout;
    this.shape = layout.shape ?? TRACK;
    this.gravel = this.shape.gravel > 0;
    this.halfWidth = layout.halfWidth;
    this.outerHalfWidth = layout.halfWidth + this.shape.shoulderWidth;
    this.lateralStep = (this.outerHalfWidth * 2) / LATERAL_DIVISIONS;
    this.rows = layout.samples.length;
    this.rails = new Uint8Array(this.rows * 2);
    this.pit = pit;
    this.runoff = planRunoff(layout, pit, this.outerHalfWidth);
    this.tireWalls = planTireWalls(layout, pit);
    if (this.gravel) this.tireWalls.fill(0);
    this.kerbs = cornerRowMask(this);
    // 砂石路没有路肩红白条,也没有轮胎墙。
    if (this.gravel) this.kerbs.fill(0);

    this.terrain = new TerrainNoise(rng.fork(), {
      scale: this.shape.terrainScale,
      amplitude: this.shape.terrainAmplitude,
      octaves: 4,
    });

    this.wild = this.gravel ? new WildGround(layout, this.terrain, this.outerHalfWidth, this.shape.terrainFlatCore, this.shape.terrainFlattenRadius, this.shape.hillside) : null;

    this.segments = new Float64Array(this.rows * SEGMENT_STRIDE);
    layout.samples.forEach((a, row) => {
      const b = layout.samples[(row + 1) % this.rows] as TrackSample;
      const abx = b.x - a.x;
      const abz = b.z - a.z;
      this.segments.set([a.x, a.z, abx, abz, abx * abx + abz * abz], row * SEGMENT_STRIDE);
    });

    const total = this.rows * this.columns;
    this.vx = new Float64Array(total);
    this.vy = new Float64Array(total);
    this.vz = new Float64Array(total);
    this.buildRibbon();

    const pitTotal = pit === null ? 0 : (pit.laneRowCount + 1) * this.pitColumns;
    this.px = new Float64Array(pitTotal);
    this.py = new Float64Array(pitTotal);
    this.pz = new Float64Array(pitTotal);
    this.buildPitRibbon();

    // 索引范围按条带外缘再加一格,免得边界查询落到格子外面。
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < total; i++) {
      minX = Math.min(minX, this.vx[i] ?? 0);
      maxX = Math.max(maxX, this.vx[i] ?? 0);
      minZ = Math.min(minZ, this.vz[i] ?? 0);
      maxZ = Math.max(maxZ, this.vz[i] ?? 0);
    }
    const pad = this.shape.terrainFlattenRadius + INDEX_CELL;
    this.gridMinX = minX - pad;
    this.gridMinZ = minZ - pad;
    this.gridCols = Math.ceil((maxX - minX + pad * 2) / INDEX_CELL) + 2;
    this.gridRows = Math.ceil((maxZ - minZ + pad * 2) / INDEX_CELL) + 2;

    const near = this.buildIndex(NEAR_INDEX_PAD);
    this.cellStart = near.cellStart;
    this.cellItems = near.cellItems;
    const far = this.buildIndex(this.shape.terrainFlattenRadius);
    this.farCellStart = far.cellStart;
    this.farCellItems = far.cellItems;
  }

  /**
   * 赛道外的地面高度,**已经按走廊压平**。
   *
   * 地形网格和路肩过渡都必须用它而不是裸噪声,否则赛道边缘会立起一堵墙。
   *
   * **两个量都必须沿段内插值,不能拿整行的值当常数** —— 这是量出来才发现的
   * 一条既有缺陷(2026-09,HANDOFF 第六十二节)。原来的写法直接取最近那一行的
   * `sample.y` 和「到那一行中心线点的垂距」,两者在一行之内是常数,跨行才跳。
   * 于是赛道外那条压平走廊实际上是**一段段 6 米平台 + 台阶的楼梯**:
   * seed 107 第 23 行实测 −1.664 m,下一行 −0.671 m,**0.99 米落差发生在一个
   * 行边界上**(赛道最大坡度 0.17 × 段长 5.92 m,正好是这个量级)。
   *
   * 压平走廊本来就是为了「赛道边缘不立起一堵墙」而存在的,量化成台阶等于把
   * 那堵墙切碎了再摆回去。`nearestRow()` 本来就算过最近点和段内参数,拿来用
   * 就行,没有额外开销。
   */
  groundHeightAt(x: number, z: number): number {
    if (this.wild !== null) return this.wildHeightAt(x, z, this.wild);
    return this.heightFromNearest(this.nearestRow(x, z, true), x, z);
  }

  /** 赛段路外看得见、踩得着的那个面:近处是路边那条带,再外面是地形网。 */
  private wildHeightAt(x: number, z: number, wild: WildGround): number {
    const row = this.nearestRow(x, z);
    const a = row >= 0 ? this.layout.samples[row] : undefined;
    if (a === undefined) return wild.heightAt(x, z);
    return this.wildHeight(x, z, row, this.nearestT, (z - a.z) * a.tangentX - (x - a.x) * a.tangentZ, wild);
  }

  private wildHeight(x: number, z: number, row: number, t: number, lateral: number, wild: WildGround): number {
    const out = Math.abs(lateral) - this.outerHalfWidth;
    const side = lateral < 0 ? -1 : 1;
    if (out <= 0) return this.edgeHeight(row, t, side);
    if (this.verge === null || out >= this.verge.width) return wild.heightAt(x, z);
    const near = this.verge.heightAt(row, t, side, out);
    return out < VERGE_MEETS ? near : Math.max(near, wild.heightAt(x, z));
  }

  /** `row` 行(可以回绕)`side` 那一侧,护墙离中心线多远。摆墙外的东西都从它量起。 */
  edgeAt(row: number, side: number): number {
    const r = ((row % this.rows) + this.rows) % this.rows;
    return this.outerHalfWidth + (this.runoff[r * 2 + (side < 0 ? 0 : 1)] ?? 0);
  }

  /** 同上,段内插值。 */
  edgeBetween(row: number, t: number, side: number): number {
    const here = this.edgeAt(row, side);
    const next = this.edgeAt(row + 1, side);
    return here === next ? here : here + (next - here) * t;
  }

  /** `row` 行 `side` 那一侧,离中心线 `d` 米处是不是砂石坑。和着色器里 `trap` 画的是同一块。 */
  inTrap(row: number, side: number, d: number): boolean {
    const edge = this.edgeAt(row, side);
    const paved = this.halfWidth + lerp(TRACK.pavedMargin, TRACK.kerbWidth + TRACK.kerbMargin, this.kerbs[row] ?? 0);
    return edge - this.outerHalfWidth > (RUNOFF.bedFrom + RUNOFF.bedFull) / 2 && d > paved + RUNOFF.bedGap && d < edge - RUNOFF.bedWall;
  }

  /** 条带外缘在两行之间 `t` 处的高度。 */
  edgeHeight(row: number, t: number, side: -1 | 1): number {
    const col = side < 0 ? 0 : this.columns - 1;
    return lerp(this.vy[this.vertexIndex(row, col)] ?? 0, this.vy[this.vertexIndex(row + 1, col)] ?? 0, t);
  }

  /** 路边那条带造好之后说一声,车轮才踩得上去(同 `layRails()`)。 */
  layVerge(verge: VergeSurface): void {
    this.verge = verge;
  }

  /** 护墙外的土坡(`embankments.ts`)。规划看台和楼要用到赛道,所以造好之后才铺。 */
  layRelief(relief: GroundGrid): void {
    this.relief = relief;
  }

  /** 路外的树、石头、木头垛。 */
  layObstacles(items: readonly Obstacle[]): void {
    this.solid = new ObstacleMap(items);
  }

  get obstacles(): ObstacleMap | null {
    return this.solid;
  }

  /** `row` 行 `side` 那一侧往外是上坡(正)还是下坡(负),每米多少。 */
  slopeAt(row: number, side: -1 | 1): number {
    return hillside(this.layout, row, this.shape.hillside) * side;
  }

  /** `row` 必须是刚从 `nearestRow()` 拿到的:段内参数和距离用的是它留下的那份。 */
  private heightFromNearest(row: number, x: number, z: number): number {
    const sample = row >= 0 ? this.layout.samples[row] : undefined;
    if (sample === undefined) {
      return this.terrain.heightAt(x, z);
    }
    const next = this.layout.samples[(row + 1) % this.rows];
    const trackY =
      next === undefined ? sample.y : sample.y + (next.y - sample.y) * this.nearestT;
    return this.blendTerrain(trackY, this.nearestDistance, x, z);
  }

  /**
   * 走廊内把地形高度压向赛道高度。
   *
   * 条带范围内(lateral <= 外缘半宽)直接返回赛道高度,而不是裸噪声 ——
   * 分段返回不同东西会在条带外缘留下一道高度断崖,车开过去会被弹飞。
   *
   * 不走空间索引,由调用方把所在的中心线采样传进来:条带网格是在索引建好
   * **之前**构造的,那时候查索引会直接崩。
   */
  private blendTerrain(trackY: number, lateral: number, x: number, z: number): number {
    const blend = smoothstep(
      this.outerHalfWidth + this.shape.terrainFlatCore,
      this.outerHalfWidth + this.shape.terrainFlattenRadius,
      lateral,
    );
    const base = blend <= 0 ? trackY : trackY + (this.terrain.heightAt(x, z) - trackY) * blend;
    return this.relief === null || lateral < this.outerHalfWidth ? base : base + gridHeight(this.relief, x, z);
  }

  /** 以指定段为最近段求压平后的地面高度。`row < 0` 时就是裸地形。 */
  private heightAlongRow(row: number, x: number, z: number): number {
    const a = row >= 0 ? this.layout.samples[row] : undefined;
    const b = row >= 0 ? this.layout.samples[(row + 1) % this.rows] : undefined;
    if (a === undefined || b === undefined) {
      return this.terrain.heightAt(x, z);
    }
    const abx = b.x - a.x;
    const abz = b.z - a.z;
    const lenSq = abx * abx + abz * abz;
    const t = lenSq > 0 ? clamp01(((x - a.x) * abx + (z - a.z) * abz) / lenSq) : 0;
    const px = a.x + abx * t;
    const pz = a.z + abz * t;
    const trackY = a.y + (b.y - a.y) * t;
    return this.blendTerrain(trackY, Math.hypot(x - px, z - pz), x, z);
  }

  /** 到赛道中心线的水平距离(米),覆盖整个压平走廊;更远返回 Infinity。只在建网格时用。 */
  corridorDistance(x: number, z: number): number {
    return this.nearestRow(x, z, true) < 0 ? Number.POSITIVE_INFINITY : this.nearestDistance;
  }

  /**
   * 地形网格每个格点要的四样一次问齐。和 `groundHeightAt()`、`corridorDistance()`、
   * `surfaceEdgeDistance()`、`sample()` 的 `onTrack` 分开问逐位相同,只是最近段一共找
   * 一两次,不是七次 —— 地形有十几万个格点。
   */
  survey(x: number, z: number, out: GroundSurvey): void {
    out.edge = this.surfaceEdgeDistance(x, z);
    out.onTrack = this.surfaceOnTrack;
    // 近索引收着 `NEAR_INDEX_PAD` 以内的每一段:找到的已经在这个范围里,就是全场最近的。
    const near = this.surfaceRow >= 0 && this.nearestDistance < NEAR_INDEX_PAD - 1;
    const row = near ? this.surfaceRow : this.nearestRow(x, z, true);
    out.corridor = row < 0 ? Number.POSITIVE_INFINITY : this.nearestDistance;
    out.height = this.wild === null ? this.heightFromNearest(row, x, z) : this.wild.heightAt(x, z);
  }

  /**
   * 向下查询。先用空间索引找出附近的中心线段,再判断落在条带内还是外。
   *
   * 全程不分配对象 —— 它在每帧路径上,而且贴地阴影一帧要问二十几次。
   */
  sample(x: number, z: number, out: GroundHit): void {
    out.kerb = 0;
    const bestRow = this.nearestRow(x, z);
    const bestT = this.nearestT;

    if (bestRow < 0) {
      this.fillFromTerrain(x, z, out);
      return;
    }

    const a = this.layout.samples[bestRow];
    if (a === undefined) {
      this.fillFromTerrain(x, z, out);
      return;
    }

    // 有符号横向距离:沿「车头右手边」= tangent × up = (-tz, 0, tx)。
    const rightX = -a.tangentZ;
    const rightZ = a.tangentX;
    const lateral = (x - a.x) * rightX + (z - a.z) * rightZ;

    let arc = a.arc + bestT * this.layout.spacing;
    // 闭环赛道首尾相连:在最后一段 (rows - 1) 且**紧贴**起跑线 (samples[0]) 的
    // ARC_LINE_EPSILON 米内,将 arc clamp 到 0,消除起跑线后方微小负向位移时
    // 环回至 ≈ totalLength 的缺陷。
    // 选 clamp 到 0 而非允许小负值的理由:
    // 1. 保证 arc 严格落在 [0, totalLength] 闭区间内,符合赛道非负弧长物理定义。
    // 2. 避免下游模块 (如 Race.trackCheckpoints 与 Autopilot) 中 Math.floor(arc / spacing)
    //    计算出负数下标 (JS 中负数取模仍为负,例如 -1 % 24 === -1,会导致 samples[-1] 越界)。
    // 3. 在起跑线附近提供连续零边界:在起跑线上前后微小抖动时 arc 连续为 0,不跳变、不漏圈、不多圈。
    if (bestRow === this.rows - 1 && (1 - bestT) * this.layout.spacing <= ARC_LINE_EPSILON) {
      arc = 0;
    }

    /*
     * 走廊的两道边界。左边永远是条带外缘;右边要看维修道:
     *
     * - 维修道那一段的**隔离墙**在条带外缘上,和平时一样;
     * - 入口/出口的**缺口**上根本没有墙 —— 那是引道,车要从赛车线横切过去,
     *   所以走廊一路开到维修道外缘;
     * - 没有维修道的路段照旧。
     *
     * 缺口的位置是按**行号**判的,和护墙网格跳过的行是同一批 —— 差一行就是
     * 一堵看不见的墙。
     */
    const pit = this.pit;
    const openToPit = pit !== null && pitRowIndex(pit, bestRow) >= 0 && !pitWallAtRow(pit, bestRow);
    /*
     * 引道那两段维修道是楔形张开的,所以外缘逐行不同 —— 而且**必须按段内参数
     * 插值**,不能只取所在行的宽度。渲染出来的外缘是两行顶点之间的一条直线段;
     * 只取起始行的话,楔形段最外面那一条会「画得出来但查不到」,也就是
     * 「视觉上有路、物理上没有」。三角形重心那条测试钉的就是这个。
     */
    const pitOuter = this.pitOuterAt(bestRow, bestT);

    this.fillTrackFields(bestRow, bestT, a, lateral, arc, openToPit, pitOuter, out);

    if (Math.abs(lateral) > this.edgeBetween(bestRow, bestT, lateral)) {
      const pitRow = pit === null ? -1 : pitRowIndex(pit, bestRow);
      if (pit !== null && pitRow >= 0 && lateral >= pit.lateralMin && lateral <= pitOuter) {
        out.onTrack = true;
        out.inPit = true;
        out.loose = 0;
        out.packed = 0;
        // 维修道里,内侧是隔离墙(缺口处则一路通回赛道),外侧是自己的外墙。
        out.wallLeft = openToPit ? -this.outerHalfWidth : pit.lateralMin;
        out.wallRight = pitOuter;
        out.softLeft = false;
        out.softRight = false;
        out.railLeft = false;
        out.railRight = false;
        this.fillFromPit(x, z, pitRow, bestT, lateral, out);
        return;
      }
      if (this.wild === null) this.fillFromTerrain(x, z, out);
      else this.fillFromWild(x, z, bestRow, bestT, lateral, a, this.wild, out);
      this.fillTrackFields(bestRow, bestT, a, lateral, arc, openToPit, pitOuter, out);
      return;
    }

    out.onTrack = true;
    out.inPit = false;
    out.loose = openToPit && lateral > 0 ? 0 : this.looseAt(bestRow, bestT, lateral);
    out.packed = this.gravel ? 1 : 0;
    out.kerb = this.kerbHeight(x, z, bestRow, bestT, lateral);
    this.fillFromRibbon(x, z, bestRow, bestT, lateral, out);
  }

  /** 哪几段是钢护栏由地貌定,画面那边知道(`steelAt()`);造好赛道之后说一声,车撞上去才会让。 */
  layRails(steel: (row: number, side: -1 | 1) => boolean): void {
    for (let row = 0; row < this.rows; row++) {
      this.rails[row * 2] = Number(steel(row, -1));
      this.rails[row * 2 + 1] = Number(steel(row, 1));
    }
  }

  /** 中心线那一侧的几项:横向、弧长、切线和两道墙。单列出来是免得 `sample()` 每次造一个闭包。 */
  private fillTrackFields(
    row: number,
    t: number,
    a: TrackSample,
    lateral: number,
    arc: number,
    openToPit: boolean,
    pitOuter: number,
    out: GroundHit,
  ): void {
    out.lateral = lateral;
    out.segment = row;
    out.arc = arc;
    out.tangentX = a.tangentX;
    out.tangentZ = a.tangentZ;
    // 轮胎墙把墙面往里挪出轮胎的厚度;头尾按段内参数插值成楔形,见
    // `tireWallShare()`。没有轮胎墙的行两个比例都是 0。
    const softL = tireWallShare(this.tireWalls, row, t, -1);
    const softR = openToPit ? 0 : tireWallShare(this.tireWalls, row, t, 1);
    out.wallLeft = -this.edgeBetween(row, t, -1) + softL * TIRE_WALL.depth;
    out.wallRight = openToPit ? pitOuter : this.edgeBetween(row, t, 1) - softR * TIRE_WALL.depth;
    out.wallLeftSlope = -(this.edgeAt(row + 1, -1) - this.edgeAt(row, -1)) / this.layout.spacing;
    out.wallRightSlope = openToPit ? 0 : (this.edgeAt(row + 1, 1) - this.edgeAt(row, 1)) / this.layout.spacing;
    // 赛段没有墙,挡住车的是坎、树和石头,见 `Vehicle.resolveScenery()`。
    if (this.gravel) {
      out.wallLeft = Number.NEGATIVE_INFINITY;
      out.wallRight = Number.POSITIVE_INFINITY;
    }
    out.softLeft = softL > 0 || this.gravel;
    out.softRight = softR > 0 || this.gravel;
    out.railLeft = softL === 0 && this.rails[row * 2] === 1;
    out.railRight = softR === 0 && this.rails[row * 2 + 1] === 1;
    out.tires = Math.max(softL, softR) * TIRE_WALL.depth;
  }

  /** 条带上 `lateral` 处的松软程度。硬路面的边界和路面着色器里的 `pavedTo` 是同一条。 */
  private looseAt(row: number, t: number, lateral: number): number {
    if (this.gravel) return RALLY.grassLoose * clamp((Math.abs(lateral) - this.halfWidth) / RALLY.verge, 0, 1);
    const kerb = lerp(this.kerbs[row] ?? 0, this.kerbs[(row + 1) % this.rows] ?? 0, t);
    const paved =
      this.halfWidth + lerp(TRACK.pavedMargin, TRACK.kerbWidth + TRACK.kerbMargin, smoothstep(0.45, 0.55, kerb));
    return clamp((Math.abs(lateral) - paved) / LOOSE_GROUND.edgeBlend, 0, 1);
  }

  /** `row` 行这一侧有没有抬起来的路缘。进出维修区的引道要横着开过去,那几行没有。 */
  kerbAt(row: number, side: number): number {
    const pit = this.pit;
    if (side > 0 && pit !== null) {
      const before = (row - 1 + this.rows) % this.rows;
      if ((pitRowIndex(pit, row) >= 0 && !pitWallAtRow(pit, row)) || (pitRowIndex(pit, before) >= 0 && !pitWallAtRow(pit, before))) return 0;
    }
    return this.kerbs[row] ?? 0;
  }

  /**
   * `lateral` 是按起始那一行的朝向量的,急弯里到段尾会差十几厘米 —— 一米宽的路缘经不起,
   * 所以两行各量一次再插值,和画出来的对齐。
   */
  private kerbHeight(x: number, z: number, row: number, t: number, lateral: number): number {
    if (this.gravel || Math.abs(lateral) < this.halfWidth - 0.5) return 0;
    const b = this.layout.samples[(row + 1) % this.rows];
    if (b === undefined) return 0;
    const beyond = Math.abs(lerp(lateral, (z - b.z) * b.tangentX - (x - b.x) * b.tangentZ, t)) - this.halfWidth;
    if (beyond <= 0 || beyond >= KERB.foot) return 0;
    return kerbProfile(beyond) * kerbShare(lerp(this.kerbAt(row, lateral), this.kerbAt((row + 1) % this.rows, lateral), t));
  }

  /** 维修道外缘在段内 `t` 处的横向位置。没有维修道时返回 0,不在维修道那几行时就是条带外缘。 */
  private pitOuterAt(row: number, t: number): number {
    const pit = this.pit;
    return pit === null
      ? 0
      : pit.lateralMin +
          pitLaneWidthAt(pit, row) +
          (pitLaneWidthAt(pit, (row + 1) % this.rows) - pitLaneWidthAt(pit, row)) * t;
  }

  /**
   * 到路面(条带 + 维修道)外缘的**有符号**距离(米),路面里为负。离赛道太远、
   * 空间索引里没有候选段时返回 `FAR_FROM_SURFACE`。
   *
   * 边界和 `sample()` 的 `onTrack` 是同一条:条带左右外缘,维修道那几行右侧换成
   * 维修道外缘。地形网格拿它把压在路面上的那部分切掉(`gfx/terrainMesh.ts`)。
   */
  surfaceEdgeDistance(x: number, z: number): number {
    const row = this.nearestRow(x, z);
    const a = row >= 0 ? this.layout.samples[row] : undefined;
    this.surfaceRow = row;
    this.surfaceOnTrack = false;
    if (a === undefined) {
      return FAR_FROM_SURFACE;
    }
    const lateral = (x - a.x) * -a.tangentZ + (z - a.z) * a.tangentX;
    const edge = this.edgeBetween(row, this.nearestT, lateral);
    this.surfaceOnTrack = Math.abs(lateral) <= edge;
    if (lateral < 0) {
      return -lateral - edge;
    }
    const pit = this.pit;
    if (pit === null || pitRowIndex(pit, row) < 0) {
      return lateral - edge;
    }
    const pitOuter = this.pitOuterAt(row, this.nearestT);
    this.surfaceOnTrack ||= lateral >= pit.lateralMin && lateral <= pitOuter;
    return lateral - Math.max(edge, pitOuter);
  }

  /** 最近一次 `surfaceEdgeDistance()` 问的那个点:最近的行,`sample()` 会不会说它在路上。 */
  private surfaceRow = -1;
  private surfaceOnTrack = false;

  /**
   * 生成条带的三角面。渲染网格吃这份数据,三角划分与 `sample()` 完全一致。
   *
   * `lateral` 是每个三角形所在的横向分档中点(-1..1 归一化),上色时用来
   * 区分路面、路肩和边线。
   */
  buildRibbonTriangles(): {
    positions: Float32Array;
    normals: Float32Array;
    uvs: Float32Array;
    lateral: Float32Array;
  } {
    const quads = this.rows * LATERAL_DIVISIONS;
    const positions = new Float32Array(quads * 6 * 3);
    const normals = new Float32Array(quads * 6 * 3);
    const uvs = new Float32Array(quads * 6 * 2);
    const lateral = new Float32Array(quads * 2);
    let o = 0;
    let n = 0;
    let u = 0;
    let l = 0;

    const push = (row: number, col: number): void => {
      const index = this.vertexIndex(row, col);
      positions[o++] = this.vx[index] ?? 0;
      positions[o++] = this.vy[index] ?? 0;
      positions[o++] = this.vz[index] ?? 0;

      // 逐顶点法线取自网格邻居的叉积,而不是三角面法线:写实材质要靠平滑
      // 着色 + 法线贴图出细节,面法线会把条带画成一段段折面。
      this.vertexNormal(row, col, normalScratch);
      normals[n++] = normalScratch[0] ?? 0;
      normals[n++] = normalScratch[1] ?? 1;
      normals[n++] = normalScratch[2] ?? 0;

      // UV:横向按实际米数、纵向按弧长,贴图才不会在弯道里被拉伸。
      // `row` 这里是**不回绕**的行号,见下面循环里 `nextRow` 的注释。
      uvs[u++] = this.columnAt(row, col) / TRACK.textureScale;
      uvs[u++] = (row * this.layout.spacing) / TRACK.textureScale;
    };

    for (let row = 0; row < this.rows; row++) {
      /*
       * **不回绕。** 顶点下标由 `vertexIndex()`/`vertexNormal()` 自己取模,这里
       * 传进去的行号只决定 UV 的 v。
       *
       * 原来传的是 `(row + 1) % rows`,于是闭环最后一格的 v 从 `(rows-1)·段长/5`
       * (约 600)直接落回 0 —— **600 个平铺周期被压进 6 米**。mipmap 把它平均成
       * 一片:albedo 变成均值、法线贴图变得完全平坦(没了凹凸的明暗),所以
       * 那一格**又亮又光滑**,正好压在起跑线上(HANDOFF 第六十八节)。护墙那段
       * 早就处理过同一件事(「闭环最后一行要用整圈长度」),条带漏了。
       */
      const nextRow = row + 1;
      for (let col = 0; col < LATERAL_DIVISIONS; col++) {
        // 与 sample() 相同的对角线切分。
        push(row, col);
        push(row, col + 1);
        push(nextRow, col);

        push(nextRow, col + 1);
        push(nextRow, col);
        push(row, col + 1);

        const centre = ((col + 0.5) / LATERAL_DIVISIONS) * 2 - 1;
        lateral[l++] = centre;
        lateral[l++] = centre;
      }
    }

    return { positions, normals, uvs, lateral };
  }

  /** 网格顶点处的平滑法线:沿行、沿列各取中心差分,叉积即为法线。 */
  private vertexNormal(row: number, col: number, out: Float32Array): void {
    const prevRow = (row - 1 + this.rows) % this.rows;
    const nextRow = (row + 1) % this.rows;
    const loCol = col > 0 ? col - 1 : col;
    const hiCol = col < this.columns - 1 ? col + 1 : col;

    const a = this.vertexIndex(prevRow, col);
    const b = this.vertexIndex(nextRow, col);
    const c = this.vertexIndex(row, loCol);
    const d = this.vertexIndex(row, hiCol);

    const alongX = (this.vx[b] ?? 0) - (this.vx[a] ?? 0);
    const alongY = (this.vy[b] ?? 0) - (this.vy[a] ?? 0);
    const alongZ = (this.vz[b] ?? 0) - (this.vz[a] ?? 0);
    const acrossX = (this.vx[d] ?? 0) - (this.vx[c] ?? 0);
    const acrossY = (this.vy[d] ?? 0) - (this.vy[c] ?? 0);
    const acrossZ = (this.vz[d] ?? 0) - (this.vz[c] ?? 0);

    let nx = acrossY * alongZ - acrossZ * alongY;
    let ny = acrossZ * alongX - acrossX * alongZ;
    let nz = acrossX * alongY - acrossY * alongX;
    if (ny < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    const inv = 1 / (Math.hypot(nx, ny, nz) || 1);
    out[0] = nx * inv;
    out[1] = ny * inv;
    out[2] = nz * inv;
  }

  /** 最近一次 nearestRow 的段内参数。和返回值配套使用,避免多返回一个对象。 */
  private nearestT = 0;
  /**
   * 最近一次 nearestRow 到那条**线段**的水平距离(米,无符号)。
   *
   * 和 `sample()` 里那个有符号的 `lateral` 不是一回事:那个是沿所在行的法向
   * 量的,因为条带的顶点网格就是按行 × 列索引的,换成到线段的距离会和网格
   * 对不上。这个是给走廊压平用的,那里只关心「离赛道多远」。
   */
  private nearestDistance = 0;

  /** 用空间索引找最近的中心线段。找不到返回 -1。 */
  private nearestRow(x: number, z: number, far = false): number {
    const cell = this.cellIndexAt(x, z);
    this.nearestT = 0;
    this.nearestDistance = 0;
    if (cell < 0) {
      return -1;
    }

    let bestRow = -1;
    let bestDistSq = Infinity;
    const starts = far ? this.farCellStart : this.cellStart;
    const items = far ? this.farCellItems : this.cellItems;
    const start = starts[cell] ?? 0;
    const end = starts[cell + 1] ?? start;

    const S = this.segments;
    let bestT = 0;
    for (let k = start; k < end; k++) {
      const row = items[k] as number;
      const o = row * SEGMENT_STRIDE;
      const ax = S[o] as number;
      const az = S[o + 1] as number;
      const abx = S[o + 2] as number;
      const abz = S[o + 3] as number;
      const lenSq = S[o + 4] as number;
      // 候选里绝大多数最近的是端点:先比出来,省掉那次除法。
      const along = (x - ax) * abx + (z - az) * abz;
      const t = along <= 0 ? 0 : along >= lenSq ? 1 : along / lenSq;
      const dx = x - (ax + abx * t);
      const dz = z - (az + abz * t);
      const distSq = dx * dx + dz * dz;

      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        bestRow = row;
        bestT = t;
      }
    }

    this.nearestT = bestT;
    this.nearestDistance = bestRow < 0 ? 0 : Math.sqrt(bestDistSq);
    return bestRow;
  }

  /**
   * 条带某一侧外缘的顶点序列(xyz 依次排列,每行一组)。
   *
   * 护栏必须坐在**条带自己的外缘顶点**上。上一版是照着 `sample.y` 和 `bank` 另算
   * 一套高度、还带一个 0.5 的经验系数,于是墙底和路肩外缘对不上,远看就是一条
   * 浮在地上的带子。这是不变量「物理查询的面 == 渲染出来的面」在装饰物上的推论:
   * **同一条边只能有一个高度**,想用就来这里取,不要自己再算一遍。
   */
  buildEdgeLine(side: -1 | 1): Float64Array {
    const col = side < 0 ? 0 : this.columns - 1;
    const line = new Float64Array(this.rows * 3);
    for (let row = 0; row < this.rows; row++) {
      const index = this.vertexIndex(row, col);
      line[row * 3] = this.vx[index] ?? 0;
      line[row * 3 + 1] = this.vy[index] ?? 0;
      line[row * 3 + 2] = this.vz[index] ?? 0;
    }
    return line;
  }

  private vertexIndex(row: number, col: number): number {
    return (row % this.rows) * this.columns + col;
  }

  private pitVertexIndex(pitRow: number, col: number): number {
    return pitRow * this.pitColumns + col;
  }

  /**
   * 维修道的顶点网格。
   *
   * 高度直接用 `blendTerrain()` —— 和路肩外缘用的是同一条曲线,所以维修道
   * 内缘和条带外缘的高度**逐位相同**,两块面接得上,不会留台阶。
   *
   * 维修道**不跟侧倾**:它在条带外缘之外,那里的高度早就交给地形压平那条
   * 曲线了。真实维修道也是平的。
   *
   * 网格比车道多一行(`laneRowCount + 1`):最后一行用来闭合出口那一段的四边形。
   */
  private buildPitRibbon(): void {
    const pit = this.pit;
    if (pit === null) {
      return;
    }
    for (let j = 0; j <= pit.laneRowCount; j++) {
      const trackRow = (pit.entryRow + j) % this.rows;
      const sample = this.layout.samples[trackRow];
      if (sample === undefined) {
        continue;
      }
      const rightX = -sample.tangentZ;
      const rightZ = sample.tangentX;
      // 宽度逐行变:引道两端是楔形张开的,见 `pitLane.ts` 的 `pitLaneWidthAt()`。
      const step = pitLaneWidthAt(pit, trackRow) / PIT_LATERAL_DIVISIONS;
      for (let col = 0; col < this.pitColumns; col++) {
        const d = pit.lateralMin + col * step;
        const wx = sample.x + rightX * d;
        const wz = sample.z + rightZ * d;
        const index = this.pitVertexIndex(j, col);
        this.px[index] = wx;
        this.py[index] = this.blendTerrain(sample.y, d, wx, wz);
        this.pz[index] = wz;
      }
    }
  }

  /**
   * 维修道的三角面。切分方式和主条带一致,`sample()` 和渲染吃同一份。
   *
   * `lateral` 是每个三角形所在横向分档的中点,归一化到 0..1(0 = 内缘 =
   * 隔离墙那一侧,1 = 外缘),上色时用来区分快车道 / 车位 / 边线。
   * `row` 是该三角形所在的**主赛道行号**,用来画入口/出口的引道标记。
   */
  buildPitTriangles(): {
    positions: Float32Array;
    normals: Float32Array;
    uvs: Float32Array;
    lateral: Float32Array;
    row: Int32Array;
  } {
    const pit = this.pit;
    const quads = pit === null ? 0 : pit.laneRowCount * PIT_LATERAL_DIVISIONS;
    const positions = new Float32Array(quads * 6 * 3);
    const normals = new Float32Array(quads * 6 * 3);
    const uvs = new Float32Array(quads * 6 * 2);
    const lateral = new Float32Array(quads * 2);
    const row = new Int32Array(quads * 2);
    if (pit === null) {
      return { positions, normals, uvs, lateral, row };
    }

    let o = 0;
    let n = 0;
    let u = 0;
    let l = 0;

    const push = (j: number, col: number): void => {
      const index = this.pitVertexIndex(j, col);
      positions[o++] = this.px[index] ?? 0;
      positions[o++] = this.py[index] ?? 0;
      positions[o++] = this.pz[index] ?? 0;

      this.pitVertexNormal(j, col, normalScratch);
      normals[n++] = normalScratch[0] ?? 0;
      normals[n++] = normalScratch[1] ?? 1;
      normals[n++] = normalScratch[2] ?? 0;

      // UV 用顶点自己的横向距离,楔形段才不会把贴图横向压扁。
      uvs[u++] =
        Math.hypot(
          (this.px[index] ?? 0) - (this.px[this.pitVertexIndex(j, 0)] ?? 0),
          (this.pz[index] ?? 0) - (this.pz[this.pitVertexIndex(j, 0)] ?? 0),
        ) / TRACK.textureScale;
      uvs[u++] = ((pit.entryRow + j) * this.layout.spacing) / TRACK.textureScale;
    };

    for (let j = 0; j < pit.laneRowCount; j++) {
      const trackRow = (pit.entryRow + j) % this.rows;
      for (let col = 0; col < PIT_LATERAL_DIVISIONS; col++) {
        push(j, col);
        push(j, col + 1);
        push(j + 1, col);

        push(j + 1, col + 1);
        push(j + 1, col);
        push(j, col + 1);

        const centre = (col + 0.5) / PIT_LATERAL_DIVISIONS;
        lateral[l] = centre;
        row[l] = trackRow;
        l++;
        lateral[l] = centre;
        row[l] = trackRow;
        l++;
      }
    }

    return { positions, normals, uvs, lateral, row };
  }

  /**
   * 维修道某一侧外缘的顶点序列(xyz 依次排列,每行一组),含闭合用的最后一行。
   *
   * 和 `buildEdgeLine()` 同一条道理:墙必须坐在**路面自己的外缘顶点**上,
   * 不能另算一套高度。
   */
  buildPitEdgeLine(side: 'inner' | 'outer'): Float64Array {
    const pit = this.pit;
    if (pit === null) {
      return new Float64Array(0);
    }
    const col = side === 'inner' ? 0 : this.pitColumns - 1;
    const line = new Float64Array((pit.laneRowCount + 1) * 3);
    for (let j = 0; j <= pit.laneRowCount; j++) {
      const index = this.pitVertexIndex(j, col);
      line[j * 3] = this.px[index] ?? 0;
      line[j * 3 + 1] = this.py[index] ?? 0;
      line[j * 3 + 2] = this.pz[index] ?? 0;
    }
    return line;
  }

  /** 维修道顶点的平滑法线。行方向在两端不环绕 —— 这条道不是闭环。 */
  private pitVertexNormal(j: number, col: number, out: Float32Array): void {
    const pit = this.pit;
    if (pit === null) {
      out[0] = 0;
      out[1] = 1;
      out[2] = 0;
      return;
    }
    const loRow = j > 0 ? j - 1 : j;
    const hiRow = j < pit.laneRowCount ? j + 1 : j;
    const loCol = col > 0 ? col - 1 : col;
    const hiCol = col < this.pitColumns - 1 ? col + 1 : col;

    const a = this.pitVertexIndex(loRow, col);
    const b = this.pitVertexIndex(hiRow, col);
    const c = this.pitVertexIndex(j, loCol);
    const d = this.pitVertexIndex(j, hiCol);

    const alongX = (this.px[b] ?? 0) - (this.px[a] ?? 0);
    const alongY = (this.py[b] ?? 0) - (this.py[a] ?? 0);
    const alongZ = (this.pz[b] ?? 0) - (this.pz[a] ?? 0);
    const acrossX = (this.px[d] ?? 0) - (this.px[c] ?? 0);
    const acrossY = (this.py[d] ?? 0) - (this.py[c] ?? 0);
    const acrossZ = (this.pz[d] ?? 0) - (this.pz[c] ?? 0);

    let nx = acrossY * alongZ - acrossZ * alongY;
    let ny = acrossZ * alongX - acrossX * alongZ;
    let nz = acrossX * alongY - acrossY * alongX;
    if (ny < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    const inv = 1 / (Math.hypot(nx, ny, nz) || 1);
    out[0] = nx * inv;
    out[1] = ny * inv;
    out[2] = nz * inv;
  }

  /** 和 `fillFromRibbon()` 同一套三角形求解,只是吃维修道那张顶点表。 */
  private fillFromPit(
    x: number,
    z: number,
    pitRow: number,
    t: number,
    lateral: number,
    out: GroundHit,
  ): void {
    const pit = this.pit;
    if (pit === null) {
      return;
    }
    /*
     * 楔形段的列宽逐行变,所以先算这一段(row..row+1)插值出来的宽度,再把
     * 横向距离归一化成列 —— 用固定列宽的话,入口那几行会整段错位。
     */
    const wHere = pitLaneWidthAt(pit, (pit.entryRow + pitRow) % this.rows);
    const wThere = pitLaneWidthAt(pit, (pit.entryRow + pitRow + 1) % this.rows);
    const width = wHere + (wThere - wHere) * t;
    if (width <= 1e-6) {
      return;
    }
    const raw = ((lateral - pit.lateralMin) / width) * PIT_LATERAL_DIVISIONS;
    let col = Math.floor(raw);
    col = col < 0 ? 0 : col > PIT_LATERAL_DIVISIONS - 1 ? PIT_LATERAL_DIVISIONS - 1 : col;
    const s = raw - col;

    const useFirst = t + s <= 1;
    const i0 = useFirst ? this.pitVertexIndex(pitRow, col) : this.pitVertexIndex(pitRow + 1, col + 1);
    const i1 = useFirst ? this.pitVertexIndex(pitRow, col + 1) : this.pitVertexIndex(pitRow + 1, col);
    const i2 = useFirst ? this.pitVertexIndex(pitRow + 1, col) : this.pitVertexIndex(pitRow, col + 1);

    const ax = this.px[i0] ?? 0;
    const ay = this.py[i0] ?? 0;
    const az = this.pz[i0] ?? 0;
    const e1x = (this.px[i1] ?? 0) - ax;
    const e1y = (this.py[i1] ?? 0) - ay;
    const e1z = (this.pz[i1] ?? 0) - az;
    const e2x = (this.px[i2] ?? 0) - ax;
    const e2y = (this.py[i2] ?? 0) - ay;
    const e2z = (this.pz[i2] ?? 0) - az;

    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    if (ny < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    const inv = 1 / (Math.hypot(nx, ny, nz) || 1);

    out.normalX = nx * inv;
    out.normalY = ny * inv;
    out.normalZ = nz * inv;
    out.height = ny !== 0 ? ay - (nx * (x - ax) + nz * (z - az)) / ny : ay;
  }

  /** `row` 行第 `col` 列顶点的横向位置。只有最外面那一列跟着护墙退开,里面的不动。 */
  private columnAt(row: number, col: number): number {
    if (col === 0) return -this.edgeAt(row, -1);
    if (col === LATERAL_DIVISIONS) return this.edgeAt(row, 1);
    return -this.outerHalfWidth + col * this.lateralStep;
  }

  private buildRibbon(): void {
    for (let row = 0; row < this.rows; row++) {
      const sample = this.layout.samples[row];
      if (sample === undefined) {
        continue;
      }

      const rightX = -sample.tangentZ;
      const rightZ = sample.tangentX;
      const tanBank = Math.tan(sample.bank);

      for (let col = 0; col < this.columns; col++) {
        const d = this.columnAt(row, col);
        const px = sample.x + rightX * d;
        const pz = sample.z + rightZ * d;

        // 路面:按侧倾抬高/压低。正的 bank 表示右侧更高,所以直接乘有符号距离。
        const roadY = sample.y + d * tanBank;

        let y = roadY;
        const overshoot = Math.abs(d) - this.halfWidth;
        if (overshoot > 0) {
          // 路肩:从路面边缘平滑过渡到地形高度,不留台阶。
          const edgeY = sample.y + Math.sign(d) * this.halfWidth * tanBank;
          const target = this.blendTerrain(sample.y, Math.abs(d), px, pz);
          const blend = smoothstep(0, this.shape.shoulderWidth, overshoot);
          y = edgeY + (target - edgeY) * blend;
        }

        const index = this.vertexIndex(row, col);
        this.vx[index] = px;
        this.vy[index] = y;
        this.vz[index] = pz;
      }
    }
  }

  private fillFromRibbon(
    x: number,
    z: number,
    row: number,
    t: number,
    lateral: number,
    out: GroundHit,
  ): void {
    const raw = (lateral + this.outerHalfWidth) / this.lateralStep;
    let col = Math.floor(raw);
    col = col < 0 ? 0 : col > LATERAL_DIVISIONS - 1 ? LATERAL_DIVISIONS - 1 : col;
    let s = raw - col;
    if (col === 0 || col === LATERAL_DIVISIONS - 1) {
      // 最外面那一列可能比别的宽得多。
      const inner = this.outerHalfWidth - this.lateralStep;
      const edge = this.edgeBetween(row, t, lateral);
      if (edge !== this.outerHalfWidth) {
        const out = (Math.abs(lateral) - inner) / (edge - inner);
        s = col === 0 ? 1 - out : out;
      }
    }

    const nextRow = (row + 1) % this.rows;
    // 与 buildRibbonTriangles 相同的切分:t + s <= 1 落在含 (row, col) 的那一片。
    const useFirst = t + s <= 1;
    const i0 = useFirst ? this.vertexIndex(row, col) : this.vertexIndex(nextRow, col + 1);
    const i1 = useFirst ? this.vertexIndex(row, col + 1) : this.vertexIndex(nextRow, col);
    const i2 = useFirst ? this.vertexIndex(nextRow, col) : this.vertexIndex(row, col + 1);

    const ax = this.vx[i0] ?? 0;
    const ay = this.vy[i0] ?? 0;
    const az = this.vz[i0] ?? 0;
    const e1x = (this.vx[i1] ?? 0) - ax;
    const e1y = (this.vy[i1] ?? 0) - ay;
    const e1z = (this.vz[i1] ?? 0) - az;
    const e2x = (this.vx[i2] ?? 0) - ax;
    const e2y = (this.vy[i2] ?? 0) - ay;
    const e2z = (this.vz[i2] ?? 0) - az;

    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    // 条带不会翻面,法线一律朝上;绕序在两片三角之间是反的,这里统一。
    if (ny < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    const inv = 1 / (Math.hypot(nx, ny, nz) || 1);

    out.normalX = nx * inv;
    out.normalY = ny * inv;
    out.normalZ = nz * inv;
    // 在三角形所在平面上精确求高度,而不是在参数空间插值 ——
    // 参数到世界的映射不是仿射的,插值结果会和渲染出来的面差一点点。
    out.height = ny !== 0 ? ay - (nx * (x - ax) + nz * (z - az)) / ny : ay;
  }

  /** 赛段路外:高度和坡度都照画出来的面。 */
  private fillFromWild(x: number, z: number, row: number, t: number, lateral: number, a: TrackSample | null, wild: WildGround, out: GroundHit): void {
    const e = WILD_STEP;
    const tx = a === null ? 0 : a.tangentX;
    const tz = a === null ? 1 : a.tangentZ;
    const across = (this.wildAt(x, z, 0, e, row, t, lateral, a, wild) - this.wildAt(x, z, 0, -e, row, t, lateral, a, wild)) / (2 * e);
    // 段头段尾那半步会被夹住:按真正走了多远除。
    const step = e / this.layout.spacing;
    const span = a === null ? 2 * e : (clamp01(t + step) - clamp01(t - step)) * this.layout.spacing;
    const along = (this.wildAt(x, z, e, 0, row, t, lateral, a, wild) - this.wildAt(x, z, -e, 0, row, t, lateral, a, wild)) / Math.max(0.1, span);
    const nx = across * tz - along * tx;
    const nz = -across * tx - along * tz;
    const inv = 1 / Math.hypot(nx, 1, nz);
    out.height = this.wildAt(x, z, 0, 0, row, t, lateral, a, wild);
    out.normalX = nx * inv;
    out.normalY = inv;
    out.normalZ = nz * inv;
    out.onTrack = false;
    out.inPit = false;
    out.loose = RALLY.grassLoose;
    out.packed = 1;
  }

  /** 从 `(x, z)` 顺着路挪 `along`、往右挪 `right` 之后多高。差半米不会换最近段,沿用同一行。 */
  private wildAt(x: number, z: number, along: number, right: number, row: number, t: number, lateral: number, a: TrackSample | null, wild: WildGround): number {
    if (a === null) return wild.heightAt(x - right, z + along);
    const px = x + along * a.tangentX - right * a.tangentZ;
    const pz = z + along * a.tangentZ + right * a.tangentX;
    return this.wildHeight(px, pz, row, clamp01(t + along / this.layout.spacing), lateral + right, wild);
  }

  private fillFromTerrain(x: number, z: number, out: GroundHit): void {
    const row = this.nearestRow(x, z, true);
    const h = this.heightFromNearest(row, x, z);
    const e = 1.5;
    /*
     * 求梯度的四个点只差 1.5 米,最近段不会变:复用同一段,不再各查一次索引。
     * 远索引每格候选段多(覆盖 360 米),四次查询正是「查询够快」那条超预算的原因。
     */
    const dx = (this.heightAlongRow(row, x + e, z) - this.heightAlongRow(row, x - e, z)) / (2 * e);
    const dz = (this.heightAlongRow(row, x, z + e) - this.heightAlongRow(row, x, z - e)) / (2 * e);
    const inv = 1 / Math.hypot(-dx, 1, -dz);

    out.height = h;
    out.normalX = -dx * inv;
    out.normalY = inv;
    out.normalZ = -dz * inv;
    out.onTrack = false;
    out.inPit = false;
    out.loose = 1;
    out.packed = 0;
    out.lateral = Number.POSITIVE_INFINITY;
    out.arc = 0;
    out.segment = 0;
    out.tangentX = 0;
    out.tangentZ = 1;
    out.wallLeft = Number.NEGATIVE_INFINITY;
    out.wallRight = Number.POSITIVE_INFINITY;
    out.softLeft = false;
    out.softRight = false;
    out.railLeft = false;
    out.railRight = false;
    if (this.wild !== null) this.fillFromWild(x, z, 0, 0, 0, null, this.wild, out);
  }

  private cellIndexAt(x: number, z: number): number {
    const cx = Math.floor((x - this.gridMinX) / INDEX_CELL);
    const cz = Math.floor((z - this.gridMinZ) / INDEX_CELL);
    if (cx < 0 || cz < 0 || cx >= this.gridCols || cz >= this.gridRows) {
      return -1;
    }
    return cz * this.gridCols + cx;
  }

  private buildIndex(pad: number): { cellStart: Int32Array; cellItems: Int32Array } {
    const { rows, columns, gridCols, gridRows, vx, vz } = this;
    // 每一段条带够得着哪几格:列起止、行起止。
    const spans = new Int32Array(rows * 4);
    for (let row = 0; row < rows; row++) {
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let end = 0; end < 2; end++) {
        const first = this.vertexIndex(row + end, 0);
        for (let index = first; index < first + columns; index++) {
          const px = vx[index] as number;
          const pz = vz[index] as number;
          minX = Math.min(minX, px);
          maxX = Math.max(maxX, px);
          minZ = Math.min(minZ, pz);
          maxZ = Math.max(maxZ, pz);
        }
      }
      // 索引范围要覆盖压平走廊:走廊内的点也得找得到最近的中心线段,
      // 否则那一圈会掉回裸噪声,压平就断在半路。
      spans[row * 4] = Math.max(0, Math.floor((minX - pad - this.gridMinX) / INDEX_CELL));
      spans[row * 4 + 1] = Math.min(gridCols - 1, Math.floor((maxX + pad - this.gridMinX) / INDEX_CELL));
      spans[row * 4 + 2] = Math.max(0, Math.floor((minZ - pad - this.gridMinZ) / INDEX_CELL));
      spans[row * 4 + 3] = Math.min(gridRows - 1, Math.floor((maxZ + pad - this.gridMinZ) / INDEX_CELL));
    }

    // 两遍法:先数每格多少项,前缀和定位,再填。省掉每格一个数组的开销。
    const cellStart = new Int32Array(gridCols * gridRows + 1);
    for (let row = 0; row < rows; row++) {
      for (let cz = spans[row * 4 + 2] as number; cz <= (spans[row * 4 + 3] as number); cz++) {
        for (let cx = spans[row * 4] as number; cx <= (spans[row * 4 + 1] as number); cx++) {
          const next = cz * gridCols + cx + 1;
          cellStart[next] = (cellStart[next] as number) + 1;
        }
      }
    }
    for (let i = 1; i < cellStart.length; i++) {
      cellStart[i] = (cellStart[i] as number) + (cellStart[i - 1] as number);
    }
    const cursor = cellStart.slice();
    const cellItems = new Int32Array(cellStart[cellStart.length - 1] as number);
    for (let row = 0; row < rows; row++) {
      for (let cz = spans[row * 4 + 2] as number; cz <= (spans[row * 4 + 3] as number); cz++) {
        for (let cx = spans[row * 4] as number; cx <= (spans[row * 4 + 1] as number); cx++) {
          const cell = cz * gridCols + cx;
          const at = cursor[cell] as number;
          cellItems[at] = row;
          cursor[cell] = at + 1;
        }
      }
    }

    return this.pruneIndex(cellStart, cellItems);
  }

  /**
   * 剔掉每格里**不可能**是最近段的候选,不改变任何查询结果。
   *
   * 格内任一点离格心不超过半对角线 R,所以到某段的距离与格心到该段的距离最多差 R。
   * 格心到某段比到最近段远出 2R 以上,那段对格内每个点都不会是最近的。
   */
  private pruneIndex(
    cellStart: Int32Array,
    cellItems: Int32Array,
  ): { cellStart: Int32Array; cellItems: Int32Array } {
    const slack = INDEX_CELL * Math.SQRT2 + 1e-3;
    const starts = new Int32Array(cellStart.length);
    const squares = new Float64Array(this.rows);
    const S = this.segments;
    let write = 0;
    for (let cell = 0; cell + 1 < cellStart.length; cell++) {
      starts[cell] = write;
      const from = cellStart[cell] as number;
      const to = cellStart[cell + 1] as number;
      const x = this.gridMinX + ((cell % this.gridCols) + 0.5) * INDEX_CELL;
      const z = this.gridMinZ + (Math.floor(cell / this.gridCols) + 0.5) * INDEX_CELL;
      let best = Infinity;
      for (let k = from; k < to; k++) {
        const o = (cellItems[k] as number) * SEGMENT_STRIDE;
        const wx = x - (S[o] as number);
        const wz = z - (S[o + 1] as number);
        const abx = S[o + 2] as number;
        const abz = S[o + 3] as number;
        const lenSq = S[o + 4] as number;
        const t = lenSq > 0 ? clamp01((wx * abx + wz * abz) / lenSq) : 0;
        const dx = wx - abx * t;
        const dz = wz - abz * t;
        const square = dx * dx + dz * dz;
        squares[k - from] = square;
        best = Math.min(best, square);
      }
      const reach = Math.sqrt(best) + slack;
      // 原地压缩:写指针永远不超过读指针。保持行号顺序,距离相等时选中的段不变。
      for (let k = from; k < to; k++) {
        if ((squares[k - from] as number) <= reach * reach) {
          cellItems[write++] = cellItems[k] as number;
        }
      }
    }
    starts[cellStart.length - 1] = write;
    return { cellStart: starts, cellItems: cellItems.slice(0, write) };
  }
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}
