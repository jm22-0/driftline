import type { Rng } from '../core/rng';
import { RACE_CALL } from '../game/tuning';
import banter from './banter.json';
import lines from './commentary.json';
import type { Moment } from './raceMoments';

export type LineGroup = keyof typeof lines;

/** 每组有几句。单测拿它核对录音文件齐不齐。 */
export const LINE_COUNTS = Object.fromEntries(Object.entries(lines).map(([name, group]) => [name, group.length])) as Record<LineGroup, number>;

type Speaker = 'lead' | 'partner';

const REPLIES: Partial<Record<LineGroup, readonly unknown[]>> = banter.replies;
const TALKS = Object.entries(banter.talks).map(([topic, { when, lines: turns }]) => ({ topic, when, who: turns.map((turn) => turn[0] as Speaker) }));

/** 所有录音的名字,起跑和撞车那几句排在前面。单测拿它核对文件齐不齐。 */
export const CLIPS: readonly string[] = [
  ...Object.entries({ ...LINE_COUNTS, helloDay: banter.helloDay.length, helloNight: banter.helloNight.length, again: banter.again.length, shouts: banter.shouts.length, cheers: banter.cheers.length, acks: banter.acks.length }),
  ...Object.entries(banter.hello).map(([place, list]) => [place, list.length] as const),
  ...Object.entries(REPLIES).map(([group, list]) => [`re-${group}`, list.length] as const),
  ...TALKS.map(({ topic, who }) => [`talk-${topic}`, who.length] as const),
].flatMap(([name, count]) => Array.from({ length: count }, (_, k) => `${name}-${k}`));

/** 听见这几件事,搭档会当场叫出来。 */
const SHOUT: Partial<Record<LineGroup, 'shouts' | 'cheers'>> = {
  crash: 'shouts',
  wide: 'shouts',
  place1: 'cheers',
  charge: 'cheers',
  finish1: 'cheers',
  slide: 'cheers',
};

interface Turn {
  readonly who: Speaker;
  readonly name: string;
}

interface Call {
  readonly group: LineGroup;
  /** 越大越急。比正在说的急得多,就打断它。 */
  readonly urgency: number;
}

/** 这件事该说哪一组、有多急。 */
export function callFor(moment: Moment): Call | null {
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
      return moment.hard >= RACE_CALL.bigCrash ? { group: `rival${moment.car}` as LineGroup, urgency: 1 } : null;
    case 'battle':
      return { group: moment.ahead ? 'chasing' : 'chased', urgency: 1 };
    case 'lap':
      return moment.last ? { group: 'last', urgency: 3 } : { group: 'lap', urgency: 1 };
    case 'leader':
      return { group: `leader${moment.car}` as LineGroup, urgency: 1 };
    case 'charge':
    case 'stretch':
      return { group: moment.kind, urgency: 3 };
    case 'wide':
    case 'slide':
    case 'side':
    case 'best':
    case 'pitIn':
    case 'pitOut':
    case 'rewind':
      return { group: moment.kind, urgency: 2 };
    case 'flat':
    case 'stuck':
    case 'wreck':
    case 'fuel':
      return { group: moment.kind, urgency: 1 };
    case 'finish':
      return { group: moment.position <= 3 ? (`finish${moment.position}` as LineGroup) : 'finish', urgency: 4 };
  }
}

/** 真正出声的那一头。 */
export interface Mouth {
  /** 开始说,返回这句有多长(秒);放不出来返回 0。 */
  say(name: string): number;
  /** 立刻收声。 */
  stop(): void;
  /** 还在响。`say` 返回的可能只是估计,以这个为准。 */
  readonly talking: boolean;
}

/**
 * 解说员:听 `RaceMoments` 报的事,决定现在说什么。一次只说一句;说着的时候来了新的事,
 * 急的打断,不急的排一个位子,排到时已经过了气就不说了。没事的时候隔一阵找句闲话。
 *
 * 有搭档时变成两个人:出了大事搭档先叫一声(和解说员叠着),说完接一句,有时再被回一句;
 * 没事就聊天。聊到一半赛道上出了事,话头就断在那儿。
 */
export class Commentator {
  private left = 0;
  private urgency = 0;
  private waiting: Call | null = null;
  private age = 0;
  private silence = 0;
  private over = false;
  private position = 0;
  /** 排着队要接着说的(接话、聊天的下一句)。 */
  private readonly script: Turn[] = [];
  /** 搭档的叫声还有多久响。 */
  private shoutIn = 0;
  private shout: 'shouts' | 'cheers' = 'shouts';
  private patience: number;
  /** 这场还欠一段开场介绍:先说有谁、从哪儿发车,再说赛道。 */
  private readonly opening: string[] = [];
  private readonly talked: number[] = [];
  /** 每组上一次说的是第几句,不连着重复。 */
  private readonly last = new Map<string, number>();

  constructor(
    private readonly mouth: Mouth,
    private readonly rng: Rng,
    private readonly night: boolean,
    private readonly partner: Mouth | null = null,
    /** 哪条赛道(种子);没写过词的赛道用通用的招呼。 */
    private readonly place = 0,
  ) {
    this.patience = partner === null ? RACE_CALL.idleAfter : RACE_CALL.chatAfter[1];
  }

  /** 正在说话:观众声这时候让一让。 */
  get speaking(): boolean {
    return this.left > 0 || this.mouth.talking || this.partner?.talking === true;
  }

  /** 镜头飞向赛道时打招呼。后面的介绍留到发车之后第一次空下来再说。 */
  welcome(): void {
    if (this.partner === null) return;
    this.hush();
    const place = `w${this.place}`;
    this.script.push({ who: 'lead', name: `${place in banter.hello ? place : 'w'}-0` });
    const hello = this.night ? 'helloNight' : 'helloDay';
    this.script.push({ who: 'partner', name: this.clip(hello, banter[hello].length) });
    this.opening.push('open', `t${this.place}`);
  }

  /** 同一场重来。 */
  again(): void {
    this.hush();
    this.opening.length = 0;
    if (this.partner !== null) this.script.push({ who: 'lead', name: this.clip('again', banter.again.length) });
  }

  hear(moment: Moment): void {
    if (moment.kind === 'start') this.over = false;
    if (moment.kind === 'finish') this.over = true;
    const call = callFor(moment);
    if (call === null) return;
    if (!this.speaking || call.urgency > this.urgency + 1) this.speak(call);
    else if (this.waiting === null || call.urgency >= this.waiting.urgency) {
      this.waiting = call;
      this.age = 0;
    }
  }

  update(position: number, running: boolean, dt: number): void {
    this.position = position;
    this.left = Math.max(0, this.left - dt);
    this.age += dt;
    if (this.shoutIn > 0 && this.partner !== null) {
      this.shoutIn -= dt;
      if (this.shoutIn <= 0) this.partner.say(this.clip(this.shout, banter[this.shout].length));
    }
    if (this.speaking) return;
    if (this.waiting !== null) {
      const call = this.waiting;
      this.waiting = null;
      if (this.age <= (RACE_CALL.stale[call.urgency] ?? 0)) this.speak(call);
      return;
    }
    const next = this.script.shift();
    if (next !== undefined) {
      this.utter(next);
      return;
    }
    if (!running || this.over) return;
    this.silence += dt;
    if (this.silence < this.patience) return;
    if (this.partner !== null && (this.opening.length > 0 || this.rng.next() < RACE_CALL.chat)) this.chat();
    else this.speak({ group: this.small(), urgency: 0 });
  }

  /** 重开、暂停:闭嘴,忘掉排队的。 */
  hush(): void {
    this.mouth.stop();
    this.partner?.stop();
    this.script.length = 0;
    this.shoutIn = 0;
    this.left = 0;
    this.urgency = 0;
    this.waiting = null;
    this.silence = 0;
  }

  private small(): LineGroup {
    if (this.position === 1 && this.rng.next() < 0.5) return 'leading';
    return this.night && this.rng.next() < 0.4 ? 'night' : 'idle';
  }

  private speak(call: Call): void {
    if (this.speaking) {
      this.mouth.stop();
      this.partner?.stop();
    }
    this.script.length = 0;
    this.shoutIn = 0;
    this.urgency = call.urgency;
    const { group } = call;
    this.utter({ who: 'lead', name: this.clip(group, LINE_COUNTS[group]) });
    if (this.partner === null) return;
    const C = RACE_CALL;
    const shout = SHOUT[group];
    if (shout !== undefined && this.rng.next() < C.shout) {
      this.shout = shout;
      this.shoutIn = C.shoutDelay;
    }
    const replies = REPLIES[group]?.length ?? 0;
    if (replies === 0 || this.rng.next() >= C.reply) return;
    this.script.push({ who: 'partner', name: this.clip(`re-${group}`, replies) });
    if (this.rng.next() < C.answer) this.script.push({ who: 'lead', name: this.clip('acks', banter.acks.length) });
  }

  /** 挑一段没聊过的;都聊过了从最早那段重来。 */
  private chat(): void {
    const due = this.opening.shift();
    const place = this.position === 1 ? 'lead' : this.position >= 5 ? 'back' : '';
    const fits = TALKS.map((_, i) => i).filter((i) => {
      const when = TALKS[i]?.when;
      if (due !== undefined) return when === due;
      return when === 'any' || when === place || (when === 'night' && this.night);
    });
    const fresh = fits.filter((i) => !this.talked.includes(i));
    const pick = fresh.length > 0 ? fresh[this.rng.int(fresh.length)] : this.talked.find((i) => fits.includes(i));
    const talk = TALKS[pick ?? 0];
    if (pick === undefined || talk === undefined) return;
    if (this.talked.includes(pick)) this.talked.splice(this.talked.indexOf(pick), 1);
    this.talked.push(pick);
    this.urgency = 0;
    talk.who.forEach((who, k) => this.script.push({ who, name: `talk-${talk.topic}-${k}` }));
  }

  /** 一组里随便挑一句,不和上次重。 */
  private clip(group: string, count: number): string {
    let pick = this.rng.int(count);
    if (count > 1 && pick === this.last.get(group)) pick = (pick + 1) % count;
    this.last.set(group, pick);
    return `voice/${group}-${pick}`;
  }

  private utter({ who, name }: Turn): void {
    const mouth = who === 'partner' && this.partner !== null ? this.partner : this.mouth;
    this.silence = 0;
    const [from, to] = RACE_CALL.chatAfter;
    this.patience = this.partner === null ? RACE_CALL.idleAfter : from + (to - from) * this.rng.next();
    this.left = mouth.say(name.startsWith('voice/') ? name : `voice/${name}`);
    if (this.left > 0) this.left += this.script.length > 0 ? RACE_CALL.beat : RACE_CALL.breath;
  }
}

/** 用录音说话。还没解码的句子要等一下才响,先返回一个估计的长度占住位子。 */
export class RecordedVoice implements Mouth {
  private readonly gain: GainNode;
  private source: AudioBufferSourceNode | null = null;
  private turn = 0;
  private endsAt = 0;

  constructor(
    private readonly context: AudioContext,
    output: AudioNode,
    private readonly samples: { load(name: string): Promise<AudioBuffer | null> },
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
    return this.context.currentTime < this.endsAt;
  }

  say(name: string): number {
    const turn = ++this.turn;
    const buffer = this.ready.get(name);
    if (buffer !== undefined) {
      this.play(buffer);
      return buffer.duration;
    }
    void this.samples.load(name).then((loaded) => {
      // 解码的工夫里可能已经改口了。
      if (loaded !== null && turn === this.turn) this.play(loaded);
    });
    return RACE_CALL.guessSeconds;
  }

  stop(): void {
    this.turn++;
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
  }

  private play(buffer: AudioBuffer): void {
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.gain);
    // 被打断的那句还在淡出,等它收完。
    source.start(this.context.currentTime + 0.14);
    this.endsAt = this.context.currentTime + 0.14 + buffer.duration;
    this.source = source;
  }
}

/**
 * 备好两个人的录音。起跑、撞车、叫声要当场就响,先解好;别的只下载,几条几条地来 ——
 * 两百多个文件一起要的话,会把赛道自己的贴图挤到后面。
 */
export function prepareVoices(samples: { load(name: string): Promise<AudioBuffer | null>; fetch(name: string): Promise<unknown> }): ReadonlyMap<string, AudioBuffer> {
  const ready = new Map<string, AudioBuffer>();
  const urgent = /^(start|crash|shouts|cheers|wide|slide)-/;
  const queue = CLIPS.filter((name) => !urgent.test(name));
  const pull = async (): Promise<void> => {
    for (let name = queue.shift(); name !== undefined; name = queue.shift()) await samples.fetch(`voice/${name}`);
  };
  const first = CLIPS.filter((name) => urgent.test(name)).map(async (name) => {
    const buffer = await samples.load(`voice/${name}`);
    if (buffer !== null) ready.set(`voice/${name}`, buffer);
  });
  void Promise.all(first).then(() => Promise.all([pull(), pull(), pull()]));
  return ready;
}
