import { clamp, wrap } from '../core/mathx';
import type { PitLane } from './pitLane';
import type { RaceSession } from './raceSession';
import type { Standings } from './standings';
import type { TrackLayout } from './trackLayout';
import { PIT, SAFETY_CAR } from './tuning';

/**
 * 安全车。照真实赛事的次序走:
 *
 * 1. `deployed`:有车重撞之后停在路上,全场黄旗、全场不许超车。安全车在维修道出口等领先的车;
 * 2. `leading`:开到领先的车前面带队,后面的车追上来排成一列;
 * 3. `thisLap`:灭灯,这一圈末尾回维修道;
 * 4. `restart`:它进了维修道,由领先的车定速度,过了起跑线才能超车。
 *
 * 带队的那几圈不算数,往赛程里补(英国房车赛就是这么办的):三圈的比赛不能有两圈在排队。
 * 一场最多出来一次。
 *
 * 它不走轮胎模型,沿着一条算好的路开:只要一个位置和一个速度,倒带时跟着退回去就行。
 *
 * 所有状态都是数和定长数组(`StateTape`)。
 */
export type SafetyPhase = 'none' | 'deployed' | 'leading' | 'thisLap' | 'restart';

export interface Runner {
  readonly arc: number;
  readonly groundSpeed: number;
  readonly onTrack: boolean;
  readonly inPit: boolean;
  readonly wallNormalSpeed: number;
  readonly bumpSpeed: number;
}

/** 后车离前车 `gap` 米、前车开 `ahead` 时,最多能开多快。 */
export function followSpeed(gap: number, ahead: number, own: number): number {
  const C = SAFETY_CAR;
  const room = gap - C.gapBase - own * C.gapTime;
  return room > 0 ? Math.sqrt(ahead * ahead + 2 * C.followBrake * room) : Math.max(0, ahead + room * C.gapGain);
}

export class SafetyCar {
  phase: SafetyPhase = 'none';
  /** 每辆车现在最多开多快,和车同序。不带队时是无穷大。 */
  readonly caps: number[];
  /** 从车位出发走了多远(米)。停着是 0。 */
  gone = 0;
  speed = 0;
  /** 玩家还有几秒把位置让回去;0 = 没有违规。 */
  giveBack = 0;
  /** 有对手抢了玩家的位置,正减速等玩家超回去。 */
  takeBack = false;
  /** 刚罚过,提示还亮几秒。 */
  punished = 0;
  /** 刚恢复比赛,绿旗还亮几秒。 */
  green = 0;

  private used = false;
  /** 重启时领头的是第几辆。 */
  private head = -1;
  private headArc = 0;
  private restartFor = 0;
  /** 出了事故,还等几秒看领先的车赶不赶得上。 */
  private pending = 0;
  private readonly hurt: number[];
  private readonly still: number[];
  /** 各车和玩家的先后,最后一格是安全车:0 = 还没定,1 = 他在前面,2 = 玩家在前面,3 = 他抢了玩家的位置。 */
  private readonly before: number[];
  /** 玩家抢了谁的位置。 */
  private readonly robbed: number[];
  /** 抢了位置的对手还要让几秒。 */
  private readonly yielding: number[];
  /** 玩家自己停着、冲出去多久了。 */
  private lostFor = 0;

  private readonly length: number;
  /** 车位的弧长和横向位置。 */
  private readonly home: number;
  private readonly laneLateral: number;
  /** 出、进维修道那两段横移的起止,按 `gone` 算。 */
  private readonly out: readonly [number, number];
  private readonly back: readonly [number, number];
  /** 每个采样点最快能开多少。 */
  private readonly pace: Float32Array;

  constructor(count: number, layout: TrackLayout, lane: PitLane) {
    const C = SAFETY_CAR;
    this.length = layout.totalLength;
    this.caps = new Array<number>(count).fill(Infinity);
    this.hurt = new Array<number>(count).fill(0);
    this.still = new Array<number>(count).fill(0);
    this.before = new Array<number>(count + 1).fill(0);
    this.robbed = new Array<number>(count + 1).fill(0);
    this.yielding = new Array<number>(count + 1).fill(0);
    this.laneLateral = lane.lateralMin + PIT.fastLaneWidth / 2;
    this.home = wrap(lane.wallEndRow * lane.spacing - C.parkBefore, this.length);
    const entry = wrap(lane.entryRow * lane.spacing - this.home, this.length);
    this.out = [C.parkBefore, C.parkBefore + C.merge];
    this.back = [entry - C.merge / 2, wrap(lane.wallStartRow * lane.spacing - this.home, this.length)];

    const { samples, spacing } = layout;
    const n = samples.length;
    this.pace = new Float32Array(n);
    const reach = 3;
    for (let i = 0; i < n; i++) {
      const a = samples[(i - reach + n) % n];
      const b = samples[(i + reach) % n];
      if (a === undefined || b === undefined) continue;
      const turn = Math.abs(Math.atan2(a.tangentZ * b.tangentX - a.tangentX * b.tangentZ, a.tangentX * b.tangentX + a.tangentZ * b.tangentZ));
      this.pace[i] = Math.min(C.speed, Math.sqrt(C.cornerAccel / Math.max(1e-4, turn / (2 * reach * spacing))));
    }
    // 倒着走两圈,把刹车距离算进去。
    for (let i = 2 * n - 1; i >= 0; i--) {
      const next = this.pace[(i + 1) % n] as number;
      this.pace[i % n] = Math.min(this.pace[i % n] as number, Math.sqrt(next * next + 2 * C.brake * spacing));
    }
  }

  get active(): boolean {
    return this.phase !== 'none';
  }

  /** 顶灯亮不亮。灭了就是告诉后面「这圈回去」。 */
  get flashing(): boolean {
    return this.phase === 'deployed' || this.phase === 'leading';
  }

  get arc(): number {
    return this.arcAt(this.gone);
  }

  get lateral(): number {
    return this.lateralAt(this.gone);
  }

  arcAt(gone: number): number {
    return wrap(this.home + gone, this.length);
  }

  /** 横向位置(米),和 `Course` 同向:正 = 维修道那边。 */
  lateralAt(gone: number): number {
    const leaving = smooth(gone, this.out[0], this.out[1]);
    const returning = smooth(gone, this.back[0], this.back[1]);
    // 停在车位那一侧:停在快车道上,从维修道出来的对手会一辆接一辆撞上去。
    const aside = 2 * SAFETY_CAR.parkBefore;
    const parked = 1 - smooth(gone, 0, aside) + smooth(gone, this.length - aside, this.length);
    return this.laneLateral * (1 - leaving + returning) + (PIT.laneWidth / 2) * parked;
  }

  /** 在赛道上,后面的车要跟着它。 */
  private get onTrack(): boolean {
    return this.gone > this.out[0] && this.gone < this.back[1];
  }

  reset(): void {
    this.phase = 'none';
    this.used = false;
    this.gone = this.pending = this.speed = this.giveBack = this.punished = this.green = this.headArc = this.restartFor = this.lostFor = 0;
    this.takeBack = false;
    this.head = -1;
    this.caps.fill(Infinity);
    for (const list of [this.hurt, this.still, this.before, this.robbed, this.yielding]) list.fill(0);
  }

  /** 每个固定步一次,在名次和赛制更新之后。 */
  update(dt: number, cars: readonly Runner[], standings: Standings, session: RaceSession): void {
    this.punished = Math.max(0, this.punished - dt);
    this.green = Math.max(0, this.green - dt);
    if (session.phase !== 'running') {
      if (this.active) this.finish();
      return;
    }
    if (this.phase === 'none') this.watch(dt, cars, standings, session);
    this.drive(dt, cars, standings);
    if (this.active) {
      this.lead(dt, cars);
      this.police(dt, cars, session);
    }
  }

  private watch(dt: number, cars: readonly Runner[], standings: Standings, session: RaceSession): void {
    const C = SAFETY_CAR;
    this.pending = Math.max(0, this.pending - dt);
    if (this.pending > 0 && this.near(cars, standings) && this.allowed(standings, session)) {
      this.deploy(standings, session);
      return;
    }
    for (let i = 0; i < this.hurt.length; i++) {
      const car = cars[i];
      if (car === undefined) continue;
      const hit = Math.max(car.wallNormalSpeed, car.bumpSpeed);
      this.hurt[i] = hit >= C.accidentSpeed ? C.accidentMemory : Math.max(0, (this.hurt[i] as number) - dt);
      this.still[i] = (this.hurt[i] as number) > 0 && car.groundSpeed < C.stoppedSpeed ? (this.still[i] as number) + dt : 0;
      if ((this.still[i] as number) >= C.stoppedFor) this.pending = C.decideWithin;
    }
  }

  /** 领先的车离出口不太远才值得出动:还差大半圈的话,光等它就要一分多钟,事故早清完了。 */
  private near(cars: readonly Runner[], standings: Standings): boolean {
    const leader = cars[standings.rows.indexOf(standings.order[0] as Standings['rows'][number])];
    if (leader === undefined) return false;
    const gap = wrap(this.home + this.out[0] - leader.arc, this.length);
    return gap > SAFETY_CAR.pickUp[1] && gap < SAFETY_CAR.reach;
  }

  private allowed(standings: Standings, session: RaceSession): boolean {
    const leader = standings.order[0];
    return !this.used && this.gone === 0 && leader !== undefined && session.elapsed > SAFETY_CAR.notBefore && leader.laps < session.totalLaps - 1;
  }

  deploy(standings: Standings, session: RaceSession): void {
    const at = standings.order[0]?.distance ?? 0;
    this.phase = 'deployed';
    this.used = true;
    this.before.fill(0);
    this.robbed.fill(0);
    this.yielding.fill(0);
    this.lostFor = 0;
    // 接上领先的车是下一次路过出口,放行是再下一次过线。
    const pickUp = this.home + this.out[0] - SAFETY_CAR.pickUp[0];
    const lap = Math.ceil((at - pickUp) / this.length);
    // 往少里补:多出来的那半圈算比赛的,不然补着补着比赛就长了一倍。
    session.extend(Math.max(1, Math.floor(((lap + 1) * this.length - at) / this.length)));
  }

  private finish(): void {
    this.phase = 'none';
    this.caps.fill(Infinity);
    this.giveBack = 0;
    this.takeBack = false;
    this.robbed.fill(0);
    this.yielding.fill(0);
    this.green = SAFETY_CAR.greenSeconds;
  }

  /** 安全车自己怎么开。 */
  private drive(dt: number, cars: readonly Runner[], standings: Standings): void {
    const C = SAFETY_CAR;
    if (this.phase === 'deployed') {
      const row = standings.order.find((r) => !this.stopped(cars[standings.rows.indexOf(r)]));
      const leader = row === undefined ? undefined : cars[standings.rows.indexOf(row)];
      if (leader === undefined) return;
      const gap = wrap(this.home + this.out[0] - leader.arc, this.length);
      if (gap < C.pickUp[0] || gap > C.pickUp[1]) return;
      this.phase = 'leading';
    }
    if (this.phase === 'none' && this.gone === 0) return;

    let wanted = this.pace[Math.floor((this.arc / this.length) * this.pace.length) % this.pace.length] as number;
    if (this.gone < this.out[0] || this.gone > this.back[0]) wanted = Math.min(wanted, C.laneSpeed);
    if (this.onTrack && this.gone > this.out[1]) {
      // 领先的车没跟上就等等它。
      const follower = this.follower(cars);
      const gap = follower < 0 ? Infinity : wrap(this.arc - (cars[follower] as Runner).arc, this.length);
      if (gap > C.waitGap) wanted = Math.min(wanted, C.waitSpeed);
    }
    // 停进车位。
    wanted = Math.min(wanted, Math.sqrt(2 * C.brake * Math.max(0, this.length - this.gone)) + 0.3);
    this.speed += clamp(wanted - this.speed, -C.brake * dt, C.accel * dt);
    this.gone += this.speed * dt;
    if (this.gone >= this.length) {
      this.gone = 0;
      this.speed = 0;
    }

    if (this.phase === 'leading' && this.gone > this.back[0] - C.noticeBefore) this.phase = 'thisLap';
    if (this.phase === 'thisLap' && this.gone >= this.back[1]) {
      this.phase = 'restart';
      this.head = this.follower(cars);
      this.headArc = cars[this.head]?.arc ?? 0;
      this.restartFor = 0;
    }
  }

  /** 给每辆车定速度上限,看领头的过没过线。 */
  private lead(dt: number, cars: readonly Runner[]): void {
    const C = SAFETY_CAR;
    if (this.phase === 'restart') {
      const arc = cars[this.head]?.arc ?? 0;
      this.restartFor += dt;
      const crossed = this.headArc - arc > this.length / 2;
      this.headArc = arc;
      if (crossed || this.restartFor > C.restartLimit) {
        this.finish();
        return;
      }
    }
    for (let i = 0; i < this.caps.length; i++) {
      const car = cars[i];
      if (car === undefined) continue;
      let cap: number = this.phase === 'deployed' ? C.slowPace : this.phase === 'restart' && i === this.head ? C.restartPace : C.catchPace;
      let nearest = this.length;
      let speed = 0;
      for (let j = 0; j < cars.length; j++) {
        const other = cars[j];
        // 停在路上的可以绕过去;玩家正在还位置,别跟在他后面。
        if (j === i || other === undefined || this.stopped(other) || (j === 0 && this.robbed[i] === 1)) continue;
        const gap = wrap(other.arc - car.arc, this.length);
        if (gap < nearest) {
          nearest = gap;
          speed = other.groundSpeed;
        }
      }
      if (this.onTrack) {
        const gap = wrap(this.arc - car.arc, this.length);
        if (gap < nearest) {
          nearest = gap;
          speed = this.speed;
        }
      }
      if (nearest < C.followFrom) cap = Math.min(cap, followSpeed(nearest, speed, car.groundSpeed));
      // 抢了玩家位置的减速,等他过去。
      if ((this.yielding[i] as number) > 0) cap = Math.min(cap, Math.max(C.yieldSlowest, (cars[0] as Runner).groundSpeed - C.yieldSlower));
      this.caps[i] = cap;
    }
  }

  /**
   * 玩家超了车就给几秒让回去,不让就罚时。停着的、冲出去的可以超。
   *
   * 反过来也一样:对手超了玩家,位置还是玩家的,超回去不算违规,对手减速等着。玩家自己停住、
   * 冲出去久了才算丢了位置。
   */
  private police(dt: number, cars: readonly Runner[], session: RaceSession): void {
    const C = SAFETY_CAR;
    const player = cars[0];
    if (player === undefined || !this.active) return;
    let guilty = false;
    this.takeBack = false;
    this.lostFor = this.stopped(player) ? this.lostFor + dt : 0;
    const lost = player.inPit || this.lostFor > C.lostAfter;
    for (let j = 1; j < this.before.length; j++) {
      const car = j < cars.length ? cars[j] : null;
      if (car === undefined) continue;
      const arc = car === null ? this.arc : car.arc;
      const gone = car === null ? !this.onTrack : this.stopped(car);
      let gap = wrap(arc - player.arc, this.length);
      if (gap > this.length / 2) gap -= this.length;
      this.robbed[j] = 0;
      const was = this.before[j] as number;
      const waits = Math.max(0, (this.yielding[j] as number) - dt);
      this.yielding[j] = 0;
      if (gone || Math.abs(gap) > C.watchReach) this.before[j] = 0;
      else if (gap > C.passedBy) {
        // 安全车本来就要开到玩家前面去。
        if (car === null || lost || was < 2 || (was === 3 && waits === 0)) this.before[j] = 1;
        else {
          this.before[j] = 3;
          this.yielding[j] = was === 2 ? C.yieldSeconds : waits;
          this.takeBack = true;
        }
      } else if (gap < -C.passedBy) {
        if (was === 1) {
          this.robbed[j] = 1;
          guilty = true;
        } else this.before[j] = 2;
      } else if (was === 3) {
        // 正并排着过:继续让,分出前后再说。
        this.yielding[j] = Math.max(waits, dt);
        this.takeBack = true;
      }
    }
    if (!guilty) {
      this.giveBack = 0;
      return;
    }
    if (this.giveBack === 0) this.giveBack = C.giveBackSeconds;
    this.giveBack = Math.max(0, this.giveBack - dt);
    if (this.giveBack > 0) return;
    session.penalise('player', C.penaltySeconds);
    this.punished = C.penaltyShown;
    // 罚过了,位置就归他。
    for (let j = 1; j < this.before.length; j++) if (this.robbed[j] === 1) this.before[j] = this.robbed[j] = 0;
  }

  private stopped(car: Runner | undefined): boolean {
    return car === undefined || car.inPit || car.groundSpeed < SAFETY_CAR.stoppedSpeed || !car.onTrack;
  }

  /** 安全车后面最近的那辆。 */
  private follower(cars: readonly Runner[]): number {
    let best = -1;
    let nearest = Infinity;
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i] as Runner;
      if (this.stopped(car)) continue;
      const gap = wrap(this.arc - car.arc, this.length);
      if (gap < nearest) {
        nearest = gap;
        best = i;
      }
    }
    return best;
  }
}

function smooth(x: number, from: number, to: number): number {
  const t = clamp((x - from) / (to - from), 0, 1);
  return t * t * (3 - 2 * t);
}
