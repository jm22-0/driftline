import { LIMITED_TOP_SPEED, RACE_CALL } from '../game/tuning';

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
  | { readonly kind: 'finish'; readonly position: number }
  /** 对手抢到了第一(玩家抢到的算 `place`)。 */
  | { readonly kind: 'leader'; readonly car: number }
  /** 几秒里连过几台车。 */
  | { readonly kind: 'charge' }
  /** 和旁边的车并排。 */
  | { readonly kind: 'side' }
  /** 最后一圈的后半圈。 */
  | { readonly kind: 'stretch' }
  /** 刚倒过带。 */
  | { readonly kind: 'rewind' }
  /** 暖胎圈开始、安全车出动、安全车这圈回去、恢复比赛。 */
  | { readonly kind: 'formation' | 'safety' | 'safetyIn' | 'restart' }
  /** 冲出赛道、甩尾、油门到底、停在路上、进站、出站、刷新最佳圈、车快散架、快没油。 */
  | { readonly kind: 'roll' | 'rivalRoll' | 'rainStart' | 'rainStop' }
  | { readonly kind: 'wide' | 'slide' | 'flat' | 'stuck' | 'pitIn' | 'pitOut' | 'best' | 'wreck' | 'fuel' };

export interface MomentCar {
  readonly wallNormalSpeed: number;
  readonly bumpSpeed: number;
  /** 翻过去了。 */
  readonly overturned?: boolean;
}

/** 玩家的车比对手多看几样。 */
export interface MomentPlayer extends MomentCar {
  readonly onTrack: boolean;
  readonly inPit: boolean;
  readonly groundSpeed: number;
  readonly lateralSpeed: number;
  readonly condition: { readonly damage: number };
  readonly fuel: { readonly fraction: number };
}

export interface MomentScene {
  readonly session: { readonly phase: string; readonly totalLaps: number } | null;
  readonly standings: {
    readonly rows: readonly { readonly position: number; readonly laps: number; readonly gapToAhead: number; readonly gapToBehind: number }[];
  } | null;
  readonly race?: { readonly isNewBestLap: boolean } | null;
  readonly safety?: { readonly phase: string } | null;
  /** 正在演的过场,没有是 null。 */
  readonly showing?: string | null;
  /** 玩家在这一圈里跑到了哪儿,0..1。 */
  readonly lapFraction?: number;
  /** 雨多大,0 不下。 */
  readonly raining?: number;
}

/**
 * 盯着比赛、把状态变化翻译成一件件「事」。只吃普通数字,不碰声音,每个固定步调一次。
 *
 * 名次要守住 `placeHold` 秒才算数:并排的时候名次一秒能换好几回,跟着喊就成了笑话。
 */
export class RaceMoments {
  private phase = '';
  private safety = 'none';
  /** 玩家已经冲线:后面别的车怎么跑都不说了。 */
  private over = false;
  /** 已经报过的名次;0 是还没开始。 */
  private told = 0;
  private wet: boolean | null = null;
  private wanted = 0;
  private held = 0;
  private laps = 0;
  private fight = 0;
  private quiet = 0;
  private readonly cooldown: number[] = [];
  /** 每种场面已经持续了多久、还要多久才能再报。 */
  private readonly lasting = new Map<string, number>();
  private readonly resting = new Map<string, number>();
  private clock = 0;
  /** 最近几次超车的时刻和名次,用来看是不是一路猛追。 */
  private chargeFrom = 0;
  private chargeAt = 0;
  private leader = -1;
  private inPit = false;
  private stretched = false;

  constructor(private readonly tell: (moment: Moment) => void) {}

  update(scene: MomentScene, player: MomentPlayer, rivals: readonly MomentCar[], dt: number): void {
    const { session, standings } = scene;
    const row = standings?.rows[0];
    // 扫发车格的时候车还停着,等演完再说「出发」。
    if (session === null || row === undefined || (scene.showing ?? null) !== null) return;
    const C = RACE_CALL;
    if (session.phase !== this.phase) {
      const before = this.phase;
      this.phase = session.phase;
      if (session.phase === 'countdown') this.reset();
      if (session.phase === 'formation') this.tell({ kind: 'formation' });
      if (session.phase === 'running' && before === 'countdown') {
        this.reset();
        this.tell({ kind: 'start' });
      }
    }
    if (session.phase !== 'running' || this.over) return;

    this.clock += dt;
    const queued = this.follow(scene.safety?.phase ?? 'none');
    this.crashes(player, rivals, dt);
    this.sky(scene.raining ?? 0);
    this.driving(player, row, queued, dt);
    this.front(scene, dt);

    if (row.laps !== this.laps) {
      const done = row.laps;
      const forward = done > this.laps;
      this.laps = done;
      if (forward && done >= session.totalLaps) {
        this.tell({ kind: 'finish', position: row.position });
        this.over = true;
        return;
      }
      const last = done + 1 === session.totalLaps;
      // 头一圈没有东西可比。
      if (forward && !last && done > 1 && scene.race?.isNewBestLap === true) this.tell({ kind: 'best' });
      else if (forward) this.tell({ kind: 'lap', lap: done + 1, last });
    }

    if (!this.stretched && session.totalLaps > 1 && row.laps === session.totalLaps - 1 && (scene.lapFraction ?? 0) > C.stretch) {
      this.stretched = true;
      this.tell({ kind: 'stretch' });
    }
    if (this.told === 0) this.told = this.chargeFrom = row.position;
    if (row.position !== this.wanted) {
      this.wanted = row.position;
      this.held = 0;
    }
    this.held += dt;
    if (this.wanted !== this.told && this.held >= C.placeHold) {
      const by = this.told - this.wanted;
      this.told = this.wanted;
      this.fight = 0;
      if (by < 0 || this.clock - this.chargeAt > C.chargeSeconds) {
        this.chargeFrom = this.told + Math.max(0, by);
        this.chargeAt = this.clock;
      }
      if (this.chargeFrom - this.told >= C.chargePlaces && this.told > 3) {
        this.chargeFrom = this.told;
        this.tell({ kind: 'charge' });
      } else this.tell({ kind: 'place', position: this.told, by });
    }

    const ahead = row.position > 1 && row.gapToAhead < C.battleGap;
    const behind = row.gapToBehind > 0 && row.gapToBehind < C.battleGap;
    this.quiet = Math.max(0, this.quiet - dt);
    this.fight = !queued && (ahead || behind) ? this.fight + dt : 0;
    if (this.fight >= C.battleSeconds && this.quiet === 0) {
      this.quiet = C.battleEvery;
      this.tell({ kind: 'battle', ahead });
    }
  }

  /** 安全车到了哪一步,变了就报。返回现在是不是排着队:挨得近不算在争位置。 */
  private follow(phase: string): boolean {
    if (phase !== this.safety) {
      const before = this.safety;
      this.safety = phase;
      if (phase === 'deployed') this.tell({ kind: 'safety' });
      else if (phase === 'thisLap' && before === 'leading') this.tell({ kind: 'safetyIn' });
      else if (phase === 'none') this.tell({ kind: 'restart' });
    }
    return phase !== 'none';
  }

  /** 倒过带:名次、圈数一下子变了,那不是超车,不要报。 */
  jump(): void {
    if (this.due('rewind', true, 0, RACE_CALL.rewindEvery, 0)) this.tell({ kind: 'rewind' });
    this.leader = -1;
    this.wet = null;
    // 倒回出动之前:那不是恢复比赛。
    this.safety = 'none';
    this.over = false;
    this.told = 0;
    this.held = 0;
    this.fight = 0;
  }

  private reset(): void {
    this.over = false;
    this.wet = null;
    this.safety = 'none';
    this.told = 0;
    this.wanted = 0;
    this.held = 0;
    this.laps = 0;
    this.fight = 0;
    this.quiet = 0;
    this.cooldown.length = 0;
    this.lasting.clear();
    this.resting.clear();
    this.clock = 0;
    this.chargeFrom = 0;
    this.chargeAt = 0;
    this.leader = -1;
    this.inPit = false;
    this.stretched = false;
  }

  /** `now` 连着成立 `hold` 秒就报一次,之后 `every` 秒里不再报。 */
  private due(name: string, now: boolean, hold: number, every: number, dt: number): boolean {
    const lasted = now ? (this.lasting.get(name) ?? 0) + dt : 0;
    this.lasting.set(name, lasted);
    if (!now || lasted < hold || this.clock < (this.resting.get(name) ?? 0)) return false;
    this.resting.set(name, this.clock + every);
    return true;
  }

  /** 玩家自己开出来的场面。 */
  private driving(player: MomentPlayer, row: { readonly gapToAhead: number; readonly gapToBehind: number; readonly position: number }, queued: boolean, dt: number): void {
    const C = RACE_CALL;
    const { groundSpeed: speed, onTrack, inPit } = player;
    if (inPit !== this.inPit) {
      this.inPit = inPit;
      if (this.clock > C.settle) this.tell({ kind: inPit ? 'pitIn' : 'pitOut' });
    }
    if (this.due('wide', !onTrack && !inPit && speed > C.wideSpeed, 0.35, 14, dt)) this.tell({ kind: 'wide' });
    if (this.due('slide', onTrack && speed > C.slideSpeed && Math.abs(player.lateralSpeed) > C.slideSideways, 0.3, 16, dt)) this.tell({ kind: 'slide' });
    if (this.due('flat', speed > LIMITED_TOP_SPEED * C.flatShare, 2.5, 70, dt)) this.tell({ kind: 'flat' });
    if (this.due('stuck', this.clock > C.settle && !inPit && speed < 1, 3.5, 30, dt)) this.tell({ kind: 'stuck' });
    const beside = (row.position > 1 && row.gapToAhead < C.sideGap) || (row.gapToBehind > 0 && row.gapToBehind < C.sideGap);
    if (this.due('side', this.clock > C.settle && speed > C.wideSpeed && beside && !queued, 1.2, 26, dt)) this.tell({ kind: 'side' });
    if (this.due('wreck', player.condition.damage > C.wreck, 2, 90, dt)) this.tell({ kind: 'wreck' });
    if (this.due('fuel', player.fuel.fraction < C.lowFuel, 1, 90, dt)) this.tell({ kind: 'fuel' });
  }

  /** 领头的换成了另一台对手车。 */
  private front(scene: MomentScene, dt: number): void {
    const now = scene.standings?.rows.findIndex((r) => r.position === 1) ?? -1;
    if (now < 0) return;
    if (this.leader < 0) this.leader = now;
    // 玩家抢到、丢掉第一由名次那条报。
    if (now === 0 || this.leader === 0) this.leader = now;
    if (this.due('leader', now !== this.leader, RACE_CALL.placeHold, 20, dt)) {
      this.leader = now;
      this.tell({ kind: 'leader', car: now - 1 });
    }
  }

  /** 半路下起来、半路停。开局那一刻是什么样就是什么样,不报。 */
  private sky(raining: number): void {
    const wet = this.wet === null ? raining > 0 : raining > (this.wet ? 0.03 : 0.12);
    if (this.wet !== null && wet !== this.wet) this.tell({ kind: wet ? 'rainStart' : 'rainStop' });
    this.wet = wet;
  }

  private crashes(player: MomentCar, rivals: readonly MomentCar[], dt: number): void {
    const C = RACE_CALL;
    if (this.due('roll', player.overturned === true, 0, C.rollEvery, dt)) this.tell({ kind: 'roll' });
    if (this.due('rivalRoll', rivals.some((car) => car.overturned === true), 0, C.rollEvery, dt)) this.tell({ kind: 'rivalRoll' });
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
