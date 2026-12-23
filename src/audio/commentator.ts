import type { Rng } from '../core/rng';
import { RACE_CALL } from '../game/tuning';
import lines from './commentary.json';
import type { Moment } from './raceMoments';

export type LineGroup = keyof typeof lines;

/** 每组有几句。单测拿它核对录音文件齐不齐。 */
export const LINE_COUNTS = Object.fromEntries(Object.entries(lines).map(([name, group]) => [name, group.length])) as Record<LineGroup, number>;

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
 */
export class Commentator {
  private left = 0;
  private urgency = 0;
  private waiting: Call | null = null;
  private age = 0;
  private silence = 0;
  private over = false;
  private position = 0;
  /** 每组上一次说的是第几句,不连着重复。 */
  private readonly last = new Map<LineGroup, number>();

  constructor(
    private readonly mouth: Mouth,
    private readonly rng: Rng,
    private readonly night: boolean,
  ) {}

  /** 正在说话:观众声这时候让一让。 */
  get speaking(): boolean {
    return this.left > 0 || this.mouth.talking;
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
    if (this.speaking) return;
    if (this.waiting !== null) {
      const call = this.waiting;
      this.waiting = null;
      if (this.age <= (RACE_CALL.stale[call.urgency] ?? 0)) this.speak(call);
      return;
    }
    if (!running || this.over) return;
    this.silence += dt;
    if (this.silence >= RACE_CALL.idleAfter) this.speak({ group: this.small(), urgency: 0 });
  }

  /** 重开、暂停:闭嘴,忘掉排队的。 */
  hush(): void {
    this.mouth.stop();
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
    const count = LINE_COUNTS[call.group];
    let pick = this.rng.int(count);
    if (count > 1 && pick === this.last.get(call.group)) pick = (pick + 1) % count;
    this.last.set(call.group, pick);
    if (this.speaking) this.mouth.stop();
    this.silence = 0;
    this.urgency = call.urgency;
    this.left = this.mouth.say(`voice/${call.group}-${pick}`);
    if (this.left > 0) this.left += RACE_CALL.breath;
  }
}

/** 用录音说话。还没解码的句子要等一下才响,先返回一个估计的长度占住位子。 */
export class RecordedVoice implements Mouth {
  private readonly gain: GainNode;
  private source: AudioBufferSourceNode | null = null;
  private readonly ready = new Map<string, AudioBuffer>();
  private turn = 0;
  private endsAt = 0;

  constructor(
    private readonly context: AudioContext,
    output: AudioNode,
    private readonly samples: { load(name: string): Promise<AudioBuffer | null>; fetch(name: string): Promise<unknown> },
  ) {
    this.gain = context.createGain();
    this.gain.gain.value = RACE_CALL.voiceGain;
    this.gain.connect(output);
    // 起跑那几句要当场就响,先解好;别的只下载。
    for (const [group, count] of Object.entries(LINE_COUNTS)) {
      for (let k = 0; k < count; k++) {
        const name = `voice/${group}-${k}`;
        if (group === 'start' || group === 'crash') void samples.load(name).then((buffer) => buffer !== null && this.ready.set(name, buffer));
        else void samples.fetch(name);
      }
    }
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
