import { RACE_FORMAT } from './tuning';
import type { Standings } from './standings';

/** 赛事阶段。 */
export type RacePhase = 'formation' | 'countdown' | 'running' | 'finished';

/** 一辆车的完赛结果。 */
export interface RaceResult {
  readonly id: string;
  /** 完赛名次,1 = 冠军。 */
  readonly position: number;
  /** 从发车到冲线的总用时(秒)。 */
  readonly time: number;
}

/**
 * 赛制(M7 最后一格):把「无限刷圈的计时赛」变成「跑 N 圈就结束」。
 *
 * 阶段:
 *
 * - `formation` —— 暖胎圈(只在带安全车的比赛里有),见 `formationLap.ts`。
 * - `countdown` —— 发车倒计时。这期间**输入被锁住**(`inputLocked`),
 *   `World` 会把油门/刹车/转向清零。抢跑不做判罚,只是压根动不了。
 * - `running` —— 正常比赛。每辆车跑满 `lapCount` 圈就记一次完赛。
 * - `finished` —— 所有车都完赛,或者冠军冲线之后又过了
 *   `RACE_FORMAT.finishGrace` 秒(否则被套圈的车会让结算画面一直等)。
 *
 * ## 为什么完赛判定读 `Standings` 而不是 `Race`
 *
 * `Race` 只伺候玩家(它还管纪录持久化),对手车根本没接进去。`Standings`
 * 的 `laps` 是从弧长累计推出来的,**每辆车都有**,而且跨起跑线不会抖
 * (见 `standings.ts` 的类注释)。名次也现成。
 *
 * ## 测试模式
 *
 * `?test=1` 下由 `World` 直接 `begin({ skipCountdown: true })`:截图回路要
 * 逐帧确定,不能让前 180 帧全耗在倒计时上——既有的冒烟测试从第 60 帧就开始
 * 断言车在动。真人游戏走开始菜单,倒计时在那之后。
 */
export class RaceSession {
  phase: RacePhase = 'countdown';
  /** 倒计时剩余秒数,`running` 之后恒为 0。 */
  countdown: number = RACE_FORMAT.countdownSeconds;
  /** 发车之后经过的时间(秒)。倒计时期间不走。 */
  elapsed = 0;
  /** 已完赛的车,按冲线顺序。 */
  readonly results: RaceResult[] = [];

  /** 安全车带队的圈数往赛程里补。 */
  extraLaps = 0;
  /** 玩家被罚的秒数,冲线时加进总用时。 */
  penalty = 0;

  /** 计时的一节(练习、排位、计时赛):不比谁先到,由 `close()` 收场。 */
  open = false;

  private lapCount: number;
  /** 冠军冲线的时刻,还没有人完赛时是 null。 */
  private winnerTime: number | null = null;

  constructor(lapCount: number = RACE_FORMAT.lapCount) {
    this.lapCount = Math.max(1, Math.floor(lapCount));
  }

  get totalLaps(): number {
    return this.lapCount + this.extraLaps;
  }

  extend(laps: number): void {
    this.extraLaps += laps;
  }

  /** 目前只有玩家会违规:对手由 `RacingPilot` 守规矩。 */
  penalise(id: 'player', seconds: number): void {
    if (!this.hasFinished(id)) this.penalty += seconds;
  }

  /** 输入是否被锁住(倒计时中,或者比赛已经结束)。 */
  get inputLocked(): boolean {
    return this.phase === 'countdown' || this.phase === 'finished';
  }

  /** 重开一局。`skipCountdown` 给测试模式用,见类注释。 */
  begin(options: { skipCountdown?: boolean; formation?: boolean; /** 换一节时圈数跟着换。 */ laps?: number; open?: boolean } = {}): void {
    if (options.laps !== undefined) this.lapCount = Math.max(1, Math.floor(options.laps));
    this.open = options.open === true;
    this.results.length = 0;
    this.winnerTime = null;
    this.elapsed = 0;
    this.extraLaps = 0;
    this.penalty = 0;
    if (options.formation === true) {
      this.phase = 'formation';
      this.countdown = 0;
    } else if (options.skipCountdown === true || this.open) {
      this.phase = 'running';
      this.countdown = 0;
    } else {
      this.phase = 'countdown';
      this.countdown = RACE_FORMAT.countdownSeconds;
    }
  }

  /** 某辆车是否已经完赛。 */
  hasFinished(id: string): boolean {
    return this.results.some((r) => r.id === id);
  }

  resultOf(id: string): RaceResult | null {
    return this.results.find((r) => r.id === id) ?? null;
  }

  /** 每个固定步调一次,在 `Standings.update()` 之后。 */
  update(dt: number, standings: Standings | null): void {
    if (this.phase === 'countdown') {
      this.countdown = Math.max(0, this.countdown - dt);
      if (this.countdown <= 0) {
        this.phase = 'running';
      }
      return;
    }
    if (this.phase === 'finished' || this.phase === 'formation' || standings === null) {
      return;
    }

    this.elapsed += dt;
    if (this.open) return;

    // 按当前名次顺序遍历,冲线顺序才和名次一致(同一帧多车完赛时尤其重要)。
    for (const row of standings.order) {
      if (row.laps < this.totalLaps || this.hasFinished(row.id)) {
        continue;
      }
      this.results.push({ id: row.id, position: this.results.length + 1, time: this.elapsed + (row.id === 'player' ? this.penalty : 0) });
      if (this.penalty > 0) this.rank();
      if (this.winnerTime === null) {
        this.winnerTime = this.elapsed;
      }
    }

    const everyoneDone = this.results.length >= standings.rows.length;
    // 玩家还在跑就不能收:照目标时间跑,到终点也比头车晚两分钟,二十秒就收等于每场都判未完赛。
    const playerOut = standings.rowOf('player') !== null && !this.hasFinished('player');
    const graceExpired =
      this.winnerTime !== null && this.elapsed - this.winnerTime >= (playerOut ? RACE_FORMAT.playerGrace : RACE_FORMAT.finishGrace);
    if (everyoneDone || graceExpired) {
      this.finish(standings);
    }
  }

  /** 计时的一节到点了:成绩就是各车的最快圈,没跑出来的是 0。 */
  close(order: readonly string[], best: readonly number[]): void {
    this.results.length = 0;
    order.forEach((id, i) => this.results.push({ id, position: i + 1, time: best[i] ?? 0 }));
    this.phase = 'finished';
  }

  /**
   * 收尾:还没冲线的车按当时名次补进结果里(被套圈/被撞坏的车也要有个名次,
   * 不能从结算画面里凭空消失)。
   */
  private finish(standings: Standings): void {
    for (const row of standings.order) {
      if (!this.hasFinished(row.id)) {
        this.results.push({ id: row.id, position: this.results.length + 1, time: 0 });
      }
    }
    this.phase = 'finished';
  }

  /** 有人被罚时,冲线的先后不再是名次。 */
  private rank(): void {
    const sorted = [...this.results].sort((a, b) => a.time - b.time);
    sorted.forEach(({ id, time }, i) => (this.results[i] = { id, position: i + 1, time }));
  }
}
