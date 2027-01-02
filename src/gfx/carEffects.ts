import { Group, type PerspectiveCamera, Vector3, Vector4 } from 'three';
import { clamp, smoothstep } from '../core/mathx';
import type { InputFrame } from '../core/input';
import { CAR, CAR_EFFECTS, DIRT_EFFECTS, EXTRAS, GEARBOX, REFERENCE_TOP_SPEED } from '../game/tuning';
import type { Vehicle, WheelView } from '../game/vehicle';
import { hash } from '../core/hash';
import { GROUND_Y } from './carShell';
import { type CarStyle, REAR } from './carStyles';
import { Clods, puddleAt, type Soil, trackMaterial } from './dirtTrail';
import { PuffField, SkidMarks, SparkField, createPuff } from './effectParticles';

/** 热浪最多同时画几处。 */
export const HAZE_SPOTS = 6;

const puff = createPuff();
const spot = new Vector3();
const push = new Vector3();
const ahead = new Vector3();
const left = new Vector3();
const seen = new Vector3();

/** 砂石赛段扬起来的土是什么颜色。 */
export function dirtTint(theme: string): readonly [number, number, number] {
  const { desert, volcanic, forest } = DIRT_EFFECTS.tint;
  return theme === '荒漠' ? desert : theme === '火山' ? volcanic : forest;
}

/** 特效只看车的这几样。真车之外,看录像时还有一份由姿态推出来的。 */
export interface EffectCar
  extends Pick<Vehicle, 'position' | 'orientation' | 'velocity' | 'groundSpeed' | 'inPit' | 'clearance' | 'hullSlide' | 'looseShare' | 'bumpSpeed' | 'railGive' | 'wallSoft' | 'wallFromLeft' | 'wallFromForward' | 'wallNormalSpeed' | 'wallTangentSpeed'> {
  readonly gearbox: { readonly gear: number; readonly rpm: number };
  readonly wheelViews: readonly Pick<WheelView, 'contact' | 'dusty' | 'grounded' | 'packed' | 'slide' | 'spin'>[];
}

/** 一辆车上一步的状态,看变化才知道什么时候升挡、收油。 */
interface Memory {
  gear: number;
  throttle: number;
  /** 还要接着喷几步火。 */
  flame: number;
  /** 歇多久才能再回火(秒)。 */
  rest: number;
  impact: number;
  readonly budget: Float32Array;
}

/**
 * 全场赛车的实时特效。每个固定步看一遍每辆车的物理状态,决定放什么。
 *
 * 随机数用计数器做散列,不碰世界的随机数序列:同一段输入放出来的特效逐帧相同。
 */
export class CarEffects {
  readonly group = new Group();
  readonly smoke = new PuffField(CAR_EFFECTS.puffs, false, 1.5);
  readonly flames = new PuffField(CAR_EFFECTS.flames, true, 6);
  readonly sparks = new SparkField(CAR_EFFECTS.sparks);
  readonly marks: SkidMarks;
  /** 砂石路上轮子掀起来的石子。赛道上没有。 */
  readonly stones: SparkField | null;
  /** 压水坑溅起来的水珠。只有雨里的砂石路有。 */
  readonly drops: SparkField | null;
  /** 翻出来的泥块。赛道上没有。 */
  readonly clods: Clods | null;
  /** 玩家的轮子这一步压进多深的水坑,0..1。给声音用。 */
  splash = 0;
  private readonly gravel: boolean;
  private readonly slurry: readonly [number, number, number];
  /** 热浪:屏幕上的 x、y(0..1)、半径(画面高的几分之几)、强度。强度 0 = 没有。 */
  readonly haze: readonly Vector4[] = Array.from({ length: HAZE_SPOTS }, () => new Vector4());

  private readonly memory: readonly Memory[];
  /** 玩家轮胎烟的颜色,`EXTRAS.smoke` 的第几档。 */
  ownSmoke = 0;
  private n = 0;

  constructor(
    private readonly styles: readonly CarStyle[],
    /** 扬起来的土的颜色(线性)。 */
    private readonly dust: readonly [number, number, number],
    private damp: number,
    sun: Vector3,
    /** 下着雨,水雾翻几倍。 */
    private spray = 1,
    /** 画面上有多湿(`setRain` 的那个数):水坑多大跟着它。 */
    private readonly soaked = 0,
    /** 整条路都是砂石:留的是车辙不是胎印,还往后掀石子。 */
    soil: Soil | null = null,
  ) {
    this.gravel = soil !== null;
    // 泥浆溅起来是薄薄一片,透着光,比路面亮得多。
    const [mr, mg, mb] = soil?.road ?? dust;
    this.slurry = [mr * 3.2, mg * 2.9, mb * 2.3];
    const raining = soil !== null && damp > CAR_EFFECTS.sprayDamp;
    this.smoke.lightFrom(sun);
    const [r, g, b] = dust;
    this.marks = soil === null
      ? new SkidMarks(styles.length * 4, CAR_EFFECTS.marks)
      : new SkidMarks(styles.length * 4, CAR_EFFECTS.marks, trackMaterial(soil, raining), {
          across: [[-1, 0], [-0.8, 1], [-0.56, 0.05], [0.56, 0.05], [0.8, 1], [1, 0]],
          height: DIRT_EFFECTS.berm[raining ? 1 : 0],
        });
    this.clods = soil === null ? null : new Clods(DIRT_EFFECTS.clods, soil, raining);
    this.drops = raining ? new SparkField(DIRT_EFFECTS.drops, [mr * 1.5, mg * 1.35, mb * 1.15]) : null;
    this.stones = this.gravel ? new SparkField(DIRT_EFFECTS.stones, [r * 0.72, g * 0.7, b * 0.68]) : null;
    this.memory = styles.map(() => ({ gear: 0, throttle: 0, flame: 0, rest: 0, impact: 0, budget: new Float32Array(4) }));
    this.group.name = 'car-effects';
    this.group.add(this.marks.mesh, this.smoke.points, this.flames.points, this.sparks.points);
    if (this.stones !== null) this.group.add(this.stones.points);
    if (this.clods !== null) this.group.add(this.clods.mesh);
    if (this.drops !== null) this.group.add(this.drops.points);
  }

  /** 半路变天:路有多湿、水雾翻几倍。 */
  setWet(damp: number, spray: number): void {
    this.damp = damp;
    this.spray = spray;
  }

  /** 第 0 辆是玩家,`cars`、`inputs` 和构造时的 `styles` 同序。离 `eye` 太远的车不算。 */
  update(dt: number, cars: readonly EffectCar[], inputs: readonly Readonly<InputFrame>[], eye = cars[0]?.position): void {
    if (eye === undefined) return;
    this.splash = 0;
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i] as EffectCar;
      const memory = this.memory[i];
      const input = inputs[i];
      if (memory === undefined || input === undefined) continue;
      ahead.set(0, 0, 1).applyQuaternion(car.orientation);
      left.set(1, 0, 0).applyQuaternion(car.orientation);
      const near = car.position.distanceTo(eye) < CAR_EFFECTS.range;
      this.tyres(dt, i, car, memory, near);
      if (near) {
        this.scrape(dt, car, memory);
        this.backfire(dt, i, car, input, memory);
      }
      memory.gear = car.gearbox.gear;
      memory.throttle = input.throttle;
    }
    this.smoke.step(dt);
    this.flames.step(dt);
    this.sparks.step(dt);
    this.stones?.step(dt);
    this.clods?.step(dt);
    this.drops?.step(dt);
  }

  private random(k: number): number {
    return hash(this.n, k);
  }

  private tyres(dt: number, index: number, car: EffectCar, memory: Memory, near: boolean): void {
    const speed = car.groundSpeed;
    const [smokeFrom, smokeFull] = CAR_EFFECTS.smokeSlide;
    const [markFrom, markFull] = CAR_EFFECTS.markSlide;
    for (let w = 0; w < 4; w++) {
      const wheel = car.wheelViews[w];
      if (wheel === undefined) continue;
      const at = wheel.contact;
      const paved = 1 - smoothstep(0.15, 0.5, wheel.dusty);
      const slide = wheel.grounded ? wheel.slide : 0;

      // 印子的宽度方向:顺着走的时候是轮轴,横着滑的时候仍然垂直于滑行方向,印子才不会细成一条线。
      const flat = Math.hypot(car.velocity.x, car.velocity.z);
      const sx = flat > 1 ? -car.velocity.z / flat : left.x;
      const sz = flat > 1 ? car.velocity.x / flat : left.z;
      const ink = this.gravel
        ? wheel.grounded && flat > 0.6
          ? DIRT_EFFECTS.rut + DIRT_EFFECTS.rutSlide * smoothstep(1, 6, slide)
          : 0
        : paved * smoothstep(markFrom, markFull, slide) * (car.inPit ? 0.4 : 1) * 0.62;
      this.marks.mark(index * 4 + w, at.x, at.y + 0.012, at.z, sx, sz, this.gravel ? (this.drops === null ? DIRT_EFFECTS.rutHalf : DIRT_EFFECTS.rutHalfWet) : 0.115, ink, 1 - wheel.packed);
      if (this.gravel && near && wheel.grounded) {
        this.throwStones(dt, index, car, w, slide);
        this.dig(dt, car, w, slide);
        this.wade(dt, index, car, w);
      }
      if (!near || !wheel.grounded) continue;

      const burn = paved * smoothstep(smokeFrom, smokeFull, slide);
      const dirt = speed > CAR_EFFECTS.dustSpeed || slide > 4 ? wheel.dusty * (this.gravel ? (this.damp > CAR_EFFECTS.sprayDamp ? 0 : DIRT_EFFECTS.dustShare) : 1) : 0;
      const wet = this.damp > CAR_EFFECTS.sprayDamp ? this.damp * (this.gravel ? DIRT_EFFECTS.mudSpray : this.spray * paved) * smoothstep(14, 45, speed) : 0;
      const rate =
        CAR_EFFECTS.smokeRate * burn + CAR_EFFECTS.dustRate * dirt * Math.min(1.6, Math.max(speed, slide) / 30) + CAR_EFFECTS.sprayRate * wet;
      memory.budget[w] = Math.min(3, (memory.budget[w] as number) + rate * dt);
      while ((memory.budget[w] as number) >= 1) {
        memory.budget[w] = (memory.budget[w] as number) - 1;
        this.n++;
        const pick = this.random(9) * rate;
        const kind = pick < CAR_EFFECTS.smokeRate * burn ? 0 : pick < rate - CAR_EFFECTS.sprayRate * wet ? 1 : 2;
        const drag = kind === 0 ? 0.32 : kind === 1 ? (this.gravel ? DIRT_EFFECTS.dustDrag : 0.42) : 0.6;
        puff.ground = at.y;
        puff.x = at.x + (this.random(1) - 0.5) * 0.24;
        puff.y = at.y + 0.1;
        puff.z = at.z + (this.random(2) - 0.5) * 0.24;
        puff.vx = car.velocity.x * drag + (this.random(3) - 0.5) * 1.8;
        puff.vy = 0.5 + this.random(4) * (kind === 2 ? 1.8 : 1.1);
        puff.vz = car.velocity.z * drag + (this.random(5) - 0.5) * 1.8;
        const vary = 0.85 + 0.3 * this.random(6);
        if (kind === 0) {
          puff.from = 0.32;
          puff.to = 2.3 + 2.2 * burn * vary;
          puff.life = 1.1 + 1.3 * burn * vary;
          puff.alpha = 0.2 + 0.36 * burn;
          const [r, g, b] = EXTRAS.smoke[index === 0 ? this.ownSmoke : 0] ?? EXTRAS.smoke[0];
          puff.r = r * vary;
          puff.g = g * vary;
          puff.b = b * vary;
          puff.rise = 0.5;
        } else if (kind === 1) {
          puff.from = 0.4;
          puff.to = 2.6 + 1.6 * vary;
          puff.life = 1.5 * vary;
          puff.alpha = 0.42;
          if (this.gravel) {
            const thick = 0.7 + 0.5 * smoothstep(1, 7, slide);
            puff.to = DIRT_EFFECTS.dustSize * vary * thick;
            puff.life = DIRT_EFFECTS.dustLife * vary;
            puff.alpha = DIRT_EFFECTS.dustAlpha * thick;
            puff.from = DIRT_EFFECTS.dustFrom;
            // 车尾的乱流把尘土往两边和上面卷。
            puff.vx += (this.random(21) - 0.5) * DIRT_EFFECTS.dustSpread;
            puff.vz += (this.random(22) - 0.5) * DIRT_EFFECTS.dustSpread;
            puff.vy += 1.3 * this.random(23);
          }
          puff.r = this.dust[0] * vary;
          puff.g = this.dust[1] * vary;
          puff.b = this.dust[2] * vary;
          puff.rise = this.gravel ? 0.28 : -0.5;
        } else {
          puff.from = 0.3;
          puff.to = 2.4 * vary;
          puff.life = 0.55 + 0.3 * vary;
          puff.alpha = 0.1 + 0.16 * this.damp;
          puff.r = 0.55;
          puff.g = 0.58;
          puff.b = 0.62;
          if (this.gravel) {
            // 泥水:颜色跟着土走,比尘土深得多。
            puff.r = this.dust[0] * 0.5;
            puff.g = this.dust[1] * 0.5;
            puff.b = this.dust[2] * 0.52;
            puff.alpha *= 1.3;
          }
          puff.rise = -1.2;
          if (!this.gravel && w >= 2) {
            // 后轮的水甩进车尾的乱流,悬成一道比车还高的雾墙,拖出去几十米;前轮的大半打在轮拱里。
            puff.vx = car.velocity.x * 0.42 + (this.random(3) - 0.5) * 2.4;
            puff.vz = car.velocity.z * 0.42 + (this.random(5) - 0.5) * 2.4;
            puff.vy = 0.7 + 2.3 * this.random(4);
            puff.from = 0.45;
            puff.to = 4.2 * vary;
            puff.life = 1.5 * vary;
            puff.alpha = 0.16 + 0.2 * this.damp;
            puff.rise = -0.25;
          }
        }
        this.smoke.emit(puff, this.random(7) * 6.283);
      }
    }
  }

  /** 刨土:空转或横滑时一片土成扇面甩出去,里面夹着泥块。 */
  private dig(dt: number, car: EffectCar, w: number, slide: number): void {
    const wheel = car.wheelViews[w];
    if (this.clods === null || wheel === undefined) return;
    const D = DIRT_EFFECTS;
    const soaked = this.damp > CAR_EFFECTS.sprayDamp;
    const at = wheel.contact;
    const over = wheel.spin * CAR.wheelRadius - car.velocity.dot(ahead);
    const share = smoothstep(D.roostSlide[0], D.roostSlide[1], slide);
    this.n++;
    const sheets = this.share(share * D.roostRate * dt, 50 + w);
    for (let i = 0; i < sheets; i++) {
      this.n++;
      const fling = clamp(over, -3, 16) * (0.35 + 0.5 * this.random(51));
      const vary = 0.75 + 0.5 * this.random(52);
      puff.ground = at.y;
      puff.x = at.x - ahead.x * 0.25;
      puff.y = at.y + 0.08;
      puff.z = at.z - ahead.z * 0.25;
      puff.vx = car.velocity.x * 0.62 - ahead.x * fling + (this.random(53) - 0.5) * 2.2;
      puff.vy = 1.2 + (1.2 + 2.6 * share) * this.random(54);
      puff.vz = car.velocity.z * 0.62 - ahead.z * fling + (this.random(55) - 0.5) * 2.2;
      puff.from = 0.22;
      puff.to = (soaked ? 1.1 : 1.7) * vary;
      puff.life = (soaked ? 0.42 : 0.6) * vary;
      puff.alpha = 0.55 + 0.35 * share;
      const dark = (soaked ? 0.3 : 0.62) * vary;
      puff.r = this.dust[0] * dark;
      puff.g = this.dust[1] * dark;
      puff.b = this.dust[2] * dark;
      puff.rise = -8;
      this.smoke.emit(puff, this.random(56) * 6.283);
    }
    const moving = Math.min(1, car.groundSpeed / 15);
    const wanted = Math.min(D.clodsMax, D.clodsRolling * moving + D.clodsPerSlide * Math.max(0, slide - 1)) * (soaked ? D.clodsWet : 1);
    const lumps = this.share(wanted * dt, 60 + w);
    for (let i = 0; i < lumps; i++) {
      this.n++;
      const fling = (1 + Math.max(0, over) * 0.6) * (0.4 + 0.8 * this.random(61));
      push.copy(car.velocity).multiplyScalar(0.5 + 0.35 * this.random(62)).addScaledVector(ahead, -fling).addScaledVector(left, (this.random(63) - 0.5) * (1.4 + slide * 0.4));
      this.clods.emit(
        at.x - ahead.x * 0.2 + (this.random(64) - 0.5) * 0.18,
        at.y + 0.06,
        at.z - ahead.z * 0.2 + (this.random(65) - 0.5) * 0.18,
        push.x,
        Math.max(0, car.velocity.y) + 1 + (1.6 + 0.35 * Math.min(8, slide)) * this.random(66),
        push.z,
        5 + 5 * this.random(67),
        D.clodSize[0] + (D.clodSize[1] - D.clodSize[0]) * this.random(68) ** 2.5,
        at.y,
      );
    }
  }

  /** 压过水坑:两边各掀起一片泥水,外加一把水点。 */
  private wade(dt: number, index: number, car: EffectCar, w: number): void {
    const wheel = car.wheelViews[w];
    if (this.drops === null || wheel === undefined) return;
    const D = DIRT_EFFECTS;
    const at = wheel.contact;
    const fast = smoothstep(3, 22, car.groundSpeed);
    const deep = puddleAt(at.x, at.z, this.soaked) * fast;
    if (index === 0) this.splash = Math.max(this.splash, deep);
    const sheets = this.share(deep * D.splashRate * dt, 70 + w);
    for (let i = 0; i < sheets; i++) {
      this.n++;
      // 左边的轮子主要往左溅。
      const side = (w % 2 === 0 ? 1 : -1) * (this.random(71) < 0.72 ? 1 : -1);
      const out = D.splashOut * (0.4 + 0.8 * this.random(72)) * (0.4 + 0.6 * fast);
      const up = D.splashUp * (0.35 + 0.65 * this.random(73)) * (0.4 + 0.6 * fast);
      const [x, z] = [at.x + left.x * side * 0.13, at.z + left.z * side * 0.13];
      puff.ground = at.y;
      puff.x = x;
      puff.y = at.y + 0.06;
      puff.z = z;
      puff.vx = car.velocity.x * 0.42 + left.x * side * out;
      puff.vy = up;
      puff.vz = car.velocity.z * 0.42 + left.z * side * out;
      puff.from = 0.18;
      puff.to = 0.95;
      puff.life = 0.45 + 0.3 * this.random(74);
      puff.alpha = 0.4 + 0.4 * deep;
      // 泥水:土色里掺天光。
      puff.r = this.slurry[0];
      puff.g = this.slurry[1];
      puff.b = this.slurry[2];
      puff.rise = -9;
      this.smoke.emit(puff, this.random(75) * 6.283);
      for (let k = 0; k < D.splashDrops; k++) {
        this.n++;
        this.drops.emit(x, at.y + 0.05, z, car.velocity.x * 0.5 + left.x * side * out * (0.6 + this.random(76)), up * (0.7 + 0.8 * this.random(77)), car.velocity.z * 0.5 + left.z * side * out * (0.6 + this.random(78)), 0.7, at.y, 0.002 + 0.007 * this.random(79) ** 3);
      }
    }
  }

  /** 平均每步 `wanted` 个,这一步放几个。 */
  private share(wanted: number, k: number): number {
    return Math.floor(wanted) + (this.random(k) < wanted % 1 ? 1 : 0);
  }

  /** 轮子往后掀石子:空转往正后方抛,横着滑就顺着滑的方向铲出去。 */
  private throwStones(dt: number, index: number, car: EffectCar, w: number, slide: number): void {
    const wheel = car.wheelViews[w];
    if (this.stones === null || wheel === undefined || car.groundSpeed + slide < 2) return;
    const rate = Math.min(DIRT_EFFECTS.stonesMax, DIRT_EFFECTS.stonesRolling * Math.min(1, car.groundSpeed / 15) + DIRT_EFFECTS.stonesPerSlide * slide);
    this.n++;
    const wanted = rate * dt;
    const count = Math.floor(wanted) + (this.random(40 + w + index * 4) < wanted % 1 ? 1 : 0);
    const at = wheel.contact;
    const forward = car.velocity.dot(ahead);
    const over = Math.max(0, wheel.spin * CAR.wheelRadius - forward);
    for (let i = 0; i < count; i++) {
      this.n++;
      const fling = (1.5 + over * 0.75) * (0.4 + 0.9 * this.random(11));
      const carry = 0.45 + 0.4 * this.random(12);
      push.copy(car.velocity).multiplyScalar(carry).addScaledVector(ahead, -fling).addScaledVector(left, (this.random(13) - 0.5) * (1.6 + slide * 0.35));
      const up = 0.8 + (1.4 + 0.45 * Math.min(8, slide)) * this.random(14);
      const big = this.random(15) ** 4;
      this.stones.emit(
        at.x + (this.random(16) - 0.5) * 0.2 - ahead.x * 0.15,
        at.y + 0.05,
        at.z + (this.random(17) - 0.5) * 0.2 - ahead.z * 0.15,
        push.x,
        Math.max(0, car.velocity.y) + up,
        push.z,
        0.5 + 0.7 * this.random(18),
        at.y,
        0.006 + 0.015 * big,
      );
    }
  }

  /** 蹭墙、撞墙、撞车。 */
  private scrape(dt: number, car: EffectCar, memory: Memory): void {
    const along = car.wallTangentSpeed;
    const hit = car.wallNormalSpeed;
    const bump = car.bumpSpeed;
    memory.impact = Math.max(0, memory.impact - dt);
    let sparks = 0;
    if (!car.wallSoft && along > 5) sparks += CAR_EFFECTS.sparksPerMetre * along * dt;
    const fresh = memory.impact === 0;
    if (fresh && !car.wallSoft && hit > 2) sparks += CAR_EFFECTS.sparksPerImpact * hit;
    if (car.hullSlide > 3 && car.looseShare < 0.5) sparks += CAR_EFFECTS.sparksPerMetre * car.hullSlide * dt;
    if (fresh && bump > 1.5) sparks += CAR_EFFECTS.sparksPerImpact * bump * 0.7;
    if (sparks <= 0 && !(fresh && hit > 3)) return;
    if (hit > 2 || bump > 1.5) memory.impact = 0.12;

    // 墙在哪边,火花就从哪边的车身上出来。
    const side = Math.sign(car.wallFromLeft) || (this.random(20) > 0.5 ? 1 : -1);
    const nose = clamp(car.wallFromForward, -1, 1);
    const count = Math.min(140, Math.floor(sparks) + (hash(this.n, 21) < sparks % 1 ? 1 : 0));
    const ground = car.position.y - car.clearance + 0.02;
    for (let i = 0; i < count; i++) {
      this.n++;
      const back = Math.abs(nose) > 0.6 ? Math.sign(nose) * CAR.bodyLength * 0.48 : (this.random(1) - 0.35) * CAR.bodyLength * 0.85;
      const out = Math.abs(nose) > 0.6 ? (this.random(2) - 0.5) * 1.6 : side * 0.93;
      spot.copy(car.position).addScaledVector(ahead, back).addScaledVector(left, out);
      // 从墙上弹开,往车后和上方散。
      push.copy(car.velocity).multiplyScalar(0.35 + 0.5 * this.random(3));
      push.addScaledVector(left, -side * (0.4 + 4.5 * this.random(4)));
      push.x += (this.random(5) - 0.5) * 4;
      push.z += (this.random(6) - 0.5) * 4;
      push.y += 0.4 + 4.6 * this.random(7) ** 2;
      this.sparks.emit(spot.x, ground + 0.12 + 0.5 * this.random(8), spot.z, push.x, push.y, push.z, 0.25 + 0.65 * this.random(9), ground);
    }
    // 混凝土被砸下来的灰;钢护栏只震下一点土。
    const powder = fresh && !car.wallSoft ? Math.min(10, Math.floor(hit * (car.railGive > 0 ? 0.3 : 0.9))) : 0;
    for (let i = 0; i < powder; i++) {
      this.n++;
      spot.copy(car.position).addScaledVector(ahead, nose * 1.8 + (this.random(1) - 0.5)).addScaledVector(left, side * 0.95 * (1 - Math.abs(nose) * 0.6));
      puff.ground = ground;
      puff.x = spot.x;
      puff.y = ground + 0.3 + 0.5 * this.random(2);
      puff.z = spot.z;
      puff.vx = car.velocity.x * 0.35 + (this.random(3) - 0.5) * 4;
      puff.vy = 0.6 + 1.6 * this.random(4);
      puff.vz = car.velocity.z * 0.35 + (this.random(5) - 0.5) * 4;
      puff.from = 0.4;
      puff.to = 2.8;
      puff.life = 1.1 + 0.6 * this.random(6);
      puff.alpha = 0.34;
      puff.r = puff.g = puff.b = 0.42;
      puff.rise = -0.6;
      this.smoke.emit(puff, this.random(7) * 6.283);
    }
  }

  /** 升挡断油、高转收油:没烧完的油在排气管口着一下。 */
  private backfire(dt: number, index: number, car: EffectCar, input: Readonly<InputFrame>, memory: Memory): void {
    const { gear, rpm } = car.gearbox;
    memory.rest = Math.max(0, memory.rest - dt);
    const revs = rpm / GEARBOX.redlineRpm;
    if (memory.rest === 0 && car.groundSpeed > 6) {
      const upshift = gear > memory.gear && input.throttle > 0.6;
      const lift = memory.throttle > 0.6 && input.throttle < 0.2 && revs > CAR_EFFECTS.backfireRevs;
      if (upshift || lift) {
        this.n++;
        if (lift || this.random(1) < CAR_EFFECTS.backfireShift) memory.flame = lift ? 11 : 6;
        memory.rest = 0.3;
      }
    }
    if (memory.flame <= 0) return;
    memory.flame--;
    // 收油时是「噼啪」几下,不是一直喷。
    if (memory.flame % 4 === 1) return;
    const pipes = (this.styles[index] as CarStyle).exhaust;
    for (const x of pipes.x) {
      for (let i = 0; i < 3; i++) {
        this.n++;
        spot.set(x, pipes.height + GROUND_Y, REAR - 0.08 - 0.16 * i).applyQuaternion(car.orientation).add(car.position);
        puff.x = spot.x;
        puff.y = spot.y;
        puff.z = spot.z;
        puff.ground = car.position.y - car.clearance;
        const jet = 2.5 + 4 * this.random(1);
        puff.vx = car.velocity.x - ahead.x * jet;
        puff.vy = car.velocity.y - ahead.y * jet + 0.3;
        puff.vz = car.velocity.z - ahead.z * jet;
        const halo = i === 2;
        puff.from = halo ? 0.9 : 0.2;
        puff.to = halo ? 1.6 : 0.55 + 0.4 * this.random(2);
        puff.life = 0.06 + 0.06 * this.random(3);
        puff.alpha = 0.95;
        // 管口蓝白,往外橙黄,最外面是照亮四周的一圈微光。
        puff.r = halo ? 0.45 : i === 0 ? 3.2 : 9;
        puff.g = halo ? 0.15 : i === 0 ? 4.2 : 3.4;
        puff.b = halo ? 0.03 : i === 0 ? 8 : 0.7;
        puff.rise = 1;
        this.flames.emit(puff, this.random(4) * 6.283);
      }
    }
  }

  /** 倒带改写了粒子和胎印之后重新上传。 */
  refresh(): void {
    this.smoke.refresh();
    this.flames.refresh();
    this.sparks.refresh();
    this.stones?.refresh();
    this.drops?.refresh();
    this.marks.wipe();
  }

  present(alpha: number, dt: number, eyeVelocity: Vector3): void {
    const lead = (alpha - 1) * dt;
    this.smoke.present(lead);
    this.flames.present(lead);
    this.sparks.present(lead, eyeVelocity);
    this.stones?.present(lead, eyeVelocity);
    this.clods?.present(lead);
    this.drops?.present(lead, eyeVelocity);
  }

  /** 排气口后面那团热空气在画面上的位置,给后处理用。要在相机摆好之后调。 */
  locateHaze(camera: PerspectiveCamera, crafts: readonly { readonly group: Group }[], cars: readonly Vehicle[]): void {
    let used = 0;
    camera.updateMatrixWorld();
    for (let i = 0; i < crafts.length && used < HAZE_SPOTS; i++) {
      const pose = crafts[i]?.group;
      const car = cars[i];
      const style = this.styles[i];
      if (pose === undefined || car === undefined || style === undefined) continue;
      ahead.set(0, 0, 1).applyQuaternion(pose.quaternion);
      const pipes = style.exhaust;
      spot.set((Math.min(...pipes.x) + Math.max(...pipes.x)) / 2, pipes.height + GROUND_Y + 0.12, REAR - 0.35).applyQuaternion(pose.quaternion).add(pose.position);
      seen.copy(spot).sub(camera.position);
      const far = seen.length();
      // 只有从车后面看才没有车身挡着。
      const behind = seen.dot(ahead) / Math.max(far, 0.01);
      if (far > 45 || behind < 0.2) continue;
      spot.project(camera);
      if (spot.z > 1 || Math.abs(spot.x) > 1.1 || Math.abs(spot.y) > 1.1) continue;
      const revs = car.gearbox.rpm / GEARBOX.redlineRpm;
      const calm = 1 - 0.65 * clamp(car.groundSpeed / REFERENCE_TOP_SPEED, 0, 1);
      const size = 0.5 / (Math.tan((camera.fov * Math.PI) / 360) * far);
      const strength = (0.35 + 0.65 * revs) * calm * smoothstep(0.2, 0.6, behind) * (1 - smoothstep(25, 45, far));
      this.haze[used++]?.set(spot.x * 0.5 + 0.5, spot.y * 0.5 + 0.5, size, strength);
    }
    for (; used < HAZE_SPOTS; used++) this.haze[used]?.setW(0);
  }

  clear(): void {
    this.smoke.clear();
    this.flames.clear();
    this.sparks.clear();
    this.stones?.clear();
    this.clods?.clear();
    this.drops?.clear();
    this.marks.clear();
    for (const m of this.memory) {
      m.flame = 0;
      m.rest = 0;
      m.gear = 0;
      m.throttle = 0;
      m.impact = 0;
      m.budget.fill(0);
    }
  }
}

/** 刹车盘现在红到几成。 */
export function brakeGlow(car: Vehicle): number {
  const [from, full] = CAR_EFFECTS.brakeGlow;
  return smoothstep(from, full, car.condition.brakeHeat);
}
