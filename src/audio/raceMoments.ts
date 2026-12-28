import { LIMITED_TOP_SPEED, RACE_CALL } from '../game/tuning';

/** 比赛里值得喊一声的事。观众和解说都听它。 */
export type Moment =
  | { readonly kind: 'start' }
  /** 玩家的名次变了,而且守住了一小会儿。`by` 正的是往前。`car`:和谁换的,第几号对手;下面几件也一样。 */
  | { readonly kind: 'place'; readonly position: number; readonly by: number; readonly car?: number }
  /** 玩家撞了。`hard` 0..1。 */
  | { readonly kind: 'crash'; readonly hard: number }
  /** 对手撞了。`car` 是第几辆(从 0 数)。 */
  | { readonly kind: 'rivalCrash'; readonly car: number; readonly hard: number }
  /** 玩家和前车或后车贴了好一阵。 */
  | { readonly kind: 'battle'; readonly ahead: boolean; readonly car?: number }
  /** 玩家开始第几圈(从 2 数),`last` 是最后一圈。 */
  | { readonly kind: 'lap'; readonly lap: number; readonly last: boolean }
  | { readonly kind: 'finish'; readonly position: number }
  /** 对手抢到了第一(玩家抢到的算 `place`)。 */
  | { readonly kind: 'leader'; readonly car: number }
  /** 几秒里连过几台车。 */
  | { readonly kind: 'charge' }
  /** 和旁边的车并排。 */
  | { readonly kind: 'side'; readonly car?: number }
  /** 最后一圈的后半圈。 */
  | { readonly kind: 'stretch' }
  /** 刚倒过带。 */
  | { readonly kind: 'rewind' }
  /** 暖胎圈开始、安全车出动、安全车这圈回去、恢复比赛。 */
  | { readonly kind: 'formation' | 'safety' | 'safetyIn' | 'restart' }
  /** 玩家翻车、半路下雨、半路雨停。 */
  | { readonly kind: 'roll' | 'rainStart' | 'rainStop' }
  /** 对手翻车、进站、自己冲出去。 */
  | { readonly kind: 'rivalRoll' | 'rivalPit' | 'unforced'; readonly car?: number }
  /** 冲出赛道、甩尾、油门到底、停在路上、进站、出站、刷新最佳圈、车快散架、快没油。 */
  | { readonly kind: 'wide' | 'slide' | 'flat' | 'stuck' | 'pitIn' | 'pitOut' | 'best' | 'wreck' | 'fuel' }
  /** 玩家停进车位开始作业、换上雨胎 / 干胎、路干了还穿着雨胎。 */
  | { readonly kind: 'playerPit' | 'wetTyres' | 'dryTyres' | 'wrongTyres' }
  /** 内线超车、守住内线、超车没成。 */
  | { readonly kind: Duel }
  /** 胎冷、胎过热、干线出现、水滑、车被撞歪、翻着还在跑、开进没灯的路段。 */
  | { readonly kind: 'coldTyres' | 'overheat' | 'dryLine' | 'aquaplane' | 'damagePull' | 'roofRun' | 'darkSection' };

/** 第几名是几号对手;那个位置是玩家、或者没有车,就不给。 */
function rivalAt(scene: MomentScene, position: number): { readonly car?: number } {
  const row = scene.standings?.rows.findIndex((r) => r.position === position) ?? -1;
  return row > 0 ? { car: row - 1 } : {};
}

// 每一步都要找,写在外面免得每步造一个闭包。
const isFirst = (row: MomentRow): boolean => row.position === 1;
const isOver = (car: MomentCar): boolean => car.overturned === true;

/** AI 超车逻辑判出来的缠斗动作。 */
export type Duel = 'insidePass' | 'defendInside' | 'failedPass';

export interface MomentCar {
  readonly wallNormalSpeed: number;
  readonly bumpSpeed: number;
  /** 翻过去了。 */
  readonly overturned?: boolean;
  /**
   * 四个轮子里踩在草和碎石上的比例,0..1,不给就当在路上。冲没冲出去看它,不看 `onTrack`:
   * 那个要到护墙外面才变假,车出不去。
   */
  readonly looseShare?: number;
  /** 下面两样只用在对手身上:不给就当没进站、没在动。 */
  readonly inPit?: boolean;
  readonly groundSpeed?: number;
}

/** 玩家的车比对手多看几样。 */
export interface MomentPlayer extends MomentCar {
  readonly inPit: boolean;
  readonly groundSpeed: number;
  readonly lateralSpeed: number;
  /** `steerPull`:车撞歪带来的前轮偏角(弧度),不给就是不跑偏。 */
  readonly condition: { readonly damage: number; readonly steerPull?: number };
  /** 现在装的胎。不给就不说换胎、胎不对路。 */
  readonly tyreCompound?: 'dry' | 'wet';
  /** 胎温落在哪一档。不给就当正常。 */
  readonly tyreHeat?: 'cold' | 'ready' | 'overheated';
  /** 这一步轮子浮在水上。 */
  readonly aquaplaning?: boolean;
  readonly fuel: { readonly fraction: number };
}

export interface MomentRow {
  readonly position: number;
  readonly laps: number;
  readonly gapToAhead: number;
  readonly gapToBehind: number;
  /** 沿赛道一共跑了多少米(带圈数)。看得出对手在不在玩家眼前,不给就当在。 */
  readonly distance?: number;
}

export interface MomentScene {
  readonly session: { readonly phase: string; readonly totalLaps: number } | null;
  /** 第 0 行是玩家,第 i + 1 行是第 i 号对手。 */
  readonly standings: { readonly rows: readonly MomentRow[] } | null;
  readonly race?: { readonly isNewBestLap: boolean } | null;
  readonly safety?: { readonly phase: string } | null;
  /** 正在演的过场,没有是 null。 */
  readonly showing?: string | null;
  /** 玩家在这一圈里跑到了哪儿,0..1。 */
  readonly lapFraction?: number;
  /** 雨多大,0 不下。 */
  readonly raining?: number;
  readonly pit?: { readonly phase: string };
  /** 路面积水 0..1,0 全干。不给就不说胎不对路。 */
  readonly wetness?: number;
  /** 湿路上已经跑出一条干线。 */
  readonly dryLine?: boolean;
  /**
   * 玩家身边正在发生的缠斗动作,没有是 null。同一次动作期间保持同一个值,变了才算新的一次。
   * 只给玩家看得见的那一对,别把全场的都塞进来。
   */
  readonly duel?: Duel | null;
  /**
   * 缠斗的那一对已经踩下刹车、正奔着弯去。`insidePass` 的词讲的都是刹车和弯,这里是 false 就先压着不说。
   * 不给就当 `duel` 自己保证了:只在刹车区里才变成 `insidePass`。
   */
  readonly duelBraking?: boolean;
  /** 夜里、且玩家正在没有灯的路段。 */
  readonly unlit?: boolean;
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
  /** null 是还不知道(刚开始、刚倒过带):头一眼看见什么样都不算进站、出站。 */
  private inPit: boolean | null = null;
  private stretched = false;
  /** 这一次还没过去、已经说过的场面。 */
  private readonly said = new Set<string>();
  private compound: 'dry' | 'wet' | null = null;
  /** 还是发车时那套胎。 */
  private startSet = true;
  /** 这一场路面最湿到过多少。 */
  private wettest = 0;
  private duel: Duel | null = null;
  /** 这一次动作还没说。 */
  private unsaid = false;
  /** 按对手编号:上一步在不在维修道、自己出界多久了、刚被碰过的话到几时为止。 */
  private readonly pitted: boolean[] = [];
  private readonly astray: number[] = [];
  private readonly touched: number[] = [];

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
    this.driving(scene, player, row, queued, dt);
    this.tyres(scene, player, row.laps, dt);
    this.incidents(scene, player, rivals, queued, dt);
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
      } else this.tell({ kind: 'place', position: this.told, by, ...rivalAt(scene, this.told + (by > 0 ? 1 : -1)) });
    }

    const ahead = row.position > 1 && row.gapToAhead < C.battleGap;
    const behind = row.gapToBehind > 0 && row.gapToBehind < C.battleGap;
    this.quiet = Math.max(0, this.quiet - dt);
    this.fight = !queued && (ahead || behind) ? this.fight + dt : 0;
    if (this.fight >= C.battleSeconds && this.quiet === 0) {
      this.quiet = C.battleEvery;
      this.tell({ kind: 'battle', ahead, ...rivalAt(scene, row.position + (ahead ? -1 : 1)) });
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
    // 倒回换胎之前不是又换了一次。
    this.compound = null;
    this.duel = null;
    this.unsaid = false;
    // 倒回维修道外面、倒回草地上,也不是又出了一次站、又冲出去一次。
    this.inPit = null;
    this.pitted.length = 0;
    this.astray.length = 0;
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
    this.inPit = null;
    this.stretched = false;
    this.said.clear();
    this.compound = null;
    this.startSet = true;
    this.wettest = 0;
    this.duel = null;
    this.unsaid = false;
    this.pitted.length = 0;
    this.astray.length = 0;
    this.touched.length = 0;
  }

  /**
   * 和 `due` 一样,但同一次场面只报一回:`now` 断开过才算下一次。`fit` 是这会儿合不合适说,它断开不算场面过去了 ——
   * 撞歪的车停一下再跑起来,还是那一处伤。
   */
  private once(name: string, now: boolean, fit: boolean, hold: number, every: number, dt: number): boolean {
    if (!now) this.said.delete(name);
    if (this.said.has(name)) return false;
    const told = this.due(name, now && fit, hold, every, dt);
    // 赶上冷却也算说过:不然冷却一完就从半中间说起,在暗处开了半天才说「开进暗段了」。
    if (now && fit && (this.lasting.get(name) ?? 0) >= hold) this.said.add(name);
    return told;
  }

  private tyres(scene: MomentScene, player: MomentPlayer, laps: number, dt: number): void {
    const C = RACE_CALL;
    const E = C.again;
    const raining = scene.raining ?? 0;
    const { wetness } = scene;
    const compound = player.tyreCompound ?? null;
    const before = this.compound;
    this.compound = compound;
    if (before !== null && compound !== null && compound !== before) {
      // 干地换雨胎、雨里换干胎都不能夸「换对了」。
      if (compound === 'wet' && ((wetness ?? 0) > C.wetTrack || raining > C.wetTrack) && this.due('wetTyres', true, 0, E.tyres, dt)) this.tell({ kind: 'wetTyres' });
      if (compound === 'dry' && (wetness ?? 0) < C.wetTrack && raining < C.dryTrack && this.due('dryTyres', true, 0, E.tyres, dt)) this.tell({ kind: 'dryTyres' });
    }
    this.wettest = Math.max(this.wettest, wetness ?? 0);
    // 词里说的都是「路在变干」:这一场路面得真湿过,又干到干胎更快了才算。
    const drying = wetness !== undefined && wetness < C.slicksFaster && this.wettest > C.slicksFaster && raining < C.dryTrack;
    if (this.once('wrongTyres', compound === 'wet' && drying, !player.inPit, 15, E.wrongTyres, dt)) this.tell({ kind: 'wrongTyres' });
    const moving = this.clock > C.settle && !player.inPit && player.groundSpeed > C.wideSpeed;
    // 冷胎那几句讲的都是头一圈、发车带下来的那套胎:进过维修道就不说了,一场也只说一次。
    if (player.inPit) this.startSet = false;
    if (this.once('coldTyres', this.startSet && laps === 0 && player.tyreHeat === 'cold', moving, 2, Infinity, dt)) this.tell({ kind: 'coldTyres' });
    if (this.once('overheat', player.tyreHeat === 'overheated', moving, 3, E.overheat, dt)) this.tell({ kind: 'overheat' });
    if (this.once('dryLine', scene.dryLine === true, moving, 3, E.dryLine, dt)) this.tell({ kind: 'dryLine' });
    if (this.once('aquaplane', player.aquaplaning === true, player.groundSpeed > C.wideSpeed, 0.2, E.aquaplane, dt)) this.tell({ kind: 'aquaplane' });
  }

  private incidents(scene: MomentScene, player: MomentPlayer, rivals: readonly MomentCar[], queued: boolean, dt: number): void {
    const C = RACE_CALL;
    const E = C.again;
    const settled = this.clock > C.settle;
    if (this.once('playerPit', scene.pit?.phase === 'servicing', true, 0, E.playerPit, dt)) this.tell({ kind: 'playerPit' });

    const duel = scene.duel ?? null;
    if (duel !== this.duel) {
      this.duel = duel;
      this.unsaid = duel !== null;
    }
    if (this.unsaid && !(duel === 'insidePass' && scene.duelBraking === false)) {
      this.unsaid = false;
      if (duel !== null && settled && !queued && this.due(duel, true, 0, E.duel, dt)) this.tell({ kind: duel });
    }

    const moving = settled && !player.inPit && player.groundSpeed > C.wideSpeed;
    const bent = Math.abs(player.condition.steerPull ?? 0) >= C.pull;
    if (this.once('damagePull', bent, moving, C.pullAfter, E.damagePull, dt)) this.tell({ kind: 'damagePull' });
    // 说的是「开进去了」:进去那会儿停着、滚着,后面就不补了。
    if (this.once('darkSection', scene.unlit === true, true, 1, E.darkSection, dt) && moving) this.tell({ kind: 'darkSection' });

    let roofing = player.overturned === true && player.groundSpeed > C.roofSpeed;
    for (let i = 0; i < rivals.length; i++) {
      const car = rivals[i];
      if (car === undefined) continue;
      const speed = car.groundSpeed ?? 0;
      const inPit = car.inPit === true;
      roofing ||= car.overturned === true && speed > C.roofSpeed;

      const entered = inPit && this.pitted[i] === false;
      this.pitted[i] = inPit;
      if (entered && settled && this.due('rivalPit', true, 0, E.rivalPit, dt)) this.tell({ kind: 'rivalPit', car: i });

      const out = !inPit && (car.looseShare ?? 0) > C.offRoad;
      const before = this.astray[i];
      // 被撞出去的不算自己失误。在草上颠一下轮子就离地、慢下来,都不算回来了,所以在外面一直续着,回到路上才开始倒数。
      // 头一眼就在外面的(刚倒过带)不知道是怎么出去的,也不算它的。
      const excused = this.clock < (this.touched[i] ?? 0) || before === undefined;
      if (car.bumpSpeed > 0 || car.wallNormalSpeed > 0 || (out && excused)) this.touched[i] = this.clock + C.shoved;
      const was = before ?? 0;
      const fair = settled && !queued && car.overturned !== true && speed > C.wideSpeed;
      const gone = !out || this.clock < (this.touched[i] ?? 0) ? 0 : fair ? was + dt : was;
      this.astray[i] = gone;
      if (was < C.astray && gone >= C.astray && this.sees(scene, i) && this.due('unforced', true, 0, E.unforced, dt)) this.tell({ kind: 'unforced', car: i });
    }
    if (this.once('roofRun', roofing, true, 1.2, E.roofRun, dt)) this.tell({ kind: 'roofRun' });
  }

  /** 第几号对手这会儿在不在玩家眼前。差着整圈的车也算不在:顶多少说一句。 */
  private sees(scene: MomentScene, rival: number): boolean {
    const mine = scene.standings?.rows[0]?.distance;
    const its = scene.standings?.rows[rival + 1]?.distance;
    if (mine === undefined || its === undefined) return true;
    const [behind, ahead] = RACE_CALL.inSight;
    return its - mine > -behind && its - mine < ahead;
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
  private driving(scene: MomentScene, player: MomentPlayer, row: MomentRow, queued: boolean, dt: number): void {
    const C = RACE_CALL;
    const { groundSpeed: speed, inPit } = player;
    if (inPit !== this.inPit) {
      const known = this.inPit !== null;
      this.inPit = inPit;
      if (known && this.clock > C.settle) this.tell({ kind: inPit ? 'pitIn' : 'pitOut' });
    }
    const off = (player.looseShare ?? 0) > C.offRoad;
    if (this.due('wide', off && !inPit && speed > C.wideSpeed, 0.35, 14, dt)) this.tell({ kind: 'wide' });
    // 滑进草里、翻过去滑,都不是「漂亮,救回来了」。
    if (this.due('slide', !off && player.overturned !== true && speed > C.slideSpeed && Math.abs(player.lateralSpeed) > C.slideSideways, 0.3, 16, dt)) this.tell({ kind: 'slide' });
    if (this.due('flat', speed > LIMITED_TOP_SPEED * C.flatShare, 2.5, 70, dt)) this.tell({ kind: 'flat' });
    if (this.due('stuck', this.clock > C.settle && !inPit && speed < 1, 3.5, 30, dt)) this.tell({ kind: 'stuck' });
    const beside = (row.position > 1 && row.gapToAhead < C.sideGap) || (row.gapToBehind > 0 && row.gapToBehind < C.sideGap);
    if (this.due('side', this.clock > C.settle && speed > C.wideSpeed && beside && !queued, 1.2, 26, dt)) {
      const front = row.position > 1 && row.gapToAhead < C.sideGap;
      this.tell({ kind: 'side', ...rivalAt(scene, row.position + (front ? -1 : 1)) });
    }
    if (this.due('wreck', player.condition.damage > C.wreck, 2, 90, dt)) this.tell({ kind: 'wreck' });
    if (this.due('fuel', player.fuel.fraction < C.lowFuel, 1, 90, dt)) this.tell({ kind: 'fuel' });
  }

  /** 领头的换成了另一台对手车。 */
  private front(scene: MomentScene, dt: number): void {
    const now = scene.standings?.rows.findIndex(isFirst) ?? -1;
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
    const over = rivals.findIndex(isOver);
    if (this.due('rivalRoll', over >= 0, 0, C.rollEvery, dt)) this.tell({ kind: 'rivalRoll', car: over });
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
