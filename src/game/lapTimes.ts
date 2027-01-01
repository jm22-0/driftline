import type { StandingRow } from './standings';

/**
 * 练习和排位的成绩表:每辆车跑过的最快一圈。0 号是玩家。
 *
 * 对手没有检查点,拿累计里程过线来掐表:它们不抄近道。玩家的由 `Race` 报过来 ——
 * 漏了检查点的圈、倒过带的圈都不算。
 */
export class LapTimes {
  /** 各车最快一圈(秒),0 是还没有成绩。 */
  readonly best: number[];
  /** 按成绩排好的车。没有成绩的排在后面,照各自的快慢;玩家没有成绩就是最后一个。 */
  readonly order: number[];
  /** 各车跑到了第几圈、这一圈从什么时刻开始。−1:还没过过线,这一圈不算。 */
  private readonly lap: number[];
  private readonly since: number[];

  constructor(count: number) {
    this.best = new Array<number>(count).fill(0);
    this.lap = new Array<number>(count).fill(0);
    this.since = new Array<number>(count).fill(-1);
    this.order = Array.from({ length: count }, (_, i) => i);
    this.sort();
  }

  reset(rows: readonly StandingRow[], length: number): void {
    this.best.fill(0);
    this.since.fill(-1);
    rows.forEach(({ distance }, i) => (this.lap[i] = Math.floor(distance / length)));
    this.sort();
  }

  update(rows: readonly StandingRow[], length: number, now: number): void {
    for (let i = 1; i < this.best.length; i++) {
      const lap = Math.floor((rows[i]?.distance ?? 0) / length);
      if (lap <= (this.lap[i] as number)) continue;
      this.lap[i] = lap;
      const from = this.since[i] as number;
      this.since[i] = now;
      if (from >= 0) this.set(i, now - from);
    }
  }

  /** 记一圈,比原来快才算。 */
  set(index: number, time: number): void {
    const before = this.best[index];
    if (before === undefined || !(time > 0) || (before > 0 && before <= time)) return;
    this.best[index] = time;
    this.sort();
  }

  private sort(): void {
    const key = (i: number): number => ((this.best[i] as number) > 0 ? (this.best[i] as number) : 1e6 + (i === 0 ? this.best.length : i));
    this.order.sort((a, b) => key(a) - key(b));
  }
}
