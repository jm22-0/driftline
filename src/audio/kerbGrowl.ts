import { AUDIO, KERB } from '../game/tuning';
import type { AudioBus } from './context';

/** 压路缘的低吼:一道道棱敲轮胎,音高就是每秒过几道棱,所以开得越快越尖。 */
export class KerbGrowl {
  private readonly source: OscillatorNode;
  private readonly filter: BiquadFilterNode;
  private readonly gain: GainNode;

  constructor(bus: AudioBus) {
    this.source = bus.context.createOscillator();
    this.source.type = 'sawtooth';
    this.source.frequency.value = 40;
    this.filter = bus.context.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.frequency.value = AUDIO.kerbFilterFreq;
    this.gain = bus.context.createGain();
    this.gain.gain.value = 0;
    this.source.connect(this.filter);
    this.filter.connect(this.gain);
    this.gain.connect(bus.master);
    this.source.start();
  }

  /** `share` = 几成轮子压在路缘上。 */
  update(share: number, groundSpeed: number, context: AudioContext): void {
    const now = context.currentTime;
    this.source.frequency.setTargetAtTime(Math.min(220, Math.max(18, groundSpeed / KERB.ribPitch)), now, 0.03);
    const moving = Math.min(1, groundSpeed / 12);
    this.gain.gain.setTargetAtTime(AUDIO.kerbMaxGain * moving * Math.min(1, share * 2), now, 0.02);
  }

  dispose(): void {
    this.source.stop();
    this.source.disconnect();
    this.filter.disconnect();
    this.gain.disconnect();
  }
}
