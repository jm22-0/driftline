import { hash } from '../core/hash';
import type { InputFrame } from '../core/input';
import { clamp, wrap, wrapAngle } from '../core/mathx';
import { raceFuelLitres } from './fuel';
import { type PitLane, type PitService, PitStop, pitLaneWidthAt, planService, rowAtArc } from './pitLane';
import type { TrackLayout } from './trackLayout';
import { FUEL, PIT, PIT_AI } from './tuning';
import { CROSSOVER_DAMP, type TyreKind, suitedTyre } from './tyres';
import type { Vehicle } from './vehicle';

/** 按剩下的圈数加油:加满等于白背几十公斤出去。 */
export function serviceFor(car: Vehicle, lapsDone: number, totalLaps: number, trackLength: number, next: TyreKind): PitService {
  const wanted = raceFuelLitres(Math.max(0, totalLaps - lapsDone) + PIT.refuelReserveLaps, trackLength);
  return planService(car.fuel, car.condition, wanted, car.tyre, next);
}

export function applyService(car: Vehicle, service: PitService): void {
  if (service.refuelLitres > 0) car.fuel.refill(car.fuel.litres + service.refuelLitres);
  if (service.changeTires) {
    car.condition.tireWear = 0;
    car.fitTyre(service.tyre ?? car.tyre);
    car.tyres.fitFresh();
  }
  if (service.repair) car.condition.repair();
  // 停了十几秒,刹车当然也凉了。
  car.condition.brakeHeat = 0;
}

export type PitReason = 'damage' | 'wear' | 'fuel' | 'tyres';

/** 这一圈末尾要不要进站。`lapsDone` = 已经跑完几圈。 */
export function pitReason(car: Vehicle, index: number, lapsDone: number, totalLaps: number, damp: number, trackLength: number): PitReason | null {
  if (car.condition.damage >= PIT_AI.undriveable) return 'damage';
  // 最后一圈进站只会丢名次。
  if (lapsDone >= totalLaps - 1) return null;
  const jitter = 1 + PIT_AI.jitter * (2 * hash(index, 1) - 1);
  if (car.condition.damage >= PIT_AI.damage * jitter) return 'damage';
  if (car.condition.tireWear >= PIT_AI.wear * jitter) return 'wear';
  const need = ((totalLaps - lapsDone) * trackLength) / 1000 / FUEL.kmPerLitre;
  if (car.fuel.litres < need) return 'fuel';
  if (suitedTyre(damp) !== car.tyre && Math.abs(damp - CROSSOVER_DAMP) > PIT_AI.tyreMargin && reacts(index, lapsDone)) return 'tyres';
  return null;
}

/** 拖了一圈的那几辆,下一圈一定进。 */
function reacts(index: number, lapsDone: number): boolean {
  return hash(index, lapsDone + 7) < PIT_AI.reactChance || (lapsDone > 0 && hash(index, lapsDone + 6) >= PIT_AI.reactChance);
}

/** 安全车:不是 `Vehicle`,但在维修道里一样要给它让路。 */
export interface LaneCar {
  readonly active: boolean;
  readonly arc: number;
  readonly lateral: number;
  readonly speed: number;
}

export type CrewStage = 'racing' | 'in' | 'service' | 'out';

export interface CrewCar {
  stage: CrewStage;
  readonly slot: number;
  /** 上一次拿主意时跑完了几圈,每圈只拿一次。 */
  decided: number;
  stalled: number;
  readonly stop: PitStop;
}

/** 对手的进站:决定、开进去、停在自己的车位、作业、开出来。 */
export class PitCrew {
  readonly cars: CrewCar[] = [];
  private readonly entryArc: number;
  private readonly boxArc: number;
  private readonly wallEndArc: number;
  private readonly slots: number;

  constructor(private readonly layout: TrackLayout, private readonly lane: PitLane, count: number) {
    this.entryArc = lane.entryRow * lane.spacing;
    this.boxArc = (lane.boxEndRow + 1) * lane.spacing + PIT_AI.boxFirst;
    this.wallEndArc = lane.wallEndRow * lane.spacing;
    const room = this.signed(this.wallEndArc - this.boxArc) - PIT_AI.boxLast;
    this.slots = Math.max(1, Math.floor(room / PIT_AI.boxSpacing) + 1);
    for (let i = 0; i < count; i++) this.cars.push({ stage: 'racing', slot: i % this.slots, decided: -1, stalled: 0, stop: new PitStop() });
  }

  reset(): void {
    for (const car of this.cars) {
      car.stage = 'racing';
      car.decided = -1;
      car.stalled = 0;
      car.stop.reset();
    }
  }

  busy(index: number): boolean {
    return (this.cars[index]?.stage ?? 'racing') !== 'racing';
  }

  /** 车位中心的弧长。 */
  boxOf(index: number): number {
    return this.boxArc + (this.cars[index]?.slot ?? 0) * PIT_AI.boxSpacing;
  }

  private signed(distance: number): number {
    const length = this.lane.trackLength;
    return wrap(distance + length / 2, length) - length / 2;
  }

  /**
   * 在车手给出 `out` 之后调:进站途中改写它。进了维修道就整个接管;
   * 还在赛道上时只接方向,油门刹车取更保守的,弯速仍由车手管。
   */
  drive(
    index: number,
    car: Vehicle,
    out: InputFrame,
    others: readonly Vehicle[],
    dt: number,
    lapsDone: number,
    totalLaps: number,
    damp: number,
    mayEnter: boolean,
    safety: LaneCar | null = null,
  ): void {
    const state = this.cars[index];
    if (state === undefined) return;
    const lane = this.lane;
    const toEntry = this.signed(this.entryArc - car.arc);
    if (state.stage === 'racing') {
      if (!mayEnter || toEntry <= 0 || toEntry > PIT_AI.decideMetres || state.decided === lapsDone) return;
      state.decided = lapsDone;
      if (pitReason(car, index, lapsDone, totalLaps, damp, lane.trackLength) === null) return;
      // 车位被占着就下一圈再说。
      for (const other of this.cars) if (other !== state && other.stage !== 'racing' && other.stage !== 'out' && other.slot === state.slot) return;
      state.stage = 'in';
      state.stalled = 0;
      state.stop.phase = 'idle';
    }

    const toBox = this.signed(this.boxOf(index) - car.arc);
    const fast = (lane.lateralMin + lane.boxLateralMin) / 2;
    const boxSide = (lane.boxLateralMin + lane.lateralMax) / 2;
    const speed = car.groundSpeed;
    // 湿路上刹不住那么狠:照干路的刹车点进引道,车会推着头蹭上隔离墙。
    const grip = Math.min(1, car.planGrip);
    const wasServicing = state.stage === 'service';

    if (state.stage !== 'out') {
      const inside = Math.abs(toBox) < 3 && car.lateral > lane.boxLateralMin;
      const busy = state.stop.update(dt, inside, speed, () => serviceFor(car, lapsDone, totalLaps, lane.trackLength, suitedTyre(damp)));
      if (busy) state.stage = 'service';
      else if (wasServicing) {
        if (state.stop.service !== null) applyService(car, state.stop.service);
        state.stop.service = null;
        state.stage = 'out';
      } else if (toBox < -4 && toEntry < -PIT_AI.decideMetres / 2) {
        // 冲过了车位就直接开出去,不在维修道里倒车。
        state.stage = 'out';
      }
    }

    if (state.stage === 'service') {
      out.throttle = 0;
      out.reverse = 0;
      out.steer = 0;
      out.airBrake = 1;
      state.stalled = 0;
      return;
    }

    const pulling = state.stage === 'in' ? toBox < PIT_AI.pullIn : toBox > -2;
    // 引道是楔形的:沿着张开的那条边走,没张开的地方贴着赛道右缘。
    const ahead = car.arc + (state.stage === 'in' && toBox > PIT_AI.pullIn * 4 ? Math.max(PIT_AI.lookAhead, speed * PIT_AI.lookAheadTime) : PIT_AI.lookAhead);
    // 进来晚了的车是斜着切的:只看瞄点那儿多宽,半路上车头会蹭到还没张开的外墙。
    const width = Math.min(pitLaneWidthAt(lane, rowAtArc(lane, ahead)), pitLaneWidthAt(lane, rowAtArc(lane, car.arc + PIT_AI.noseAhead)) + PIT_AI.noseSlack);
    // 引道张开之前是赛道外面的松土,别早早开上去。
    const edge = this.layout.halfWidth - 1;
    const open = width > 0 ? clamp(lane.lateralMin + width - 1.5, edge, fast) : edge;
    let lateral = pulling && toBox > -4 ? boxSide : open;
    for (const other of others) {
      if (other === car || other.inPit || car.inPit || other.lateral < car.lateral) continue;
      if (Math.abs(this.signed(other.arc - car.arc)) < PIT_AI.besideAlong) lateral = Math.min(lateral, other.lateral - PIT_AI.besideAside);
    }
    if (state.stage !== 'in' || toEntry < PIT_AI.steerMetres) this.steer(car, ahead, lateral, out);

    // 引道那一下拐进去、再拐直,弯速跟着抓地的平方根走。
    let target = PIT.speedLimit * PIT_AI.speedShare * Math.sqrt(grip);
    const approaching = state.stage === 'in' && toEntry > 0 && toEntry <= PIT_AI.decideMetres;
    if (approaching) target = Math.sqrt(target * target + 2 * PIT_AI.approachBrake * grip * toEntry);
    if (state.stage === 'in') target = Math.min(target, toBox < 0.8 ? 0 : Math.max(1.5, Math.sqrt(2 * PIT_AI.brake * grip * toBox)));
    let held = false;
    for (const other of others) {
      if (other === car) continue;
      const gap = this.signed(other.arc - car.arc);
      // 要出车位:快车道上有车过来就等它过去。
      if (state.stage === 'out' && car.lateral > lane.boxLateralMin && speed < 3 && other.groundSpeed > 3 && other.inPit && gap < PIT_AI.followGap && gap > -PIT_AI.releaseBehind) held = true;
      // 从车位拐出来的时候,前面那个车位里停着的车不挡路,从它旁边过得去。
      if (state.stage === 'out' && other.groundSpeed < 1 && other.lateral > lane.boxLateralMin) continue;
      target = Math.min(target, this.queueCap(gap, other.lateral - car.lateral, grip));
    }
    if (safety?.active === true) {
      const gap = this.signed(safety.arc - car.arc);
      if (state.stage === 'out' && car.lateral > lane.boxLateralMin && speed < 3 && safety.speed > 3 && safety.lateral > lane.lateralMin && gap < PIT_AI.followGap && gap > -PIT_AI.releaseBehind) held = true;
      target = Math.min(target, this.queueCap(gap, safety.lateral - car.lateral, grip));
    }
    if (held) target = 0;

    const margin = target - speed;
    const throttle = margin > 0 ? clamp(0.2 + margin * 0.15, 0, 0.6) : 0;
    const brake = target === 0 ? 1 : clamp(-margin * 0.3, 0, 1);
    const past = this.signed(car.arc - this.wallEndArc);
    const merging = state.stage === 'out' && !car.inPit && past > 0;
    state.stalled = speed < 1 && !held ? state.stalled + dt : 0;
    if ((merging && (past > PIT_AI.mergeMetres || !this.chased(car, others))) || state.stalled > PIT_AI.stallSeconds) state.stage = 'racing';
    // 贴着边跑的时候油门刹车归车手:维修道的限速已经不管了。
    if (merging) return;
    const onTrack = approaching && !car.inPit;
    out.reverse = 0;
    out.throttle = onTrack ? Math.min(out.throttle, margin > 0 ? 1 : 0) : throttle;
    out.airBrake = onTrack ? Math.max(out.airBrake, brake) : brake;
  }

  /** 前面 `gap` 米、横向差 `aside` 米有车时还能开多快。 */
  private queueCap(gap: number, aside: number, grip: number): number {
    if (gap <= 0 || gap >= PIT_AI.followSight || Math.abs(aside) >= PIT_AI.followAside) return Infinity;
    return Math.sqrt(2 * PIT_AI.brake * grip * Math.max(0, gap - PIT_AI.followGap));
  }

  /** 后面几秒之内有没有更快的车要过来。 */
  private chased(car: Vehicle, others: readonly Vehicle[]): boolean {
    for (const other of others) {
      if (other === car || other.inPit) continue;
      const gap = this.signed(car.arc - other.arc);
      if (gap > -PIT_AI.besideAlong && gap < (other.groundSpeed - car.groundSpeed) * PIT_AI.mergeSeconds + PIT_AI.besideAlong) return true;
    }
    return false;
  }

  private steer(car: Vehicle, arc: number, lateral: number, out: InputFrame): void {
    const { samples, spacing } = this.layout;
    const count = samples.length;
    const at = arc / spacing;
    const i = Math.floor(at);
    const a = samples[((i % count) + count) % count];
    const b = samples[(((i + 1) % count) + count) % count];
    if (a === undefined || b === undefined) return;
    const t = at - i;
    const x = a.x + (b.x - a.x) * t - a.tangentZ * lateral;
    const z = a.z + (b.z - a.z) * t + a.tangentX * lateral;
    const error = wrapAngle(Math.atan2(x - car.position.x, z - car.position.z) - car.yaw);
    out.steer = clamp(-error * PIT_AI.steerGain, -1, 1);
  }
}
