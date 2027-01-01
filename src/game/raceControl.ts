import { wrap } from '../core/mathx';
import type { RaceSession } from './raceSession';
import type { Standings } from './standings';
import { RACE_CONTROL } from './tuning';

/**
 * 赛事控制:三个计时段和旗语。**只看、只报,不罚**:慢车、黄旗、套圈都不改任何人的速度和成绩。
 *
 * 计时段的颜色照真实转播:紫 = 全场最快,绿 = 自己最快,黄 = 没有更快。
 *
 * 所有状态都是数和定长数组,跟着倒带一起退(`StateTape`)。
 */

export const SECTORS = 3;

export enum Pace {
  None = 0,
  Purple = 1,
  Green = 2,
  Yellow = 3,
}

/** `safety` 往后几种由 `World` 按安全车和暖胎圈的状态点名(`RaceControl.notice`)。 */
export type Flag = 'none' | 'safety' | 'inThisLap' | 'restart' | 'giveBack' | 'takeBack' | 'penalty' | 'formation' | 'grid' | 'green' | 'yellow' | 'blue' | 'final' | 'chequered';

export interface Watched {
  readonly arc: number;
  readonly groundSpeed: number;
  readonly onTrack: boolean;
  readonly inPit?: boolean;
}

export class RaceControl {
  /** 玩家这一圈各段的用时(秒)和颜色;还没跑完的是 0。 */
  readonly times = [0, 0, 0];
  readonly paces: number[] = [Pace.None, Pace.None, Pace.None];
  flag: Flag = 'none';
  /** 比别的旗都要紧的通告;安全车带队时所有岗亭都闪黄灯。 */
  notice: Flag = 'none';
  neutral = false;
  /** 玩家前方那起事故的位置(弧长),没有是 −1。 */
  trouble = -1;

  /** 各车跑过了几段、上一段在什么时刻跑完的。 */
  private readonly passed: number[];
  private readonly since: number[];
  private readonly personal: number[];
  private readonly overall = new Array<number>(SECTORS).fill(0);
  /** 各车慢了多久(秒),负数是正在恢复。 */
  private readonly slow: number[];
  /** 各车出事的位置(弧长),−1 是没事。 */
  private readonly incident: number[];
  private clearIn = 0;
  private greenFor = 0;
  private finalFor = 0;
  private seenLap = 0;
  private lapped = 0;
  private running = 0;
  private playerArc = 0;

  constructor(
    count: number,
    private readonly length: number,
  ) {
    this.passed = new Array<number>(count).fill(0);
    this.since = new Array<number>(count).fill(0);
    this.personal = new Array<number>(count * SECTORS).fill(0);
    this.slow = new Array<number>(count).fill(0);
    this.incident = new Array<number>(count).fill(-1);
  }

  /** `rolling`:各车是从半路起步的,过第一个计时点才开始掐。 */
  reset(rolling = false): void {
    for (const list of [this.times, this.paces, this.passed, this.since, this.personal, this.overall, this.slow]) list.fill(0);
    if (rolling) {
      this.passed.fill(Number.NaN);
      this.since.fill(-1);
    }
    this.incident.fill(-1);
    this.flag = this.notice = 'none';
    this.neutral = false;
    this.trouble = -1;
    this.clearIn = this.greenFor = this.finalFor = this.seenLap = this.lapped = this.running = 0;
  }

  /** 每个固定步一次,在名次和赛制更新之后。`pitting` 是玩家在不在维修道里。 */
  update(dt: number, cars: readonly Watched[], standings: Standings, session: RaceSession, pitting: boolean): void {
    this.running = session.phase === 'countdown' || session.phase === 'formation' ? 0 : 1;
    if (this.running === 0) {
      this.flag = this.notice;
      return;
    }
    this.playerArc = cars[0]?.arc ?? 0;
    this.time(dt, standings, session.elapsed);
    this.watch(dt, cars, session, pitting);
    this.wave(dt, standings, session);
  }

  private time(dt: number, standings: Standings, now: number): void {
    const part = this.length / SECTORS;
    if (this.clearIn > 0) {
      this.clearIn -= dt;
      // 新的一圈开跑几秒之后,把上一圈的擦掉。第一段还没跑完,不会擦错。
      if (this.clearIn <= 0) {
        this.times.fill(0);
        this.paces.fill(Pace.None);
      }
    }
    for (let i = 0; i < this.passed.length; i++) {
      const count = Math.floor((standings.rows[i]?.distance ?? 0) / part);
      const passed = this.passed[i] as number;
      if (Number.isNaN(passed)) this.passed[i] = count;
      if (!(count > passed)) continue;
      this.passed[i] = count;
      if ((this.since[i] as number) < 0) {
        this.since[i] = now;
        continue;
      }
      const sector = (count - 1) % SECTORS;
      const took = now - (this.since[i] as number);
      this.since[i] = now;
      const fastest = this.overall[sector] as number;
      const own = this.personal[i * SECTORS + sector] as number;
      const pace = fastest === 0 || took < fastest ? Pace.Purple : own === 0 || took < own ? Pace.Green : Pace.Yellow;
      if (pace === Pace.Purple) this.overall[sector] = took;
      if (own === 0 || took < own) this.personal[i * SECTORS + sector] = took;
      if (i !== 0) continue;
      this.times[sector] = took;
      this.paces[sector] = pace;
      if (sector === SECTORS - 1) this.clearIn = RACE_CONTROL.sectorHold;
    }
  }

  private watch(dt: number, cars: readonly Watched[], session: RaceSession, pitting: boolean): void {
    const C = RACE_CONTROL;
    for (let i = 0; i < this.slow.length; i++) {
      const car = cars[i];
      if (car === undefined) continue;
      const stuck = car.groundSpeed < C.slowSpeed || (!car.onTrack && car.groundSpeed < C.offTrackSpeed);
      const was = this.slow[i] as number;
      this.slow[i] = stuck ? Math.min(C.raiseAfter, Math.max(0, was) + dt) : Math.max(0, was - dt * (C.raiseAfter / C.clearAfter));
      // 刚起步谁都慢;冲过线的车本来就要停。
      const excused = session.elapsed < C.graceSeconds || (i === 0 && pitting) || car.inPit === true;
      if (excused) this.slow[i] = 0;
      if (this.slow[i] === 0) this.incident[i] = -1;
      else if ((this.slow[i] as number) >= C.raiseAfter) this.incident[i] = session.phase === 'running' && !finished(session, i) ? car.arc : -1;
    }
  }

  private wave(dt: number, standings: Standings, session: RaceSession): void {
    const C = RACE_CONTROL;
    const before = this.trouble;
    let nearest: number = C.yellowAhead;
    this.trouble = -1;
    for (let i = 1; i < this.incident.length; i++) {
      const arc = this.incident[i] as number;
      if (arc < 0) continue;
      const ahead = this.ahead(this.playerArc, arc);
      if (ahead < nearest) {
        nearest = ahead;
        this.trouble = arc;
      }
    }
    // 过了出事的地方,或者车清走了:挥绿旗,可以全力跑了。
    if (before >= 0 && this.trouble < 0) this.greenFor = C.greenSeconds;
    else this.greenFor = Math.max(0, this.greenFor - dt);

    const player = standings.rows[0];
    this.lapped = 0;
    for (const row of standings.rows) {
      const lead = row.distance - (player?.distance ?? 0);
      if (lead < this.length / 2) continue;
      const behind = this.length - (lead % this.length);
      if (behind < C.blueBehind) this.lapped = 1;
    }

    const lap = player?.laps ?? 0;
    if (lap !== this.seenLap) {
      this.seenLap = lap;
      if (lap === session.totalLaps - 1) this.finalFor = C.finalSeconds;
    } else this.finalFor = Math.max(0, this.finalFor - dt);

    this.flag = finished(session, 0)
      ? 'chequered'
      : this.notice !== 'none'
        ? this.notice
      : this.trouble >= 0
        ? 'yellow'
        : this.lapped === 1
          ? 'blue'
          : this.greenFor > 0
            ? 'green'
            : this.finalFor > 0
              ? 'final'
              : 'none';
  }

  /** `arc` 处的岗亭该亮什么灯。 */
  lightAt(arc: number, elapsed: number): 'none' | 'green' | 'yellow' | 'blue' {
    if (this.running === 0) return 'none';
    if (this.neutral) return 'yellow';
    const C = RACE_CONTROL;
    for (const at of this.incident) if (at >= 0 && this.ahead(arc, at) < C.postReach) return 'yellow';
    if (elapsed < C.startGreen) return 'green';
    if (this.lapped === 1 && this.ahead(this.playerArc, arc) < C.postReach) return 'blue';
    return 'none';
  }

  /** 从 `from` 往前到 `to` 多远(米)。 */
  private ahead(from: number, to: number): number {
    return wrap(to - from, this.length);
  }
}

function finished(session: RaceSession, car: number): boolean {
  if (session.results.length === 0) return false;
  const id = car === 0 ? 'player' : `rival${car - 1}`;
  for (const result of session.results) if (result.id === id) return true;
  return false;
}
