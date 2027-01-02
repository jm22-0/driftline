import { Matrix4, Quaternion, Vector3 } from 'three';
import type { InputFrame } from '../core/input';
import { FIXED_DT } from '../core/loop';
import { clamp, damp, lerp, normalize01, smoothstep } from '../core/mathx';
import { gravelBump, gravelEdge } from './gravelBump';
import type { StageRuts } from './stageRuts';
import { kerbRib } from './kerb';
import { type GroundHit, type GroundQuery, createGroundHit } from './groundQuery';
import type { Hull } from './carContact';
import { type BodyState, type ChassisSpec, type Physics, createBodyState } from './physics';
import { type TireForce, type TireState, tireForce } from './tire';
import {
  appliedSlot,
  beginTelemetryFrame,
  commitApplied,
  commitFrame,
  commitWheel,
  frameSlot,
  wheelSlot,
} from './diagnostics';
import {
  ABS,
  CAR,
  CONDITION,
  LIMITED_TOP_SPEED,
  LOOSE_GROUND,
  RALLY,
  RALLY_ROAD,
  KERB,
  RALLY_ROAD_SURFACE,
  STAGE_RUTS,
  SCENERY,
  RAIL,
  ROLLOVER,
  TIRE,
  TIRE_WALL,
  TYRE_HEAT,
  RACE_CALL,
  WALL_HIT,
  IMPACT_TILT,
  TRACTION,
  TREE_SNAP,
  VEHICLE,
} from './tuning';
import { FuelTank } from './fuel';
import type { Obstacle, ObstacleMap } from './wildGround';
import { pitLimiterScale } from './pitLane';
import { type TyreKind, tyreGripScale, tyreWearScale } from './tyres';
import {
  NEUTRAL_WEATHER,
  type Weather,
  weatherGripScale,
  wetGripScale,
  weatherWearScale,
} from './weather';
import { CarCondition } from './condition';
import { TyreHeat } from './tyreHeat';
import { type CarSpec, compoundGrip, STOCK_SPEC } from './carSpec';
import { Gearbox } from './gearbox';

// 每帧路径上的临时量,全部提到模块作用域复用。60Hz 下新建 Vector3 的 GC 抖动看得见。
const chassisUp = new Vector3();
const chassisForward = new Vector3();
const chassisLeft = new Vector3();
const attach = new Vector3();
const contact = new Vector3();
const arm = new Vector3();
const pointVelocity = new Vector3();
const wheelForward = new Vector3();
const wheelLeft = new Vector3();
const normal = new Vector3();
const scratch = new Vector3();
const spin = new Quaternion();
const mat = new Matrix4();

/**
 * 滑移率分母的下限(米/秒)。
 *
 * 滑移率的定义 `(ωR − v) / |v|` 在 v→0 时发散,而车每次起步都要经过 v=0。
 * 不夹住的话起步第一帧滑移率就是几百,轮胎力直接饱和,车原地弹射。
 * 取 2.5 是常见做法:低于这个速度时分母恒为 2.5,滑移率平滑地趋向有限值。
 */
const SLIP_SPEED_FLOOR = 2.5;

/** 车身翻过头时,「沿车身 up 轴向下找地面」这件事本身就没意义了。 */
const MIN_UP_COMPONENT = 0.15;

/**
 * 车轮的**视觉**状态,给渲染层摆轮子用。
 *
 * 单列一个只读接口而不是把 `Wheel` 整个暴露出去:渲染层不该看到 `load` /
 * `slipRatio` 这些物理量,更不该改它们。
 */
export interface WheelView {
  /** 车身局部坐标:+X 是驾驶员左侧,+Z 是车头。安装点恒在 y = 0。 */
  readonly localX: number;
  readonly localZ: number;
  /** 是否是转向轮(前轮)。 */
  readonly steered: boolean;
  /** 悬挂当前长度(米):安装点到**接地点**的距离,不是到轮心。 */
  readonly length: number;
  /** 累计滚转角(弧度)。 */
  readonly rollAngle: number;
  /**
   * 车轮角速度(弧度/秒),正 = 往前滚。
   *
   * 渲染层要它来插值滚转角:`rollAngle` 每个物理步能跳 60° 以上,直接拿
   * 当前值渲染,在刷新率高于 60 Hz 的屏幕上轮子会明显比车身一顿一顿的
   * (见 `World.present()`)。按角速度外推比按角度插值更对 —— 角度是对
   * 2π 取过模的,插值会在跨越 0 的那一步走反方向。
   */
  readonly spin: number;
  readonly grounded: boolean;
  /** 胎面在地上打滑的速度(m/s)。冒烟、留胎印看它,不参与物理。 */
  readonly slide: number;
  /** 脚下有多松,0 = 沥青,1 = 草地碎石。 */
  readonly loose: number;
  /** 扬不扬土:松的和压实的砂石都算。 */
  readonly dusty: number;
  /** 压实的砂石路面有几成,草地上是 0。 */
  readonly packed: number;
  /** 接地点(世界坐标)。腾空时是上一次着地的地方。 */
  readonly contact: Vector3;
}

/** 一个车轮。位置在车身局部系:**+X 是驾驶员左侧,+Z 是车头**。 */
interface Wheel {
  readonly localX: number;
  readonly localZ: number;
  readonly steered: boolean;
  /** 车轮角速度(弧度/秒),正 = 往前滚。 */
  spin: number;
  /**
   * 累计滚转角(弧度),**只给渲染用,不参与物理**。
   *
   * `spin` 是角速度,画轮子要的是角度。放在这里而不是渲染层自己积分,是因为
   * 渲染帧率和物理步长不是一回事(定步长 + 插值),渲染层积分会随帧率漂。
   */
  rollAngle: number;
  /** 悬挂当前长度(米),从安装点到接地点。 */
  length: number;
  grounded: boolean;
  /** 垂直载荷(牛)。载荷转移就体现在四个轮子这个值的此消彼长上。 */
  load: number;
  slipRatio: number;
  slipAngle: number;
  slide: number;
  loose: number;
  dusty: number;
  packed: number;
  /** 砂石路上轮下那一点的起伏(米),算悬挂被顶起来多快要用上一步的。 */
  bump: number;
  readonly contact: Vector3;
}

interface WheelContext {
  grounded: boolean;
  load: number;
  distance: number;
  compression: number;
  vLong: number;
  vLeft: number;
  reference: number;
  slipAngle: number;
  friction: number;
  /** 这个轮子脚下有多松,见 `GroundHit.loose`。 */
  loose: number;
  packed: number;
  /** 砂石路上离轮辙多远,0..1。 */
  edge: number;
  /** 辙壁往辙底推的坡度,沿轮子的左侧为正。 */
  rut: number;
  contactX: number;
  contactY: number;
  contactZ: number;
  normalX: number;
  normalY: number;
  normalZ: number;
  wfX: number;
  wfY: number;
  wfZ: number;
  wlX: number;
  wlY: number;
  wlZ: number;
}

function createWheelContext(): WheelContext {
  return {
    grounded: false,
    load: 0,
    distance: CAR.suspensionRest,
    compression: 0,
    vLong: 0,
    vLeft: 0,
    reference: SLIP_SPEED_FLOOR,
    slipAngle: 0,
    friction: 1,
    loose: 0,
    packed: 0,
    edge: 0,
    rut: 0,
    contactX: 0,
    contactY: 0,
    contactZ: 0,
    normalX: 0,
    normalY: 1,
    normalZ: 0,
    wfX: 0,
    wfY: 0,
    wfZ: 1,
    wlX: 1,
    wlY: 0,
    wlZ: 0,
  };
}

const contexts: [WheelContext, WheelContext, WheelContext, WheelContext] = [
  createWheelContext(),
  createWheelContext(),
  createWheelContext(),
  createWheelContext(),
];

const tireState: TireState = { slipRatio: 0, slipAngle: 0, load: 0, friction: 1 };
const tireOut: TireForce = { longitudinal: 0, lateral: 0 };

/**
 * 四轮 raycast 车辆。车身由 Rapier 做刚体积分,四个轮子各自查地面、各自出力。
 *
 * 车头朝向局部 +Z。偏航角 `yaw` 绕世界 Y 轴,`yaw = 0` 时车头指向 +Z。
 * **yaw 增大 = 俯视逆时针 = 左转**(`forward = (sin yaw, 0, cos yaw)`)。
 * 这条一开始写反过,而且单测只断言「yaw 与 steer 同号」—— 那正是搞反的那件事,
 * 测试和 bug 共用了同一个前提,必然通过。转向测试现在断言车最后跑到哪边。
 *
 * **和悬浮版相比,有两件事从「手写的补丁」变成了「物理的副产品」:**
 *
 * 1. 偏航角速度不再需要人为封顶。悬浮版必须用 `ω = a_lat / v` 去推一个上限,
 *    否则一打方向就原地打转;现在偏航力矩由四条胎的侧向力产生,而侧向力本身
 *    受摩擦圆限制,上限是自然出现的。
 * 2. 静止时转向不再需要人为衰减。侧向力来自侧偏角,侧偏角来自速度 ——
 *    车不动就没有力矩。
 *
 * **别把这两条再手写回来。** 它们在 `docs/HANDOFF.md` 第九节里被列为
 * 「为悬浮而写但换成真车依然需要」,那个判断对悬浮式积分是对的,对现在这套不对。
 *
 * 所有数值都在 `tuning.ts` 的 `CAR` 段,这里只写「怎么算」。
 */
export class Vehicle {
  readonly position = new Vector3();
  readonly velocity = new Vector3();
  readonly orientation = new Quaternion();

  private _yaw = 0;
  yawRate = 0;
  grounded = false;
  /** 车身原点到地面的高度。 */
  clearance = 0;
  onTrack = true;
  /** 四个轮子里踩在松土上的比例(0..1)。音效、画面、仪表用。 */
  looseShare = 0;
  /** 脚下是压实的砂石路(拉力赛段)。 */
  onGravel = false;
  /** 几成轮子压在路缘上(0..1)。只给声音和手柄用。 */
  kerbShare = 0;
  /** 这一步 ABS 有没有出手。 */
  absActive = false;
  /**
   * 车现在踩的是不是维修道的路面。
   *
   * 限速器读的就是它(见 `applyForces()` 里的 `pitLimiterScale`)。用**上一步
   * 读回来的**状态而不是这一步四个轮子采样里的最后一个:后者取决于轮子的
   * 遍历顺序,车骑在维修道边界上时会一帧一个样。
   */
  inPit = false;
  lateral = 0;
  arc = 0;
  /** 侧向抓地力的使用率 0..1。到 1 就是滑出去了,给音效和 HUD 用。 */
  gripSaturation = 0;
  /**
   * 抓地力这一帧实际施加的侧向加速度(m/s²)。
   *
   * 想知道「车在拉几个 g」必须看这个,**不能拿速度差去算** —— 车头转动本身
   * 就会让机体系下的侧向速度以 ω·v 的速率变化,那是坐标系旋转的记账。
   */
  lateralGripAccel = 0;
  /** 最近一次撞墙的强度,没撞是 0。 */
  wallImpact = 0;
  /**
   * 撞墙这一帧的**法向**闭合速度(m/s,正值,没撞是 0)——垂直撞进墙里的那一半。
   *
   * `wallImpact` 把「多硬」和「什么角度」乘在了一个标量里
   * (`min(1, 法向/总速) × 法向`),音频层拿它只能放出一种声音。**擦过去和
   * 正面撞进去在物理上是两个不同的量**,拆开才能分别驱动"刮擦"和"撞击"。
   * 纯输出字段,不参与任何物理解算。
   */
  wallNormalSpeed = 0;
  /**
   * 贴着墙的**切向**滑行速度(m/s,正值,没接触是 0)——沿墙面蹭过去的那一半。
   *
   * 注意它在「接触但没有撞进去」的那一帧也是非零的(贴着护墙滑行时法向速度
   * 接近 0),这正是刮擦声需要的信号:刮擦是持续状态,不是瞬时事件。
   */
  wallTangentSpeed = 0;
  /** 这一帧碰到的是轮胎墙(true)还是混凝土墙。只给音效用。 */
  wallSoft = false;
  /** 这一步把钢护栏撞弯、车陷进去多深(米),没有是 0。画面上的护栏照着它弯。 */
  railGive = 0;
  /** 最近一次撞墙顶在车身的哪儿(米,向前、向左)。伤算在这儿,不是算在墙的方向上。 */
  wallAtForward = 0;
  wallAtLeft = 0;
  /** 陷进轮胎墙多深(米),没碰着是 0。画面上的轮胎照着它让开。 */
  tireDepth = 0;
  /** 陷在轮胎里这一下已经报过多重的撞击(m/s):一次撞进去只算一次损伤、响一声。 */
  private tireHeard = 0;
  /**
   * 刚挨了多重的一下(m/s),没撞是 0:别的车撞过来速度会变多少,或者翻车时车身砸在地上多快。
   * 一次撞击只在碰上的那一步报,一直挤着不算撞(`CAR.bumpThreshold`)。只给音效、损伤用,不回馈物理。
   */
  bumpSpeed = 0;
  /** 最近挨的那一下有多重,慢慢忘掉:压溃要好几步,不能一步报一次。 */
  private bumpHeard = 0;
  /** 正在翻。 */
  tumbling = false;
  /** 翻过去了:侧躺着或者底朝天。 */
  overturned = false;
  /** 车身在地上蹭的速度(m/s),没蹭着是 0。 */
  hullSlide = 0;
  /** 翻着躺住多久了(秒)。 */
  restTime = 0;
  /** 车头朝哪。翻过去的时候 `yaw` 会突然掉头,镜头跟这个。 */
  heading = 0;
  private hullHit = 0;
  private hullForward = 0;
  private hullLeft = 0;
  /** 侧向速度,**正值 = 向驾驶员右手边滑**。漂移感就看它。 */
  lateralSpeed = 0;
  /** 当前前轮转角(弧度),正 = 左。 */
  steerAngle = 0;
  /** 方向按住了多久(秒),牵引力控制用它分辨「修方向」和「想甩」。 */
  private steerHeld = 0;
  /** 后轮滑移上限,单位是峰值滑移的倍数。见 `updateTractionControl()`。 */
  private slipCap: number = TRACTION.slipCap;
  /**
   * 车况(轮胎磨损 / 刹车热衰 / 碰撞损伤)。三样都从 0 开始,所以一局刚开始
   * 的车和加这套系统之前逐位一样,见 `condition.ts` 的类注释。
   *
   * **`reset()` 不清它** —— 出界回收是把车扶回赛道,不是修车。一局结束重开
   * 由 `World.spawnAtStart()` 显式调 `condition.reset()`。
   */
  readonly condition = new CarCondition();
  /** 驾驶辅助。只有玩家的车会关。 */
  abs = true;
  traction = true;
  /** 前后轮胎温度,抓地缩放见 `tyreHeat.ts`。进站换胎、发车由 `World` 调。 */
  readonly tyres = new TyreHeat();
  /**
   * 变速箱。**和音频层那套同名的东西不是一回事** —— 那个只生成转速锯齿不回写
   * 物理,这个决定车轮上到底有多少力矩(见 `gearbox.ts` 的类注释)。
   */
  readonly gearbox = new Gearbox();
  /** 最近一次碰墙时墙在车身哪个方向(前向/左向分量),给分区损伤和火花用。 */
  wallFromForward = 0;
  wallFromLeft = 0;
  /** `applyForces` 存下的刹车输入,给 `readState` 里的车况更新用。 */
  private lastBrakeInput = 0;
  private lastThrottleInput = 0;
  /**
   * 气动阻力缩放系数(1 = 无遮挡的干净空气)。跟在别人尾流里时由 `World`
   * 每帧写低,见 `tuning.ts` 的 `DRAFT`。
   *
   * 放成公开字段而不是让 `Vehicle` 自己去找前车:场上有几辆车、谁在谁前面
   * 是 `World` 的知识,`Vehicle` 只管把系数乘进阻力里 —— 单车场景(平地、
   * 幽灵)压根不需要知道尾流这回事。
   */
  dragScale = 1;

  private readonly field: GroundQuery;
  /** 拉力赛段跑烂以后的轮辙。没有就是别的路面。 */
  ruts: StageRuts | null = null;
  private readonly physics: Physics;
  private readonly body: ReturnType<Physics['createChassis']>;
  /** 别的车撞过来的结果。 */
  private readonly hull: Hull;
  private readonly state: BodyState = createBodyState();
  private readonly hit: GroundHit = createGroundHit();
  private readonly wheels: Wheel[];
  private readonly chassisSpec: ChassisSpec;
  /** 路面状态对抓地/磨损的缩放。一局之内不变(见 `weather.ts`)。 */
  private weatherGrip: number;
  private wetGrip = 1;
  /** 赛道温度和湿度,给胎温的冷却用。和 `weatherGrip` 一样一局之内取一次。 */
  private trackTempC: number;
  private damp: number;
  private tyreDamp: number;
  /**
   * 车所在位置的路面乘数(赛线、积水,见 `wetRoad.ts`)。干的时候恒为 1 —— 乘 1 逐位不变,
   * 所以干的比赛和加这一项之前一样。
   */
  private roadGrip = 1;

  /**
   * 侧向抓地的总缩放:轮胎磨损 × 路面状态。**1 = 新胎 + 理想路温 + 干燥。**
   *
   * `RacingPilot` 必须用这个而不是 `condition.tireGripScale` —— 后者只算磨损,
   * 湿冷路面上照着干地的过弯速度进弯就是直接撞墙。第四十三节已经在"磨损之后
   * 还用新胎预算"上踩过一次同样的坑,这里是同一条。
   */
  private weatherWear: number;
  /** 上一次写进物理的总质量,用来避免每帧都去动刚体。 */
  private appliedMass = 0;

  /**
   * 油箱(B3)。**燃油是会变轻的配重**,所以它不只是个读数 —— `syncMass()`
   * 每步把「空车 + 油」的质量写回刚体,悬挂载荷、加速、刹车、过弯全都跟着走。
   */
  readonly fuel = new FuelTank();

  /**
   * `weather` 默认中性 —— 抓地与磨损的缩放都恰好是 1,**所以加这套系统之前
   * 和之后,不传天气的那些调用点(全部单测、`?course=flat`)逐位一样**。
   * CLAUDE.md 里已验收的手感是在中性条件下验的,那条基线不受影响。
   */
  constructor(field: GroundQuery, physics: Physics, weather: Weather = NEUTRAL_WEATHER, readonly spec: CarSpec = STOCK_SPEC) {
    this.field = field;
    this.physics = physics;
    this.weatherGrip = weatherGripScale(weather);
    this.wetGrip = wetGripScale(weather);
    this.weatherWear = weatherWearScale(weather);
    this.trackTempC = weather.trackTempC;
    this.damp = this.tyreDamp = weather.damp;
    this.tyreGrip = compoundGrip(spec, 'dry', weather.damp);
    this.chassisSpec = {
      mass: this.spec.mass,
      width: CAR.bodyWidth,
      height: CAR.bodyHeight,
      length: CAR.bodyLength,
    };
    this.body = physics.createChassis(this.chassisSpec);
    this.hull = physics.hullOf(this.body);
    // 起步就是带着油的,质量得先算进去,否则第一帧的悬挂静态压缩会偏。
    this.syncMass();

    const halfBase = CAR.wheelBase / 2;
    const halfTrack = CAR.trackWidth / 2;
    const rest = spec.suspensionRest;
    // 前轮转向,后轮驱动;驱动和制动怎么分见 `applyForces()`。
    this.wheels = [
      makeWheel(halfTrack, halfBase, true, rest),
      makeWheel(-halfTrack, halfBase, true, rest),
      makeWheel(halfTrack, -halfBase, false, rest),
      makeWheel(-halfTrack, -halfBase, false, rest),
    ];

    this.reset();
  }

  /**
   * 换赛道状态。**`World` 在构造函数最后才调**:天气本身要消耗一次
   * `rng.fork()`,排在车辆/赛道之前的话同一个 seed 会生成出另一条赛道
   * (见 `gfx/trackMesh.ts` 的 `applyTrackDamp()`)。
   */
  setWeather(weather: Weather, tyreDamp = weather.damp): void {
    this.weatherGrip = weatherGripScale(weather);
    this.wetGrip = wetGripScale(weather);
    this.weatherWear = weatherWearScale(weather);
    this.trackTempC = weather.trackTempC;
    this.damp = weather.damp;
    this.tyreDamp = tyreDamp;
    this.fitTyre(this.tyre);
  }

  tyre: TyreKind = 'dry';
  private tyreGrip = 1;
  private tyreWear = 1;

  /** 给解说听的三样。 */
  get tyreCompound(): TyreKind {
    return this.tyre;
  }

  get tyreHeat(): 'cold' | 'ready' | 'overheated' {
    const { dryFront, dryRear } = this.tyres;
    if (Math.max(dryFront, dryRear) > TYRE_HEAT.windowHiC + RACE_CALL.tyreSlackC) return 'overheated';
    return Math.min(dryFront, dryRear) < TYRE_HEAT.windowLoC - RACE_CALL.tyreSlackC ? 'cold' : 'ready';
  }

  get aquaplaning(): boolean {
    return this.roadGrip < RACE_CALL.aquaplaneBelow;
  }

  fitTyre(kind: TyreKind): void {
    this.tyre = kind;
    this.tyreGrip = tyreGripScale(kind, this.tyreDamp) * compoundGrip(this.spec, kind, this.tyreDamp);
    this.tyreWear = tyreWearScale(kind, this.tyreDamp);
    this.tyres.suit(kind === 'wet' ? TYRE_HEAT.wetWindowShiftC : 0);
  }

  get gripScale(): number {
    return this.condition.tireGripScale * this.weatherGrip * this.fitGrip;
  }

  /** AI 算刹车距离用的:一摊水只有几米,照它在水里的抓地算整段距离,车会在水里踩死刹车。 */
  get planGrip(): number {
    const plan = this.gripScale / Math.min(1, this.roadGrip);
    return this.onGravel ? plan * RALLY.planGrip : plan;
  }

  /** 胎的种类、胎温、脚下的路。先乘成一个数:全是 1 的时候,`mu` 的乘法顺序和没有它们时一样。 */
  private get fitGrip(): number {
    return this.tyreGrip * this.tyres.gripScale * this.roadGrip;
  }

  /** 每个仿真步由 `World` 按车的位置写进来(见 `wetRoadField()`)。 */
  setRoadGrip(scale: number): void {
    this.roadGrip = scale;
  }

  /** 当前轮胎摩擦系数 = 基准 μ × 磨损、天气、胎与路面的缩放。全是 1 时就是 `TIRE.mu0`。 */
  private get mu(): number {
    return TIRE.mu0 * this.condition.tireGripScale * this.weatherGrip * this.fitGrip;
  }

  get speed(): number {
    return this.velocity.length();
  }

  /** 水平速度。速度表和 FOV 用它,免得垂直方向的起落污染读数。 */
  /** 刹车踩着没有:刹车灯认这个。倒车和松油门都不算。 */
  get braking(): boolean {
    return this.lastBrakeInput > 0.04;
  }

  get groundSpeed(): number {
    return Math.hypot(this.velocity.x, this.velocity.z);
  }

  get yaw(): number {
    return this._yaw;
  }

  /** 四个车轮的视觉状态。顺序与内部一致:前右、前左、后右、后左。 */
  get wheelViews(): readonly WheelView[] {
    return this.wheels;
  }

  /** 只给测试用:原地把车头拧过去,速度方向不变。 */
  set yaw(value: number) {
    const delta = value - this._yaw;
    this._yaw = value;
    if (Math.abs(delta) > 1e-5) {
      spin.setFromAxisAngle(chassisUp, delta);
      this.orientation.premultiply(spin);
      this.physics.setTransform(
        this.body,
        this.position.x,
        this.position.y,
        this.position.z,
        this.orientation.x,
        this.orientation.y,
        this.orientation.z,
        this.orientation.w,
      );
      this.physics.setVelocity(
        this.body,
        this.velocity.x,
        this.velocity.y,
        this.velocity.z,
        this.state.wx,
        this.state.wy,
        this.state.wz,
      );
    }
  }

  reset(x = 0, z = 0, yaw = 0): void {
    this.field.sample(x, z, this.hit);

    // 静止时悬挂已经被车重压掉一截,直接放在完全伸展的高度上,车会先掉下来弹一下。
    const staticCompression = Math.min(
      this.spec.suspensionTravel,
      (this.spec.mass * VEHICLE.gravity) / 4 / this.spec.suspensionStiffness,
    );
    const rideHeight = this.spec.suspensionRest - staticCompression;

    this._yaw = yaw;
    this.yawRate = 0;
    this.steerAngle = 0;
    this.steerHeld = 0;
    this.slipCap = TRACTION.slipCap;
    // 不清的话,重开一局时发动机还停在上一局的高转速上,倒计时里一直响。
    this.gearbox.reset();

    // 出生点姿态对齐地面法线,消除出生点不对称引起的初始翻滚与偏航扰动
    const gNorm = scratch.set(this.hit.normalX, this.hit.normalY, this.hit.normalZ);
    const heading = arm.set(Math.sin(yaw), 0, Math.cos(yaw));
    heading.addScaledVector(gNorm, -heading.dot(gNorm));
    if (heading.lengthSq() > 1e-6) {
      heading.normalize();
    } else {
      heading.set(0, 0, 1);
    }
    const gLeft = pointVelocity.crossVectors(gNorm, heading).normalize();

    mat.makeBasis(gLeft, gNorm, heading);
    this.orientation.setFromRotationMatrix(mat);

    this.position.set(x, this.hit.height, z).addScaledVector(gNorm, rideHeight);
    this.velocity.set(0, 0, 0);
    this.lateralSpeed = 0;
    this.gripSaturation = 0;
    this.lateralGripAccel = 0;
    this.looseShare = 0;
    this.kerbShare = 0;
    this.absActive = false;
    this.wallImpact = 0;
    this.wallNormalSpeed = 0;
    this.wallTangentSpeed = 0;
    this.wallSoft = false;
    this.railGive = 0;
    this.tireDepth = 0;
    this.tireHeard = 0;
    this.bumpSpeed = 0;
    this.bumpHeard = 0;
    this.tumbling = false;
    this.overturned = false;
    this.hullSlide = 0;
    this.restTime = 0;
    this.heading = yaw;
    this.grounded = true;
    this.clearance = rideHeight;
    this.onTrack = this.hit.onTrack;
    this.inPit = this.hit.inPit;
    this.lateral = this.hit.lateral;
    this.arc = this.hit.arc;

    for (const wheel of this.wheels) {
      wheel.spin = 0;
      wheel.length = rideHeight;
      wheel.grounded = true;
      wheel.load = (this.spec.mass * VEHICLE.gravity) / 4;
      wheel.slipRatio = 0;
      wheel.slipAngle = 0;
      wheel.bump = 0;
    }

    this.physics.setTransform(
      this.body,
      this.position.x,
      this.position.y,
      this.position.z,
      this.orientation.x,
      this.orientation.y,
      this.orientation.z,
      this.orientation.w,
    );
    this.physics.setVelocity(this.body, 0, 0, 0, 0, 0, 0);
  }

  /**
   * 单车玩法用的组合入口:`applyForces()` → `physics.step()` → `readState()`
   * 原样拼起来。多车共享同一个 `Physics` 世界时不走这个方法 —— 所有车各自
   * `applyForces()`,由 `World` 统一调一次 `physics.step()`,再各自
   * `readState()`,不能让每辆车都各自 step 把世界重复推进。
   */
  update(input: InputFrame, dt: number): void {
    this.applyForces(input, dt);
    this.physics.step();
    this.readState(dt);
  }

  /**
   * 施加这一步所有的力/力矩(悬挂、轮胎、气动)。**调用方必须紧跟着调一次
   * `physics.step()`,再调 `readState()`** ——拆成三段就是为了让 `step()`
   * 能被外部统一调度(见 `update()` 的类注释),这个方法本身不读回、不推进
   * 物理世界。
   */
  applyForces(input: InputFrame, dt: number): void {
    // 车况要用到刹车输入,而 readState() 拿不到 input,先存一份。
    this.lastBrakeInput = input.airBrake;
    this.lastThrottleInput = input.throttle;
    this.absActive = false;
    // 先清掉上一步的力:Rapier 的 addForce 是持续力,不清会逐帧累加成指数爆炸。
    this.physics.resetForces(this.body);
    // 清空上一帧的遥测缓冲,免得「上一帧接地、这一帧离地」的轮子残留旧数据。
    beginTelemetryFrame();

    this.physics.read(this.body, this.state);
    this.readBasis();

    this.updateSteering(input, dt);
    this.updateTractionControl(input, dt);

    const s = this.state;
    const maxLength = this.spec.suspensionRest;
    const upComponent = chassisUp.y;

    let onKerb = 0;
    // 阶段 1: 几何采样、悬挂压缩与法向力计算
    for (let i = 0; i < this.wheels.length; i++) {
      const wheel = this.wheels[i]!;
      const ctx = contexts[i]!;

      attach.set(wheel.localX, 0, wheel.localZ).applyQuaternion(spin);
      attach.x += s.x;
      attach.y += s.y;
      attach.z += s.z;

      this.field.sample(attach.x, attach.z, this.hit);
      normal.set(this.hit.normalX, this.hit.normalY, this.hit.normalZ);

      let distance =
        upComponent > MIN_UP_COMPONENT
          ? (attach.y - this.hit.height) / upComponent
          : Number.POSITIVE_INFINITY;
      // 砂石路面:比路网细的坑洼。柏油上整段跳过,`distance` 一位不变。
      let bumpRate = 0;
      let edge = 0;
      let rut = 0;
      if (this.hit.packed > 0) {
        edge = gravelEdge(this.hit.lateral, RALLY_ROAD.halfWidth);
        let bump = gravelBump(this.hit.arc, this.hit.lateral, edge) * (1 - RALLY_ROAD_SURFACE.tyreSoaks);
        if (this.ruts !== null && this.ruts.level > 0) {
          this.ruts.probe(this.hit.arc, this.hit.lateral);
          bump -= this.ruts.depth * (1 - RALLY_ROAD_SURFACE.tyreSoaks);
          rut = this.ruts.pull * STAGE_RUTS.pull;
        }
        distance -= bump;
        bumpRate = clamp((bump - wheel.bump) / dt, -RALLY_ROAD_SURFACE.maxRate, RALLY_ROAD_SURFACE.maxRate);
        wheel.bump = bump;
      } else if (this.hit.kerb > 0 || wheel.bump !== 0) {
        const share = this.hit.kerb / KERB.height;
        const bump = this.hit.kerb + kerbRib(this.hit.arc) * share;
        distance -= bump;
        bumpRate = clamp((bump - wheel.bump) / dt, -KERB.maxRate, KERB.maxRate);
        wheel.bump = bump;
        onKerb += share;
      }

      if (!(distance < maxLength)) {
        wheel.grounded = false;
        wheel.load = 0;
        wheel.length = maxLength;
        wheel.slipRatio = 0;
        wheel.slipAngle = 0;

        ctx.grounded = false;
        ctx.load = 0;
        ctx.distance = maxLength;
        ctx.compression = 0;
        ctx.vLong = 0;
        ctx.vLeft = 0;
        ctx.reference = SLIP_SPEED_FLOOR;
        ctx.slipAngle = 0;
        ctx.friction = 1;
        ctx.loose = 0;
        ctx.packed = 0;
        ctx.edge = 0;
        ctx.rut = 0;
        ctx.normalX = normal.x;
        ctx.normalY = normal.y;
        ctx.normalZ = normal.z;

        wheelSlot.grounded = false;
        wheelSlot.length = maxLength;
        wheelSlot.compression = 0;
        wheelSlot.load = 0;
        wheelSlot.slipRatio = 0;
        wheelSlot.slipAngle = 0;
        wheelSlot.fx = 0;
        wheelSlot.fy = 0;
        wheelSlot.px = 0;
        wheelSlot.py = 0;
        wheelSlot.pz = 0;
        wheelSlot.wfX = 0;
        wheelSlot.wfY = 0;
        wheelSlot.wfZ = 0;
        wheelSlot.wlX = 0;
        wheelSlot.wlY = 0;
        wheelSlot.wlZ = 0;
        commitWheel(i);
        continue;
      }

      wheel.grounded = true;
      const compression = clamp(maxLength - distance, 0, this.spec.suspensionTravel);

      arm.set(attach.x - s.x, attach.y - s.y, attach.z - s.z);
      pointVelocity.set(s.wx, s.wy, s.wz).cross(arm);
      pointVelocity.x += s.vx;
      pointVelocity.y += s.vy;
      pointVelocity.z += s.vz;

      const minLength = maxLength - this.spec.suspensionTravel;
      const penetration = Math.max(0, minLength - distance);
      const bumpStopForce = penetration * 150_000;

      const compressionRate = -pointVelocity.dot(chassisUp) + bumpRate;
      const { springRise, reboundRatio, stopZone, stopDamping } = this.spec;
      const spring = this.spec.suspensionStiffness * (1 + (springRise * compression) / this.spec.suspensionTravel);
      const nearStop = stopZone > 0 ? clamp((compression - this.spec.suspensionTravel + stopZone) / stopZone, 0, 1) : 0;
      const damping = compressionRate < 0 ? this.spec.suspensionDamping * reboundRatio : this.spec.suspensionDamping + stopDamping * nearStop;
      let load = Math.max(
        0,
        spring * compression +
          damping * compressionRate +
          bumpStopForce,
      );
      // 侧躺着的车轮子是横着蹭地的,悬挂撑不起车;不收的话歪过那条线的一瞬间会把车弹起来。
      if (upComponent < ROLLOVER.legsFull) load *= clamp((upComponent - ROLLOVER.legsGone) / (ROLLOVER.legsFull - ROLLOVER.legsGone), 0, 1);
      wheel.length = Math.max(0, distance);
      wheel.load = load;

      contact.copy(chassisUp).multiplyScalar(-Math.max(0, distance)).add(attach);

      wheelForward.copy(chassisForward);
      if (wheel.steered) {
        wheelForward.applyAxisAngle(chassisUp, this.steerAngle);
      }
      wheelForward.addScaledVector(normal, -wheelForward.dot(normal));
      const fwdLen = wheelForward.length();
      if (fwdLen > 1e-6) {
        wheelForward.divideScalar(fwdLen);
      } else {
        wheelForward.copy(chassisForward);
      }
      wheelLeft.copy(normal).cross(wheelForward);

      arm.set(contact.x - s.x, contact.y - s.y, contact.z - s.z);
      pointVelocity.set(s.wx, s.wy, s.wz).cross(arm);
      pointVelocity.x += s.vx;
      pointVelocity.y += s.vy;
      pointVelocity.z += s.vz;

      const vLong = pointVelocity.dot(wheelForward);
      const vLeft = pointVelocity.dot(wheelLeft);
      const reference = Math.max(Math.abs(vLong), SLIP_SPEED_FLOOR);
      const slipAngle = Math.atan2(vLeft, reference);
      const loose = this.hit.loose;
      const packed = this.hit.packed;
      const dirt = Math.max(loose, packed);
      // 干沥青上这几项都恰好是 1:赛道上的手感逐位不变。
      const friction = lerp(1, LOOSE_GROUND.grip, loose) * lerp(1, lerp(RALLY.packedGrip, 1, loose), packed) * lerp(1, this.spec.dirtGrip, dirt) * (packed > 0 ? lerp(1, RALLY.edgeGrip, edge) * (wheel.steered ? 1 : this.spec.dirtRear) : 1);
      ctx.packed = packed;
      ctx.loose = loose;
      ctx.edge = edge;

      ctx.grounded = true;
      ctx.load = load;
      ctx.distance = distance;
      ctx.compression = compression;
      ctx.contactX = contact.x;
      ctx.contactY = contact.y;
      ctx.contactZ = contact.z;
      ctx.normalX = normal.x;
      ctx.normalY = normal.y;
      ctx.normalZ = normal.z;
      ctx.wfX = wheelForward.x;
      ctx.wfY = wheelForward.y;
      ctx.wfZ = wheelForward.z;
      ctx.wlX = wheelLeft.x;
      ctx.wlY = wheelLeft.y;
      ctx.wlZ = wheelLeft.z;
      // 赛道右手边是 (-tz, 0, tx)。
      ctx.rut = rut === 0 ? 0 : rut * (ctx.wlZ * this.hit.tangentX - ctx.wlX * this.hit.tangentZ);
      ctx.vLong = vLong;
      ctx.vLeft = vLeft;
      ctx.reference = reference;
      ctx.slipAngle = slipAngle;
      ctx.friction = friction;

      if (load > 0) {
        this.physics.addForceAtPoint(
          this.body,
          normal.x * load,
          normal.y * load,
          normal.z * load,
          contact.x,
          contact.y,
          contact.z,
        );
      }
    }

    // 阶段 2: 隐式单调轮速求解器 + 限滑差速器(LSD)耦合
    const R = CAR.wheelRadius;
    const I = CAR.wheelInertia;
    const invDt = 1 / dt;
    const CI = I * invDt;
    /*
     * 驱动力矩过一遍变速箱:恒定力矩是「踩下去永远一个劲」那种电动车手感的
     * 来源,真实内燃机的轮上力矩由「扭矩曲线 × 齿比」决定,换挡还会短暂断动力。
     * 用后轴平均轮速反推发动机转速。
     */
    const rearSpin = (Math.abs(this.wheels[2]?.spin ?? 0) + Math.abs(this.wheels[3]?.spin ?? 0)) / 2;
    const gearScale = this.gearbox.update(rearSpin, input.throttle, dt);
    /*
     * 没油了就一点驱动力都没有 —— 发动机不转了,不是"动力弱一点"。这也是
     * 起步油量必须留余量(`FUEL.reserveLaps`)的原因。
     */
    const fuelScale = this.fuel.dry ? 0 : 1;
    /*
     * 维修道限速器。在维修道路面上、超过限速就切驱动力矩 —— 真机上那颗按钮
     * 做的就是这件事(切油/切点火),**它不替你刹车**,所以以赛车速度冲进来
     * 照样会冲过车位。
     *
     * 挂在 `Vehicle` 而不是 `World` 里改 `input`:改 input 会把录进幽灵的那份
     * 也改掉,同一段输入在有/没有维修道时重放出两条线。
     */
    const limiterScale = this.inPit ? pitLimiterScale(this.groundSpeed) : 1;
    // 只收驱动力矩、不夹轮速:高速中挨撞后车应该滑降下来,而不是像踩了刹车。
    const damageLimit = clamp(
      1 - (this.groundSpeed - this.condition.topSpeed * (this.spec.topSpeed / LIMITED_TOP_SPEED)) / CONDITION.damageTopSpeedBand,
      0,
      1,
    );
    const throttleTorque =
      limiterScale *
      damageLimit *
      (gearScale * this.spec.driveTorque * this.condition.powerScale * fuelScale -
        input.reverse * this.spec.driveTorque * CAR.reverseTorqueScale * this.condition.powerScale * fuelScale);

    // 驱动/差速计算: 后轴左右轮耦合求解
    const ctx2 = contexts[2]!;
    const ctx3 = contexts[3]!;
    /*
     * 发动机制动按轮子的滚动方向拖,低速淡出:在零速附近来回换向,停着的车会抖。
     * 倒车有自己的力矩,不叠。
     */
    const drag =
      input.reverse > 0
        ? 0
        : this.gearbox.engineBrake(input.throttle) *
          this.spec.driveTorque *
          clamp((ctx2.vLong + ctx3.vLong) / 2 / TRACTION.speedMin, -1, 1);
    const rearDriveTotal = throttleTorque * this.spec.rearBias - drag;
    const w2_old = this.wheels[2]!.spin;
    const w3_old = this.wheels[3]!.spin;

    const vLong_avg = (ctx2.vLong + ctx3.vLong) / 2;
    const load_rear = ctx2.load + ctx3.load;
    const fz0 = TIRE.staticLoadPerWheel;
    const fric_rear = (ctx2.friction + ctx3.friction) / 2;
    const mu_rear = Math.max(
      0,
      this.mu * fric_rear * (1 - (TIRE.loadSensitivity * (load_rear / 2 - fz0)) / fz0),
    );
    const peak_rear = mu_rear * load_rear;
    const ref_rear = Math.max((ctx2.reference + ctx3.reference) / 2, SLIP_SPEED_FLOOR);
    const peak_torque = peak_rear * R;

    let w_avg: number;
    if (load_rear > 0 && Math.abs(rearDriveTotal) <= peak_torque) {
      const share = clamp(rearDriveTotal / peak_torque, -this.slipCap, this.slipCap);
      const targetSlip = slipFor(share);
      const w_target = (vLong_avg + targetSlip * ref_rear) / R;
      const K_rear = (peak_rear * R * R) / (TIRE.peakSlipRatio * ref_rear);
      w_avg = (2 * CI * ((w2_old + w3_old) / 2) + K_rear * w_target) / (2 * CI + K_rear);
    } else if (load_rear > 0) {
      // 力矩超过抓地预算就该空转,超得越多滑得越远 —— 后轮滑移率跑到峰值另一
      // 侧之后纵向力开始掉,摩擦圆被纵向吃光,侧向力让位,这就是油门甩尾。
      // 原来这里钉死在 1.05 倍峰值,等于装了个永远关不掉的牵引力控制。
      const excess = Math.abs(rearDriveTotal) / peak_torque - 1;
      // 低速时放大量淡入,见 TIRE.overdriveSlipSpeed 的注释。
      const gain =
        TIRE.overdriveSlipGain * Math.min(1, this.groundSpeed / TIRE.overdriveSlipSpeed);
      const slipScale = Math.min(this.slipCap, 1 + gain * excess);
      const targetSlip = TIRE.peakSlipRatio * slipScale * Math.sign(rearDriveTotal);
      const w_target = (vLong_avg + targetSlip * ref_rear) / R;
      const K_rear = (peak_rear * R * R) / (TIRE.peakSlipRatio * ref_rear);
      w_avg = (2 * CI * ((w2_old + w3_old) / 2) + K_rear * w_target) / (2 * CI + K_rear);
    } else {
      w_avg = (w2_old + w3_old) / 2 + (rearDriveTotal / (2 * I)) * dt;
    }

    const kLock = CAR.differentialLock;
    const lockedDiff = (CI * (w2_old - w3_old)) / (CI + 2 * kLock);
    /*
     * 低速小半径转弯时差速器要放开,让两个轮子各走各的弧长。一直锁着的话,外侧轮
     * 转得比路面慢,等于拖着刹车:起步按满舵时驱动力正好被它抵掉,车卡在 7 km/h
     * 原地画圈。空转放得开的时候看不出来,是靠把两个轮子一起转飞盖过去的。
     */
    const lock =
      ctx2.grounded && ctx3.grounded
        ? normalize01(this.groundSpeed, TRACTION.speedMin, TRACTION.speedFull)
        : 1;
    const w_diff = lerp((ctx2.vLong - ctx3.vLong) / R, lockedDiff, lock);

    let w2_final = w_avg + w_diff / 2;
    let w3_final = w_avg - w_diff / 2;

    const brakeRear =
      (input.airBrake * this.spec.brakeTorque * this.condition.brakeScale * (1 - CAR.frontBrakeBias)) / 2;
    if (brakeRear > 0) {
      const deltaBrake = (brakeRear / I) * dt;
      w2_final =
        w2_final > 0 ? Math.max(0, w2_final - deltaBrake) : Math.min(0, w2_final + deltaBrake);
      w3_final =
        w3_final > 0 ? Math.max(0, w3_final - deltaBrake) : Math.min(0, w3_final + deltaBrake);
      w2_final = this.antiLock(w2_final, ctx2, brakeRear);
      w3_final = this.antiLock(w3_final, ctx3, brakeRear);
    }

    const maxSpin = this.spec.topSpeed / CAR.wheelRadius;
    const airborneSpinLimit = (this.groundSpeed + 3) / R;
    if (!ctx2.grounded) {
      w2_final = Math.min(w2_final, airborneSpinLimit);
    }
    if (!ctx3.grounded) {
      w3_final = Math.min(w3_final, airborneSpinLimit);
    }
    w2_final = clamp(w2_final, -maxSpin, maxSpin);
    w3_final = clamp(w3_final, -maxSpin, maxSpin);

    this.wheels[2]!.spin = Number.isFinite(w2_final) ? w2_final : 0;
    this.wheels[3]!.spin = Number.isFinite(w3_final) ? w3_final : 0;

    // 前轮独立求解
    for (let i = 0; i < 2; i++) {
      const wheel = this.wheels[i]!;
      const ctx = contexts[i]!;
      const brakeFront =
        input.airBrake * this.spec.brakeTorque * this.condition.brakeScale * (CAR.frontBrakeBias / 2);
      const driveFront = throttleTorque * ((1 - this.spec.rearBias) / 2);

      let w = wheel.spin;
      if (ctx.grounded && ctx.load > 0) {
        const peakFront = this.mu * ctx.friction * ctx.load;
        const peakTorqueFront = peakFront * R;
        if (Math.abs(driveFront) <= peakTorqueFront) {
          const targetSlip = slipFor(driveFront / peakTorqueFront);
          const w_target = (ctx.vLong + targetSlip * ctx.reference) / R;
          const KFront = (peakFront * R * R) / (TIRE.peakSlipRatio * ctx.reference);
          w = (CI * wheel.spin + KFront * w_target) / (CI + KFront);
        } else {
          // 四驱的前轮空转和后轮同一套算法;后驱车到不了这里。
          const gain = TIRE.overdriveSlipGain * Math.min(1, this.groundSpeed / TIRE.overdriveSlipSpeed);
          const slipScale = Math.min(this.slipCap, this.spec.frontSlipCap, 1 + gain * (Math.abs(driveFront) / peakTorqueFront - 1));
          const w_target = (ctx.vLong + TIRE.peakSlipRatio * slipScale * Math.sign(driveFront) * ctx.reference) / R;
          const KFront = (peakFront * R * R) / (TIRE.peakSlipRatio * ctx.reference);
          w = (CI * wheel.spin + KFront * w_target) / (CI + KFront);
        }
      } else {
        w += (driveFront / I) * dt;
      }
      if (brakeFront > 0) {
        const deltaBrake = (brakeFront / I) * dt;
        w = w > 0 ? Math.max(0, w - deltaBrake) : Math.min(0, w + deltaBrake);
        w = this.antiLock(w, ctx, brakeFront);
      }
      if (!ctx.grounded) {
        w = Math.min(w, airborneSpinLimit);
      }
      w = clamp(w, -maxSpin, maxSpin);
      wheel.spin = Number.isFinite(w) ? w : 0;
    }

    /*
     * 滚转角只在这里积分:四个轮子的 `spin` 到这一步才全部定下来。
     * 对 2π 取模是为了别让浮点数在长时间跑图后累积到丢精度。
     */
    for (let i = 0; i < this.wheels.length; i++) {
      const wheel = this.wheels[i]!;
      const next = wheel.rollAngle + wheel.spin * dt;
      wheel.rollAngle = Number.isFinite(next) ? next % (Math.PI * 2) : 0;
    }

    /*
     * 后轴左右的纵向力必须按**差速器**的约束来配,不能各按各的载荷算。
     *
     * 差速器给两个半轴的扭矩是相等的(开式)或差额有上限(限滑),所以左右
     * 载荷不等只体现为**转速**不等,不体现为**力**不等。而这里每个轮子的
     * 纵向力是拿自己的载荷算出来的,载荷差 20% 力就差 20%,乘上半轮距的力臂
     * 直接凑出净偏航力矩 —— 这正是 docs/tasks/spin-diagnosis.md 里那个「一给油
     * 就原地打转」的根因。放开空转钳位之后它在低速段又回来了:全油门直线、
     * 方向盘不动,实测偏航角速度冲到 1.7 rad/s。
     *
     * 修法是把后轴两轮的纵向力按轴平均载荷归一。两轮滑移率相同时(LSD 已经
     * 把转速拉到一起),归一后两边的力相等,净偏航力矩归零;而轴上的合力
     * 一分不少 —— 力正比于载荷时 fx_i·(avg/load_i) 求和恒等于原来的合力。
     */
    const rearLoadAvg = (ctx2.load + ctx3.load) / 2;
    const gripShare = this.tyreGrip * this.roadGrip * this.wetGrip;

    // 阶段 3: 施加轮胎力并收集遥测与整车合力
    let totalLateralForce = 0;
    let groundedCount = 0;
    let saturation = 0;

    for (let i = 0; i < 4; i++) {
      const wheel = this.wheels[i]!;
      const ctx = contexts[i]!;

      if (!ctx.grounded || ctx.load <= 0) {
        wheel.slipRatio = 0;
        wheel.slipAngle = 0;
        wheel.slide = 0;
        continue;
      }

      groundedCount++;
      wheel.slide = Math.hypot(wheel.spin * R - ctx.vLong, ctx.vLeft);
      wheel.loose = ctx.loose;
      wheel.dusty = Math.max(ctx.loose, ctx.packed);
      wheel.packed = ctx.packed;
      wheel.contact.set(ctx.contactX, ctx.contactY, ctx.contactZ);
      wheel.slipRatio = (wheel.spin * R - ctx.vLong) / ctx.reference;
      wheel.slipAngle = ctx.slipAngle;

      tireState.slipRatio = wheel.slipRatio;
      tireState.slipAngle = ctx.packed > 0 ? wheel.slipAngle / RALLY.slipStretch : wheel.slipAngle;
      tireState.load = ctx.load;
      // 湿滑、积水、胎种要进到力里。以前只有轮速和打方向按它们算:路越滑轮子滑得越多,
      // 刹车和过弯反而更猛(第一百九十节)。胎温和磨损没进来:那会改掉干地已经定下的手感,要先问人类。
      tireState.friction = ctx.friction * gripShare;
      tireForce(tireState, tireOut);

      // 滚动阻力:轮胎变形的迟滞损失,和滑移率无关,只跟载荷与滚动方向有关。
      // 缺了它,车在任意非零坡度上都会无休止加速 —— 真车在 1.5% 以下的缓坡
      // 空挡也停得住,因为下滑分量吃不动这份阻力。tanh 让它在零速附近平滑
      // 收敛到 0,不会在静止时抖着换向。
      const sink = lerp(
        LOOSE_GROUND.dragCrawl,
        LOOSE_GROUND.drag,
        Math.min(1, Math.abs(ctx.vLong) / LOOSE_GROUND.dragSpeed),
      );
      const rolling =
        -(lerp(TIRE.rollingResistance, sink, ctx.loose) + ctx.packed * RALLY.packedDrag) *
        ctx.load *
        Math.tanh(ctx.vLong / TIRE.rollingResistanceSpeed);
      let fy = tireOut.lateral;
      let heap = 0;
      if (ctx.packed > 0) {
        const { share, edge, from, full } = RALLY.plough;
        const sideways = smoothstep(from, full, Math.abs(ctx.vLeft));
        fy -= Math.sign(ctx.vLeft) * ctx.load * (share + edge * ctx.edge) * sideways;
        // 辙壁的推力和轮胎的力共用一份抓地:单独加上去就成了弯里白送的抓地。
        if (ctx.rut !== 0) {
          const most = Math.max(Math.abs(fy), ctx.load * this.mu * ctx.friction * STAGE_RUTS.gripShare);
          fy = clamp(fy + ctx.load * ctx.rut * (1 - sideways), -most, most);
        }
        // 刹到抓地用满、轮子还在往前走:前面堆起一道土。
        if (ctx.vLong > 2) heap = -ctx.load * RALLY.wedge * normalize01(-wheel.slipRatio, TIRE.peakSlipRatio * 0.5, TIRE.peakSlipRatio);
      }

      // 后轮按差速器约束归一,见上面 rearLoadAvg 处的注释。归一会把力从重载轮
      // 匀给轻载轮,所以必须按**轻载轮自己的**摩擦预算封顶 —— 匀过去也吃不下的
      // 那部分传不出去,真车表现为那一侧空转得更凶。不封的话摩擦圆会被捅破。
      let drive = tireOut.longitudinal;
      if (i >= 2 && ctx.load > 0) {
        const budget = ctx.load * this.mu * ctx.friction;
        const room = Math.sqrt(Math.max(0, budget * budget - fy * fy));
        const shared = (tireOut.longitudinal * rearLoadAvg) / ctx.load;
        drive = clamp(shared, -room, room);
      }
      const fx = ctx.packed > 0 ? drive + rolling + heap : drive + rolling;
      const tireFx = ctx.wfX * fx + ctx.wlX * fy;
      const tireFy = ctx.wfY * fx + ctx.wlY * fy;
      const tireFz = ctx.wfZ * fx + ctx.wlZ * fy;

      this.physics.addForceAtPoint(
        this.body,
        tireFx,
        tireFy,
        tireFz,
        ctx.contactX,
        ctx.contactY,
        ctx.contactZ,
      );

      wheelSlot.grounded = true;
      wheelSlot.length = wheel.length;
      wheelSlot.compression = ctx.compression;
      wheelSlot.load = ctx.load;
      wheelSlot.slipRatio = wheel.slipRatio;
      wheelSlot.slipAngle = wheel.slipAngle;
      wheelSlot.fx = fx;
      wheelSlot.fy = fy;
      wheelSlot.px = ctx.contactX;
      wheelSlot.py = ctx.contactY;
      wheelSlot.pz = ctx.contactZ;
      wheelSlot.wfX = ctx.wfX;
      wheelSlot.wfY = ctx.wfY;
      wheelSlot.wfZ = ctx.wfZ;
      wheelSlot.wlX = ctx.wlX;
      wheelSlot.wlY = ctx.wlY;
      wheelSlot.wlZ = ctx.wlZ;
      commitWheel(i);

      appliedSlot.px = ctx.contactX;
      appliedSlot.py = ctx.contactY;
      appliedSlot.pz = ctx.contactZ;
      appliedSlot.fx = ctx.normalX * ctx.load + tireFx;
      appliedSlot.fy = ctx.normalY * ctx.load + tireFy;
      appliedSlot.fz = ctx.normalZ * ctx.load + tireFz;
      commitApplied(i);

      /*
       * 轮胎级自回正力矩 (SAT)。总拖距 = 机械拖距 + 气胎拖距,**但机械拖距
       * 只有转向轮才有**。
       *
       * 机械拖距是**主销(转向轴)几何**的产物:接地点落在主销延长线交点后方
       * 多远。它产生的是绕主销的力矩,由转向拉杆撑住、再经转向机壳传回车身,
       * 所以转向轮把它算进车身偏航力矩是对的。**后轮没有主销**,它的回正力矩
       * 只有气胎拖距那一项(接地印痕的侧向压力中心偏后)。
       *
       * 原来四个轮子一律加 casterTrail,等于给后轴装了一根「一滑就把车摆正」
       * 的杠杆 —— 实测这正是甩尾出不来的主因:90 km/h 满油满舵稳态,后轴侧偏
       * 角被摁在 2.81°,而去掉后轴这一项之后是 13.6°。同时它还掩盖了前后轴
       * 侧向力的失衡(前轴 10566 N / 后轴 6292 N,差额几乎全部等于这份 SAT)。
       */
      const u = Math.abs(wheel.slipAngle) / TIRE.peakSlipAngle;
      const pneumatic = (TIRE.pneumaticTrail * Math.max(0, 1 - u)) / (1 + u * u);
      const trail = (wheel.steered ? TIRE.casterTrail : 0) + pneumatic;
      const sat = -trail * fy;
      // 接地印痕偏航阻尼 (随载荷缩放)
      const yawDamp =
        -TIRE.aligningDamping * s.wy * (ctx.load / TIRE.staticLoadPerWheel);
      const totalWheelSAT = sat + yawDamp;

      if (totalWheelSAT !== 0) {
        this.physics.addTorque(
          this.body,
          ctx.normalX * totalWheelSAT,
          ctx.normalY * totalWheelSAT,
          ctx.normalZ * totalWheelSAT,
        );
      }

      totalLateralForce += fy;

      const budget = ctx.load * this.mu;
      if (budget > 0) {
        saturation = Math.max(saturation, Math.min(1, Math.hypot(fx, fy) / budget));
      }
    }

    this.grounded = groundedCount > 0;
    this.looseShare = (contexts[0].loose + contexts[1].loose + contexts[2].loose + contexts[3].loose) / 4;
    this.kerbShare = onKerb / 4;
    this.onGravel = contexts[0].packed + contexts[1].packed + contexts[2].packed + contexts[3].packed > 0;
    this.gripSaturation = saturation;
    this.lateralGripAccel = Math.abs(totalLateralForce) / this.spec.mass;

    this.plough();
    this.touchGround();
    if (!this.grounded) {
      const airDamp = Math.max(0, 1 - (this.tumbling ? ROLLOVER.airDamp : 10.0) * dt);
      this.physics.setVelocity(
        this.body,
        s.vx,
        s.vy,
        s.vz,
        s.wx * airDamp,
        s.wy * airDamp,
        s.wz * airDamp,
      );
    }

    this.applyAero();
  }

  /** 倒带之后:字段已经是那一刻的值,把刚体也摆成一样。 */
  resume(): void {
    const s = this.state;
    this.physics.resetForces(this.body);
    // 位置和速度不能用 `state` 里的:贴着墙那一步,墙把车推回来改的是下面这两个。
    const { position: p, velocity: v } = this;
    this.physics.restoreTransform(this.body, p.x, p.y, p.z, s.qx, s.qy, s.qz, s.qw);
    this.physics.setVelocity(this.body, v.x, v.y, v.z, s.wx, s.wy, s.wz);
    this.physics.setChassisMass(this.body, this.chassisSpec, this.appliedMass);
  }

  /**
   * 把「空车 + 燃油」的质量写回刚体。
   *
   * **只在变化超过阈值时才写**,不是每帧都写:一帧烧掉的油是克级的,而
   * `setAdditionalMassProperties` 会重算刚体的质量与惯性张量。每帧动它一遍
   * 既浪费,又是在往求解器里塞一个每帧都在抖的参数 —— 而「同 seed 逐帧复现」
   * 是这个项目的地基(CLAUDE.md 的无头验证契约)。50 克的台阶在 1200 公斤上
   * 是 4e-5,手感上不可能察觉,却把写入次数降到几十次。
   */
  private syncMass(): void {
    const total = this.spec.mass + this.fuel.massKg;
    if (Math.abs(total - this.appliedMass) < VEHICLE.massUpdateStepKg) {
      return;
    }
    this.appliedMass = total;
    this.physics.setChassisMass(this.body, this.chassisSpec, total);
  }

  /**
   * `physics.step()` 之后读回刚体状态、解墙碰撞、写遥测帧。**调用方必须先
   * 调过 `applyForces()` 和一次 `physics.step()`,否则读到的是上一步的状态。**
   * 见 `update()`/`applyForces()` 的类注释。
   */
  readState(dt: number): void {
    const s = this.state;
    this.physics.read(this.body, s);
    this.writeBack();
    // 必须赶在 `resolveWall()` 复用 `scratch` 之前投到车身轴上。
    scratch.set(this.hull.fromX, 0, this.hull.fromZ);
    let bumpFromForward = scratch.dot(chassisForward);
    let bumpFromLeft = scratch.dot(chassisLeft);
    let kick = this.hull.hit;
    // 没在翻的时候门槛刮一下地不算砸:蹭着墙侧倾十几度就够得着,那一下撞墙已经报过了。
    const landed = this.tumbling && this.hullHit > kick;
    if (landed) {
      kick = this.hullHit;
      bumpFromForward = this.hullForward;
      bumpFromLeft = this.hullLeft;
    }
    this.bumpSpeed = kick > CAR.bumpThreshold && kick > this.bumpHeard + CAR.bumpThreshold ? kick : 0;
    this.bumpHeard = Math.max(kick, this.bumpHeard * TIRE_HEARD_KEEP);
    this.watchRoll(dt);
    this.resolveWall();

    /*
     * 车况放在 `resolveWall()` **之后**:损伤要读这一帧的 `wallNormalSpeed`,
     * 而那个值正是墙解算算出来的。磨损/热衰用的是刚写回的饱和度与车速。
     */
    this.condition.update(
      dt,
      this.gripSaturation,
      this.groundSpeed,
      this.lastBrakeInput,
      this.weatherWear * this.tyreWear,
    );
    this.tyres.update(dt, this.gripSaturation, this.groundSpeed, this.lastBrakeInput, this.trackTempC, this.damp);
    this.fuel.burn(dt, this.lastThrottleInput, this.gearbox.rpm);
    this.syncMass();
    this.condition.addImpact(
      this.wallNormalSpeed,
      this.wallFromForward,
      this.wallFromLeft,
      this.wallSoft ? CONDITION.damageSoftScale : 1,
      this.wallAtForward / (CAR.bodyLength / 2),
    );
    // 翻滚时整车的分量砸在一个角上,同样的速度比四四方方撞一下坏得多。
    this.condition.addImpact(this.bumpSpeed * (landed ? ROLLOVER.hurt : 1), bumpFromForward, bumpFromLeft);

    // 诊断探针的整车帧采样(read 之后才算数),只复写预分配槽,见 diagnostics.ts。
    frameSlot.x = this.state.x;
    frameSlot.y = this.state.y;
    frameSlot.z = this.state.z;
    frameSlot.vx = this.state.vx;
    frameSlot.vy = this.state.vy;
    frameSlot.vz = this.state.vz;
    frameSlot.qx = this.state.qx;
    frameSlot.qy = this.state.qy;
    frameSlot.qz = this.state.qz;
    frameSlot.qw = this.state.qw;
    frameSlot.yaw = this._yaw;
    frameSlot.yawRate = this.yawRate;
    commitFrame();
  }

  /**
   * 高速横着冲进碎石:轮子犁进去、前面堆起一道坎,能把车绊翻。正常开和甩尾够不着这个横向速度。
   * 合力加在质心正下方的地面上:按每个轮子分开加,前后吃得不一样深就把车拧着打转。
   */
  private plough(): void {
    const R = ROLLOVER;
    const dug = clamp((Math.abs(this.lateralSpeed) - R.digFrom) / R.digRange, 0, 1);
    if (dug === 0) return;
    let sunk = 1;
    let load = 0;
    let height = 0;
    for (const wheel of contexts) {
      if (!wheel.grounded) continue;
      sunk = Math.min(sunk, wheel.loose);
      load += wheel.load;
      height += wheel.contactY * wheel.load;
    }
    if (load === 0) return;
    const force = -Math.sign(this.lateralSpeed) * R.dig * dug * sunk * load;
    const s = this.state;
    this.physics.addForceAtPoint(this.body, chassisLeft.x * force, 0, chassisLeft.z * force, s.x, height / load, s.z);
  }

  /** 车身外壳碰地。平着开的时候一个点都够不着地(门槛那四个点翻了才算)。 */
  private touchGround(): void {
    const R = ROLLOVER;
    const s = this.state;
    this.hullHit = 0;
    this.hullSlide = 0;
    const sills = chassisUp.y < R.tipped;
    for (const point of HULL_POINTS) {
      if (point.sill && !sills) continue;
      arm.set(point.x, point.y, point.z).applyQuaternion(spin);
      attach.set(arm.x + s.x, arm.y + s.y, arm.z + s.z);
      this.field.sample(attach.x, attach.z, this.hit);
      const depth = (this.hit.height - attach.y) * this.hit.normalY;
      if (!(depth > 0)) continue;
      normal.set(this.hit.normalX, this.hit.normalY, this.hit.normalZ);
      pointVelocity.set(s.wx, s.wy, s.wz).cross(arm);
      pointVelocity.x += s.vx;
      pointVelocity.y += s.vy;
      pointVelocity.z += s.vz;
      const down = -pointVelocity.dot(normal);
      // 钣金瘪下去就不弹回来:正在离地的时候,顶着车的力只剩一小份。
      const spent = lerp(1, R.springBack, clamp(-down / R.springBackAt, 0, 1));
      const load = Math.max(0, Math.min(R.loadMax, R.stiffness * depth * spent + R.damping * down));
      pointVelocity.addScaledVector(normal, down);
      const slide = pointVelocity.length();
      const grip = (lerp(R.friction, R.looseFriction, this.hit.loose) * load * Math.tanh(slide / 0.4)) / Math.max(slide, 1e-3);
      if (sills) {
        const work = load * (Math.max(0, down) + grip / Math.max(load, 1) * slide * slide * R.grind) * FIXED_DT;
        this.condition.crush(work, point.z / 2, point.x / 0.9, point.top);
      }
      this.physics.addForceAtPoint(
        this.body,
        normal.x * load - pointVelocity.x * grip,
        normal.y * load - pointVelocity.y * grip,
        normal.z * load - pointVelocity.z * grip,
        attach.x, attach.y, attach.z,
      );
      this.hullSlide = Math.max(this.hullSlide, slide);
      if (down > this.hullHit) {
        this.hullHit = down;
        this.hullForward = point.z / CAR.bodyLength;
        this.hullLeft = point.x / CAR.bodyWidth;
      }
    }
  }

  /** 盯着车是不是在翻、翻完躺了多久。 */
  private watchRoll(dt: number): void {
    const R = ROLLOVER;
    const s = this.state;
    const rolling = Math.abs(s.wx * chassisForward.x + s.wy * chassisForward.y + s.wz * chassisForward.z);
    const struck = this.hull.hit > R.from;
    if (chassisUp.y < R.tipped || (rolling > R.spin && (struck || chassisUp.y < R.leaning))) this.tumbling = true;
    else if (this.grounded && chassisUp.y > R.settled && rolling < R.calm) this.tumbling = false;
    this.overturned = chassisUp.y < R.over;
    this.restTime = chassisUp.y < R.lying && this.speed < R.still ? this.restTime + dt : 0;
  }

  /** 从刚体姿态取出车身三轴。 */
  private readBasis(): void {
    const s = this.state;
    spin.set(s.qx, s.qy, s.qz, s.qw);
    chassisUp.set(0, 1, 0).applyQuaternion(spin);
    chassisForward.set(0, 0, 1).applyQuaternion(spin);
    // 模型朝 +Z 建,右手系下局部 +X 指向驾驶员的**左**边。名字直接叫左,免得又搞反。
    chassisLeft.set(1, 0, 0).applyQuaternion(spin);
  }

  private updateSteering(input: InputFrame, dt: number): void {
    // steer 正值是右转,而 yaw/局部 +X 正方向是左,所以这里取负。
    const target = -input.steer * this.steerLimit();
    // 回中比打舵快:真车松手是主销回正力矩在弹,不是驾驶员在推。
    // 车身撞歪的固定偏角叠在舵角上;回中与否看的是驾驶员那一份。
    const pull = this.condition.steerPull;
    const rate =
      Math.abs(target) < Math.abs(this.steerAngle - pull) ? CAR.steerReturnRate : this.steerRate(target);
    this.steerAngle = damp(this.steerAngle, target + pull, rate, dt);
  }

  /** 往外打方向有多快:车越快方向盘越沉,反打救车除外。 */
  private steerRate(target: number): number {
    // lateralSpeed 正值是往右滑,舵角正值是往左打:两者异号就是反打。
    const slip = Math.abs(this.lateralSpeed) / Math.max(this.groundSpeed, 1);
    if (target * this.lateralSpeed < 0 && slip > CAR.steerCatchSlip) {
      return CAR.steerCatchRate;
    }
    return lerp(
      CAR.steerRate,
      CAR.steerRateFast,
      normalize01(this.groundSpeed, CAR.steerSlowSpeed, CAR.steerFastSpeed),
    );
  }

  /**
   * 牵引力控制:这一步后轮滑移最多能到峰值滑移的多少倍。数值与理由见 `TRACTION`。
   *
   * 「想甩」的判据是油门踩满**并且按住**方向,不是方向打了多少:键盘上点一下也是
   * 满舵,只看幅度的话修一下车头就会把后轮放开。要求油门踩满,是因为 AI 对手入弯
   * 也常常满舵不放,但它这时一定收着油 —— 不加这一条,对手会在弯里把自己甩出去。
   */
  private updateTractionControl(input: InputFrame, dt: number): void {
    const full = TRACTION.holdDelay + TRACTION.holdFade;
    if (
      input.throttle >= TRACTION.throttleThreshold &&
      Math.abs(input.steer) >= TRACTION.steerThreshold
    ) {
      this.steerHeld = Math.min(full, this.steerHeld + dt);
    } else {
      this.steerHeld = Math.max(0, this.steerHeld - dt * TRACTION.releaseRate);
    }
    const held = this.traction ? clamp((this.steerHeld - TRACTION.holdDelay) / TRACTION.holdFade, 0, 1) : 1;
    const moving = normalize01(this.groundSpeed, TRACTION.speedMin, TRACTION.speedFull);
    this.slipCap = lerp(TRACTION.slipCap, TIRE.overdriveSlipMax, held * moving);
  }

  /**
   * 当前车速下的转向上限。
   *
   * 上限由「前轮侧偏角不越过峰值太多」反推,而不是按车速线性缩放:抓地极限
   * 侧向加速度 a = μ·g 对应的稳态偏航角速度是 a/v,换成前轮转角就是
   * `wheelBase·a/v² + peakSlipAngle`。低速时这个值很大,由 `CAR.steerMax`
   * 兜住。打得比它多只会把前轮推过峰值、掉抓地,方向盘越打越不转弯。
   */
  private steerLimit(): number {
    const speed = Math.max(this.groundSpeed, 1);
    const gripAccel = this.mu * VEHICLE.gravity;
    const kinematic = (CAR.wheelBase * gripAccel) / (speed * speed);
    let stretch = 1;
    if (contexts[0].packed > 0) {
      // 砂石上峰值侧偏角大,前轮要能多打一些;但高速直行时给这么多,修一下方向车就画龙。滑起来了再放开,反打才够。
      const sliding = Math.abs(this.lateralSpeed) / speed;
      const calm = normalize01(speed, RALLY.steerCalm[0], RALLY.steerCalm[1]) * (1 - normalize01(sliding, 0.06, 0.2));
      stretch = lerp(RALLY.slipStretch * RALLY.steerRoom, RALLY.steerFast, calm);
    }
    return Math.min(CAR.steerMax, kinematic + TIRE.peakSlipAngle * CAR.steerPastPeak * stretch);
  }

  /** ABS:刹车时不让轮子慢过这个力矩该有的滑移。 */
  private antiLock(spin: number, ctx: WheelContext, torque: number): number {
    if (!this.abs || !ctx.grounded || ctx.vLong < ABS.minSpeed) {
      return spin;
    }
    // 刹车力矩没到抓地极限时,轮子只慢到够出这么多力为止:不然轻点一脚也是全力刹车。
    const share = torque / Math.max(1, this.mu * ctx.friction * ctx.load * CAR.wheelRadius);
    const wanted = share < 1 ? slipFor(share) : Number.POSITIVE_INFINITY;
    const floor = (ctx.vLong * (1 - Math.min(ABS.slip, wanted))) / CAR.wheelRadius;
    if (spin >= floor) {
      return spin;
    }
    this.absActive ||= wanted > ABS.slip;
    return floor;
  }

  /** 空气阻力与下压力。 */
  private applyAero(): void {
    const s = this.state;
    const speedSq = s.vx * s.vx + s.vy * s.vy + s.vz * s.vz;
    if (speedSq < 1e-6) {
      return;
    }
    const speed = Math.sqrt(speedSq);

    // 阻力与速度反向,大小正比于 v²。dragScale 是尾流折扣,默认 1。
    const drag = this.spec.dragArea * speedSq * this.dragScale * this.condition.aeroDragScale;
    scratch.set(-s.vx / speed, -s.vy / speed, -s.vz / speed).multiplyScalar(drag);

    // 下压力沿车身向下:速度越高抓地越强,高速弯反而比低速弯稳。
    const knee = CAR.downforceKnee * CAR.downforceKnee;
    const effective = speedSq <= knee ? speedSq : knee + (speedSq - knee) * CAR.downforceTail;
    const down = this.spec.downforce * effective * this.condition.downforceScale;
    scratch.addScaledVector(chassisUp, -down);

    this.physics.addForceAtPoint(
      this.body,
      scratch.x, scratch.y, scratch.z,
      s.x, s.y, s.z,
    );
  }

  /** 把刚体状态写回公开字段,供渲染、相机、计时读取。 */
  private writeBack(): void {
    const s = this.state;
    this.position.set(s.x, s.y, s.z);
    this.velocity.set(s.vx, s.vy, s.vz);
    this.orientation.set(s.qx, s.qy, s.qz, s.qw);
    this.readBasis();

    // 偏航角由车头的水平投影反解,和 forward = (sin yaw, 0, cos yaw) 一致。
    this._yaw = Math.atan2(chassisForward.x, chassisForward.z);
    this.yawRate = s.wy;
    if (chassisUp.y > 0.35) this.heading = this._yaw;

    this.field.sample(s.x, s.z, this.hit);
    this.clearance = s.y - this.hit.height;
    this.onTrack = this.hit.onTrack;
    this.inPit = this.hit.inPit;
    this.lateral = this.hit.lateral;
    this.arc = this.hit.arc;

    // 侧向速度:向车头右手边为负、向左为正(与 chassisLeft 同向)
    this.lateralSpeed = this.velocity.dot(chassisLeft);
  }

  /**
   * 护墙。仍然用解析判定 + 冲量,没有交给引擎的碰撞体 ——
   * 墙是沿赛道条带(以及维修道)外缘生成的,走廊边界已经是精确的横向距离,
   * 再造一套三角网碰撞体等于引入第二个面,正是不变量 1 要避免的事。
   *
   * **走廊是有符号的上下界,不是一个对称距离。** 维修道的两道墙都在正的一侧
   * (`[条带外缘, 条带外缘+道宽]`),内侧那道要把车往**外**推 —— 用
   * `Math.abs(lateral)` 那一版根本表达不出来。赛道段的 `wallLeft/wallRight`
   * 就是 ∓外缘半宽。
   *
   * 车身占多宽按**朝向**算(`wallReach()`):只看半宽的话,车头正对着墙能扎进去
   * 一米多。冲量作用在碰到墙的那一点(`hitWall()`)。
   */
  private resolveWall(): void {
    this.tireDepth = 0;
    this.railGive = 0;
    this.tireHeard *= TIRE_HEARD_KEEP;
    const solid = this.field.obstacles;
    if (solid !== undefined && solid !== null) {
      this.resolveScenery(solid);
      return;
    }
    const lateral = this.hit.lateral;
    if (!Number.isFinite(lateral)) {
      this.wallImpact = 0;
      this.wallNormalSpeed = 0;
      this.wallTangentSpeed = 0;
      return;
    }

    // 撞的是哪一道:超出右界就是右墙(往左推),低于左界就是左墙(往右推)。
    // 车头方向在「右」(-tangentZ, tangentX) 上的分量。俯仰会让水平投影变短,所以归一化。
    const flat = Math.hypot(chassisForward.x, chassisForward.z) || 1;
    const noseRight =
      (chassisForward.z * this.hit.tangentX - chassisForward.x * this.hit.tangentZ) / flat;
    const highLimit = this.hit.wallRight - wallReach(noseRight);
    const lowLimit = this.hit.wallLeft + wallReach(-noseRight);
    let wall = 0;
    let overshootRaw = 0;
    if (lateral > highLimit && lateral <= this.hit.wallRight + 3.0) {
      wall = 1;
      overshootRaw = lateral - highLimit;
    } else if (lateral < lowLimit && lateral >= this.hit.wallLeft - 3.0) {
      wall = -1;
      overshootRaw = lowLimit - lateral;
    }

    if (wall === 0) {
      this.wallImpact = 0;
      this.wallNormalSpeed = 0;
      this.wallTangentSpeed = 0;
      return;
    }

    // scratch 指向走廊内侧。Course.sample 中 lateral > 0 为右侧,故右墙向内为 (-right)。
    const outward = wall;
    const slope = wall > 0 ? this.hit.wallRightSlope : this.hit.wallLeftSlope;
    let alongX = this.hit.tangentX;
    let alongZ = this.hit.tangentZ;
    if (slope !== 0) {
      // 弯外的墙斜着退开:按墙自己的朝向弹,横向超出多少也折成垂直于墙的距离。
      const inv = 1 / Math.hypot(1, slope);
      alongX = (this.hit.tangentX - this.hit.tangentZ * slope) * inv;
      alongZ = (this.hit.tangentZ + this.hit.tangentX * slope) * inv;
      overshootRaw *= inv;
    }
    scratch.set(alongZ * outward, 0, -alongX * outward);
    this.wallSoft = wall > 0 ? this.hit.softRight : this.hit.softLeft;
    // 轮胎墙先让车陷进去一截,头尾的楔形薄,让得也少。
    const give = this.wallSoft ? TIRE_WALL.travel * this.hit.tires : 0;
    this.tireDepth = Math.min(give, overshootRaw);
    // 钢护栏撞弯了:撞上的这一步车就停在弯进去的地方,之后被慢慢推回来。冲量照旧,一步算完 ——
    // 30 m/s 一步走半米,按弹簧算的话陷多深全看这一步恰好落在哪儿。
    const steel = wall > 0 ? this.hit.railRight : this.hit.railLeft;
    const into = -this.velocity.dot(scratch);
    if (steel && into > RAIL.from) this.railGive = Math.min(RAIL.most, RAIL.perSpeed * (into - RAIL.from));
    const sunk = this.railGive > 0 ? this.railGive : steel ? clamp(overshootRaw - RAIL.spring * FIXED_DT, 0, RAIL.most) : 0;
    const overshoot = Math.min(1.5, overshootRaw - this.tireDepth - sunk);

    if (overshoot > 0 || this.railGive > 0) {
      this.position.addScaledVector(scratch, overshoot);
      // 只挪位置:连姿态一起写,引擎重新归一化会差最后一位,倒带就复现不了这一步。
      this.physics.moveTo(this.body, this.position.x, this.position.y, this.position.z);
    }

    // 走到这里位置已经被推回墙面 = 确实在接触。切向速度在「贴着滑」和「撞进去」
    // 两种情况下都要报,所以放在下面那个法向提前返回**之前**;墙沿赛道条带外缘
    // 生成,切向就是赛道切线,点乘直接算,不占临时向量。
    this.wallTangentSpeed = Math.abs(
      this.velocity.x * alongX + this.velocity.z * alongZ,
    );

    // 陷在胎里还没压到底:胎慢慢顶住车,不是一下子撞停。
    const sinking = this.tireDepth > 0 && overshoot === 0;
    const inwardSpeed = this.velocity.dot(scratch);
    if (inwardSpeed >= (sinking ? this.tirePush() : 0)) {
      // 贴着墙平行滑行:没有撞击,但刮擦还在继续,所以只清法向不清切向。
      this.wallImpact = 0;
      this.wallNormalSpeed = 0;
      return;
    }

    // 墙在走廊内侧方向 `scratch` 的反面。
    this.wallFromForward = -scratch.dot(chassisForward);
    this.wallFromLeft = -scratch.dot(chassisLeft);
    const speed = this.velocity.length() || 1;
    let closing = this.hitWall(scratch.x, scratch.z, sinking ? this.tireDepth : -1);
    if (this.wallSoft) {
      const again = closing > this.tireHeard + 1;
      this.tireHeard = Math.max(this.tireHeard, closing);
      if (!again) closing = 0;
    }

    this.field.sample(this.position.x, this.position.z, this.hit);
    this.lateral = this.hit.lateral;
    this.onTrack = this.hit.onTrack;
    this.inPit = this.hit.inPit;

    this.wallImpact = Math.min(1, closing / speed) * closing;
    this.wallNormalSpeed = closing;
  }

  /**
   * 赛段路外:没有墙,碰的是陡坎、树干和石头。取陷得最深的那一处,当成一道正对着车的墙来撞 ——
   * 冲量、损伤、声音和赛道上撞墙是同一套,只是受力点就在碰到的地方。
   */
  private resolveScenery(solid: ObstacleMap): void {
    const S = SCENERY;
    this.snapped = 0;
    const flat = Math.hypot(chassisForward.x, chassisForward.z);
    this.wallImpact = 0;
    this.wallNormalSpeed = 0;
    this.wallTangentSpeed = 0;
    if (flat < 0.3) return;
    const fx = chassisForward.x / flat;
    const fz = chassisForward.z / flat;
    const p = this.position;
    let deepest = 0;
    let nx = 0;
    let nz = 0;
    let soft = false;
    wallPoint.forward = 0;
    wallPoint.left = 0;

    // 车左手边是 (fz, −fx)。
    const halfL = CAR.bodyLength / 2;
    const halfW = CAR.bodyWidth / 2;
    for (const index of solid.near(p.x, p.z)) {
      const o = solid.items[index] as Obstacle;
      if (p.y - 0.3 > o.top || solid.isDown(index)) continue;
      const dx = o.x - p.x;
      const dz = o.z - p.z;
      const ahead = dx * fx + dz * fz;
      const aside = dx * fz - dz * fx;
      const cf = clamp(ahead, -halfL, halfL);
      const cl = clamp(aside, -halfW, halfW);
      let gf = ahead - cf;
      let gl = aside - cl;
      let gap = Math.hypot(gf, gl);
      let depth = o.r - gap;
      if (gap < 1e-4) {
        // 圆心已经进了车身:从最近的那条边顶出去。
        const byEnd = halfL - Math.abs(ahead) < halfW - Math.abs(aside);
        gf = byEnd ? Math.sign(ahead) || 1 : 0;
        gl = byEnd ? 0 : Math.sign(aside) || 1;
        depth = o.r + (byEnd ? halfL - Math.abs(ahead) : halfW - Math.abs(aside));
        gap = 1;
      }
      if (depth <= deepest) continue;
      if (o.snap !== undefined && this.snapTree(solid, index, o.snap, (gf * fx + gl * fz) / gap, (gf * fz - gl * fx) / gap, cl)) continue;
      deepest = depth;
      nx = -(gf * fx + gl * fz) / gap;
      nz = -(gf * fz - gl * fx) / gap;
      soft = o.soft === true;
      wallPoint.forward = cf;
      wallPoint.left = cl;
    }

    // 人在路当中时,车身四周都够不着坎。
    if (!this.onTrack || Math.abs(this.hit.lateral) + halfL > RALLY_ROAD.halfWidth + RALLY_ROAD.shoulderWidth - 0.5) {
      for (const [half, z] of CAR.wallOutline) {
        for (let side = -1; side <= 1; side += 2) {
          const x = half * side;
          arm.set(x, -S.bumper, z).applyQuaternion(spin);
          this.field.sample(p.x + arm.x, p.z + arm.z, this.hit);
          if (this.hit.normalY > S.steep) continue;
          const buried = this.hit.height - (p.y + arm.y);
          if (buried <= 0) continue;
          const lean = Math.hypot(this.hit.normalX, this.hit.normalZ);
          const depth = (buried * this.hit.normalY) / lean;
          if (depth <= deepest) continue;
          deepest = depth;
          nx = this.hit.normalX / lean;
          nz = this.hit.normalZ / lean;
          soft = true;
          wallPoint.forward = z;
          wallPoint.left = x;
        }
      }
      this.field.sample(p.x, p.z, this.hit);
    }
    if (deepest <= 0) {
      if (this.snapped > 0) {
        this.wallSoft = false;
        this.wallNormalSpeed = this.snapped;
        this.wallImpact = this.snapped;
      }
      return;
    }

    const overshoot = Math.min(S.push, deepest);
    p.x += nx * overshoot;
    p.z += nz * overshoot;
    this.physics.moveTo(this.body, p.x, p.y, p.z);
    this.wallSoft = soft;
    this.wallTangentSpeed = Math.abs(this.velocity.x * nz - this.velocity.z * nx);
    if (this.velocity.x * nx + this.velocity.z * nz >= 0) return;
    this.wallFromForward = -(nx * chassisForward.x + nz * chassisForward.z);
    this.wallFromLeft = -(nx * chassisLeft.x + nz * chassisLeft.z);
    const speed = this.velocity.length() || 1;
    let closing = this.hitWall(nx, nz, -1, wallPoint);
    if (soft) {
      // 顺着坎蹭会一步一步重复报:同一下只算一次。
      const again = closing > this.tireHeard + 1;
      this.tireHeard = Math.max(this.tireHeard, closing);
      if (!again) closing = 0;
    }
    this.field.sample(p.x, p.z, this.hit);
    this.lateral = this.hit.lateral;
    this.onTrack = this.hit.onTrack;
    this.wallImpact = Math.min(1, closing / speed) * closing;
    this.wallNormalSpeed = closing;
  }

  /** 这一步撞断树丢了多少速度(m/s),没撞断是 0。 */
  snapped = 0;

  /** 动能够折断这棵树就折断它,车只丢掉折断用掉的那一份。`(ox, oz)` 从车指向树,`aside` 是碰在车头左边多少米。 */
  private snapTree(solid: ObstacleMap, index: number, need: number, ox: number, oz: number, aside: number): boolean {
    const into = this.velocity.x * ox + this.velocity.z * oz;
    if (into <= 0) return false;
    const mass = this.appliedMass;
    const energy = 0.5 * mass * into * into;
    if (energy <= need) return false;
    const lost = into - Math.sqrt((energy - need) * 2 / mass);
    this.velocity.x -= ox * lost;
    this.velocity.z -= oz * lost;
    const s = this.state;
    // 碰在车头左边,左边被拽住,车头往左偏。
    s.wy += clamp((aside * lost * mass) / (mass * CAR.bodyLength), -TREE_SNAP.swing, TREE_SNAP.swing);
    this.physics.setVelocity(this.body, this.velocity.x, this.velocity.y, this.velocity.z, s.wx, s.wy, s.wz);
    // 往前、往它自己那一侧倒:正好倒向镜头的话满屏都是树叶。
    const away = aside !== 0 ? Math.sign(aside) : index % 2 === 0 ? 1 : -1;
    const dx = 0.3 * chassisForward.x + 0.95 * away * chassisLeft.x;
    const dz = 0.3 * chassisForward.z + 0.95 * away * chassisLeft.z;
    const long = Math.hypot(dx, dz) || 1;
    solid.fell(index, dx / long, dz / long);
    this.wallAtForward = wallPoint.forward;
    this.wallFromForward = ox * chassisForward.x + oz * chassisForward.z;
    this.wallFromLeft = ox * chassisLeft.x + oz * chassisLeft.z;
    this.snapped = Math.max(this.snapped, lost);
    return true;
  }

  /**
   * 水平方向的速度被撞掉 `(dvx, dvz)` 之后,车身的点头、侧倾和离地(见 `IMPACT_TILT`),
   * 连同已经改好的 `velocity` 和 `state.wy` 一起写回刚体。
   */
  private jolt(dvx: number, dvz: number): void {
    const s = this.state;
    const { height, pitchMax, hop, hopMax } = IMPACT_TILT;
    const along = dvx * chassisForward.x + dvz * chassisForward.z;
    const across = dvx * chassisLeft.x + dvz * chassisLeft.z;
    const pitch = (-along * height * 12) / (CAR.bodyLength ** 2 + CAR.bodyHeight ** 2);
    const roll = (across * height * 12) / (CAR.bodyWidth ** 2 + CAR.bodyHeight ** 2);
    // 侧面狠狠拍上去的会翻;再轻的只歪一下。
    const rollMax = Math.min(ROLLOVER.max, IMPACT_TILT.rollMax + ROLLOVER.gain * Math.max(0, Math.abs(across) - ROLLOVER.wallFrom));
    const limit = Math.max(pitchMax, rollMax);
    if (Math.abs(across) > ROLLOVER.wallFrom) this.tumbling = true;
    const nod = pitch / (1 + Math.abs(pitch) / pitchMax);
    const lean = roll / (1 + Math.abs(roll) / rollMax);
    // 已经离地的不再往上加:贴着墙连撞几步会一级一级把车顶上天。
    if (this.grounded) this.velocity.y += Math.min(hopMax, hop * Math.hypot(dvx, dvz));
    s.wx = clampRate(s.wx, chassisLeft.x * nod + chassisForward.x * lean, limit);
    s.wz = clampRate(s.wz, chassisLeft.z * nod + chassisForward.z * lean, limit);
    this.physics.setVelocity(this.body, this.velocity.x, this.velocity.y, this.velocity.z, s.wx, s.wy, s.wz);
  }

  /**
   * 撞墙的冲量,作用在碰到墙的那一点上。`(nx, nz)` 是指向走廊内侧的法线。
   *
   * 返回折算成「整车正撞」的闭合速度(m/s):车角斜着擦上去时,只有一部分质量顶在墙上,
   * 其余的动能变成转动,钣金吃到的没有那么多。损伤和撞击声都看它。
   *
   * `sunk` 不是负数时,车正陷在轮胎里这么深(米):只给这一步的顶力,不一下子停住。
   */
  private hitWall(nx: number, nz: number, sunk: number, at: { readonly forward: number; readonly left: number } | null = null): number {
    const s = this.state;
    const mass = this.appliedMass;
    const inertia = (mass / 12) * (CAR.bodyWidth ** 2 + CAR.bodyLength ** 2);
    const fx = chassisForward.x;
    const fz = chassisForward.z;
    const lx = chassisLeft.x;
    const lz = chassisLeft.z;
    const ahead = this.wallFromForward;
    const aside = this.wallFromLeft;
    const central = -(this.velocity.x * nx + this.velocity.z * nz);

    const crush = Math.min(WALL_HIT.crushMax, WALL_HIT.crushBase + WALL_HIT.crushPerSpeed * central);
    if (at === null) contactOffset(ahead, aside, crush, wallContact);
    else {
      wallContact.forward = at.forward;
      wallContact.left = at.left;
    }
    this.wallAtForward = wallContact.forward;
    this.wallAtLeft = wallContact.left;
    // 受力点沿墙的那一半力臂随撞击变狠而缩短,见 `WALL_HIT.spreadSpeed`。
    const spread = 1 / (1 + Math.max(0, central) / WALL_HIT.spreadSpeed);
    const slide = (wallContact.left * ahead - wallContact.forward * aside) * (spread - 1);
    wallContact.forward -= slide * aside;
    wallContact.left += slide * ahead;
    const rx = fx * wallContact.forward + lx * wallContact.left;
    const rz = fz * wallContact.forward + lz * wallContact.left;

    // 绕 Y 转的刚体,点 r 的速度是 v + ω × r = v + ω(r_z, −r_x)。
    const armN = rz * nx - rx * nz;
    const intoWall = -(this.velocity.x * nx + this.velocity.z * nz + s.wy * armN);
    const leave = sunk < 0 ? 0 : this.tirePush();
    if (intoWall <= -leave) {
      return 0;
    }

    const part = Math.abs(ahead);
    const end = ahead > 0 ? WALL_HIT.front : WALL_HIT.rear;
    const zone = (a: number, b: number): number => lerp(a, b, part * part);
    const e0 = this.wallSoft ? TIRE_WALL.restitution : zone(WALL_HIT.side.restitution, end.restitution);
    const v0 = zone(WALL_HIT.side.softening, end.softening);
    const restitution = e0 / (1 + (intoWall / v0) ** 2) + (this.wallSoft ? 0 : WALL_HIT.residual);
    const grip = this.wallSoft
      ? TIRE_WALL.friction
      : zone(WALL_HIT.side.friction, end.friction) *
        lerp(1, WALL_HIT.slideKeep, Math.min(1, Math.abs(this.velocity.x * nz - this.velocity.z * nx) / WALL_HIT.slideSpeed));

    const inverseN = 1 / mass + (armN * armN) / inertia;
    const push =
      sunk < 0
        ? ((1 + restitution) * intoWall) / inverseN
        : Math.min((intoWall + leave) / inverseN, mass * (TIRE_WALL.stiffness * sunk * (1 + (sunk / TIRE_WALL.packed) ** 2) + TIRE_WALL.damping * Math.max(0, intoWall)) * FIXED_DT);
    let wy = s.wy + (push * armN) / inertia;
    this.velocity.x += (push / mass) * nx;
    this.velocity.z += (push / mass) * nz;

    // 刮擦:最多把接触点沿墙的滑动刹停,再大也不会倒着推。
    const tx = nz;
    const tz = -nx;
    const armT = rz * tx - rx * tz;
    const sliding = this.velocity.x * tx + this.velocity.z * tz + wy * armT;
    const stop = Math.abs(sliding) / (1 / mass + (armT * armT) / inertia);
    const drag = -Math.sign(sliding) * Math.min(grip * push, stop);
    wy += (drag * armT) / inertia;
    this.velocity.x += (drag / mass) * tx;
    this.velocity.z += (drag / mass) * tz;

    const spinLimit = Math.max(Math.abs(s.wy), WALL_HIT.spinMax);
    wy = clamp(wy, -spinLimit, spinLimit);

    s.wy = wy;
    this.jolt((push * nx + drag * tx) / mass, (push * nz + drag * tz) / mass);
    return Math.max(0, intoWall) / Math.sqrt(inverseN * mass);
  }

  /** 压扁的胎此刻最多把车往外推多快(m/s)。 */
  private tirePush(): number {
    return (TIRE_WALL.rebound * this.tireDepth) / (TIRE_WALL.travel * TIRE_WALL.depth);
  }
}

/**
 * 车身轮廓从中心往墙那边伸出多远(米)。
 *
 * `noseToWall` 是车头方向在「朝墙」方向上的分量:0 = 和墙平行,1 = 车头正对墙,
 * -1 = 车尾正对墙。
 */
export function wallReach(noseToWall: number): number {
  const along = clamp(noseToWall, -1, 1);
  const across = Math.sqrt(1 - along * along);
  let reach = 0;
  for (const [half, z] of CAR.wallOutline) {
    reach = Math.max(reach, half * across + z * along);
  }
  return reach;
}

/**
 * 要轮胎出极限的几成力(−1..1),滑移率该是多少:把纵向魔术公式反过来解。
 *
 * 不能按比例折算滑移率:曲线前半段很陡,一半的滑移已经有八成多的力。那样踩多少油门、多少刹车
 * 都差不多是全力,1200 公斤的车开起来像没有重量。
 */
function slipFor(share: number): number {
  return Math.tan(Math.asin(clamp(share, -1, 1)) / TIRE.longitudinalC) / TIRE.longitudinalB;
}

/** 加一份角速度,但结果不超过 `most`:连着几下轻的不会叠成翻车。 */
function clampRate(now: number, add: number, most: number): number {
  const limit = Math.max(Math.abs(now), most);
  return clamp(now + add, -limit, limit);
}

/**
 * 车身外壳上会碰地的点(米,从质心算):门槛、腰线、车顶。左右前后对称。
 * 车顶比车身窄,所以侧翻时先躺在腰线上,再滚到顶上。
 */
const HULL_POINTS = [
  { x: 0.84, y: -0.2, front: 1.9, back: -1.9, sill: true, top: false },
  { x: 0.9, y: 0.3, front: 1.95, back: -2.0, sill: false, top: false },
  { x: 0.56, y: 0.8, front: 0.35, back: -0.95, sill: false, top: true },
].flatMap(({ x, y, front, back, sill, top }) => [
  { x, y, z: front, sill, top },
  { x: -x, y, z: front, sill, top },
  { x, y, z: back, sill, top },
  { x: -x, y, z: back, sill, top },
]);

/** 撞轮胎的动静每一步忘掉一点:约 0.3 秒之后再撞才算新的一下。 */
const TIRE_HEARD_KEEP = Math.exp(-FIXED_DT / 0.3);

/** 撞墙接触点在车身坐标里的位置(米)。每帧路径上,复用。 */
const wallContact = { forward: 0, left: 0 };
const wallPoint = { forward: 0, left: 0 };

/**
 * 和墙贴上的那一段车身,取离质心最近的一点作为受力点,写进 `out`。
 *
 * `ahead` / `aside` 是墙的方向在车头、车左上的分量,`crush` 是压溃深度:轮廓上离墙最近
 * 的点往里这么深都算贴上。整条侧面或整个车头贴上时受力点正对质心,车不转;只碰到一个角
 * 时就落在那个角上。两者之间是连续的,角度差一点点不会突然换一种撞法。
 */
export function contactOffset(ahead: number, aside: number, crush: number, out: { forward: number; left: number }): void {
  let reach = Number.NEGATIVE_INFINITY;
  let forward = 0;
  let left = 0;
  for (const [half, z] of CAR.wallOutline) {
    const x = aside < 0 ? -half : half;
    const d = z * ahead + x * aside;
    if (d > reach) {
      reach = d;
      forward = z;
      left = x;
    }
  }
  // 沿墙方向的坐标:最深点在 t0,贴上的一段是 [lo, hi]。
  const t0 = left * ahead - forward * aside;
  let lo = t0;
  let hi = t0;
  for (const [half, z] of CAR.wallOutline) {
    for (let side = -1; side <= 1; side += 2) {
      const x = half * side;
      const share = 1 - (reach - (z * ahead + x * aside)) / crush;
      if (share > 0) {
        const t = t0 + (x * ahead - z * aside - t0) * share;
        lo = Math.min(lo, t);
        hi = Math.max(hi, t);
      }
    }
  }
  const t = clamp(0, lo, hi);
  out.forward = reach * ahead - t * aside;
  out.left = reach * aside + t * ahead;
}

function makeWheel(localX: number, localZ: number, steered: boolean, length: number): Wheel {
  return {
    rollAngle: 0,
    localX,
    localZ,
    steered,
    spin: 0,
    length,
    grounded: false,
    load: 0,
    slipRatio: 0,
    slipAngle: 0,
    slide: 0,
    loose: 0,
    dusty: 0,
    packed: 0,
    bump: 0,
    contact: new Vector3(),
  };
}
