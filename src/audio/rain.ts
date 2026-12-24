import type { Rng } from '../core/rng';
import { RAIN_SOUND, WIPERS } from '../game/tuning';
import type { AudioBus } from './context';
import { createNoiseBuffer } from './noise';

/**
 * 雨声:一层沙沙的底噪,加一层一颗颗打在车顶上的声音。车里听是闷的底噪、清楚的车顶;
 * 车外反过来。雨刮每扫到头响一下。
 */
export class RainSound {
  private readonly hiss: AudioBufferSourceNode;
  private readonly roof: AudioBufferSourceNode;
  private readonly tone: BiquadFilterNode;
  private readonly hissGain: GainNode;
  private readonly roofGain: GainNode;
  private readonly wiper: GainNode;
  private stroke = 0;

  constructor(bus: AudioBus, rng: Rng) {
    const { context } = bus;
    this.hiss = context.createBufferSource();
    this.hiss.buffer = createNoiseBuffer(context, rng, 3);
    this.hiss.loop = true;
    const thin = context.createBiquadFilter();
    thin.type = 'highpass';
    thin.frequency.value = 500;
    this.tone = context.createBiquadFilter();
    this.tone.type = 'lowpass';
    this.tone.frequency.value = RAIN_SOUND.outside;
    this.hissGain = context.createGain();
    this.hissGain.gain.value = 0;
    this.hiss.connect(thin).connect(this.tone).connect(this.hissGain).connect(bus.master);

    this.roof = context.createBufferSource();
    this.roof.buffer = patter(context, rng);
    this.roof.loop = true;
    this.roofGain = context.createGain();
    this.roofGain.gain.value = 0;
    this.roof.connect(this.roofGain).connect(bus.master);

    const rub = context.createBiquadFilter();
    rub.type = 'bandpass';
    rub.frequency.value = 420;
    rub.Q.value = 1.4;
    this.wiper = context.createGain();
    this.wiper.gain.value = 0;
    this.hiss.connect(rub).connect(this.wiper).connect(bus.master);
    this.hiss.start();
    this.roof.start();
  }

  /** `strength` 雨多大;`seconds` 和画面上的雨刮同一个钟。 */
  update(strength: number, seconds: number, inside: boolean, context: AudioContext): void {
    const now = context.currentTime;
    const S = RAIN_SOUND;
    this.tone.frequency.setTargetAtTime(inside ? S.inside : S.outside, now, 0.1);
    this.hissGain.gain.setTargetAtTime(strength * (inside ? S.hissInside : S.hiss), now, 0.2);
    this.roofGain.gain.setTargetAtTime(strength * (inside ? S.roof : S.roofOutside), now, 0.2);
    const stroke = Math.floor((seconds * 2) / WIPERS.period);
    if (stroke === this.stroke) return;
    this.stroke = stroke;
    if (strength <= 0) return;
    const { gain } = this.wiper;
    const loud = inside ? S.wiper : S.wiper * 0.15;
    gain.cancelScheduledValues(now);
    gain.setTargetAtTime(loud, now, 0.05);
    gain.setTargetAtTime(0, now + WIPERS.period * 0.22, 0.08);
  }

  dispose(): void {
    this.hiss.stop();
    this.roof.stop();
    for (const node of [this.hiss, this.roof, this.tone, this.hissGain, this.roofGain, this.wiper]) node.disconnect();
  }
}

/** 几秒钟的雨点:每颗是一小段很快衰减的闷响,首尾接得上。 */
function patter(context: AudioContext, rng: Rng): AudioBuffer {
  const rate = context.sampleRate;
  const buffer = context.createBuffer(1, Math.floor(rate * 4), rate);
  const data = buffer.getChannelData(0);
  for (let k = 0; k < RAIN_SOUND.drops * 4; k++) {
    const at = Math.floor(rng.next() * data.length);
    const loud = 0.06 + 0.3 * rng.next() ** 4;
    const pitch = 300 + 1500 * rng.next();
    const fade = 0.004 + 0.01 * rng.next();
    const n = Math.floor(fade * 6 * rate);
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      const j = (at + i) % data.length;
      data[j] = (data[j] as number) + loud * Math.sin(Math.PI * 2 * pitch * t) * Math.exp(-t / fade);
    }
  }
  return buffer;
}
