import { clamp } from '../core/mathx';
import { Gearbox } from './gearbox';
import type { TyreKind } from './tyres';
import { CAR, LIMITED_TOP_SPEED, PIT_AI, RALLY_CAR, TIRE, VEHICLE } from './tuning';

/**
 * 一台车的整车参数。车架尺寸(轴距、轮距、外轮廓)各车相同,仍然直接读 `CAR`;
 * 这里只放换件会动的那些。
 */
export interface CarSpec {
  readonly mass: number;
  readonly driveTorque: number;
  readonly brakeTorque: number;
  readonly dragArea: number;
  readonly downforce: number;
  readonly suspensionRest: number;
  readonly suspensionTravel: number;
  readonly suspensionStiffness: number;
  readonly suspensionDamping: number;
  /** 长行程悬挂才有的三样,见 `RALLY_CAR`;公路车是 0、1、0。 */
  readonly springRise: number;
  readonly reboundRatio: number;
  readonly stopZone: number;
  readonly stopDamping: number;
  /** 干胎的抓地倍数。雨天光头胎反而更差,见 `compoundGrip()`。 */
  readonly grip: number;
  /** 砂石和土上抓地再乘几。公路胎是 1,砂石胎靠花纹块咬进去。 */
  readonly dirtGrip: number;
  readonly dirtRear: number;
  /** 前轮驱动时滑移最多到峰值的几倍。 */
  readonly frontSlipCap: number;
  /** 后轮分到几成驱动力,1 = 后驱。 */
  readonly rearBias: number;
  /** 电子限速(m/s)。 */
  readonly topSpeed: number;
}

/** 原厂配置就是 `CAR` 本身:手感是照这一套验收的,一位都不能差。 */
export const STOCK_SPEC: CarSpec = {
  mass: CAR.mass,
  driveTorque: CAR.driveTorque,
  brakeTorque: CAR.brakeTorque,
  dragArea: CAR.dragArea,
  downforce: CAR.downforce,
  suspensionRest: CAR.suspensionRest,
  suspensionTravel: CAR.suspensionTravel,
  suspensionStiffness: CAR.suspensionStiffness,
  suspensionDamping: CAR.suspensionDamping,
  springRise: 0,
  reboundRatio: 1,
  stopZone: 0,
  stopDamping: 0,
  grip: 1,
  dirtGrip: 1,
  dirtRear: 1,
  frontSlipCap: 9,
  rearBias: CAR.rearDriveBias,
  topSpeed: LIMITED_TOP_SPEED,
};

/** 拉力车:四驱、长行程软悬挂、砂石胎,数字见 `RALLY_CAR`。 */
export const RALLY_SPEC: CarSpec = { ...STOCK_SPEC, ...RALLY_CAR };

/** 停在平地上时悬挂的长度(安装点到接地点)。 */
export function rideLength(spec: CarSpec): number {
  return spec.suspensionRest - Math.min(spec.suspensionTravel, (spec.mass * VEHICLE.gravity) / 4 / spec.suspensionStiffness);
}

/** 软胎的好处随路面变湿消失,全湿时倒扣:花纹越少越排不了水。换上雨胎就和原厂一样。 */
export function compoundGrip(spec: CarSpec, kind: TyreKind, damp: number): number {
  if (kind === 'wet') return 1;
  return 1 + (spec.grip - 1) * (1 - 2 * clamp(damp / PIT_AI.wetFullDamp, 0, 1));
}

export interface Performance {
  /** 极速(km/h)。 */
  readonly topSpeed: number;
  /** 0–100 km/h(秒)。 */
  readonly sprint: number;
  /** 0–200 km/h(秒)。起步是抓地说了算,换发动机要看这一项。 */
  readonly pull: number;
  /** 100–0 km/h(米)。 */
  readonly braking: number;
  /** 100 km/h 时的侧向加速度(g)。 */
  readonly cornering: number;
}

/** 原厂车在真实物理里量出来的四个数。 */
const MEASURED: Performance = { topSpeed: 248, sprint: 3.6, pull: 11, braking: 32.6, cornering: 1.33 };

function downforceAt(spec: CarSpec, v: number): number {
  const sq = v * v;
  const knee = CAR.downforceKnee ** 2;
  return spec.downforce * (sq <= knee ? sq : knee + (sq - knee) * CAR.downforceTail);
}

/** 一条直线上的粗算:只用来看换件之后**变了几成**,绝对值以 `MEASURED` 为准。 */
function estimate(spec: CarSpec): Performance {
  const dt = 1 / 60;
  const mu = TIRE.mu0 * spec.grip;
  const { mass } = spec;
  const box = new Gearbox();
  let v = 0;
  let sprint = 0;
  let pull = 0;
  let accel = 0;
  for (let i = 0; i < 60 * 90; i++) {
    const drive = (box.update(v / CAR.wheelRadius, 1, dt) * spec.driveTorque) / CAR.wheelRadius;
    const rear = (mass * (VEHICLE.gravity + accel * 0.3) + downforceAt(spec, v)) / 2;
    const push = Math.min(drive, mu * rear) - spec.dragArea * v * v;
    accel = push / mass;
    v = Math.min(spec.topSpeed, v + accel * dt);
    if (sprint === 0 && v >= 100 / 3.6) sprint = i * dt;
    if (pull === 0 && v >= 200 / 3.6) pull = i * dt;
    if (v >= spec.topSpeed) break;
  }
  let braking = 0;
  for (let b = 100 / 3.6; b > 0; ) {
    const grip = mu * (mass * VEHICLE.gravity + downforceAt(spec, b));
    b -= ((Math.min(spec.brakeTorque / CAR.wheelRadius, grip) + spec.dragArea * b * b) / mass) * dt;
    braking += Math.max(0, b) * dt;
  }
  const cornering = mu * (VEHICLE.gravity + downforceAt(spec, 100 / 3.6) / mass);
  return { topSpeed: v, sprint, pull, braking, cornering };
}

let stock: Performance | null = null;

/** 车库里给人看的数。 */
export function performanceOf(spec: CarSpec): Performance {
  stock ??= estimate(STOCK_SPEC);
  const now = estimate(spec);
  const of = (key: keyof Performance): number => (MEASURED[key] * now[key]) / (stock as Performance)[key];
  return { topSpeed: of('topSpeed'), sprint: of('sprint'), pull: of('pull'), braking: of('braking'), cornering: of('cornering') };
}
