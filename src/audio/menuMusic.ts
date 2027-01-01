import { Rng } from '../core/rng';
import { MENU_MUSIC as M } from '../game/tuning';
import { loadMix } from './context';

/*
 * 菜单里的音乐。整段用 `OfflineAudioContext` 先合成好再循环播:混响和几十个声部实时算太费,
 * 菜单后面还在造赛道。
 *
 * 一段算两遍、只取第二遍,尾音就自然接到开头上。
 */

/** 四个和弦各两小节:音名用 MIDI 号,第一个是低音。 */
const CHORDS: readonly (readonly number[])[] = [
  [38, 57, 60, 64, 65],
  [34, 57, 60, 62, 65],
  [41, 55, 57, 60, 67],
  [36, 55, 59, 62, 64],
];
/** 拨弦走哪几个音(和弦里第几个、高几个八度);−1 是空拍。十六分音符。 */
const PLUCKS: readonly (readonly [number, number])[] = [
  [1, 1], [-1, 0], [3, 1], [2, 1], [-1, 0], [4, 1], [-1, 0], [2, 1],
  [3, 1], [-1, 0], [1, 2], [-1, 0], [4, 1], [3, 1], [-1, 0], [2, 1],
];

const hertz = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);

export const loopSeconds = (): number => (CHORDS.length * 2 * M.rounds * 4 * 60) / M.tempo;

/** 把一段写进 `context`,从 `from` 秒开始。 */
function score(context: BaseAudioContext, out: AudioNode, hall: AudioNode, echo: AudioNode, noise: AudioBuffer, from: number): void {
  const beat = 60 / M.tempo;
  const bar = beat * 4;
  const note = (type: OscillatorType, midi: number, at: number, length: number, detune: number, into: AudioNode): void => {
    const osc = context.createOscillator();
    osc.type = type;
    osc.frequency.value = hertz(midi);
    osc.detune.value = detune;
    osc.connect(into);
    osc.start(at);
    osc.stop(at + length);
  };
  const level = (into: readonly AudioNode[]): GainNode => {
    const gain = context.createGain();
    gain.gain.value = 0;
    for (const node of into) gain.connect(node);
    return gain;
  };

  for (let k = 0; k < CHORDS.length * M.rounds; k++) {
    const chord = CHORDS[k % CHORDS.length] as readonly number[];
    const at = from + k * 2 * bar;
    const long = 2 * bar;
    // 后半段才把鼓和镲放进来,循环一遍有起有落。
    const full = k >= CHORDS.length;

    const pad = level([out, hall]);
    pad.gain.setValueAtTime(0, at);
    pad.gain.linearRampToValueAtTime(M.pad, at + 0.9);
    pad.gain.setValueAtTime(M.pad, at + long - 0.3);
    pad.gain.linearRampToValueAtTime(0, at + long + 1.1);
    const soft = context.createBiquadFilter();
    soft.type = 'lowpass';
    soft.Q.value = 0.4;
    soft.frequency.setValueAtTime(420, at);
    soft.frequency.linearRampToValueAtTime(full ? 1900 : 1100, at + bar);
    soft.frequency.linearRampToValueAtTime(520, at + long + 1);
    soft.connect(pad);
    for (const midi of chord.slice(1)) for (const detune of [-9, 0, 8]) note('sawtooth', midi, at, long + 1.2, detune, soft);

    for (let step = 0; step < 32; step++) {
      const when = at + (step * beat) / 4;
      if (step % 2 === 0) {
        const bass = level([out]);
        bass.gain.setValueAtTime(0, when);
        // 正拍让给底鼓。
        bass.gain.linearRampToValueAtTime(step % 4 === 0 ? M.bass * 0.5 : M.bass, when + 0.012);
        bass.gain.setTargetAtTime(0, when + beat * 0.28, 0.05);
        note('triangle', (chord[0] as number) + (step % 16 === 14 ? 12 : 0), when, beat * 0.75, 0, bass);
      }
      const [which, up] = PLUCKS[step % 16] as readonly [number, number];
      if (which > 0 && (full || step % 4 !== 3)) {
        const pluck = level([out, echo, hall]);
        pluck.gain.setValueAtTime(0, when);
        pluck.gain.linearRampToValueAtTime(M.pluck * (step % 8 === 0 ? 1 : 0.7), when + 0.004);
        pluck.gain.setTargetAtTime(0, when + 0.01, 0.11);
        note('triangle', (chord[which] as number) + 12 * up, when, 0.7, 0, pluck);
      }
      if (step % 4 === 0 && (full || k % 2 === 1)) {
        const kick = level([out]);
        kick.gain.setValueAtTime(M.kick, when);
        kick.gain.setTargetAtTime(0, when + 0.02, 0.07);
        const drum = context.createOscillator();
        drum.frequency.setValueAtTime(118, when);
        drum.frequency.exponentialRampToValueAtTime(44, when + 0.09);
        drum.connect(kick);
        drum.start(when);
        drum.stop(when + 0.45);
      }
      if (full && step % 4 === 2) {
        const hat = level([out]);
        hat.gain.setValueAtTime(M.hat, when);
        hat.gain.setTargetAtTime(0, when, 0.028);
        const bright = context.createBiquadFilter();
        bright.type = 'highpass';
        bright.frequency.value = 7600;
        bright.connect(hat);
        const hiss = context.createBufferSource();
        hiss.buffer = noise;
        hiss.connect(bright);
        hiss.start(when, (step * 0.013) % 0.5, 0.2);
      }
    }
  }
}

/** 一整圈的成品,首尾相接。 */
export async function renderLoop(rate: number): Promise<AudioBuffer> {
  const seconds = loopSeconds();
  const frames = Math.round(seconds * rate);
  const context = new OfflineAudioContext(2, frames * 2, rate);
  const rng = new Rng(M.seed);

  const glue = context.createDynamicsCompressor();
  glue.threshold.value = -16;
  glue.ratio.value = 3;
  glue.connect(context.destination);

  const tail = context.createBuffer(2, Math.round(rate * M.hallSeconds), rate);
  for (let side = 0; side < 2; side++) {
    const data = tail.getChannelData(side);
    for (let i = 0; i < data.length; i++) data[i] = (rng.next() * 2 - 1) * (1 - i / data.length) ** 3.2;
  }
  const hall = context.createConvolver();
  hall.buffer = tail;
  const wet = context.createGain();
  wet.gain.value = M.hall;
  hall.connect(wet).connect(glue);

  // 附点八分的回声,左右来回。
  const gap = (60 / M.tempo) * 0.75;
  const echo = context.createGain();
  echo.gain.value = M.echo;
  const left = context.createDelay(2);
  const right = context.createDelay(2);
  left.delayTime.value = right.delayTime.value = gap;
  const again = context.createGain();
  again.gain.value = 0.42;
  const spread = (pan: number): StereoPannerNode => {
    const node = context.createStereoPanner();
    node.pan.value = pan;
    node.connect(glue);
    return node;
  };
  echo.connect(left);
  left.connect(right);
  right.connect(again).connect(left);
  left.connect(spread(-0.6));
  right.connect(spread(0.6));

  const noise = context.createBuffer(1, rate, rate);
  const hiss = noise.getChannelData(0);
  for (let i = 0; i < hiss.length; i++) hiss[i] = rng.next() * 2 - 1;

  score(context, glue, hall, echo, noise, 0);
  score(context, glue, hall, echo, noise, seconds);
  const both = await context.startRendering();
  const loop = new AudioBuffer({ numberOfChannels: 2, length: frames, sampleRate: rate });
  for (let side = 0; side < 2; side++) loop.copyToChannel(both.getChannelData(side).subarray(frames, frames * 2), side);
  return loop;
}

/** 浏览器要等玩家动了手才肯出声,所以第一次按键、点击之后才开始。 */
export class MenuMusic {
  private context: AudioContext | null = null;
  private gain: GainNode | null = null;
  private over = false;

  constructor() {
    window.addEventListener('pointerdown', this.begin);
    window.addEventListener('keydown', this.begin);
    document.addEventListener('visibilitychange', this.follow);
  }

  private readonly begin = (): void => {
    if (this.context !== null) {
      if (this.context.state === 'running') this.unhook();
      else void this.context.resume().catch(() => {});
      return;
    }
    if (typeof AudioContext === 'undefined' || typeof OfflineAudioContext === 'undefined') {
      this.unhook();
      return;
    }
    const context = new AudioContext();
    const gain = context.createGain();
    gain.gain.value = 0;
    gain.connect(context.destination);
    this.context = context;
    this.gain = gain;
    void context.resume().catch(() => {});
    renderLoop(context.sampleRate)
      .then((loop) => {
        if (this.over) return;
        const source = context.createBufferSource();
        source.buffer = loop;
        source.loop = true;
        source.connect(gain);
        source.start();
        this.refresh(1.2);
      })
      .catch((error: unknown) => console.warn('菜单音乐没有合成出来:', error));
  };

  private unhook(): void {
    window.removeEventListener('pointerdown', this.begin);
    window.removeEventListener('keydown', this.begin);
  }

  private readonly follow = (): void => {
    if (this.context === null) return;
    void (document.hidden ? this.context.suspend() : this.context.resume()).catch(() => {});
  };

  /** 音量改了。 */
  refresh(seconds = 0.08): void {
    if (this.context === null || this.gain === null || this.over) return;
    const mix = loadMix();
    this.gain.gain.setTargetAtTime(mix.muted ? 0 : mix.volume * mix.music * M.level, this.context.currentTime, seconds);
  }

  /** 进比赛了:淡出,再把声音设备还回去。 */
  stop(): void {
    if (this.over) return;
    this.over = true;
    this.unhook();
    document.removeEventListener('visibilitychange', this.follow);
    const { context, gain } = this;
    if (context === null || gain === null) return;
    gain.gain.setTargetAtTime(0, context.currentTime, M.fade / 3);
    window.setTimeout(() => void context.close().catch(() => {}), M.fade * 1000 + 300);
  }
}
