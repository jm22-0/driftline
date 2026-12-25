import type { RigidBody, World as RapierWorld } from '@dimforge/rapier3d-compat';
import { FIXED_DT } from '../core/loop';
import { type Hull, collide, createHull, outline } from './carContact';
import { VEHICLE } from './tuning';

/**
 * 物理引擎边界。**全项目只有这个文件 import Rapier。**
 *
 * 这样做不是为了「以后好换引擎」那种空话,而是为了两件具体的事:
 *
 * 1. **固定步长只在这里被设定一次。** Rapier 的确定性建立在「每次 step 的 dt
 *    完全一样」上,任何一处用了可变 dt 都会把它毁掉,而那种 bug 不会报错、
 *    只会让回放慢慢对不上。收在一个地方,就没有第二个地方能写错。
 * 2. **wasm 的异步初始化只有一处要等。** `RAPIER.init()` 必须在造任何世界
 *    之前 await 完,漏掉一处就是运行时崩溃。
 *
 * 确定性本身有测试守着,见 `tests/unit/physics.test.ts`。
 */

type RapierModule = typeof import('@dimforge/rapier3d-compat').default;

/**
 * 引擎模块本身,`initPhysics()` 里**动态 import** 进来。
 *
 * 为什么不静态 import(B1,HANDOFF 第八十四节):wasm 以 base64 内联在这个包
 * 的 JS 里,gzip 后约 1 MB,占首屏 JS 的 79%(第五十一节)。静态 import 会把它
 * 打进主包,浏览器不下载完这 1 MB 连赛道都画不出来。动态 import 让打包器把它
 * 拆成单独的块,首屏先画场景,物理在后台到货。
 *
 * 测的和跑的仍然是同一个包、同一份 wasm —— 只是加载时机变了,CLAUDE.md 那条
 * 「单测能预测运行时行为」的前提不受影响。
 */
let RAPIER: RapierModule;
let ready = false;
let loading: Promise<void> | null = null;

/**
 * 加载并初始化 wasm。**造 `Physics` 之前必须 await 它。**
 *
 * 重复调用是安全的 —— 主循环、单测、截图脚本各自都想确保初始化过,
 * 让它们各自调用比让每个调用方去记「谁负责初始化」要可靠。
 */
export function initPhysics(): Promise<void> {
  // 共用同一个 Promise:首屏改成「先画场景、后台等物理」之后,`main.ts` 一开头
  // 就发起加载而不等它,稍后再 await —— 两处同时在等,不能各自 init 一遍。
  loading ??= (async () => {
    const module = await import('@dimforge/rapier3d-compat');
    RAPIER = module.default;
    await RAPIER.init();
    ready = true;
  })();
  return loading;
}

/** 物理引擎是否已经就绪,可以造 `Physics` 了。 */
export function isPhysicsReady(): boolean {
  return ready;
}

/** 一个刚体的只读状态,读进调用方给的对象,不分配。 */
export interface BodyState {
  x: number;
  y: number;
  z: number;
  /** 姿态四元数。 */
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  /** 线速度(米/秒,世界系)。 */
  vx: number;
  vy: number;
  vz: number;
  /** 角速度(弧度/秒,世界系)。 */
  wx: number;
  wy: number;
  wz: number;
}

export function createBodyState(): BodyState {
  return {
    x: 0, y: 0, z: 0,
    qx: 0, qy: 0, qz: 0, qw: 1,
    vx: 0, vy: 0, vz: 0,
    wx: 0, wy: 0, wz: 0,
  };
}

/** 车身的质量与惯量。按均质长方体算,真实车辆的偏航/侧倾惯量量级就在这附近。 */
export interface ChassisSpec {
  mass: number;
  /** 车身尺寸(米):宽 × 高 × 长,长边沿局部 +Z(车头方向)。 */
  width: number;
  height: number;
  length: number;
}

/*
 * 每帧路径上的临时量。Rapier 的 API 吃普通对象字面量,而这些调用每帧发生
 * 十几次(四个轮子各两三次施力),照着写 `{ x, y, z }` 就是每帧十几次分配。
 */
const vecA = { x: 0, y: 0, z: 0 };
const vecB = { x: 0, y: 0, z: 0 };
const turn = { x: 0, y: 0, z: 0, w: 1 };
const seen = createBodyState();

export class Physics {
  private readonly world: RapierWorld;
  private readonly bodies: RigidBody[] = [];
  private readonly hulls: Hull[] = [];

  constructor() {
    if (!ready) {
      throw new Error('造 Physics 之前必须 await initPhysics()');
    }
    // 真实重力。悬浮那版用的是 26 —— 那是反重力设定下为了压住载具编的数,
    // 真车必须用 9.81,否则轮胎载荷、载荷转移、悬挂行程全部对不上现实量级。
    this.world = new RAPIER.World({ x: 0, y: -VEHICLE.gravity, z: 0 });
    // 固定步长是确定性的前提,设在这里、只设一次。
    this.world.timestep = FIXED_DT;
  }

  /**
   * 造车身刚体。**地面接触不挂碰撞体** —— 轮子的接地靠 `Course.sample()`
   * 查询,那条路径保证了「物理查询的面 == 渲染出来的面」(见
   * `docs/HANDOFF.md` 第四节不变量 1),换成引擎的三角网碰撞体反而会引入
   * 两套面。这条不变量管的只是**地面**这一条查询路径。
   *
   * 车和车的接触也不挂,见 `carContact.ts`。质量和惯量显式给:惯量是手感的一部分,
   * 不该是几何体的副产物。
   */
  /**
   * 改车身质量(燃油烧掉之后车会变轻,见 `game/fuel.ts`)。
   *
   * **转动惯量必须跟着一起改**,不能只改质量:惯量是按质量 × 尺寸算的,
   * 只改质量会让车的转动响应和平动质量对不上 —— 表现是"车轻了但转起来还是
   * 那么沉",而且随着油量变化越来越离谱。
   */
  setChassisMass(body: RigidBody, spec: ChassisSpec, mass: number): void {
    setChassisMass(body, spec, mass);
  }

  createChassis(spec: ChassisSpec): RigidBody {
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        // 车永远在被驱动,让它睡着只会让第一帧输入丢失。
        .setCanSleep(false),
    );

    const { mass } = spec;
    setChassisMass(body, spec, mass);

    this.enlist(body, mass);
    return body;
  }

  /** 不受力、按给定位置走的车身:别的车撞上去是实的。安全车用。 */
  createEscort(): RigidBody {
    const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased());
    this.enlist(body, Infinity);
    return body;
  }

  private enlist(body: RigidBody, mass: number): void {
    const hull = createHull();
    hull.mass = mass;
    this.bodies.push(body);
    this.hulls.push(hull);
  }

  /** 这辆车挨撞的结果,`step()` 之后读。 */
  hullOf(body: RigidBody): Hull {
    const hull = this.hulls[this.bodies.indexOf(body)];
    if (hull === undefined) throw new Error('这个刚体不是车');
    return hull;
  }

  /** 车碰车:在引擎推进之前把这一步的冲量加上去。 */
  private collideCars(): void {
    const { bodies, hulls } = this;
    if (bodies.length < 2) return;
    for (let i = 0; i < bodies.length; i++) {
      const hull = hulls[i] as Hull;
      const s = this.read(bodies[i] as RigidBody, seen);
      hull.x = s.x; hull.y = s.y; hull.z = s.z;
      hull.qx = s.qx; hull.qy = s.qy; hull.qz = s.qz; hull.qw = s.qw;
      hull.vx = s.vx; hull.vy = s.vy; hull.vz = s.vz; hull.wy = s.wy;
      if (hull.mass !== Infinity) hull.mass = (bodies[i] as RigidBody).mass();
      outline(hull);
    }
    collide(hulls, FIXED_DT);
    for (let i = 0; i < bodies.length; i++) {
      const hull = hulls[i] as Hull;
      const size = Math.hypot(hull.jx, hull.jz);
      if (size === 0 || hull.mass === Infinity) continue;
      const body = bodies[i] as RigidBody;
      const low = hull.low / size;
      vecA.x = hull.jx; vecA.y = 0; vecA.z = hull.jz;
      body.applyImpulse(vecA, true);
      vecB.x = -low * hull.jz; vecB.y = hull.spin; vecB.z = low * hull.jx;
      body.applyTorqueImpulse(vecB, true);
    }
  }

  /** `jump`:瞬移过去(停着、刚倒完带),不当成这一步的位移。 */
  moveEscort(body: RigidBody, x: number, y: number, z: number, yaw: number, jump: boolean): void {
    vecA.x = x; vecA.y = y; vecA.z = z;
    turn.y = Math.sin(yaw / 2); turn.w = Math.cos(yaw / 2);
    if (jump) {
      body.setTranslation(vecA, true);
      body.setRotation(turn, true);
    }
    body.setNextKinematicTranslation(vecA);
    body.setNextKinematicRotation(turn);
  }

  /** 在世界点上施力(牛)。力只作用一步,每步都要重新施加。 */
  addForceAtPoint(
    body: RigidBody,
    fx: number, fy: number, fz: number,
    px: number, py: number, pz: number,
  ): void {
    vecA.x = fx; vecA.y = fy; vecA.z = fz;
    vecB.x = px; vecB.y = py; vecB.z = pz;
    body.addForceAtPoint(vecA, vecB, true);
  }

  /** 在刚体上施加力矩(牛·米,世界坐标系)。力矩只作用一步,每步重置。 */
  addTorque(body: RigidBody, tx: number, ty: number, tz: number): void {
    vecA.x = tx; vecA.y = ty; vecA.z = tz;
    body.addTorque(vecA, true);
  }

  /** 在世界点上施加冲量(牛·秒)。撞墙这种瞬时事件用它,不用力。 */
  applyImpulseAtPoint(
    body: RigidBody,
    ix: number, iy: number, iz: number,
    px: number, py: number, pz: number,
  ): void {
    vecA.x = ix; vecA.y = iy; vecA.z = iz;
    vecB.x = px; vecB.y = py; vecB.z = pz;
    body.applyImpulseAtPoint(vecA, vecB, true);
  }

  setTransform(
    body: RigidBody,
    x: number, y: number, z: number,
    qx: number, qy: number, qz: number, qw: number,
  ): void {
    vecA.x = x; vecA.y = y; vecA.z = z;
    body.setTranslation(vecA, true);
    body.setRotation({ x: qx, y: qy, z: qz, w: qw }, true);
  }

  moveTo(body: RigidBody, x: number, y: number, z: number): void {
    vecA.x = x; vecA.y = y; vecA.z = z;
    body.setTranslation(vecA, true);
  }

  /**
   * 摆回从 `read()` 读到过的那个姿态,尽量一位不差。
   *
   * 引擎收到四元数会先归一化,单精度下可能差最后一位 —— 倒带之后重开就从这一位慢慢走岔。
   * 归一化和长度无关、舍入和长度有关,所以换几个长度喂进去,找一个舍回原来的数。
   * 车翻滚时引擎自己算出来的四元数就不是单位长,那种找不到,差 1e-7 左右,只能认。
   */
  restoreTransform(
    body: RigidBody,
    x: number, y: number, z: number,
    qx: number, qy: number, qz: number, qw: number,
  ): void {
    this.setTransform(body, x, y, z, qx, qy, qz, qw);
    for (let k = 1; k <= 200; k++) {
      const r = body.rotation();
      if (r.x === qx && r.y === qy && r.z === qz && r.w === qw) return;
      const scale = 1 + k * 0.0037;
      body.setRotation({ x: qx * scale, y: qy * scale, z: qz * scale, w: qw * scale }, true);
    }
    body.setRotation({ x: qx, y: qy, z: qz, w: qw }, true);
  }

  setVelocity(
    body: RigidBody,
    vx: number, vy: number, vz: number,
    wx: number, wy: number, wz: number,
  ): void {
    vecA.x = vx; vecA.y = vy; vecA.z = vz;
    body.setLinvel(vecA, true);
    vecB.x = wx; vecB.y = wy; vecB.z = wz;
    body.setAngvel(vecB, true);
  }

  read(body: RigidBody, out: BodyState): BodyState {
    const t = body.translation();
    const r = body.rotation();
    const v = body.linvel();
    const w = body.angvel();
    out.x = t.x; out.y = t.y; out.z = t.z;
    out.qx = r.x; out.qy = r.y; out.qz = r.z; out.qw = r.w;
    out.vx = v.x; out.vy = v.y; out.vz = v.z;
    out.wx = w.x; out.wy = w.y; out.wz = w.z;
    return out;
  }

  /**
   * 清掉上一步累积的力和力矩。**每帧施力之前必须先调它。**
   *
   * Rapier 的 `addForce` / `addForceAtPoint` 是**持续力**:加进去之后会一直
   * 留在累加器里,`step()` 不会清。不清的话,这一帧的悬挂力叠在上一帧之上,
   * 几秒钟就指数爆炸 —— 实测忘了这一步时,车 30 秒飞到 1267 km/h、离地 −324 米。
   *
   * 症状很像「弹簧参数不稳定」,很容易被误导去调刚度和阻尼,那个方向是死路。
   */
  resetForces(body: RigidBody): void {
    body.resetForces(true);
    body.resetTorques(true);
  }

  /** 推进一个固定步。**dt 不是参数** —— 见类注释。 */
  step(): void {
    this.collideCars();
    this.world.step();
  }

  dispose(): void {
    this.world.free();
  }
}

/** 质量 + 转动惯量一起设。创建和后续改质量走同一条路,免得两处算法跑偏。 */
function setChassisMass(body: RigidBody, spec: ChassisSpec, mass: number): void {
  const { width, height, length } = spec;
  const k = mass / 12;
  body.setAdditionalMassProperties(
    mass,
    { x: 0, y: 0, z: 0 },
    {
      // 绕 X = 俯仰,绕 Y = 偏航,绕 Z = 侧倾。
      x: k * (height * height + length * length),
      y: k * (width * width + length * length),
      z: k * (width * width + height * height),
    },
    { x: 0, y: 0, z: 0, w: 1 },
    true,
  );
}
