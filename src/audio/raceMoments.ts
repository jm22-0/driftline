import { RACE_CALL } from '../game/tuning';

/** 比赛里值得喊一声的事。观众和解说都听它。 */
export type Moment =
  | { readonly kind: 'start' }
  /** 玩家的名次变了,而且守住了一小会儿。`by` 正的是往前。 */
  | { readonly kind: 'place'; readonly position: number; readonly by: number }
  /** 玩家撞了。`hard` 0..1。 */
  | { readonly kind: 'crash'; readonly hard: number }
  /** 对手撞了。`car` 是第几辆(从 0 数)。 */
  | { readonly kind: 'rivalCrash'; readonly car: number; readonly hard: number }
  /** 玩家和前车或后车贴了好一阵。 */
  | { readonly kind: 'battle'; readonly ahead: boolean }
  /** 玩家开始第几圈(从 2 数),`last` 是最后一圈。 */
  | { readonly kind: 'lap'; readonly lap: number; readonly last: boolean }
  | { readonly kind: 'finish'; readonly position: number };

export interface MomentCar {
  readonly wallNormalSpeed: number;
  readonly bumpSpeed: number;
}

export interface MomentScene {
  readonly session: { readonly phase: string; readonly totalLaps: number } | null;
  readonly standings: {
    readonly rows: readonly { readonly position: number; readonly laps: number; readonly gapToAhead: number; readonly gapToBehind: number }[];
  } | null;
}

/**
 * 盯着比赛、把状态变化翻译成一件件「事」。只吃普通数字,不碰声音,每个固定步调一次。
 *
 * 名次要守住 `placeHold` 秒才算数:并排的时候名次一秒能换好几回,跟着喊就成了笑话。
 */
export class RaceMoments {
  private phase = '';
  /** 玩家已经冲线:后面别的车怎么跑都不说了。 */
  private over = false;
  /** 已经报过的名次;0 是还没开始。 */
  private told = 0;
  private wanted = 0;
  private held = 0;
  private laps = 0;
  private fight = 0;
  private quiet = 0;
  private readonly cooldown: number[] = [];

  constructor(private readonly tell: (moment: Moment) => void) {}

  update(scene: MomentScene, player: MomentCar, rivals: readonly MomentCar[], dt: number): void {
    const { session, standings } = scene;
    const row = standings?.rows[0];
    if (session === null || row === undefined) return;
    const C = RACE_CALL;
    if (session.phase !== this.phase) {
      const before = this.phase;
      this.phase = session.phase;
      if (session.phase === 'countdown') this.reset();
      if (session.phase === 'running' && before === 'countdown') {
        this.reset();
        this.tell({ kind: 'start' });
      }
    }
    if (session.phase !== 'running' || this.over) return;

    this.crashes(player, rivals, dt);

    if (row.laps !== this.laps) {
      const done = row.laps;
      const forward = done > this.laps;
      this.laps = done;
      if (forward && done >= session.totalLaps) {
        this.tell({ kind: 'finish', position: row.position });
        this.over = true;
        return;
      }
      if (forward) this.tell({ kind: 'lap', lap: done + 1, last: done + 1 === session.totalLaps });
    }

    if (this.told === 0) this.told = row.position;
    if (row.position !== this.wanted) {
      this.wanted = row.position;
      this.held = 0;
    }
    this.held += dt;
    if (this.wanted !== this.told && this.held >= C.placeHold) {
      const by = this.told - this.wanted;
      this.told = this.wanted;
      this.fight = 0;
      this.tell({ kind: 'place', position: this.told, by });
    }

    const ahead = row.position > 1 && row.gapToAhead < C.battleGap;
    const behind = row.gapToBehind > 0 && row.gapToBehind < C.battleGap;
    this.quiet = Math.max(0, this.quiet - dt);
    this.fight = ahead || behind ? this.fight + dt : 0;
    if (this.fight >= C.battleSeconds && this.quiet === 0) {
      this.quiet = C.battleEvery;
      this.tell({ kind: 'battle', ahead });
    }
  }

  /** 倒过带:名次、圈数一下子变了,那不是超车,不要报。 */
  jump(): void {
    this.over = false;
    this.told = 0;
    this.held = 0;
    this.fight = 0;
  }

  private reset(): void {
    this.over = false;
    this.told = 0;
    this.wanted = 0;
    this.held = 0;
    this.laps = 0;
    this.fight = 0;
    this.quiet = 0;
    this.cooldown.length = 0;
  }

  private crashes(player: MomentCar, rivals: readonly MomentCar[], dt: number): void {
    const C = RACE_CALL;
    for (let i = 0; i <= rivals.length; i++) {
      const left = Math.max(0, (this.cooldown[i] ?? 0) - dt);
      this.cooldown[i] = left;
      const car = i === 0 ? player : rivals[i - 1];
      if (car === undefined || left > 0) continue;
      // 贴墙磨、并排蹭都算不上「撞了」。
      const speed = Math.max(car.wallNormalSpeed, car.bumpSpeed);
      if (speed < C.crashSpeed) continue;
      this.cooldown[i] = C.crashEvery;
      const hard = Math.min(1, speed / C.crashFull);
      this.tell(i === 0 ? { kind: 'crash', hard } : { kind: 'rivalCrash', car: i - 1, hard });
    }
  }
}
