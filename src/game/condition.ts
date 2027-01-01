import { clamp, smoothstep } from '../core/mathx';
import { CONDITION } from './tuning';

/** 车身四个方向各自的损伤,0..1。左右是**驾驶员的**左右,局部 +X 是左。 */
export interface DamageZones {
  front: number;
  rear: number;
  left: number;
  right: number;
  /** 车顶和座舱:只有翻车才伤得到。没有就是没伤。 */
  roof?: number;
}

/**
 * 车况:轮胎磨损、刹车热衰、碰撞损伤。
 *
 * ## 为什么三样都从 0 开始
 *
 * 它们是**累积量**,一局开始时全是 0,三个缩放系数全是 1 —— 所以加这套系统
 * 之前和之后,第一圈的车逐位一样。CLAUDE.md 里已验收的手感(峰值侧向
 * 1.3~1.6 g、甩尾稳态侧滑角)是在新胎冷刹的车上验的,那条基线不受影响,
 * 衰减是随着比赛推进才出现的。
 *
 * ## 磨损速率跟滑移功率走,不跟时间走
 *
 * 真实轮胎不是按秒磨的,是按「滑着走了多少」磨的。这里用
 * `抓地饱和度 × 车速` 当滑移功率的代理:贴着极限开磨得快,顺顺当当开磨得
 * 慢。这也是真实轮胎管理的核心 —— 会开的人能让胎多撑几圈,而不是所有人
 * 一样掉。
 *
 * ## 损伤分四个区
 *
 * 一个标量说不出「哪儿坏了」:车尾伤的是发动机、车头伤的是散热器,只撞坏
 * 一侧车会跑偏。外观和 HUD 也要靠分区画。总损伤 `damage` 由四个区推出来,
 * 不单独存,免得两份状态对不上。
 *
 * ## 只能进站修
 *
 * `Vehicle.reset()`(出界回收)**不清车况**:把车扶回赛道是回收,不是修车。
 * 进站调 `repair()`,一局结束重开由 `World.spawnAtStart()` 显式调 `reset()`。
 */
export class CarCondition {
  /** 轮胎磨损 0..1。1 = 磨到底。 */
  tireWear = 0;
  /** 刹车温度 0..1。1 = 热到底。 */
  brakeHeat = 0;
  /** 分区损伤。外观、HUD 和性能损失都读它。 */
  readonly zones: Required<DamageZones> = { front: 0, rear: 0, left: 0, right: 0, roof: 0 };

  /**
   * 每个区**撞在哪儿**,−1..1:车头车尾是左右(正 = 左),两侧是前后(正 = 前)。
   * 只给外观用(凹坑的位置、先掉哪个零件),不影响性能。
   */
  readonly spots: Required<DamageZones> = { front: 0, rear: 0, left: 0, right: 0, roof: 0 };

  /**
   * 车体总损伤 0..1。
   *
   * 不取平均:一个区撞烂了,另外三个好着,平均下来只有 0.25,读数和进站
   * 门槛都会说「没什么事」。所以最重的那个区占一半,四区平均占另一半。
   */
  get damage(): number {
    const { front, rear, left, right } = this.zones;
    const worst = Math.max(front, rear, left, right, this.zones.roof);
    const mean = (front + rear + left + right) / 4;
    return CONDITION.damagePeakWeight * worst + (1 - CONDITION.damagePeakWeight) * mean;
  }

  /** 侧向抓地缩放,1 = 新胎。 */
  get tireGripScale(): number {
    return 1 - CONDITION.tireGripLoss * this.tireWear;
  }

  /** 制动力缩放,1 = 冷刹。 */
  get brakeScale(): number {
    return 1 - CONDITION.brakeFadeLoss * this.brakeHeat;
  }

  /** 驱动力缩放,1 = 完好。 */
  get powerScale(): number {
    const { front, rear } = this.zones;
    const hurt = Math.min(1, rear + CONDITION.damagePowerFrontWeight * front);
    return 1 - CONDITION.damagePowerLoss * hurt;
  }

  /**
   * 这个车速(m/s)以上开始收油,完好时是无穷大。
   *
   * 只缩小力矩是掉不了极速的:这台车的极速卡在轮速上限上,力矩富余很多,
   * 实测动力掉 60% 极速几乎不动。按 P ∝ v³ 把可达车速一起折下来。
   */
  get topSpeed(): number {
    const power = this.powerScale;
    return power < 1 ? CONDITION.damageTopSpeedRef * Math.cbrt(power) : Number.POSITIVE_INFINITY;
  }

  /** 气动阻力缩放,1 = 完好。车壳变形后气流不再贴着走。 */
  get aeroDragScale(): number {
    return 1 + (CONDITION.damageDragGain * (this.zones.front + this.zones.rear)) / 2;
  }

  /** 下压力缩放,1 = 完好。掉的是前唇和尾翼。 */
  get downforceScale(): number {
    return 1 - (CONDITION.damageDownforceLoss * (this.zones.front + this.zones.rear)) / 2;
  }

  /**
   * 车身撞歪带来的前轮固定偏角(弧度,正 = 左),朝受损更重的那一侧。
   * 左右对称地坏不跑偏;车头一起坏(转向拉杆在那儿)偏得更多。
   */
  get steerPull(): number {
    const { front, left, right } = this.zones;
    const share = CONDITION.damagePullSideShare;
    return CONDITION.damageSteerPull * (left - right) * (share + (1 - share) * front);
  }

  /** 每个固定步调一次。 */
  update(
    dt: number,
    gripSaturation: number,
    speed: number,
    brakeInput: number,
    wearScale = 1,
  ): void {
    const slipPower =
      clamp(gripSaturation, 0, 1) * clamp(speed / CONDITION.tireWearRefSpeed, 0, 1);
    // `wearScale` 是路面过热带来的加速磨损(见 `weather.ts`)。默认 1,所以
    // 不传的调用点行为逐位不变。
    this.tireWear = clamp(this.tireWear + CONDITION.tireWearRate * wearScale * slipPower * dt, 0, 1);

    const heating =
      clamp(brakeInput, 0, 1) * clamp(speed / CONDITION.brakeHeatRefSpeed, 0, 1);
    this.brakeHeat = clamp(
      this.brakeHeat + (CONDITION.brakeHeatRate * heating - CONDITION.brakeCoolRate) * dt,
      0,
      1,
    );
  }

  /**
   * 撞了一下。
   *
   * @param speed 这一下让车吃掉的速度(m/s):撞墙是法向撞击速度,车撞车是速度突变量。
   * @param dirForward 撞击**来自**哪边,车身坐标系里的前向分量(负 = 后面)。
   * @param dirLeft 同上,左向分量(负 = 右边)。两个分量不要求归一化。
   * @param scale 被撞物的软硬折扣,混凝土和别的车是 1。
   * @param end 顶在车身的哪儿,−1(车尾)..1(车头)。斜着撞墙时墙在侧面,先碰上的却是车角。
   *
   * 每个物理步都会调到,这里不分配对象。
   */
  addImpact(speed: number, dirForward: number, dirLeft: number, scale = 1, end = 0): void {
    const lengthSq = dirForward * dirForward + dirLeft * dirLeft;
    if (!(speed >= CONDITION.damageMinSpeed) || !(lengthSq > 0)) {
      return;
    }
    const severity =
      scale * clamp(speed / CONDITION.damageRefSpeed, 0, 1) ** CONDITION.damageExponent;
    // 按分量平方分:两份加起来恰好是一整下,斜着撞不会比正着撞多坏。
    const nose = (severity * dirForward * dirForward) / lengthSq;
    const flank = (severity * dirLeft * dirLeft) / lengthSq;
    // 顶在车角上:大灯、翼子板、保险杠和侧面分着吃,最多平分;而且整车的劲压在一小块上,坏得更重。
    const cornered = smoothstep(0.6, 0.85, Math.abs(end));
    const corner = cornered * clamp((flank - nose) / 2, 0, flank * CONDITION.damageCornerShare);
    const worse = 1 + (CONDITION.damageCornerGain * cornered * 2 * Math.min(nose + corner, flank - corner)) / (severity || 1);
    const along = (nose + corner) * worse;
    const across = (flank - corner) * worse;
    const length = Math.sqrt(lengthSq);
    // 墙和车头成角度时先碰到的是那个角:法向偏左多少,落点就偏左多少。
    this.hurt((corner > 0 ? end : dirForward) > 0 ? 'front' : 'rear', along, clamp((dirLeft / length) * 1.5, -1, 1));
    this.hurt(dirLeft > 0 ? 'left' : 'right', across, clamp((dirForward / length) * 1.5, -1, 1));
  }

  /**
   * 翻着的时候一个外壳点在地上砸、磨掉的功(焦耳)。`dirForward`、`dirLeft`:那个点在车身的哪儿,−1..1。
   * 车顶另算一区;门槛、腰线算到那一侧和那一头。
   */
  crush(joules: number, dirForward: number, dirLeft: number, top: boolean): void {
    if (!(joules > 0)) return;
    if (top) {
      this.hurt('roof', joules / CONDITION.roofEnergy, clamp(dirLeft * 1.6, -1, 1));
      return;
    }
    const amount = joules / CONDITION.hullEnergy;
    this.hurt(dirLeft > 0 ? 'left' : 'right', amount, clamp(dirForward, -1, 1));
    // 滚起来刮到的是车头车尾的角,力气比侧面小。
    this.hurt(dirForward > 0 ? 'front' : 'rear', amount * CONDITION.hullEndShare, clamp(dirLeft * 1.6, -1, 1));
  }

  /** 撞坏的程度乘几,「损伤」设置。 */
  damageScale = 1;

  private hurt(zone: keyof DamageZones, raw: number, spot: number): void {
    const amount = raw * this.damageScale;
    const before = this.zones[zone];
    const after = Math.min(1, before + amount);
    if (after === before) return;
    // 按轻重加权:后来的一下轻蹭不会把旧的大坑挪走。
    this.spots[zone] += (spot - this.spots[zone]) * ((after - before) / after);
    this.zones[zone] = after;
  }

  /** 修好车身。轮胎和刹车不归这里管。 */
  repair(): void {
    this.zones.front = 0;
    this.zones.rear = 0;
    this.zones.left = 0;
    this.zones.right = 0;
    this.spots.front = 0;
    this.spots.rear = 0;
    this.spots.left = 0;
    this.spots.right = 0;
    this.zones.roof = 0;
    this.spots.roof = 0;
  }

  /** 换新车。只在一局开始时调,出界回收不调。 */
  reset(): void {
    this.tireWear = 0;
    this.brakeHeat = 0;
    this.repair();
  }
}
