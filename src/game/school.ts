import { clamp } from '../core/mathx';
import { findCorners } from './cornerHints';
import { racingLine, speedProfile } from './racingLine';
import type { TrackLayout } from './trackLayout';
import { DRIVING_LINE, SCHOOL } from './tuning';

export type LessonKind = 'launch' | 'braking' | 'line' | 'pit' | 'done';

export const LESSONS: readonly LessonKind[] = ['launch', 'braking', 'line', 'pit'];

/** 刚刚那个弯(或者那次进站)做得怎么样。 */
export type Remark = 'good' | 'fast' | 'wide' | 'loose' | null;

/** 这一步的车况,由 `World` 填。 */
export interface LessonFacts {
  readonly arc: number;
  readonly lateral: number;
  /** 米/秒。 */
  readonly speed: number;
  /** 这台车现在的抓地比例。 */
  readonly grip: number;
  readonly onTrack: boolean;
  readonly inPit: boolean;
  /** 这一局修完几次车(车位上停满了时间)。 */
  readonly servicing: boolean;
}

interface Bend {
  readonly start: number;
  readonly length: number;
}

/**
 * 新手教学:起步、刹车点、走线、进站,一样一样来。做到了才往下走,做不到就说哪儿不对,再来一个弯。
 *
 * 「开多快」「走哪儿」和地上的行车线、对手读的是同一份数据:教的和看见的才对得上。
 */
export class School {
  /** 第几课,等于 `LESSONS.length` 就是都学完了。 */
  step = 0;
  /** 这一课里做到了几个。 */
  count = 0;
  remark: Remark = null;
  /** 上一句评语还要挂多久(秒)。 */
  private hold = 0;
  private passed = false;
  private bend = -1;
  /** 这个弯里超速最多的一刻(实际 ÷ 该有的)、离线的距离累计、走了几步、有没有出去。 */
  private over = 0;
  private off = 0;
  private steps = 0;
  private left = false;
  private last = 0;
  private served = false;
  private readonly bends: readonly Bend[];
  private readonly limits: Float32Array;
  private readonly offset: Float32Array;
  private readonly length: number;

  constructor(private readonly layout: TrackLayout) {
    this.length = layout.totalLength;
    this.bends = findCorners(layout).map(({ start, end }) => ({ start, length: (end - start + this.length) % this.length }));
    this.limits = speedProfile(layout, DRIVING_LINE.pace);
    this.offset = racingLine(layout).offset;
  }

  get lesson(): LessonKind {
    return LESSONS[this.step] ?? 'done';
  }

  /** 这一课要做到几个。 */
  get goal(): number {
    return this.lesson === 'braking' || this.lesson === 'line' ? SCHOOL.bends : 1;
  }

  reset(): void {
    this.step = this.count = this.hold = this.last = 0;
    this.remark = null;
    this.passed = this.served = false;
    this.bend = -1;
  }

  update(facts: LessonFacts, dt: number): void {
    // 倒带、被拉回赛道:这个弯不算。
    const moved = Math.abs(facts.arc - this.last);
    if (Math.min(moved, this.length - moved) > SCHOOL.jump) this.bend = -1;
    this.last = facts.arc;
    if (this.hold > 0) {
      this.hold -= dt;
      if (this.hold > 0) return;
      this.remark = null;
      if (this.passed) {
        this.passed = false;
        this.count = 0;
        this.bend = -1;
        this.step++;
      }
    }
    if (this.lesson === 'launch') {
      if (facts.speed >= SCHOOL.launch) this.say('good');
    } else if (this.lesson === 'pit') {
      if (facts.servicing) this.served = true;
      else if (this.served && !facts.inPit) this.say('good');
    } else if (this.lesson !== 'done') {
      this.watch(facts);
    }
  }

  private watch(facts: LessonFacts): void {
    const at = this.bends.findIndex(({ start, length }) => (facts.arc - start + this.length) % this.length <= length);
    if (at !== this.bend) {
      const was = this.bend;
      this.bend = at;
      if (was >= 0) this.judge();
      this.over = this.off = this.steps = 0;
      this.left = false;
      // 从弯中间开始的不算:前半截没看见。
      if (at >= 0 && (facts.arc - (this.bends[at] as Bend).start + this.length) % this.length > SCHOOL.jump) this.bend = -1;
    }
    if (this.bend < 0) return;
    const { samples, spacing } = this.layout;
    const row = clamp(Math.floor(facts.arc / spacing), 0, samples.length - 1);
    this.over = Math.max(this.over, facts.speed / ((this.limits[row] as number) * Math.sqrt(Math.max(facts.grip, 0.1))));
    // 走线的正负和 `lateral` 相反,见 `RacingLine.offset`。
    this.off += Math.abs(facts.lateral + (this.offset[row] as number));
    this.steps++;
    if (!facts.onTrack) this.left = true;
  }

  private judge(): void {
    if (this.steps === 0) return;
    if (this.left) this.say('wide');
    else if (this.over > SCHOOL.overspeed) this.say('fast');
    else if (this.lesson === 'line' && this.off / this.steps > SCHOOL.offLine) this.say('loose');
    else this.say('good');
  }

  private say(remark: Remark): void {
    this.remark = remark;
    this.hold = SCHOOL.remark;
    if (remark === 'good' && ++this.count >= this.goal) this.passed = true;
  }
}
