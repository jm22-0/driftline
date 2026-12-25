import type { Rng } from '../core/rng';
import { DRIVERS, FIRST_LINEUP } from '../game/drivers';
import { RACE_CALL } from '../game/tuning';
import banter from './banter.json';
import lines from './commentary.json';
import type { Moment } from './raceMoments';

export type LineGroup = keyof typeof lines;

/** 每组有几句。单测拿它核对录音文件齐不齐。 */
export const LINE_COUNTS = Object.fromEntries(Object.entries(lines).map(([name, group]) => [name, group.length])) as Record<LineGroup, number>;

export type Speaker = 'lead' | 'partner';

/** 这段话里提到的车手的号。 */
function named(text: string): readonly number[] {
  return DRIVERS.flatMap(({ surname }, i) => (new RegExp(`\\b${surname}\\b`, 'i').test(text) ? [i] : []));
}

const REPLIES: Partial<Record<LineGroup, readonly unknown[]>> = banter.replies;
const TALKS = Object.entries(banter.talks).map(([topic, { when, lines: turns }]) => ({
  topic,
  when,
  who: turns.map((turn) => turn[0] as Speaker),
  /** 聊到了哪几个车手:有一个不在场就不聊这段。 */
  about: named(turns.map((turn) => String(turn[1])).join(' ')),
}));

/** 所有录音的名字,起跑和撞车那几句排在前面。单测拿它核对文件齐不齐。 */
export const CLIPS: readonly string[] = [
  ...Object.entries({ ...LINE_COUNTS, helloDay: banter.helloDay.length, helloNight: banter.helloNight.length, again: banter.again.length, shouts: banter.shouts.length, cheers: banter.cheers.length, acks: banter.acks.length, backLead: banter.backLead.length, backPartner: banter.backPartner.length, gridRe: banter.gridRe.length, podiumRe: banter.podiumRe.length }),
  ...Object.entries(banter.hello).map(([place, list]) => [place, list.length] as const),
  ...Object.entries(REPLIES).map(([group, list]) => [`re-${group}`, list.length] as const),
  ...TALKS.map(({ topic, who }) => [`talk-${topic}`, who.length] as const),
].flatMap(([name, count]) => Array.from({ length: count }, (_, k) => `${name}-${k}`));

/** 每段录音说的是什么,字幕用。 */
const TEXT: ReadonlyMap<string, string> = new Map([
  ...Object.entries({ ...lines, ...banter.hello, helloDay: banter.helloDay, helloNight: banter.helloNight, again: banter.again, shouts: banter.shouts, cheers: banter.cheers, acks: banter.acks, backLead: banter.backLead, backPartner: banter.backPartner, gridRe: banter.gridRe, podiumRe: banter.podiumRe }),
  ...Object.entries(REPLIES).map(([group, list]) => [`re-${group}`, list] as const),
  ...Object.entries(banter.talks).map(([topic, talk]) => [`talk-${topic}`, talk.lines.map((turn) => turn.slice(1))] as const),
].flatMap(([name, list]) => (list as readonly (readonly (string | number)[])[]).map((line, k) => [`${name}-${k}`, String(line[0])] as const)));

/** 字幕:谁在说、说的什么。 */
export interface Caption {
  readonly who: Speaker;
  readonly text: string;
}

/** 听见这几件事,搭档会先叫一声。 */
const SHOUT: Partial<Record<LineGroup, 'shouts' | 'cheers'>> = {
  crash: 'shouts',
  roll: 'shouts',
  rivalRoll: 'shouts',
  wide: 'shouts',
  place1: 'cheers',
  charge: 'cheers',
  finish1: 'cheers',
  slide: 'cheers',
};

interface Turn {
  readonly who: Speaker;
  readonly name: string;
  /** 不是接着前面那句说的:前面那句没有录音,这句也照说。 */
  readonly alone?: true;
}

interface Call {
  readonly group: LineGroup;
  /** 说得出是谁的那一组;报名字的时候换成它,接话、叫声还照 `group` 来。 */
  readonly named?: LineGroup;
  /** 越大越急。比正在说的急得多,就打断它。 */
  readonly urgency: number;
  /** 排队排过这么多秒就不说了,不给就按急的程度查 `stale`。带着它的是锦上添花的小事,不许挤掉一样急的正事。 */
  readonly keep?: number;
}

/** 说这件事时能叫出对手名字的那一组。 */
function namedGroup(moment: Moment): string | null {
  switch (moment.kind) {
    case 'place':
      // 抢到第一说的是「领跑了」,超的是谁不要紧。
      return moment.by < 0 ? 'passed' : moment.position === 1 ? null : 'pass';
    case 'battle':
      return moment.ahead ? 'hunt' : 'hunted';
    case 'side':
      return 'beside';
    case 'rivalPit':
      return 'stop';
    case 'unforced':
      return 'off';
    case 'rivalRoll':
      return 'over';
    default:
      return null;
  }
}

/** 说玩家的事,前面可以先喊一声几号车、什么车。 */
const ABOUT_PLAYER: ReadonlySet<LineGroup> = new Set<LineGroup>(['place1', 'place2', 'place3', 'gain', 'lostLead', 'lost', 'crash', 'wide', 'roll', 'pitIn', 'best', 'stuck', 'charge', 'finish1', 'finish2', 'finish3', 'finish']);

/** 玩家开的是几号、哪款车。 */
export interface CallSign {
  readonly number: number;
  readonly car: string;
}

/** 这场用不上的录音不下载:不在场的车手、别的号码、别的车型。 */
function wanted(name: string, lineup: readonly number[], player: CallSign): boolean {
  const driver = /^(?:rival|leader|pole|winner|pass|passed|hunt|hunted|beside|stop|off|over)(\d+)-/.exec(name);
  if (driver !== null) return lineup.includes(Number(driver[1]));
  if (/^number\d/.test(name)) return name.startsWith(`number${player.number}-`);
  return !/^car[A-Z]/.test(name) || name.startsWith(`car${player.car}-`);
}

/** 这件事该说哪一组、有多急。`lineup`:几号对手由谁开,录音是按人录的。 */
export function callFor(moment: Moment, lineup: readonly number[] = FIRST_LINEUP): Call | null {
  const call = plainCall(moment, lineup);
  const group = namedGroup(moment);
  if (call === null || group === null || !('car' in moment) || moment.car === undefined) return call;
  return { ...call, named: `${group}${lineup[moment.car] ?? moment.car}` as LineGroup };
}

function plainCall(moment: Moment, lineup: readonly number[]): Call | null {
  switch (moment.kind) {
    case 'start':
      return { group: 'start', urgency: 3 };
    case 'place': {
      if (moment.by < 0) return { group: moment.position + moment.by === 1 ? 'lostLead' : 'lost', urgency: 1 };
      const group = moment.position <= 3 ? (`place${moment.position}` as LineGroup) : 'gain';
      return { group, urgency: moment.position === 1 ? 3 : 2 };
    }
    case 'crash':
      return moment.hard >= RACE_CALL.bigCrash ? { group: 'crash', urgency: 3 } : { group: 'knock', urgency: 1 };
    case 'rivalCrash':
      return moment.hard >= RACE_CALL.bigCrash ? { group: `rival${lineup[moment.car] ?? moment.car}` as LineGroup, urgency: 1 } : null;
    case 'battle':
      return { group: moment.ahead ? 'chasing' : 'chased', urgency: 1 };
    case 'lap':
      return moment.last ? { group: 'last', urgency: 3 } : { group: 'lap', urgency: 1 };
    case 'leader':
      return { group: `leader${lineup[moment.car] ?? moment.car}` as LineGroup, urgency: 1 };
    case 'formation':
    case 'safety':
    case 'safetyIn':
    case 'restart':
    case 'charge':
    case 'stretch':
    case 'roll':
      return { group: moment.kind, urgency: 3 };
    case 'wide':
    case 'slide':
    case 'side':
    case 'best':
    case 'pitIn':
    case 'pitOut':
    case 'rewind':
    case 'rivalRoll':
    case 'rainStart':
    case 'rainStop':
      return { group: moment.kind, urgency: 2 };
    case 'wetTyres':
    case 'dryTyres':
      return { group: moment.kind, urgency: 2, keep: RACE_CALL.keep.tyres };
    case 'insidePass':
    case 'defendInside':
    case 'aquaplane':
      return { group: moment.kind, urgency: 2, keep: RACE_CALL.keep.flash };
    // 这两件是上一句的下文(插进去了 → 没成,翻了 → 还在滑),来的时候上一句多半正说着,得等得到它说完。
    // 没成要和插进去一样急:不然挤不掉还排着队的「漂亮,插进去了」。
    case 'failedPass':
    case 'roofRun':
      return { group: moment.kind, urgency: 2, keep: RACE_CALL.keep.minor };
    case 'flat':
    case 'stuck':
    case 'wreck':
    case 'fuel':
      return { group: moment.kind, urgency: 1 };
    case 'rivalPit':
    case 'playerPit':
    case 'unforced':
    case 'darkSection':
      return { group: moment.kind, urgency: 1, keep: RACE_CALL.keep.minor };
    case 'wrongTyres':
    case 'coldTyres':
    case 'overheat':
    case 'dryLine':
    case 'damagePull':
      return { group: moment.kind, urgency: 1, keep: RACE_CALL.keep.lasting };
    case 'finish':
      return { group: moment.position <= 3 ? (`finish${moment.position}` as LineGroup) : 'finish', urgency: 4 };
  }
}

/** 真正出声的那一头。 */
export interface Mouth {
  /** 开始说,返回这句有多长(秒);还不知道就返回 0,说没说完看 `talking`。 */
  say(name: string): number;
  /** 已经确知这句没有录音。 */
  lacks?(name: string): boolean;
  /** 马上要说这句,先备好。 */
  prepare?(name: string): void;
  /** 立刻收声。 */
  stop(): void;
  /** 还在响,或者马上要响。 */
  readonly talking: boolean;
}

/**
 * 解说员:听 `RaceMoments` 报的事,决定现在说什么。**任何时候只有一个人在说,说出口的句子一定说完**
 * (人类要求:不许抢话)。说着的时候来了新的事就排一个位子,急的把不急的挤掉,排到时已经过了气就不说。
 *
 * 有搭档时变成两个人:出了大事搭档先叫一声,解说员报事,搭档接一句,有时再被回一句;没事就聊天。
 * 聊到一半赛道上出了要紧的事,这句说完就去报,报完再把话头捡回来。
 */
export class Commentator {
  private left = 0;
  /** 说完之后还要停多久。 */
  private rest = 0;
  /** 最近说话占了几成时间;说得太满要多歇一会儿,还要歇多久。 */
  private airtime = 0;
  private recovery = 0;
  private waiting: Call | null = null;
  private age = 0;
  private silence = 0;
  private over = false;
  private position = 0;
  /** 排着队要接着说的(接话、聊天的下一句)。 */
  private script: Turn[] = [];
  /** 排着的是聊天,不是接话。 */
  private chatting = false;
  /** 搭档已经叫过了,排在最前面的那件事还没报。 */
  private owed = false;
  /** 被打断的聊天还剩哪几句,放了多久。 */
  private parked: Turn[] = [];
  private parkedAge = 0;
  private saying: Turn | null = null;
  /** 正在说的这句的录音名。每一步都要问它缺不缺,现拼一次就是一份垃圾。 */
  private clipName = '';
  /** 已经叫人备好的下一句。 */
  private primed: Turn | null = null;
  private patience: number;
  /** 这场还欠一段开场介绍:先说有谁、从哪儿发车,再说赛道。 */
  private readonly opening: string[] = [];
  private readonly talked: number[] = [];
  /** 全场在排队慢跑:这时聊「全力冲刺」不对景,先聊眼前这件事。 */
  private queue: '' | 'formation' | 'safety' = '';
  /** 每组上一次说的是第几句,不连着重复。 */
  private readonly last = new Map<string, number>();

  constructor(
    private readonly mouth: Mouth,
    private readonly rng: Rng,
    private readonly night: boolean,
    private readonly partner: Mouth | null = null,
    /** 哪条赛道(种子);没写过词的赛道用通用的招呼。 */
    private readonly place = 0,
    private readonly lineup: readonly number[] = FIRST_LINEUP,
    /** 不给就不喊玩家的号码。 */
    private readonly player: CallSign | null = null,
  ) {
    this.patience = partner === null ? RACE_CALL.idleAfter : RACE_CALL.chatAfter[1];
  }

  /** 正在说话:观众声这时候让一让。 */
  get speaking(): boolean {
    return this.left > 0 || this.mouth.talking || this.partner?.talking === true;
  }

  /** 正在说的这句;没人说话是 null。同一句话一直是同一个对象。 */
  caption: Caption | null = null;

  /** 镜头飞向赛道时打招呼。后面的介绍留到发车之后第一次空下来再说。 */
  welcome(): void {
    if (this.partner === null) return;
    this.hush();
    const place = `w${this.place}`;
    this.script.push({ who: 'lead', name: `${place in banter.hello ? place : 'w'}-0` });
    const hello = this.night ? 'helloNight' : 'helloDay';
    this.script.push({ who: 'partner', name: this.clip(hello, banter[hello].length), alone: true });
    this.opening.push('open', `t${this.place}`);
    // 镜头这时候正沿着发车格走。
    const pole = this.lineup[0];
    if (pole !== undefined) this.script.push({ who: 'lead', name: `pole${pole}-0`, alone: true });
    this.script.push({ who: 'partner', name: this.clip('gridRe', banter.gridRe.length) });
  }

  /** 领奖台。`winner`:冠军是几号对手,−1 = 玩家。 */
  podium(winner: number): void {
    this.waiting = null;
    this.parked = [];
    this.chatting = false;
    // 冲线那几句还没说完就排在后面。
    this.script.push({ who: 'lead', name: this.clip('podium', LINE_COUNTS.podium), alone: true });
    if (winner < 0 && this.player !== null) this.script.push({ who: 'lead', name: `number${this.player.number}-0`, alone: true });
    this.script.push({ who: 'lead', name: winner < 0 ? this.clip('winnerYou', LINE_COUNTS.winnerYou) : `winner${this.lineup[winner] ?? winner}-0`, alone: true });
    if (this.partner !== null) this.script.push({ who: 'partner', name: this.clip('podiumRe', banter.podiumRe.length) });
  }

  /** 同一场重来。 */
  again(): void {
    this.hush();
    this.queue = '';
    this.opening.length = 0;
    if (this.partner !== null) this.script.push({ who: 'lead', name: this.clip('again', banter.again.length) });
  }

  hear(moment: Moment): void {
    if (moment.kind === 'start') this.over = false;
    if (moment.kind === 'finish') this.over = true;
    if (moment.kind === 'formation' || moment.kind === 'safety') this.queue = moment.kind;
    // 倒带可能倒回出动之前;真还在排队的话,少聊几句专题也不碍事。
    else if (this.queue !== '' && ['start', 'restart', 'finish', 'rewind'].includes(moment.kind)) {
      this.queue = '';
      // 没聊完的也不捡回来:车都放开跑了。
      if (this.chatting) this.script = [];
      this.chatting = false;
      this.parked = [];
    }
    const call = this.introduce(callFor(moment, this.lineup));
    // 整组都没录音的事不能占排队的位子,否则会挤掉说得出来的。
    if (call === null || this.mute(call.group)) return;
    const breathing = (this.rest > 0 || this.recovery > 0) && call.urgency < RACE_CALL.urgent;
    if (!this.speaking && !breathing && (this.script.length === 0 || this.cuts(call))) this.speak(call);
    else if (this.outranks(call)) {
      this.waiting = call;
      this.age = 0;
    }
  }

  /** 多半报名字,偶尔用不带名字的那几句换换口味。 */
  private introduce(call: Call | null): Call | null {
    if (call?.named === undefined) return call;
    const share = call.group === 'place2' || call.group === 'place3' || call.group === 'lostLead' ? RACE_CALL.nameTop : RACE_CALL.name;
    const { named: _, ...plain } = call;
    return this.rng.next() < share && !this.mute(call.named) ? call : plain;
  }

  /** 新来的这件能不能顶掉正排着的那件。一样急的以新的为准,但锦上添花的顶不掉正事。 */
  private outranks(call: Call): boolean {
    const held = this.waiting;
    if (held === null || this.expired(held) || call.urgency > held.urgency) return true;
    return call.urgency === held.urgency && (call.keep === undefined || held.keep !== undefined);
  }

  private expired(held: Call): boolean {
    return this.age > (held.keep ?? RACE_CALL.stale[held.urgency] ?? 0);
  }

  /** 这件事能不能插到排着要说的话前面。 */
  private cuts(call: Call): boolean {
    // 搭档叫过「哎呀」了,是什么事得先报出来。
    if (this.owed) return false;
    // 聊天只剩最后一句,多半是答话:插进去的话,那个问题就没人答了。
    return call.urgency >= (this.chatting && this.script.length === 1 ? RACE_CALL.urgent : RACE_CALL.cutIn);
  }

  update(position: number, running: boolean, dt: number): void {
    this.position = position;
    this.left = Math.max(0, this.left - dt);
    this.age += dt;
    this.parkedAge += dt;
    const [coming] = this.script;
    if (coming !== undefined && coming !== this.primed) {
      this.primed = coming;
      this.mouthOf(coming.who).prepare?.(`voice/${coming.name}`);
    }
    // 发声时还不知道缺不缺,下完才知道:字幕跟着撤,接它的话也撤。
    if (this.saying !== null && this.mouthOf(this.saying.who).lacks?.(this.clipName) === true) {
      this.caption = null;
      this.dropReplies();
    }
    const { speaking } = this;
    this.airtime += (((speaking ? 1 : 0) - this.airtime) * dt) / RACE_CALL.airWindow;
    if (speaking) return;
    if (this.saying !== null && this.script.length === 0 && this.airtime > RACE_CALL.crowded.pause) this.recovery = RACE_CALL.recover;
    this.caption = null;
    this.saying = null;
    this.rest -= dt;
    this.recovery -= dt;
    if (this.rest > 0) return;
    if (this.waiting !== null && (this.script.length === 0 || this.cuts(this.waiting)) && (this.recovery <= 0 || this.waiting.urgency >= RACE_CALL.urgent)) {
      const call = this.waiting;
      this.waiting = null;
      if (!this.expired(call)) this.speak(call);
      if (this.saying !== null) return;
    }
    const next = this.script.shift();
    if (next !== undefined) {
      this.utter(next);
      if (this.saying === null) this.dropReplies();
      return;
    }
    if (!running || this.over) return;
    this.silence += dt;
    if (this.silence < this.patience || (this.airtime > RACE_CALL.crowded.chat && this.silence < RACE_CALL.chatAfter[1])) return;
    if (this.partner !== null && (this.parked.length > 0 || this.opening.length > 0 || this.queue !== '' || this.rng.next() < RACE_CALL.chat)) this.chat();
    else this.speak({ group: this.small(), urgency: 0 });
  }

  /** 重开、暂停:闭嘴,忘掉排队的。 */
  hush(): void {
    this.mouth.stop();
    this.partner?.stop();
    this.script = [];
    this.parked = [];
    this.chatting = false;
    this.owed = false;
    this.left = 0;
    this.rest = 0;
    this.airtime = 0;
    this.recovery = 0;
    this.waiting = null;
    this.silence = 0;
    this.saying = null;
    this.caption = null;
  }

  private small(): LineGroup {
    if (this.position === 1 && this.rng.next() < 0.5) return 'leading';
    return this.night && this.rng.next() < 0.4 ? 'night' : 'idle';
  }

  /** 只在没人说话的时候调。 */
  private speak(call: Call): void {
    const { group } = call;
    const line = call.named ?? group;
    const report: Turn = { who: 'lead', name: this.clip(line, LINE_COUNTS[line]), alone: true };
    // 缺这一句就整件事不说:不换别的句子,也不留下没头没脑的叫声和接话。
    if (this.lacks(report)) return;
    if (this.chatting && this.script.length > 0) {
      this.parked = this.script;
      this.parkedAge = 0;
    }
    this.script = [];
    this.chatting = false;
    const C = RACE_CALL;
    const shout = SHOUT[group];
    if (this.partner !== null && shout !== undefined && this.rng.next() < C.shout) {
      this.utter({ who: 'partner', name: this.clip(shout, banter[shout].length) });
      this.rest = 0;
      this.script.push(report);
      this.owed = true;
    } else {
      const sign = this.callSign(group);
      if (sign === null) this.utter(report);
      else {
        this.utter(sign);
        this.rest = C.signGap;
        this.script.push(report);
        this.owed = true;
      }
    }
    if (this.partner === null || this.airtime > RACE_CALL.crowded.reply) return;
    const replies = REPLIES[group]?.length ?? 0;
    if (replies === 0 || this.rng.next() >= C.reply) return;
    this.script.push({ who: 'partner', name: this.clip(`re-${group}`, replies) });
    if (this.rng.next() < C.answer) this.script.push({ who: 'lead', name: this.clip('acks', banter.acks.length) });
  }

  /** 「二十七号!」「是那台 Korva!」:不先说一声,听的人不知道后面那句讲的是哪台车。 */
  private callSign(group: LineGroup): Turn | null {
    if (this.player === null || !ABOUT_PLAYER.has(group) || this.rng.next() >= RACE_CALL.sign) return null;
    const car = `car${this.player.car}` as LineGroup;
    const byCar = LINE_COUNTS[car] !== undefined && this.rng.next() < RACE_CALL.signCar;
    const sign: Turn = { who: 'lead', name: byCar ? this.clip(car, LINE_COUNTS[car]) : `number${this.player.number}-0`, alone: true };
    return this.lacks(sign) ? null : sign;
  }

  /** 挑一段没聊过的;都聊过了从最早那段重来。刚才被打断的先聊完。 */
  private chat(): void {
    this.chatting = true;
    const [picked] = this.parked;
    if (picked !== undefined && this.parkedAge < RACE_CALL.pickUp) {
      const back = picked.who === 'lead' ? 'backLead' : 'backPartner';
      this.script.push({ who: picked.who, name: this.clip(back, banter[back].length) }, ...this.parked);
      this.parked = [];
      return;
    }
    this.parked = [];
    const due = this.opening.shift();
    const place = this.position === 1 ? 'lead' : this.position >= 5 ? 'back' : '';
    const fits = TALKS.map((_, i) => i).filter((i) => {
      const talk = TALKS[i];
      if (talk === undefined || !talk.about.every((id) => this.lineup.includes(id))) return false;
      // 少一句的聊天整段不聊,免得只剩半问半答。
      if (talk.who.some((who, k) => this.lacks({ who, name: `talk-${talk.topic}-${k}` }))) return false;
      const { when } = talk;
      if (due !== undefined) return when === due;
      if (this.queue !== '') return when === this.queue || when === 'any';
      return when === 'any' || when === place || (when === 'night' && this.night);
    });
    let fresh = fits.filter((i) => !this.talked.includes(i));
    const topical = fresh.filter((i) => TALKS[i]?.when === this.queue);
    if (topical.length > 0) fresh = topical;
    const pick = fresh.length > 0 ? fresh[this.rng.int(fresh.length)] : this.talked.find((i) => fits.includes(i));
    const talk = TALKS[pick ?? 0];
    if (pick === undefined || talk === undefined) return;
    if (this.talked.includes(pick)) this.talked.splice(this.talked.indexOf(pick), 1);
    this.talked.push(pick);
    talk.who.forEach((who, k) => this.script.push({ who, name: `talk-${talk.topic}-${k}` }));
  }

  /** 一组里随便挑一句,不和上次重。 */
  private clip(group: string, count: number): string {
    let pick = this.rng.int(count);
    if (count > 1 && pick === this.last.get(group)) pick = (pick + 1) % count;
    this.last.set(group, pick);
    return `${group}-${pick}`;
  }

  private lacks({ who, name }: Turn): boolean {
    return this.mouthOf(who).lacks?.(`voice/${name}`) === true;
  }

  private mute(group: LineGroup): boolean {
    for (let k = 0; k < LINE_COUNTS[group]; k++) if (!this.lacks({ who: 'lead', name: `${group}-${k}` })) return false;
    return true;
  }

  /** 刚才那句没有录音:接它的话不能单独冒出来,撤到下一句自己立得住的为止。 */
  private dropReplies(): void {
    while (this.script.length > 0 && this.script[0]?.alone !== true) this.script.shift();
  }

  private mouthOf(who: Speaker): Mouth {
    return who === 'partner' && this.partner !== null ? this.partner : this.mouth;
  }

  private utter(turn: Turn): void {
    this.owed = false;
    if (this.lacks(turn)) return;
    const { who, name } = turn;
    const mouth = this.mouthOf(who);
    this.clipName = `voice/${name}`;
    this.silence = 0;
    const [from, to] = RACE_CALL.chatAfter;
    this.patience = this.partner === null ? RACE_CALL.idleAfter : from + (to - from) * this.rng.next();
    this.saying = turn;
    this.left = mouth.say(this.clipName);
    const [beat, pause] = RACE_CALL.beat;
    this.rest = this.script.length > 0 ? beat + (pause - beat) * this.rng.next() : RACE_CALL.breath;
    const text = TEXT.get(name);
    this.caption = text === undefined ? null : { who, text };
  }
}

/** 用录音说话。 */
export class RecordedVoice implements Mouth {
  private readonly gain: GainNode;
  private source: AudioBufferSourceNode | null = null;
  private turn = 0;
  private endsAt = 0;
  private loading = false;
  /** 被打断的那句到这时才淡完。 */
  private clearAt = 0;
  private next: { readonly name: string; readonly buffer: Promise<AudioBuffer | null> } | null = null;

  constructor(
    private readonly context: AudioContext,
    output: AudioNode,
    private readonly samples: { load(name: string): Promise<AudioBuffer | null>; missing?(name: string): boolean },
    private readonly ready: ReadonlyMap<string, AudioBuffer>,
    pan = 0,
  ) {
    this.gain = context.createGain();
    this.gain.gain.value = RACE_CALL.voiceGain;
    const side = context.createStereoPanner();
    side.pan.value = pan;
    this.gain.connect(side).connect(output);
  }

  get talking(): boolean {
    return this.loading || this.context.currentTime < this.endsAt;
  }

  lacks(name: string): boolean {
    return this.samples.missing?.(name) === true;
  }

  /** 解码要几十毫秒,等轮到了再解,接话就慢半拍。 */
  prepare(name: string): void {
    if (this.ready.has(name) || this.next?.name === name) return;
    this.next = { name, buffer: this.samples.load(name) };
  }

  say(name: string): number {
    const turn = ++this.turn;
    const buffer = this.ready.get(name);
    if (buffer !== undefined) {
      this.play(buffer);
      return buffer.duration;
    }
    // 下载、解码的工夫也算在说:位子占着,另一个人才不会抢进来,等这句到了又叠在一起。
    this.loading = true;
    const coming = this.next?.name === name ? this.next.buffer : this.samples.load(name);
    this.next = null;
    void coming.then((loaded) => {
      if (turn !== this.turn) return;
      this.loading = false;
      if (loaded !== null) this.play(loaded);
      else if (this.lacks(name)) return;
      // 没有声音也留够看字幕的时间。
      else this.endsAt = this.context.currentTime + RACE_CALL.guessSeconds;
    });
    return 0;
  }

  stop(): void {
    this.turn++;
    this.loading = false;
    this.endsAt = 0;
    const { source } = this;
    if (source === null) return;
    this.source = null;
    // 直接停会「咔」一声。
    const now = this.context.currentTime;
    const { gain } = this.gain;
    gain.cancelScheduledValues(now);
    gain.setTargetAtTime(0, now, 0.03);
    source.stop(now + 0.12);
    gain.setValueAtTime(RACE_CALL.voiceGain, now + 0.13);
    this.clearAt = now + 0.14;
  }

  private play(buffer: AudioBuffer): void {
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.gain);
    const at = Math.max(this.context.currentTime, this.clearAt);
    source.start(at);
    this.endsAt = at + buffer.duration;
    this.source = source;
  }
}

/**
 * 备好两个人的录音。起跑、撞车、叫声要当场就响,先解好;别的只下载,几条几条地来 ——
 * 两百多个文件一起要的话,会把赛道自己的贴图挤到后面。
 */
export function prepareVoices(samples: { load(name: string): Promise<AudioBuffer | null>; fetch(name: string): Promise<unknown> }, lineup: readonly number[], player: CallSign): ReadonlyMap<string, AudioBuffer> {
  const ready = new Map<string, AudioBuffer>();
  const urgent = /^(start|crash|shouts|cheers|wide|slide|number\d+|car[A-Z_]+)-/;
  const mine = CLIPS.filter((name) => wanted(name, lineup, player));
  // 一千多句,网慢时要下好一阵;带名字的先到,开场就叫得出人。
  const named = /^(rival|leader|pole|winner|pass|passed|hunt|hunted|beside|stop|off|over)\d+-/;
  const rest = mine.filter((name) => !urgent.test(name));
  const queue = [...rest.filter((name) => named.test(name)), ...rest.filter((name) => !named.test(name))];
  const pull = async (): Promise<void> => {
    for (let name = queue.shift(); name !== undefined; name = queue.shift()) await samples.fetch(`voice/${name}`);
  };
  const first = mine.filter((name) => urgent.test(name)).map(async (name) => {
    const buffer = await samples.load(`voice/${name}`);
    if (buffer !== null) ready.set(`voice/${name}`, buffer);
  });
  void Promise.all(first).then(() => Promise.all([pull(), pull(), pull()]));
  return ready;
}
