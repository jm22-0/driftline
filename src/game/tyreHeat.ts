import { clamp } from '../core/mathx';
import { CAR, TYRE_HEAT } from './tuning';

/**
 * 轮胎温度对抓地的缩放,1 = 窗口内。
 *
 * 窗口两侧都是线性下降,而且都是缓的:冷胎不是突然抓不住,热胎也不是突然
 * 滑走。窗口内恰好为 1,所以已验收的手感(它是在工作温度的胎上验的)逐位不变。
 */
export function tyreGripFactor(celsius: number): number {
  if (celsius < TYRE_HEAT.windowLoC) {
    const cold = clamp((TYRE_HEAT.windowLoC - celsius) / (TYRE_HEAT.windowLoC - TYRE_HEAT.stoneColdC), 0, 1);
    return 1 - TYRE_HEAT.coldGripLoss * cold;
  }
  if (celsius > TYRE_HEAT.windowHiC) {
    const hot = clamp((celsius - TYRE_HEAT.windowHiC) / (TYRE_HEAT.overheatC - TYRE_HEAT.windowHiC), 0, 1);
    return 1 - TYRE_HEAT.overheatGripLoss * hot;
  }
  return 1;
}

/**
 * 前后两条轴各一个胎温。
 *
 * 字段只有数字,`StateTape` 会自动记下它们,倒带和幽灵回放不需要额外写存取代码。
 * 每个固定步只做加减乘,不分配对象。
 */
export class TyreHeat {
  front: number = TYRE_HEAT.warmStartC;
  rear: number = TYRE_HEAT.warmStartC;
  /** 装着的这种胎,工作窗口比干胎高多少度(干胎 0,雨胎是负的)。跟着胎走,也要进磁带。 */
  windowShift = 0;

  /** 整车抓地缩放:两条轴的平均。μ 是整车一个数,分前后轮没有意义。 */
  get gripScale(): number {
    return (tyreGripFactor(this.dryFront) + tyreGripFactor(this.dryRear)) / 2;
  }

  /** 折算成干胎的胎温:曲线、仪表的冷热色只认干胎那一套窗口。 */
  get dryFront(): number {
    return this.front - this.windowShift;
  }

  get dryRear(): number {
    return this.rear - this.windowShift;
  }

  /** 装上另一种胎。胎温跟着窗口平移:暖过的胎还是暖过的,冷的还是冷的。 */
  suit(windowShift: number): void {
    const delta = windowShift - this.windowShift;
    this.windowShift = windowShift;
    this.front += delta;
    this.rear += delta;
  }

  /**
   * 每个固定步调一次。
   *
   * @param saturation 抓地饱和度 0..1。低于 `slipFreeSat` 不生热,甩尾(接近 1)才把胎烧起来。
   * @param brakeInput 刹车踩下程度 0..1。
   * @param trackC 赛道温度,冷却是向它回归。
   * @param damp 路面湿度 0..1,湿路面的水把胎温往下拉。
   */
  update(dt: number, saturation: number, speed: number, brakeInput: number, trackC: number, damp: number): void {
    const pace = clamp(speed / TYRE_HEAT.airRefSpeed, 0, 1);
    const slip = clamp((saturation - TYRE_HEAT.slipFreeSat) / (1 - TYRE_HEAT.slipFreeSat), 0, 1);
    const slipHeat = TYRE_HEAT.slipHeatGain * slip * pace;
    const brake = clamp(brakeInput, 0, 1) * pace * TYRE_HEAT.brakeHeatGain;
    const relax = TYRE_HEAT.relaxBase + TYRE_HEAT.relaxAir * pace + TYRE_HEAT.relaxWet * clamp(damp, 0, 1);

    const frontShare = CAR.frontBrakeBias;
    this.front = clamp(
      this.front + (slipHeat + brake * frontShare - relax * (this.front - trackC)) * dt,
      -50,
      250,
    );
    this.rear = clamp(
      this.rear + (slipHeat + brake * (1 - frontShare) - relax * (this.rear - trackC)) * dt,
      -50,
      250,
    );
  }

  /** 发车。有暖胎圈就是窗口中央,没有就是微凉(约 0.97)。 */
  startRace(warmed: boolean): void {
    const t = (warmed ? TYRE_HEAT.warmStartC : TYRE_HEAT.coolStartC) + this.windowShift;
    this.front = t;
    this.rear = t;
  }

  /** 进站换新胎:保温毯上的温度。 */
  fitFresh(): void {
    this.front = TYRE_HEAT.blanketC + this.windowShift;
    this.rear = this.front;
  }
}
