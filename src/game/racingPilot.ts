import { FIXED_DT } from '../core/loop';
import { clamp, lerp, normalize01 } from '../core/mathx';
import type { InputFrame } from '../core/input';
import { type Temperament, lapseChance, temperamentOf, toss } from './temperament';
import { CAR, RACECRAFT, RACING_AI, SAFETY_CAR, TEMPERAMENT } from './tuning';
import { type RacingLine, cornerSpeed, habitLine, parallelCurvature, racingLine } from './racingLine';
import type { TrackLayout } from './trackLayout';
import type { Vehicle } from './vehicle';

/**
 * 能当对手开的竞速 AI(M7)。
 *
 * ## 和 `Autopilot` 的关系:替换,不是改造
 *
 * `Autopilot` 是 M2 留下的**验收工具**,它自己的类注释写着「不是游戏内容」。
 * 实测把它当对手用,五条精选赛道单圈比目标时间慢 56~74%,**满油门占比只有
 * 5%** —— 人类反馈「AI 车太垃圾了,特别慢也不聪明」,这个数字就是原因。
 *
 * 但 `Autopilot` 一个字都没动:截图回归的既有基线(包括那条曾经红过的转向
 * 测试)全靠它逐帧稳定,改它等于把整套视觉基线一起动了。这里另起一个类。
 *
 * ## 为什么慢:二值化的油门
 *
 * `Autopilot` 的逻辑是「前方是弯 → 油门归零 + 空气刹拉满」,而它判定「是弯」
 * 的阈值很低,于是整圈几乎都在滑行。它从来不问「这个弯到底能多快过」。
 *
 * ## 这里怎么做:先算弯速,再反解刹车点
 *
 * 三步,都是实车赛道工程里的标准做法:
 *
 * 1. **弯速上限**:由走线的曲率反解,算上下压力(`cornerSpeed()`)。
 * 2. **刹车点**:朝前扫 `scanDistance` 米,对每个采样点 j 算「要在 j 点降到
 *    `v_j`,现在最多能有多快」——`√(v_j² + 2·a_brake·d)`,取所有 j 的最小值。
 *    这一步是「提前减速」的全部内容:不需要判断"是不是弯",直接得到当前
 *    允许的最高速度。
 * 3. **油门/刹车**:离目标差多少就踩多深,中间留一条滑行带。
 *
 * 走线是整圈曲率最小的那条(外 → 内 → 外),见 `racingLine.ts`。
 *
 * ## 旁边有车
 *
 * 前方近距离有横向也近的车:瞄它旁边空间大的一侧、收油,并按刹车预算限速
 * 保证追不上它(见 `passingLine()` / `blockerSpeedCap()`)。超车靠速度差自然
 * 发生。
 *
 * ## 各人的脾气
 *
 * 给了车手号的对手还会守内线、偶尔刹晚或者出弯丢油门,轻重看 `temperament.ts`。没给的
 * (测试里单跑的)是一台不犯错的机器。
 */
export class RacingPilot {
  private readonly layout: TrackLayout;
  private readonly line: RacingLine;
  /**
   * 难度系数,同时缩放弯速上限与刹车能力。默认值的标定数据见
   * `RACING_AI.defaultAggression` 的注释——1.0 跑得完而且比目标时间快两成,
   * 压到 0.7 纯粹是为了让对手可赢。
   */
  private readonly aggression: number;

  /** `driver` 是第几号车手,各有各的走线;不给就照着最快的那条跑。 */
  constructor(
    layout: TrackLayout,
    aggression: number = RACING_AI.defaultAggression,
    driver: number | null = null,
    /** 这一场的运气:同一个车手每场在不同的弯犯错。 */
    private readonly luck = 0,
  ) {
    this.driver = driver ?? 0;
    this.temper = driver === null ? null : temperamentOf(driver);
    this.layout = layout;
    this.line = driver === null ? racingLine(layout) : habitLine(layout, driver);
    this.aggression = clamp(aggression, 0.3, 2);
    const lean = (this.temper?.corners ?? 0.5) * 2 - 1;
    this.cornering = this.aggression * (1 + lean * TEMPERAMENT.cornerSpread);
    this.braking = this.aggression * (1 - lean * TEMPERAMENT.brakeSpread);
  }

  private readonly driver: number;
  private readonly temper: Temperament | null;
  /** 弯速和刹车各自的系数,车手没有脾气时就等于 `aggression`。 */
  private readonly cornering: number;
  private readonly braking: number;
  /** 正在守的那一侧(瞄点偏移的正负,0 = 没在守)。一条直道只守一次,不来回变线。 */
  private guardSide = 0;
  /** 判过几次犯错;多久之后再判;刹晚、丢油门各还剩几步。 */
  private corners = 0;
  private lapseRest = 0;
  private lateSteps = 0;
  private liftSteps = 0;
  /** 跑大还剩几步、往哪一侧甩(瞄点偏移的正负)。 */
  private wideSteps = 0;
  private wideSide = 0;
  /** 放弃超车之后这几步内不再抽头,免得在刹车区里一进一出。 */
  private abortSteps = 0;

  /** 正在超哪辆、从它哪一侧(瞄点偏移的正负,0 = 没在超)。 */
  private passing: Vehicle | null = null;
  private passSide = 0;
  /**
   * 排着队走(安全车、暖胎圈):最多开多快、瞄哪条横线(NaN = 照走线)。null = 正常比赛。
   * 排队时不超车、不守线、不犯错,只有前车停在路上才绕过去。
   */
  escort: { cap: number; offset: number } | null = null;

  /** 起步守的那条道(瞄点偏移,米),和还守几步。 */
  private launchOffset = 0;
  private launchSteps = 0;
  /** 还要倒几步,给停着的车让出地方。 */
  private roomSteps = 0;
  /** 前面停着的车、从它哪一侧过(瞄点偏移的正负)、它被撞动之后还记它几步。 */
  private hazard: Vehicle | null = null;
  private hazardSide = 0;
  private hazardSteps = 0;
  /** 瞄点现在离走线多远(米)。 */
  private sway = 0;

  /**
   * 摆上发车格之后调一次:先守住自己那条道,跑起来再去抢线。
   *
   * 不守的话所有车一起步就往走线上并、互相换边超车,方向打死,前轮的抓地全耗在
   * 转向上:头两秒只走 8 米,直线起步的车走 14 米,后面的车一头扎进来。
   */
  launch(vehicle: Vehicle): void {
    this.launchOffset = -vehicle.lateral;
    this.launchSteps = Math.round(RACING_AI.launchTime / FIXED_DT);
    this.passing = null;
    this.passSide = 0;
    this.roomSteps = 0;
    this.hazard = null;
    this.sway = 0;
    this.guardSide = 0;
    this.lapseRest = 0;
    this.lateSteps = 0;
    this.liftSteps = 0;
    this.wideSteps = 0;
    this.abortSteps = 0;
  }

  drive(vehicle: Vehicle, out: InputFrame, rivals: readonly Vehicle[] = []): void {
    const { samples, spacing } = this.layout;
    const count = samples.length;
    if (count === 0) {
      out.throttle = 0;
      return;
    }

    const here = ((Math.floor(vehicle.arc / spacing) % count) + count) % count;
    const speed = vehicle.groundSpeed;

    /*
     * 弯速/刹车预算要跟着**当前**轮胎与刹车状况缩放,不能按新车算。
     *
     * 实测:胎磨到六成(抓地掉 10%)之后,还按新胎的预算开,第 3 圈单圈从
     * 58.9s 掉到 77.3s —— 不是"慢了 10%",是一路滑出赛道再修正。真实车手
     * 感觉到胎不行了会自己收着开,这里把同一件事显式建模。
     */
    // 用整车的总抓地缩放,不是只看磨损 —— 它还含路面温度与湿度(见
    // `Vehicle.gripScale` 的注释)。
    const grip = vehicle.planGrip;
    let brakeAccel = RACING_AI.brakeAccel * this.braking * grip * vehicle.condition.brakeScale;
    const range = RACING_AI.rivalAheadDistance + (speed * speed) / (2 * brakeAccel);
    const launching = this.launchSteps > 0 && speed < RACING_AI.launchSpeed;
    this.launchSteps = launching ? this.launchSteps - 1 : 0;
    const blocker = this.findBlocker(vehicle, rivals, range);
    const blockerAhead =
      blocker === null ? 0 : this.arcAhead(vehicle, blocker, this.layout.totalLength);

    // ── 1. 瞄哪儿:沿走线,前面有车就瞄它旁边 ──
    // 前视点走 `aheadIndex()`,不在这儿再算一遍 —— 测试断言 `aimOffset()` 时
    // 用的是同一个口径,两边各算一份迟早会漂开。
    let aheadIdx = this.aheadIndex(vehicle);
    if (!launching && blocker !== null && blockerAhead > 0 && this.canPass(vehicle, blocker, blockerAhead)) {
      /*
       * 挡路车比前视点还近时,瞄点改到**挡路车旁边**。纯追踪的前视距离在
       * 低速下也有 14 米:离前车只剩 8 米时照着 16 米外的点打方向,横向挪得
       * 不够,车角直接蹭上去 —— 实测爬行速度下每个 seed 撞停着的车 1~5 次。
       * 瞄它旁边,转向角自然跟着距离变大。
       */
      const blockerIdx = (((Math.round(blocker.arc / spacing) + 1) % count) + count) % count;
      const toBlocker = (blockerIdx - here + count) % count;
      const toAhead = (aheadIdx - here + count) % count;
      if (toBlocker < toAhead) {
        aheadIdx = blockerIdx;
      }
    }
    let offset = launching
      ? this.launchOffset
      : this.leaveRoom(vehicle, rivals, this.aimOffset(vehicle, rivals, aheadIdx, blocker));
    let committed = !launching && blocker !== null && this.canPass(vehicle, blocker, blockerAhead);
    if (committed && blocker !== null && Math.abs(offset + blocker.lateral) < RACING_AI.rivalLateralGap) {
      // 选中的那一侧已经有别的车了。换另一侧;两侧都没空就老实跟着,别往中间扎。
      const theirs = -blocker.lateral;
      const away = theirs + Math.sign(theirs - offset || 1) * RACING_AI.rivalPassGap;
      const other = this.leaveRoom(vehicle, rivals, clamp(away, -this.lineRoom, this.lineRoom));
      committed = Math.abs(other - theirs) >= RACING_AI.rivalLateralGap;
      offset = committed ? other : this.leaveRoom(vehicle, rivals, -vehicle.lateral);
    }
    this.passSide = committed && blocker !== null ? Math.sign(offset + blocker.lateral) : 0;
    this.passing = committed ? blocker : null;

    // 到刹车区还没探进去就收回来:从车屁股后面硬插进弯只会撞上。
    if (this.abortSteps > 0) this.abortSteps--;
    if (committed && blocker !== null && this.escort === null && (this.abortSteps > 0 || this.noRoomToPass(vehicle, blocker, blockerAhead))) {
      if (this.abortSteps === 0) this.abortSteps = Math.round(RACECRAFT.abortHold / FIXED_DT);
      committed = false;
      offset = this.leaveRoom(vehicle, rivals, clamp(this.line.offset[aheadIdx] ?? 0, -this.lineRoom, this.lineRoom));
      this.passSide = 0;
      this.passing = null;
    }

    const chaser = this.temper === null || launching ? null : this.chaser(vehicle, rivals);
    if (this.escort !== null && !committed) offset = this.leaveRoom(vehicle, rivals, Number.isNaN(this.escort.offset) ? offset : this.escort.offset);
    else if (!committed) offset = this.leaveRoom(vehicle, rivals, this.guard(vehicle, chaser, rivals, here, offset));
    else if (this.temper !== null) brakeAccel *= lerp(TEMPERAMENT.boldBrake[0], TEMPERAMENT.boldBrake[1], this.temper.bold);
    if (this.temper !== null && this.escort === null && this.holdsInside(vehicle, rivals)) brakeAccel *= RACECRAFT.insideBrake;
    if (this.wideSteps > 0) {
      this.wideSteps--;
      if (!committed) offset = this.leaveRoom(vehicle, rivals, clamp(offset + this.wideSide * RACECRAFT.wideShift, -this.lineRoom, this.lineRoom));
    }

    // 停着的车不会让,守线、抢线、给旁边留地方都排在绕开它之后。
    const hazard = this.watchHazard(vehicle, rivals, launching, brakeAccel);
    const hazardAhead = hazard === null ? 0 : this.arcAhead(vehicle, hazard, this.layout.totalLength);
    if (hazard !== null && hazardAhead < RACING_AI.hazardSteer + speed * RACING_AI.hazardSteerTime) {
      offset = this.clearOf(hazard, offset);
      // 已经离得更开就守住这条道:这时往走线上并,是带着横向速度朝停着的车斜过去。
      if (hazardAhead < RACING_AI.hazardFile) {
        const mine = clamp(-vehicle.lateral, -this.lineRoom, this.lineRoom);
        offset = this.hazardSide > 0 ? Math.max(offset, mine) : Math.min(offset, mine);
      }
      // 撞停一片的时候,绕开第一辆的那条线上可能正停着第二辆。
      for (const other of rivals) {
        if (other === vehicle || other === hazard || other.groundSpeed >= RACING_AI.stoppedSpeed) continue;
        const ahead = this.arcAhead(vehicle, other, this.layout.totalLength);
        if (ahead < hazardAhead || ahead > hazardAhead + RACING_AI.hazardSteer) continue;
        if (Math.abs(offset + other.lateral) < RACING_AI.hazardGap) offset = this.clearOf(other, offset);
      }
      // 弯里照着它后面的点打方向会切弯,切掉的一两米正好是留给它的空当。
      const nearest = Math.round(RACING_AI.lookAheadBase / spacing);
      const steps = Math.max(nearest, Math.round(hazardAhead / spacing) + 1);
      if (steps < (aheadIdx - here + count) % count) aheadIdx = (here + steps) % count;
    }

    // 变线慢慢并过去。瞄点一下跳七米的话,两百公里时速上方向打猛了,车直接甩上草地撞墙。
    // 躲停着的车不受这个限制。前面没人时偏离一直是 0,单独跑和没有这段时一样。
    const onLine = clamp(this.line.offset[aheadIdx] ?? 0, -this.lineRoom, this.lineRoom);
    const step = hazard === null && this.escort === null && speed > RACING_AI.swayFrom ? RACING_AI.swayRate * FIXED_DT : Infinity;
    this.sway += clamp(offset - onLine - this.sway, -step, step);
    if (offset !== onLine || this.sway !== 0) offset = onLine + this.sway;

    // ── 2. 目标速度:朝前扫,取所有前方弯所允许的最小当前速度 ──
    // 离开走线之后跑的弧更急。超车是要一路并排过去的;只是被挤开的话,往前开一段就并回来了。
    let targetSpeed = committed
      ? this.pace(vehicle, brakeAccel, grip, offset, 0, 0)
      : this.pace(vehicle, brakeAccel, grip, -vehicle.lateral, RACING_AI.offLineFree, RACING_AI.offLineReturn);

    // 地板:算出来的弯速可以低到把 AI 刹死在原地,而停下之后目标速度还是
    // 那个值,永远不再给油。见 `RACING_AI.minTargetSpeed` 的注释。
    targetSpeed = Math.max(targetSpeed, RACING_AI.minTargetSpeed);
    if (targetSpeed < speed) {
      // 该为第一个弯刹车了,起步阶段到此为止。
      this.launchSteps = 0;
    }

    // 前车限速放在地板**之后**:地板是「弯里别把自己刹死」,不能拿它去顶撞
    // 一辆停在路上的车。见 `blockerSpeedCap()`。
    if (
      blocker !== null &&
      blocker !== hazard &&
      blockerAhead > 0 &&
      Math.abs(blocker.lateral - vehicle.lateral) <= RACING_AI.rivalLateralGap
    ) {
      targetSpeed = Math.min(targetSpeed, this.blockerSpeedCap(vehicle, blocker, brakeAccel));
    }

    // 盯着远处停着的车时,近处的前车照样不能追尾。
    for (const other of rivals) {
      if (other === vehicle || other === blocker || other === hazard) continue;
      const ahead = this.arcAhead(vehicle, other, this.layout.totalLength);
      if (ahead <= RACING_AI.rivalAlongside || ahead > range) continue;
      if (Math.abs(other.lateral - vehicle.lateral) > RACING_AI.rivalLateralGap) continue;
      targetSpeed = Math.min(targetSpeed, this.blockerSpeedCap(vehicle, other, brakeAccel));
    }

    if (hazard !== null) targetSpeed = Math.min(targetSpeed, this.hazardPace(vehicle, hazard, hazardAhead, rivals, brakeAccel));

    if (this.escort !== null) targetSpeed = Math.min(targetSpeed, this.escort.cap);

    const at = samples[here];
    const target = samples[aheadIdx];
    if (target === undefined) {
      out.throttle = 0;
      return;
    }
    // 赛道右手边的单位法向 = 切线绕 Y 轴转 -90°:(tz, -tx) → 这里用 (tangentZ, -tangentX)。
    const aimX = target.x + target.tangentZ * offset;
    const aimZ = target.z - target.tangentX * offset;

    let error = Math.atan2(aimX - vehicle.position.x, aimZ - vehicle.position.z) - vehicle.yaw;
    while (error > Math.PI) {
      error -= Math.PI * 2;
    }
    while (error < -Math.PI) {
      error += Math.PI * 2;
    }
    // 离开走线变线的时候压一压横摆:只看角度差的话,两百公里时速上方向会左右打满,越摆越大。
    // 按离走线多远渐入,守着走线跑的时候一点不加。
    let settle = 0;
    if (this.sway !== 0 && at !== undefined) {
      const bend = Math.atan2(at.tangentZ * target.tangentX - at.tangentX * target.tangentZ, at.tangentX * target.tangentX + at.tangentZ * target.tangentZ);
      const reach = Math.max(spacing, ((aheadIdx - here + count) % count) * spacing);
      settle = Math.min(1, Math.abs(this.sway)) * RACING_AI.swaySettle * (vehicle.yawRate - (bend * speed) / reach);
    }
    // yaw 增大是左转、steer 为正是右转,所以取负。
    out.steer = clamp((settle - error) * RACING_AI.steerGain, -1, 1);

    const waiting = this.escort !== null && this.escort.cap < RACING_AI.minTargetSpeed;
    if (!waiting && (this.mustBackUp(vehicle, here, error) || this.mustMakeRoom(vehicle, rivals))) {
      const rolling = vehicle.velocity.x * Math.sin(vehicle.yaw) + vehicle.velocity.z * Math.cos(vehicle.yaw);
      out.throttle = 0;
      out.airBrake = rolling > RACING_AI.backUpRolling ? 1 : 0;
      out.reverse = out.airBrake > 0 ? 0 : 1;
      // 倒车时方向要反打,车头才往赛道方向转。还在往前溜就照旧往旁边打。
      if (out.reverse > 0) out.steer = -out.steer;
      return;
    }

    // ── 3. 油门/刹车 ──
    out.reverse = 0;
    const margin = targetSpeed - speed;
    if (margin > 0) {
      // 转向越多留给纵向的摩擦圆越少,给油要收着点,否则后轴空转反而更慢。
      const geometric = 1 - RACING_AI.tractionCut * Math.abs(out.steer);
      const wanted = Math.min(1, RACING_AI.pedalHold + margin * RACING_AI.throttlePerSpeed);
      out.throttle = clamp(
        wanted * geometric * this.tractionLimit(vehicle) * this.slideLimit(vehicle),
        0,
        1,
      );
      out.airBrake = 0;
    } else {
      out.throttle = 0;
      out.airBrake = clamp((-margin - RACING_AI.coastBand) * RACING_AI.brakePerSpeed, 0, 1);
      // 已经刹不住了就松一点刹车:前轮抱着刹转不动,车会直直滑到停着的车身上。正对着它的
      // 时候不松,撞上之前能多刹掉一点是一点。
      const aside = hazard === null ? 0 : this.hazardSide * (hazard.lateral - vehicle.lateral);
      if (aside > RACING_AI.hazardGlance && hazardAhead > 0 && hazardAhead - CAR.bodyLength < (speed * speed) / (2 * brakeAccel)) {
        out.airBrake *= 1 - RACING_AI.hazardRelease * Math.abs(out.steer);
      }
    }
    // 前面紧跟着车时不犯错:刹晚了就是追尾。
    if (this.temper !== null && this.escort === null) this.lapse(vehicle, this.temper, out, speed, chaser !== null, !launching && (blocker === null || blockerAhead > TEMPERAMENT.lapseClear));
  }

  /** 身后离得最近、而且追得上来的那辆。 */
  private chaser(vehicle: Vehicle, rivals: readonly Vehicle[]): Vehicle | null {
    let nearest: Vehicle | null = null;
    let gap: number = TEMPERAMENT.guardGap;
    for (const other of rivals) {
      if (other === vehicle || other.groundSpeed < vehicle.groundSpeed - TEMPERAMENT.guardSlower) continue;
      const behind = -this.arcAhead(vehicle, other, this.layout.totalLength);
      if (behind > RACING_AI.rivalAlongside && behind < gap) {
        gap = behind;
        nearest = other;
      }
    }
    return nearest;
  }

  /**
   * 直道末尾后面有车跟着:刹车区之前挪一次,占住下一个弯的内侧,一直守到进弯。
   * 返回改过的瞄点偏移。追的车一时够不着也不撒手,否则就成了画龙。
   */
  private guard(vehicle: Vehicle, chaser: Vehicle | null, rivals: readonly Vehicle[], here: number, offset: number): number {
    const T = TEMPERAMENT;
    const guard = this.temper?.guard ?? 0;
    if ((this.line.curvature[here] ?? 0) > RACING_AI.passMaxCurvature) {
      this.guardSide = 0;
      return offset;
    }
    if (this.guardSide === 0) {
      if (chaser === null || guard < T.guardFrom) return offset;
      const inside = this.insideAhead(vehicle, T.guardCorner);
      if (inside === 0 || (vehicle.lateral - chaser.lateral) * inside > T.guardTaken) return offset;
      // 已经开始刹车、或者身边已经并上了人,这时再横过去就是撞人。
      if (this.freePace(vehicle) < vehicle.groundSpeed - RACECRAFT.brakingMargin || this.overlapped(vehicle, rivals)) return offset;
      this.guardSide = inside;
    }
    const shift = lerp(T.guardShift[0], T.guardShift[1], normalize01(guard, T.guardFrom, 1)) * this.lineRoom;
    // 走线本来就更靠内的话听走线的。
    return this.guardSide > 0 ? Math.max(offset, shift) : Math.min(offset, -shift);
  }

  private overlapped(vehicle: Vehicle, rivals: readonly Vehicle[]): boolean {
    for (const other of rivals) {
      if (other === vehicle) continue;
      if (Math.abs(this.arcAhead(vehicle, other, this.layout.totalLength)) <= RACING_AI.rivalAlongside) return true;
    }
    return false;
  }

  /** 并排进弯而且自己在内侧:刹车点可以比外侧那辆晚一点。 */
  private holdsInside(vehicle: Vehicle, rivals: readonly Vehicle[]): boolean {
    let inside: number | null = null;
    for (const other of rivals) {
      if (other === vehicle || Math.abs(this.arcAhead(vehicle, other, this.layout.totalLength)) > RACING_AI.rivalAlongside) continue;
      inside ??= this.insideAhead(vehicle, RACECRAFT.insideCorner);
      // `lateral` 和瞄点偏移反号。
      if ((other.lateral - vehicle.lateral) * inside > RACECRAFT.insideGap) return true;
    }
    return false;
  }

  /** 已经到刹车区、离前车还差得远:这次超不成了。停着或慢得多的车照样要绕。 */
  private noRoomToPass(vehicle: Vehicle, blocker: Vehicle, ahead: number): boolean {
    if (ahead <= RACECRAFT.abortGap) return false;
    if (blocker.groundSpeed < Math.max(vehicle.groundSpeed, RACING_AI.passSlowFloor) * RACING_AI.passSlowRatio) return false;
    return this.freePace(vehicle) < vehicle.groundSpeed - RACECRAFT.brakingMargin;
  }

  /** 人会犯错:快到刹车点了掷一次,掷中就刹晚,或者出弯丢一脚油门。 */
  private lapse(vehicle: Vehicle, temper: Temperament, out: InputFrame, speed: number, pressed: boolean, clear: boolean): void {
    const T = TEMPERAMENT;
    if (this.lapseRest > 0) this.lapseRest--;
    else if (clear && out.airBrake > 0.15 && speed > T.lapseSpeed) {
      this.lapseRest = Math.round(T.lapseRest / FIXED_DT);
      const roll = this.driver * 101 + this.luck * 7919;
      const n = this.corners++;
      if (toss(roll, n * 3) < lapseChance(temper, pressed)) {
        // 被咬着的时候错得也更大。
        const size = Math.min(1, toss(roll, n * 3 + 1) * (pressed ? RACECRAFT.pressedSize : 1));
        const kind = toss(roll, n * 3 + 2);
        const inside = kind < RACECRAFT.wideShare ? this.insideAhead(vehicle, RACECRAFT.insideCorner) : 0;
        if (inside !== 0) {
          this.wideSide = -inside;
          this.wideSteps = Math.round(lerp(RACECRAFT.wideTime[0], RACECRAFT.wideTime[1], size) / FIXED_DT);
        } else if (kind < (1 + RACECRAFT.wideShare) / 2) this.lateSteps = Math.round(lerp(T.lapseLate[0], T.lapseLate[1], size) / FIXED_DT);
        else this.liftSteps = Math.round(lerp(T.lapseLift[0], T.lapseLift[1], size) / FIXED_DT);
      }
    }
    if (this.lateSteps > 0) {
      this.lateSteps--;
      out.airBrake = 0;
    } else if (this.liftSteps > 0 && out.throttle > T.lapseThrottle) {
      this.liftSteps--;
      out.throttle = T.lapseThrottle;
    }
  }

  /**
   * 牵引力控制:后轴真的在空转就收油。返回 0..1 的油门上限。
   *
   * ## 为什么按转向角收油不够
   *
   * 上面那条 `tractionCut` 是**几何**上的:转得越多、留给纵向的摩擦圆越少。
   * 但它是个常数,不知道路面到底有多滑。CLAUDE.md 里写明这台车的驱动力矩
   * 是**为了保甩尾手感刻意留大的**(真实 A110 那种量级不会超后轴预算),
   * 所以 μ 一降,同样的油门就直接把后轮拧空转。
   *
   * 实测:抓地掉到 0.84(凉路面)时,只有几何收油的 AI 单圈从 58.9 s 崩到
   * 130.6 s 并且撞墙 —— **那不是"慢了 16%",是一路打滑加修正**。
   *
   * ## 量的是滑移率,不是"我猜路面滑不滑"
   *
   * 后轮线速度比车速快多少就是滑移率。这个量对路面状况、轮胎磨损、挡位、
   * 坡度全都天然免疫 —— 不需要 AI 去推断任何外部条件,滑了就是滑了。
   * 真车的 TCS 也是这么干的。
   */
  private tractionLimit(vehicle: Vehicle): number {
    const wheels = vehicle.wheelViews;
    const rearLeft = wheels[2];
    const rearRight = wheels[3];
    if (rearLeft === undefined || rearRight === undefined) {
      return 1;
    }
    const spin = (Math.abs(rearLeft.spin) + Math.abs(rearRight.spin)) / 2;
    const surface = spin * CAR.wheelRadius;
    // 低速时分母太小会让滑移率炸掉(起步瞬间车速接近 0),给一个下限。
    const reference = Math.max(vehicle.groundSpeed, RACING_AI.tractionRefSpeed);
    const slip = (surface - vehicle.groundSpeed) / reference;
    if (slip <= RACING_AI.tractionSlipTarget) {
      return 1;
    }
    // 超出目标滑移率之后线性收,收到 `tractionMinThrottle` 为止 —— 收到 0
    // 会变成"一打滑就完全松油",那样车会在打滑和加速之间来回抖。
    const excess = (slip - RACING_AI.tractionSlipTarget) / RACING_AI.tractionSlipRange;
    return clamp(1 - excess, RACING_AI.tractionMinThrottle, 1);
  }

  /**
   * 甩出去之后头朝外停在路边:这时往前走只能绕一个大圈掉头,而赛道外侧那半圈
   * 正好是维修道入口。真人会先倒一把。
   */
  private mustBackUp(vehicle: Vehicle, here: number, error: number): boolean {
    if (
      vehicle.groundSpeed > RACING_AI.backUpSpeed ||
      Math.abs(error) < RACING_AI.backUpError ||
      Math.abs(vehicle.lateral) < this.layout.halfWidth * RACING_AI.backUpLateral
    ) {
      return false;
    }
    const centre = this.layout.samples[here];
    if (centre === undefined) {
      return false;
    }
    const outX = vehicle.position.x - centre.x;
    const outZ = vehicle.position.z - centre.z;
    return outX * Math.sin(vehicle.yaw) + outZ * Math.cos(vehicle.yaw) > 0;
  }

  /**
   * 顶上了一辆停着的车:往前只会推着它走(玩家停在路上被推出去过三十多米)。先退开
   * 几米,才有地方打方向绕过去。身后有车就不退,等它走。
   */
  private mustMakeRoom(vehicle: Vehicle, rivals: readonly Vehicle[]): boolean {
    const fx = Math.sin(vehicle.yaw);
    const fz = Math.cos(vehicle.yaw);
    let touching = false;
    let behind = false;
    for (const other of rivals) {
      if (other === vehicle) continue;
      const dx = other.position.x - vehicle.position.x;
      const dz = other.position.z - vehicle.position.z;
      const along = dx * fx + dz * fz;
      const reach = CAR.bodyLength + RACING_AI.makeRoomGap;
      if (Math.abs(along) > reach || Math.abs(dx * fz - dz * fx) > RACING_AI.makeRoomAside) continue;
      if (along < 0) behind = true;
      // 被自己推着走的车有车速,只看车速会以为它开走了,一路推下去。
      else if (other.groundSpeed < RACING_AI.stoppedSpeed || other === this.hazard) touching = true;
    }
    if (touching && vehicle.groundSpeed >= RACING_AI.backUpSpeed) return true;
    if (touching && vehicle.groundSpeed < RACING_AI.backUpSpeed) this.roomSteps = Math.round(RACING_AI.makeRoomTime / FIXED_DT);
    if (this.roomSteps === 0) return false;
    this.roomSteps = behind ? 0 : this.roomSteps - 1;
    return this.roomSteps > 0;
  }

  /**
   * 前方路面上停着的车,连同从哪一侧过。选定就不换边。
   *
   * 不能靠 `findBlocker()`:它只认正前方的车,走线从旁边绕过去的时候会以为没事,到跟前
   * 才发现空当不够;而且横向一错开就忘了它,旁边的车一挤又靠回去。
   */
  private watchHazard(vehicle: Vehicle, rivals: readonly Vehicle[], launching: boolean, brakeAccel: number): Vehicle | null {
    const A = RACING_AI;
    const speed = vehicle.groundSpeed;
    const before = this.hazard;
    this.hazard = null;
    // 发车格上、排队时前车停着是正常的。
    if (this.escort !== null || (launching && speed < A.hazardLaunch)) return null;
    let nearest = A.hazardSteer + speed * A.hazardSteerTime + (speed * speed) / (2 * brakeAccel);
    if (this.hazardSteps > 0) this.hazardSteps--;
    for (const other of rivals) {
      if (other === vehicle || Math.abs(other.lateral) > this.layout.halfWidth + A.hazardVerge) continue;
      const stopped = other.groundSpeed < A.stoppedSpeed;
      if (!stopped && (other !== before || this.hazardSteps === 0 || other.groundSpeed > A.hazardShoved)) continue;
      const ahead = this.arcAhead(vehicle, other, this.layout.totalLength);
      if (ahead < -A.sideReach || ahead >= nearest) continue;
      // 身边那辆已经离得够远了,别让它挡住后面真要绕的那辆。
      if (ahead < A.sideReach && Math.abs(other.lateral - vehicle.lateral) > A.rivalPassHold) continue;
      nearest = ahead;
      this.hazard = other;
    }
    const hazard = this.hazard;
    if (hazard === null) return null;
    if (hazard.groundSpeed < A.stoppedSpeed) this.hazardSteps = Math.round(A.hazardMemory / FIXED_DT);
    if (hazard !== before) {
      this.hazardSide = this.sideCost(vehicle, hazard, 1) <= this.sideCost(vehicle, hazard, -1) ? 1 : -1;
    }
    return hazard;
  }

  private bendsBefore(vehicle: Vehicle, distance: number): boolean {
    const { samples, spacing } = this.layout;
    const count = samples.length;
    const here = ((Math.floor(vehicle.arc / spacing) % count) + count) % count;
    for (let i = 0; i * spacing <= distance; i++) {
      if (Math.abs(this.line.centre[(here + i) % count] ?? 0) > RACING_AI.passMaxCurvature) return true;
    }
    return false;
  }

  /** 把瞄点推到停着的车旁边 `hazardGap` 米以外,往选定的那一侧推。 */
  private clearOf(parked: Vehicle, offset: number): number {
    const line = clamp(-parked.lateral + this.hazardSide * RACING_AI.hazardGap, -this.lineRoom, this.lineRoom);
    return this.hazardSide > 0 ? Math.max(offset, line) : Math.min(offset, line);
  }

  /** 从停着的车这一侧过要横移多少米;空当不够的那几米加倍算。 */
  private sideCost(vehicle: Vehicle, hazard: Vehicle, side: number): number {
    const space = this.lineRoom + side * hazard.lateral;
    const shift = Math.max(0, RACING_AI.hazardGap - side * (hazard.lateral - vehicle.lateral));
    return shift + Math.max(0, RACING_AI.hazardGap - space) * RACING_AI.hazardTight;
  }

  /**
   * 经过停着的车能开多快:看**现在**已经让开多少,没让开就得刹得住。
   *
   * 空当只有一条,所以到了跟前谁也不超谁:靠后的那辆跟着,不并排挤进去。以前就是前车
   * 绕到一半被旁边超上来的车挤回去,蹭上停着的车。
   */
  private hazardPace(vehicle: Vehicle, hazard: Vehicle, ahead: number, rivals: readonly Vehicle[], brakeAccel: number): number {
    const A = RACING_AI;
    const clear = this.hazardSide * (hazard.lateral - vehicle.lateral);
    const past =
      lerp(A.rivalCreepSpeed, A.hazardSpeed, normalize01(clear, A.hazardTouch, A.rivalLateralGap)) +
      // 弯里现在离得远不作数:车是斜着甩过去的,到它跟前可能一米都不剩。
      (this.bendsBefore(vehicle, ahead) ? 0 : Math.max(0, clear - A.rivalLateralGap) * A.hazardSpeedPerMetre);
    let cap = Math.sqrt(past * past + 2 * brakeAccel * A.hazardBrake * Math.max(0, ahead - A.rivalFollowGap));
    if (ahead < 0 || ahead > A.hazardFile) return cap;
    for (const other of rivals) {
      if (other === vehicle || other === hazard || other.groundSpeed < A.stoppedSpeed) continue;
      const gap = this.arcAhead(vehicle, other, this.layout.totalLength);
      if (gap <= 0 || gap > ahead + A.sideReach || Math.abs(other.lateral - vehicle.lateral) > A.rivalPassHold) continue;
      const follow = this.blockerSpeedCap(vehicle, other, brakeAccel);
      cap = Math.min(cap, gap < A.sideReach ? Math.max(A.rivalCreepSpeed, follow - A.hazardYield) : follow);
    }
    return cap;
  }

  /**
   * 车横过来就松油,返回 0..1 的油门上限。
   *
   * 后轮的抓地是纵向和侧向共用的。车尾已经往外甩了还踩着油,侧向就没剩多少,
   * 只会越甩越远 —— 实测对手会踩着七成油门一直转到横在赛道外面。
   */
  private slideLimit(vehicle: Vehicle): number {
    const sideways = Math.abs(vehicle.lateralSpeed) / Math.max(vehicle.groundSpeed, RACING_AI.slideRefSpeed);
    return 1 - normalize01(sideways, RACING_AI.slideStart, RACING_AI.slideFull);
  }

  /**
   * 瞄点允许偏离中心线多远(米)。留 1 米余量,免得贴着路缘跑。
   *
   * **走线偏移和避让偏移共用这一个上限。**
   */
  get lineRoom(): number {
    return this.layout.halfWidth - 1;
  }

  /**
   * 瞄点相对中心线的横向偏移(米,正 = 赛道右侧)。
   *
   * ## 为什么是 public
   *
   * 这条的正确性**必须直接断言**,不能靠「撞墙帧数下降」去间接量 ——
   * 那个量被车间碰撞污染,而多车碰撞是混沌的:上一轮就因为拿它当证据,
   * 同一个改动在两套配置下得出相反结论(HANDOFF 第六十三节)。
   * 暴露出来之后这条不变量是确定性的、一帧就能验,不需要跑物理。
   *
   * ## 有车挡路时不再叠加走线
   *
   * 第六十四节时这里是「走线偏移 + 避让 4.5 米」,两项同向能叠到 9.15 米、
   * 超出 7.5 米的半宽,所以加了总量 clamp。第八十二节改成挡路时只按挡路车
   * 位置算(`passingLine()`),叠加不存在了;clamp 留着,防以后有人改回去。
   */
  aimOffset(
    vehicle: Vehicle,
    rivals: readonly Vehicle[],
    aheadIdx: number,
    blocker: Vehicle | null = this.findBlocker(vehicle, rivals),
  ): number {
    if (
      blocker !== null &&
      this.canPass(vehicle, blocker, this.arcAhead(vehicle, blocker, this.layout.totalLength))
    ) {
      return this.passingLine(blocker, this.insideAhead(vehicle));
    }
    const offset = this.line.offset[aheadIdx] ?? 0;
    return clamp(offset, -this.lineRoom, this.lineRoom);
  }

  /**
   * 有车挡路时瞄哪条线(米,相对中心线):挡路车旁边、离它 `rivalPassGap`。
   *
   * ## 为什么不再是「在走线上再加一个侧移」
   *
   * 原来是 `走线偏移 + 背离对方 4.5 米`,两个毛病(HANDOFF 第八十二节):
   *
   * - **方向只看相对位置,不看墙。** 对方在自己左边 0.3 米,就往右让 —— 哪怕
   *   右边只剩一个车宽。并排正对时「默认往左」,两辆车会往同一边让。
   * - **偏移是相对自己的走线算的。** 走线已经朝弯内贴了 4.65 米,再加 4.5 米
   *   就顶在 clamp 上,瞄点贴着路缘 —— 这就是「车群把车挤上墙」的那条路径。
   *
   * 改成以**挡路车的位置**为基准、挑它两侧空间更大的一边。空间是按路面宽度
   * 算出来的,不是猜的;让不开的情况由 `blockerSpeedCap()` 兜底。
   *
   * 试过「自己已经在哪一侧就留在哪一侧」,探针五个 seed 的车间接触全面变多,
   * 新胎正常跑也从 0 变成几十帧,退回来了(第八十二节)。
   */
  private passingLine(blocker: Vehicle, inside: number): number {
    const room = this.lineRoom;
    // `Vehicle.lateral`(来自 `Course`)和瞄点偏移的正方向**相反**:前者沿
    // (-tz, tx),后者沿 (tz, -tx)。原来的 `avoidOffset()` 没换算,算出来的
    // 「背离对方」实际是**朝对方**打 —— 车群互相往一块挤、把车挤上墙,
    // 主因就是这一个符号(第八十二节)。
    const theirs = -blocker.lateral;
    const below = theirs + room;
    const above = room - theirs;
    // 两边差不多宽就走下一个弯的内侧:从外侧超,到弯里正好被挤出去。
    let side = above - below + inside * RACING_AI.passInsideBias >= 0 ? 1 : -1;
    // 认定一侧就走到底:对方在路中间来回挪的时候,「哪边宽」每秒能翻几次。只有这边
    // 确实塞不下了才换。
    if (blocker === this.passing && this.passSide !== 0) {
      const kept = this.passSide > 0 ? above : below;
      if (kept > RACING_AI.rivalPassGap - RACING_AI.passSqueeze) {
        side = this.passSide;
      }
    }
    return clamp(theirs + side * RACING_AI.rivalPassGap, -room, room);
  }

  /**
   * 旁边并排着车就不往它身上靠:瞄点最多贴到离它 `sideRoom`。两边都有车就走中间。
   *
   * `findBlocker()` 只看前面。不看旁边的话,一排车会同时往走线上并,互相顶出去。
   */
  private leaveRoom(vehicle: Vehicle, rivals: readonly Vehicle[], offset: number): number {
    const mine = -vehicle.lateral;
    let low = -this.lineRoom;
    let high = this.lineRoom;
    for (const other of rivals) {
      if (other === vehicle || Math.abs(this.arcAhead(vehicle, other, this.layout.totalLength)) > RACING_AI.sideReach) {
        continue;
      }
      const theirs = -other.lateral;
      // 中间的空当一人一半:只看对方现在在哪儿,并排的两辆会同时瞄准中间那条缝,在那里撞上。
      const half = (theirs + mine) / 2;
      if (theirs > mine) {
        high = Math.min(high, theirs - RACING_AI.sideRoom, half - RACING_AI.sideRoom / 2);
      } else {
        low = Math.max(low, theirs + RACING_AI.sideRoom, half + RACING_AI.sideRoom / 2);
      }
    }
    return low > high ? clamp((low + high) / 2, -this.lineRoom, this.lineRoom) : clamp(offset, low, high);
  }

  /**
   * 前面有车挡路时允许的最高速度(m/s):保证在追上它之前能降到它的速度。
   *
   * 原来只有「油门乘 0.55」,对一辆**停着**的车等于没有 —— 半油门照样能把车
   * 加速到撞上去,实测五个 seed 每个都撞 1~2 次(第八十二节)。这里按刹车
   * 预算反解:离对方还有 d 米、对方沿我车头方向的速度是 v_b,那现在最多能有
   * √(v_b² + 2·a·(d − 跟车距离))。和弯速用的是同一个公式、同一个刹车预算。
   *
   * 侧移让开之后横向差超过 `rivalLateralGap`,对方就不再是挡路车,这条限速
   * 自动解除 —— 所以它管不到正常的超车,只管「让不开」的那种情况。
   */
  private blockerSpeedCap(vehicle: Vehicle, blocker: Vehicle, brakeAccel: number): number {
    const fx = Math.sin(vehicle.yaw);
    const fz = Math.cos(vehicle.yaw);
    const ahead = this.arcAhead(vehicle, blocker, this.layout.totalLength);
    const gap = Math.max(0, ahead - RACING_AI.rivalFollowGap);
    const theirs = Math.max(0, blocker.velocity.x * fx + blocker.velocity.z * fz);
    // 下限是爬行速度:刹到 0 就再也绕不开了 —— 车不动方向盘打多少都不会
    // 横移,而对方还在前面,限速永远是 0。实测这样会在停着的车后面排成
    // 一串死锁(第八十二节)。
    return Math.max(Math.sqrt(theirs * theirs + 2 * brakeAccel * gap), RACING_AI.rivalCreepSpeed);
  }

  /** 前视点的采样下标。给 `aimOffset()` 的调用方和测试用,口径必须一致。 */
  aheadIndex(vehicle: Vehicle): number {
    const { samples, spacing } = this.layout;
    const count = samples.length;
    const here = ((Math.floor(vehicle.arc / spacing) % count) + count) % count;
    const lookAhead = RACING_AI.lookAheadBase + vehicle.groundSpeed * RACING_AI.lookAheadTime;
    return (here + Math.round(lookAhead / spacing)) % count;
  }

  private freePace(vehicle: Vehicle): number {
    const grip = vehicle.planGrip;
    return this.pace(vehicle, RACING_AI.brakeAccel * this.braking * grip * vehicle.condition.brakeScale, grip);
  }

  /**
   * 不管前车的话,现在最快能开多少(米/秒):前方每个弯的弯速加上刹到那儿的余量,取最小。
   *
   * `lane` = 实际会占着的那条平行线(null = 就在走线上)。离走线多远要**逐行**比:人在外侧
   * 不动,前面的走线会切到内侧去,只看脚下会以为自己没偏。`free` 米以内不算偏,每往前一米
   * 并回来 `returning` 米。
   */
  private pace(
    vehicle: Vehicle,
    brakeAccel: number,
    grip: number,
    lane: number | null = null,
    free = 0,
    returning = 0,
  ): number {
    const { samples, spacing } = this.layout;
    const count = samples.length;
    const here = ((Math.floor(vehicle.arc / spacing) % count) + count) % count;
    const steps = Math.max(1, Math.round(RACING_AI.scanDistance / spacing));
    // 车在这一格里走了多远。不扣掉的话目标速度每过一行跳一下,刹车跟着一格一点。
    const into = clamp(vehicle.arc - here * spacing, 0, spacing);
    let targetSpeed = Number.POSITIVE_INFINITY;
    for (let i = 0; i <= steps; i++) {
      const idx = (here + i) % count;
      const d = Math.max(0, i * spacing - into);
      const off =
        lane === null
          ? 0
          : clamp(
              (Math.abs(lane - (this.line.offset[idx] ?? 0)) - free - d * returning) / RACING_AI.offLineFull,
              0,
              1,
            );
      const ideal = this.line.curvature[idx] ?? 0;
      const kappa = lane !== null && off > 0 ? lerp(ideal, Math.max(ideal, parallelCurvature(this.line, idx, lane)), off) : ideal;
      // 直道曲率趋近 0,弯速上限趋近无穷,自然不会成为约束。
      const limit = cornerSpeed(kappa, this.cornering * grip);
      if (limit === Number.POSITIVE_INFINITY) {
        continue;
      }
      // 还要走 d 米才到那个弯,所以现在可以比弯速快 √(2·a·d)。
      const allowedNow = Math.sqrt(limit * limit + 2 * brakeAccel * d);
      if (allowedNow < targetSpeed) {
        targetSpeed = allowedNow;
      }
    }
    return targetSpeed;
  }

  /** 前面第一个像样的弯,弯心在瞄点偏移的哪一侧(+1 / -1);前面是直道就是 0。 */
  private insideAhead(vehicle: Vehicle, within: number = RACING_AI.scanDistance): number {
    const { samples, spacing } = this.layout;
    const count = samples.length;
    const here = ((Math.floor(vehicle.arc / spacing) % count) + count) % count;
    for (let i = 0; i * spacing < within; i++) {
      const kappa = this.line.centre[(here + i) % count] ?? 0;
      if (Math.abs(kappa) > RACING_AI.passMaxCurvature) {
        return -Math.sign(kappa);
      }
    }
    return 0;
  }

  /**
   * 现在能不能离开走线去超前车。
   *
   * 弯里只有一条快的路,从旁边硬挤的下场就是冲出去 —— 第一版 8 场比赛最快的对手撞墙
   * 57 次,大半是这么来的。所以前面是弯就老实跟着,上了直道再抽头。两种例外照样让:
   * 对方慢得多(停着、打转、掉头),或者已经并排(不让就蹭上了)。「慢得多」还要和自己
   * **本来能开多快**比:跟在后面时两车车速必然相等,只比车速会一直跟到终点。
   */
  private canPass(vehicle: Vehicle, blocker: Vehicle, ahead: number): boolean {
    if (this.escort !== null) return blocker.groundSpeed < SAFETY_CAR.stoppedSpeed && this.escort.cap > SAFETY_CAR.stoppedSpeed;
    if (
      Math.abs(ahead) <= RACING_AI.rivalAlongside ||
      blocker.groundSpeed < Math.max(vehicle.groundSpeed, RACING_AI.passSlowFloor) * RACING_AI.passSlowRatio
    ) {
      return true;
    }
    // 隔着几十米就挪出去没有意义,只是白白开在走线外面。
    const reachScale = this.temper === null ? 1 : lerp(TEMPERAMENT.boldReach[0], TEMPERAMENT.boldReach[1], this.temper.bold);
    const start = RACING_AI.passStart + Math.max(0, vehicle.groundSpeed - blocker.groundSpeed) * RACING_AI.passStartTime;
    // 吸着尾流时两车车速几乎一样,抽头距离要看自己本来能快多少,等贴上了再出去就来不及了。
    const surplus = clamp(this.freePace(vehicle) - blocker.groundSpeed, 0, RACECRAFT.slingSurplus);
    if (ahead > (start + surplus * RACECRAFT.slingTime) * reachScale) {
      return false;
    }
    if (
      ahead <= start * reachScale &&
      blocker.groundSpeed <
        Math.min(this.freePace(vehicle), vehicle.groundSpeed + RACING_AI.passReach) * RACING_AI.passPaceRatio
    ) {
      return true;
    }
    const { samples, spacing } = this.layout;
    const count = samples.length;
    const here = ((Math.floor(vehicle.arc / spacing) % count) + count) % count;
    // 提前抽头要多在走线外面跑一段,直道不够长反而亏。
    const clear = ahead > start * reachScale ? RACECRAFT.slingClear : 0;
    const reach = Math.max(clear, RACING_AI.passClearBase + vehicle.groundSpeed * RACING_AI.passClearTime) / spacing;
    for (let i = 0; i < reach; i++) {
      if ((this.line.curvature[(here + i) % count] ?? 0) > RACING_AI.passMaxCurvature) {
        return false;
      }
    }
    return true;
  }

  /**
   * 找前方挡路的车:沿赛道在**前面**、在 `range` 米以内、横向也够近,取最近的一辆。
   *
   * ## 前后按弧长判,不按车头方向
   *
   * 原来是「对方位置在我车头方向上的投影为正」。两辆车并排、车头稍微错开一点
   * 角度时,**两边都会把对方判成在前面**,于是互相按对方的车速限速 —— 实测
   * seed 135 磨光胎三辆车就这么锁在一起,以 2~5 m/s 爬了一万多帧(第八十二节)。
   * 弧长差是反对称的:A 在 B 前面,B 就一定不在 A 前面,这种互锁不可能出现。
   *
   * ## 范围随车速变
   *
   * 固定 22 米时,150 km/h 下看见前车的那一刻已经刹不住了(刹停要 70 米)。
   * 调用方按当前车速和刹车预算把范围放大,见 `drive()`。
   */
  private findBlocker(
    vehicle: Vehicle,
    rivals: readonly Vehicle[],
    range: number = RACING_AI.rivalAheadDistance,
  ): Vehicle | null {
    const total = this.layout.totalLength;
    let nearest: Vehicle | null = null;
    let nearestAhead = Number.POSITIVE_INFINITY;
    let stopped: Vehicle | null = null;
    let stoppedAhead = Number.POSITIVE_INFINITY;
    for (const other of rivals) {
      if (other === vehicle) {
        continue;
      }
      const ahead = this.arcAhead(vehicle, other, total);
      // 下限不是 0:并排(弧长差在一个车长以内)也要算,但只用来让开方向,
      // 不限速 —— 见调用处。否则车头一越过对方的车尾,对方就「不算挡路」了,
      // 走线又把车拉回去蹭上。
      if (ahead <= -RACING_AI.rivalAlongside || ahead > range) {
        continue;
      }
      // 正在超的那辆要一直盯到超完:刚横移出去就当它不存在,走线会把车又拉回它后面,
      // 来回摆着永远超不过去。
      const width = other === this.passing ? RACING_AI.rivalPassHold : RACING_AI.rivalLateralGap;
      if (Math.abs(other.lateral - vehicle.lateral) > width) {
        continue;
      }
      // 取**最近**的一辆。原来返回列表里第一辆符合的,前面隔着两辆车时
      // 可能盯着远的那辆去让,近的那辆反而没看见。
      if (Math.abs(ahead) < Math.abs(nearestAhead)) {
        nearestAhead = ahead;
        nearest = other;
      }
      if (ahead > 0 && ahead < stoppedAhead && other.groundSpeed < RACING_AI.stoppedSpeed) {
        stoppedAhead = ahead;
        stopped = other;
      }
    }
    // 跟着前车跑的时候也要看见它前面停着的那辆:只盯前车的话,它一让开就来不及了。
    // 前车也慢或者已经贴着,还是先顾它。
    if (
      stopped !== null &&
      nearest !== null &&
      nearestAhead > RACING_AI.rivalAlongside &&
      nearest.groundSpeed > RACING_AI.passSlowFloor
    ) {
      return stopped;
    }
    return nearest;
  }

  /** `other` 沿赛道在 `vehicle` 前面多少米(负 = 在后面),按半圈折返。 */
  private arcAhead(vehicle: Vehicle, other: Vehicle, total: number): number {
    let ahead = other.arc - vehicle.arc;
    if (ahead > total / 2) {
      ahead -= total;
    } else if (ahead < -total / 2) {
      ahead += total;
    }
    return ahead;
  }
}
