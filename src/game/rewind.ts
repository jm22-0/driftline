import { clamp, lerp } from '../core/mathx';
import { FIXED_DT } from '../core/loop';
import { StateTape } from '../core/stateTape';
import { REWIND } from './tuning';

/*
 * 倒带。平时每一步录一格;倒的时候把磁带往回放,画面上看到的就是整个赛场倒着走;
 * 松手之后从停下的那一格接着跑。
 *
 * 点一下倒 `REWIND.tap` 秒,按住一直倒到 `REWIND.seconds` 秒。
 *
 * 两盘磁带:车和规则每一步一格;烟、火花、碎屑的数据量大得多,隔几步一格,中间靠速度外推。
 */

export interface RewindParts {
  /** 车、规则、镜头,每步都录。 */
  readonly fine: StateTape;
  /** 粒子,每 `REWIND.particleEvery` 步录一格。 */
  readonly coarse: StateTape;
  /** 磁带退到第 `step` 格之后,把跟着状态走的画面摆好。 */
  loaded(step: number): void;
  /** 录完第 `step` 格。 */
  recorded(step: number): void;
  /** 停在第 `step` 格,从这儿接着跑。 */
  resumed(step: number): void;
}

const EVERY = REWIND.particleEvery;

export class Rewind {
  active = false;
  private held = false;
  private from = 0;
  private cursor = 0;
  private before = 0;
  private rate = 0;
  private shown = -1;

  constructor(private readonly parts: RewindParts) {}

  /** 已经倒回去多少秒。 */
  get seconds(): number {
    return this.active ? (this.from - this.cursor) * FIXED_DT : 0;
  }

  /** 一步倒几格,给声音用。 */
  get speed(): number {
    return this.active ? this.rate : 0;
  }

  record(): void {
    const step = this.parts.fine.record();
    if (step % EVERY === 0) this.parts.coarse.record();
    this.parts.recorded(step);
  }

  /** 按下。正在自动倒的时候再按一下就是「停在这儿」。返回有没有开始倒。 */
  press(): boolean {
    if (this.active) {
      this.stop();
      return false;
    }
    const { fine } = this.parts;
    if (fine.last - fine.first < REWIND.least / FIXED_DT) return false;
    this.active = true;
    this.held = true;
    this.from = this.cursor = this.before = fine.last;
    this.rate = 0;
    this.shown = -1;
    return true;
  }

  release(): void {
    this.held = false;
  }

  /** 倒着走一步。 */
  step(): void {
    const { fine } = this.parts;
    this.rate = Math.min(REWIND.rate, this.rate + (REWIND.rate * FIXED_DT) / REWIND.spinUp);
    this.before = this.cursor;
    // 粒子的第一格可能比车的晚一点,别倒过了头。
    const floor = Math.max(fine.first, this.parts.coarse.first * EVERY, this.from - REWIND.seconds / FIXED_DT);
    const goal = this.held ? floor : Math.max(floor, this.from - REWIND.tap / FIXED_DT);
    this.cursor = Math.max(goal, this.cursor - this.rate);
    if (this.cursor <= goal && this.before <= goal) this.stop();
  }

  /** 摆出这一帧,返回两格之间走到了哪儿(传给 `present`)。 */
  show(alpha: number): number {
    const at = lerp(this.before, this.cursor, alpha);
    const step = clamp(Math.ceil(at), this.parts.fine.first, this.parts.fine.last);
    this.load(step);
    return clamp(at - step + 1, 0, 1);
  }

  /** 粒子那一格比车早几秒。 */
  get particleLag(): number {
    return this.active ? (this.shown % EVERY) * FIXED_DT : 0;
  }

  private load(step: number): void {
    if (step === this.shown) return;
    this.shown = step;
    this.parts.fine.load(step);
    const { coarse } = this.parts;
    coarse.load(clamp(Math.floor(step / EVERY), coarse.first, coarse.last));
    this.parts.loaded(step);
  }

  private stop(): void {
    const step = Math.ceil(this.cursor);
    this.load(step);
    this.active = false;
    this.held = false;
    this.parts.fine.cut(step);
    this.parts.coarse.cut(Math.floor(step / EVERY));
    this.parts.resumed(step);
  }

  /** 重开一场:之前的都不算了。 */
  clear(): void {
    this.active = false;
    this.held = false;
    this.parts.fine.clear();
    this.parts.coarse.clear();
  }
}
