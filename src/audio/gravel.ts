import type { Rng } from '../core/rng';
import { GRAVEL_SOUND as G } from '../game/tuning';
import type { AudioBus } from './context';
import { createNoiseBuffer } from './noise';

/** 砂石路上的声音要看的几样。 */
export interface GravelState {
  readonly onGravel: boolean;
  readonly grounded: boolean;
  readonly groundSpeed: number;
  readonly lateralSpeed: number;
  /** 最狠的那个轮子空转或者拖滑多快(m/s)。 */
  readonly slide: number;
  /** 路边浮石里压着几成。 */
  readonly looseShare: number;
  /** 下着雨。 */
  readonly wet: boolean;
  /** 压进多深的水坑,0..1。 */
  readonly splash: number;
}

/**
 * 砂石路:轮子底下连续的碾压声,横着滑时盖上来的「哗——」,还有打在底盘护板上的石子。
 * 三样分开做:碾压跟车速走,哗声跟滑速走,石子一颗一颗随机打 —— 只有一条噪声会像雨声。
 */
export class GravelSound {
  private readonly source: AudioBufferSourceNode;
  private readonly roll: GainNode;
  private readonly low: BiquadFilterNode;
  private readonly splash: GainNode;
  private readonly wash: GainNode;
  private readonly washTone: BiquadFilterNode;
  private readonly stones: readonly AudioBuffer[];
  private readonly nodes: readonly AudioNode[];
  /** 离下一颗石子还有几「颗」的份额。 */
  private due = 1;

  constructor(private readonly bus: AudioBus, private readonly rng: Rng) {
    const { context } = bus;
    this.source = context.createBufferSource();
    this.source.buffer = createNoiseBuffer(context, rng, 3);
    this.source.loop = true;
    const low = context.createBiquadFilter();
    low.type = 'bandpass';
    low.frequency.value = G.rollFreq;
    low.Q.value = 0.55;
    this.roll = context.createGain();
    this.roll.gain.value = 0;
    this.washTone = context.createBiquadFilter();
    this.washTone.type = 'bandpass';
    this.washTone.frequency.value = G.washFreq[0];
    this.washTone.Q.value = 0.7;
    this.wash = context.createGain();
    this.wash.gain.value = 0;
    this.source.connect(low).connect(this.roll).connect(bus.master);
    this.source.connect(this.washTone).connect(this.wash).connect(bus.master);
    // 水花:比滑动的「哗」高而散。
    const spray = context.createBiquadFilter();
    spray.type = 'highpass';
    spray.frequency.value = 1400;
    this.splash = context.createGain();
    this.splash.gain.value = 0;
    this.source.connect(spray).connect(this.splash).connect(bus.master);
    this.low = low;
    this.source.start();
    this.nodes = [this.source, low, this.roll, this.washTone, this.wash, spray, this.splash];
    this.stones = Array.from({ length: G.stoneKinds }, () => stone(context, rng));
  }

  update(state: GravelState, dt: number): void {
    const { context } = this.bus;
    const now = context.currentTime;
    const on = state.onGravel && state.grounded;
    const pace = on ? Math.min(1, state.groundSpeed / G.fullSpeed) : 0;
    const slip = on ? Math.min(1, Math.max(Math.abs(state.lateralSpeed), state.slide * 0.8) / G.fullSlide) : 0;
    this.roll.gain.setTargetAtTime(G.rollGain * Math.sqrt(pace) * (1 + 0.5 * state.looseShare), now, 0.06);
    this.wash.gain.setTargetAtTime(G.washGain * slip * (0.4 + 0.6 * pace), now, 0.05);
    const tone = state.wet ? G.wetTone : 1;
    this.low.frequency.setTargetAtTime(G.rollFreq * tone, now, 0.1);
    this.washTone.frequency.setTargetAtTime((G.washFreq[0] + (G.washFreq[1] - G.washFreq[0]) * slip) * tone, now, 0.08);
    this.splash.gain.setTargetAtTime(on ? G.splashGain * state.splash : 0, now, state.splash > 0.05 ? 0.015 : 0.09);
    if (pace < 0.08) return;
    this.due -= dt * G.stonesPerSecond * (state.wet ? G.wetStones : 1) * pace * (0.35 + slip + state.looseShare);
    while (this.due <= 0) {
      // 间隔取指数分布,听着才是「噼里——啪」,不是节拍器。
      this.due += -Math.log(1 - this.rng.next() * 0.98);
      this.hit(pace);
    }
  }

  private hit(pace: number): void {
    const { context } = this.bus;
    const source = context.createBufferSource();
    source.buffer = this.stones[this.rng.int(this.stones.length)] ?? null;
    source.playbackRate.value = this.rng.range(0.7, 1.5);
    const gain = context.createGain();
    // 大多数很轻,偶尔一颗很响。
    gain.gain.value = G.stoneGain * (0.15 + 0.85 * this.rng.next() ** 3) * (0.5 + 0.5 * pace);
    source.connect(gain).connect(this.bus.master);
    source.addEventListener('ended', () => {
      source.disconnect();
      gain.disconnect();
    });
    source.start();
  }

  hush(): void {
    const now = this.bus.context.currentTime;
    this.roll.gain.setTargetAtTime(0, now, 0.03);
    this.wash.gain.setTargetAtTime(0, now, 0.03);
    this.splash.gain.setTargetAtTime(0, now, 0.03);
  }

  dispose(): void {
    this.source.stop();
    for (const node of this.nodes) node.disconnect();
  }
}

/** 一颗石子打在护板上:两三个不成整数比的共振,几十毫秒就没了。 */
function stone(context: AudioContext, rng: Rng): AudioBuffer {
  const rate = context.sampleRate;
  const length = Math.floor(rate * 0.09);
  const buffer = context.createBuffer(1, length, rate);
  const data = buffer.getChannelData(0);
  const base = rng.range(420, 1100);
  const tones = [1, rng.range(1.7, 2.3), rng.range(3.1, 4.4)].map((k, i) => ({ step: (Math.PI * 2 * base * k) / rate, fade: (45 + 50 * i) / rate, level: 1 / (1 + i) }));
  const click = 420 / rate;
  for (let i = 0; i < length; i++) {
    let v = rng.range(-1, 1) * Math.exp(-i * click) * 0.7;
    for (const tone of tones) v += Math.sin(i * tone.step) * Math.exp(-i * tone.fade) * tone.level * 0.5;
    data[i] = v * (1 - i / length);
  }
  return buffer;
}
