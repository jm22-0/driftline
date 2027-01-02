import type { ObstacleMap } from './wildGround';

/**
 * 向下地面查询的统一契约。
 *
 * 车轮、跟随相机、贴地阴影都只认这个接口,不关心脚下是 M1 那块平地
 * 还是 M2 的赛道 —— 所以 `?course=flat` 能在不动物理代码的前提下切回去。
 */
export interface GroundHit {
  height: number;
  normalX: number;
  normalY: number;
  normalZ: number;
  /** 到赛道中心线的有符号横向距离,**正值在赛道右侧**。不在赛道上时是 Infinity。 */
  lateral: number;
  /** 沿赛道的弧长位置(米)。 */
  arc: number;
  /** 最近的中心线采样下标。 */
  segment: number;
  /** 是否踩在可跑的路面上。平地场景恒为 true。 */
  onTrack: boolean;
  /**
   * 脚下有多松:0 = 沥青 / 路肩红白条,1 = 碎石、土、草。和 `onTrack` 是两回事 ——
   * 白线到护墙之间的土路肩算 `onTrack`(没冲出赛道),但它是松的。
   */
  loose: number;
  /** 压实的砂石路(拉力赛段),0 或 1。和 `loose` 不同:开得快,只是滑。 */
  packed: number;
  /** 脚下的路缘抬起多高(米),不算在 `height` 里:条带那张网还是平的。 */
  kerb: number;
  /** 踩的是不是维修道的路面(维修道也算 `onTrack`)。 */
  inPit: boolean;
  /** 赛道前进方向的水平切线(单位向量)。撞墙时要靠它算墙面朝向。 */
  tangentX: number;
  tangentZ: number;
  /**
   * 可行走廊的**有符号**横向边界(米,和 `lateral` 同一把尺子)。
   * 没有墙时分别是 -Infinity / +Infinity。
   *
   * **以前这里是一个对称的 `wallDistance`**,够用是因为赛道两侧的墙都在
   * ±外缘半宽上。维修道破了这个对称:它的走廊是 `[条带外缘, 条带外缘+道宽]`,
   * 两道墙都在正的一侧,而且内侧那道要把车往**外**推。一个标量表达不了,
   * 所以改成有符号的上下界。
   */
  wallLeft: number;
  wallRight: number;
  /**
   * 这一侧的墙是不是轮胎墙(第八十五节)。轮胎墙吸能:弹得少、拖得多,见
   * `TIRE_WALL`。没有墙或是混凝土墙时为 false。
   */
  softLeft: boolean;
  softRight: boolean;
  /** 这一侧的墙是不是波形钢护栏:撞得狠会弯,车陷进去一截(见 `RAIL`)。 */
  railLeft: boolean;
  railRight: boolean;
  /** 左右两道墙顺着赛道往前走时,横向往右偏多少(米/米)。弯外的墙是斜着退开的。 */
  wallLeftSlope: number;
  wallRightSlope: number;
  /** 那道轮胎墙多厚(米)。一行只有一侧有;两侧都不是轮胎墙时没有意义。 */
  tires: number;
}

export function createGroundHit(): GroundHit {
  return {
    height: 0,
    normalX: 0,
    normalY: 1,
    normalZ: 0,
    lateral: 0,
    arc: 0,
    segment: 0,
    onTrack: true,
    loose: 0,
    packed: 0,
    kerb: 0,
    inPit: false,
    tangentX: 0,
    tangentZ: 1,
    wallLeft: Number.NEGATIVE_INFINITY,
    wallRight: Number.POSITIVE_INFINITY,
    softLeft: false,
    softRight: false,
    railLeft: false,
    railRight: false,
    wallLeftSlope: 0,
    wallRightSlope: 0,
    tires: 0,
  };
}

export interface GroundQuery {
  /** 路外撞得上的东西。没有就是两边有墙的赛道。 */
  readonly obstacles?: ObstacleMap | null;
  /** 把结果写进 `out`,不要返回新对象 —— 它在每帧路径上。 */
  sample(x: number, z: number, out: GroundHit): void;
}
