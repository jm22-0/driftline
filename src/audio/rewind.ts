import type { Rng } from '../core/rng';
import { REWIND_SOUND } from '../game/tuning';
import type { AudioBus } from './context';
import { createNoiseBuffer } from './noise';

/**
 * 倒带的声音:一股往上卷的风声,底下一个倒着转的低音。赛道上的声音由 `AudioBus.duck()`
 * 压到很低,不停掉 —— 松手的时候它们直接浮回来。
 */
export class RewindSound {
  private readonly noise: AudioBufferSourceNode;
  private readonly filter: BiquadFilterNode;
  private readonly hum: OscillatorNode;
  private readonly humGain: GainNode;
  private readonly wobble: OscillatorNode;
  private readonly wobbleGain: GainNode;
  private readonly gain: GainNode;

  constructor(private readonly bus: AudioBus, rng: Rng) {
    const { context } = bus;
    this.noise = context.createBufferSource();
    this.noise.buffer = createNoiseBuffer(context, rng);
    this.noise.loop = true;
    this.filter = context.createBiquadFilter();
    this.filter.type = 'bandpass';
    this.filter.Q.value = 1.6;
    this.filter.frequency.value = REWIND_SOUND.low;
    this.hum = context.createOscillator();
    this.hum.type = 'sawtooth';
    this.hum.frequency.value = 46;
    this.humGain = context.createGain();
    this.humGain.gain.value = 0.05;
    // 磁带倒转的那种一颤一颤。
    this.wobble = context.createOscillator();
    this.wobble.frequency.value = 11;
    this.wobbleGain = context.createGain();
    this.wobbleGain.gain.value = 260;
    this.gain = context.createGain();
    this.gain.gain.value = 0;
    this.noise.connect(this.filter).connect(this.gain);
    this.hum.connect(this.humGain).connect(this.gain);
    this.wobble.connect(this.wobbleGain).connect(this.filter.frequency);
    this.gain.connect(bus.over);
    this.noise.start();
    this.hum.start();
    this.wobble.start();
  }

  set(on: boolean): void {
    const now = this.bus.context.currentTime;
    const { low, high, gain } = REWIND_SOUND;
    this.gain.gain.setTargetAtTime(on ? gain : 0, now, on ? 0.08 : 0.12);
    this.filter.frequency.setTargetAtTime(on ? high : low, now, on ? 0.7 : 0.15);
    this.hum.frequency.setTargetAtTime(on ? 92 : 46, now, on ? 0.6 : 0.1);
  }

  dispose(): void {
    for (const source of [this.noise, this.hum, this.wobble]) {
      source.stop();
      source.disconnect();
    }
    this.gain.disconnect();
  }
}
