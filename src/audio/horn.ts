import type { AudioBus } from './context';

/*
 * 喇叭,和 `carBuild.ts` 里 `horn` 的档一一对应。
 *
 * 真喇叭是两三只发声器一起响:簧片把气流切成一串窄脉冲,谐波很满,再被喇叭口削掉低频。
 * 所以用锯齿波叠一点失谐,过一个带通。前五种按住一直响;后三种是一段曲子,按一下放完。
 */

interface Voice {
  /** 一起响的几只,赫兹。 */
  readonly notes: readonly number[];
  /** 喇叭口最响的频率,和有多尖(Q)。 */
  readonly mouth: number;
  readonly sharp: number;
  readonly gain: number;
  /** 起音要多久(秒)。气喇叭要等气压上来。 */
  readonly rise: number;
}

/** 轿车喇叭多是 400/500 赫兹左右一对(大三度);卡车气喇叭低一个多八度;火车是一整个和弦。 */
const VOICES: readonly Voice[] = [
  { notes: [415, 522], mouth: 1900, sharp: 0.7, gain: 0.90, rise: 0.012 },
  { notes: [466, 588], mouth: 2500, sharp: 1.1, gain: 0.90, rise: 0.008 },
  { notes: [622, 784], mouth: 1700, sharp: 1.3, gain: 0.99, rise: 0.05 },
  { notes: [147, 185, 220], mouth: 620, sharp: 0.8, gain: 1.44, rise: 0.08 },
  { notes: [311, 370, 415, 494, 622], mouth: 900, sharp: 0.6, gain: 0.99, rise: 0.12 },
];

/** 一个音:第几拍开始、几拍长、多高。曲子都是自己写的。 */
type Note = readonly [at: number, length: number, frequency: number];
const TUNES: readonly (readonly Note[])[] = [
  [[0, 0.9, 523], [1, 0.9, 659], [2, 0.9, 784], [3, 0.9, 988], [4, 2.6, 1047]],
  [[0, 0.5, 784], [0.66, 0.5, 784], [1.33, 0.5, 784], [2, 1.6, 1047], [4, 0.9, 880], [5, 3, 1175]],
  [[0, 0.8, 587], [1, 0.8, 784], [2, 0.8, 988], [3, 1.6, 1175], [5, 0.7, 988], [6, 3, 1175]],
];
const BEAT = 0.13;
const TUNE_VOICE: Voice = { notes: [], mouth: 1700, sharp: 1.2, gain: 0.99, rise: 0.02 };

export class Horn {
  private sounding: { readonly level: GainNode; readonly tones: readonly OscillatorNode[] } | null = null;
  private busyUntil = 0;

  constructor(
    private readonly context: AudioContext,
    private readonly out: AudioNode,
  ) {}

  /** 按下。曲子没放完再按不重来。 */
  press(level: number): void {
    const voice = VOICES[level];
    if (voice !== undefined) {
      if (this.sounding === null) this.sounding = this.blow(voice, voice.notes, this.context.currentTime + 0.005);
      return;
    }
    const tune = TUNES[level - VOICES.length];
    const now = this.context.currentTime;
    if (tune === undefined || now < this.busyUntil) return;
    for (const [at, length, frequency] of tune) {
      const from = now + 0.01 + at * BEAT;
      const note = this.blow(TUNE_VOICE, [frequency, frequency * 1.26], from);
      this.hush(note, from + length * BEAT);
      this.busyUntil = Math.max(this.busyUntil, from + length * BEAT + 0.1);
    }
  }

  release(): void {
    if (this.sounding === null) return;
    this.hush(this.sounding, this.context.currentTime);
    this.sounding = null;
  }

  private blow(voice: Voice, notes: readonly number[], at: number): { level: GainNode; tones: OscillatorNode[] } {
    const { context } = this;
    const mouth = context.createBiquadFilter();
    mouth.type = 'bandpass';
    mouth.frequency.value = voice.mouth;
    mouth.Q.value = voice.sharp;
    const level = context.createGain();
    level.gain.setValueAtTime(0, at);
    level.gain.linearRampToValueAtTime(voice.gain, at + voice.rise);
    mouth.connect(level).connect(this.out);
    // 每只两根,差几音分:完全对准的两只听起来像电子琴。
    const tones = notes.flatMap((frequency) =>
      [-5, 4].map((cents) => {
        const tone = context.createOscillator();
        const share = context.createGain();
        tone.type = 'sawtooth';
        tone.frequency.setValueAtTime(frequency * 0.94, at);
        tone.frequency.linearRampToValueAtTime(frequency, at + voice.rise * 1.5);
        tone.detune.value = cents;
        share.gain.value = 0.5 / notes.length;
        tone.connect(share).connect(mouth);
        tone.start(at);
        return tone;
      }),
    );
    return { level, tones };
  }

  private hush({ level, tones }: { level: GainNode; tones: readonly OscillatorNode[] }, at: number): void {
    level.gain.setTargetAtTime(0, at, 0.022);
    for (const tone of tones) tone.stop(at + 0.2);
    tones[0]?.addEventListener('ended', () => level.disconnect());
  }
}

/** 车库里试听:按一下响半秒。那时候比赛的声音设备还没造。 */
let demo: { readonly context: AudioContext; readonly horn: Horn } | null = null;
export function tryHorn(level: number, volume: number): void {
  if (typeof AudioContext === 'undefined' || volume <= 0) return;
  if (demo === null) {
    const context = new AudioContext();
    const gain = context.createGain();
    gain.connect(context.destination);
    demo = { context, horn: new Horn(context, gain) };
    gain.gain.value = volume;
  }
  const { context, horn } = demo;
  void context.resume();
  horn.release();
  horn.press(level);
  window.setTimeout(() => horn.release(), 480);
}

/** 进比赛了,把试听的那台关掉。 */
export function closeHornDemo(): void {
  void demo?.context.close();
  demo = null;
}

export const hornOn = (bus: AudioBus): Horn => new Horn(bus.context, bus.master);
