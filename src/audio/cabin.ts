import { CABIN_SOUND, GEARBOX, HUD_TUNING } from '../game/tuning';
import type { AudioBus } from './context';

/*
 * 车里的提示音。门槛和仪表上的指示灯用的是同一套数(`HUD_TUNING`),灯亮起来就是它响的时候。
 *
 * 分两半:`CabinAlerts` 只看数字、决定该响哪一声(单测测它);`CabinSound` 负责出声。
 */

export type Alert = 'shift' | 'fuel' | 'brake' | 'tyre' | 'damage' | 'pit' | 'released' | 'lap' | 'best' | 'count' | 'go';

export interface CabinReadings {
  readonly rpm: number;
  readonly gear: number;
  readonly throttle: number;
  readonly fuel: number;
  readonly brakeHeat: number;
  readonly tyreWear: number;
  readonly damage: number;
  readonly inPit: boolean;
  readonly pitPhase: string;
  readonly laps: number;
  readonly best: boolean;
  /** 离发车还有几秒;0 是已经发车了。 */
  readonly countdown: number;
}

export class CabinAlerts {
  private armed = true;
  private readonly lit = new Set<Alert>();
  private fuelStep = 0;
  private damageStep = 0;
  private laps = 0;
  private pitPhase = '';
  private pitTick = 0;
  private count = 0;
  private quiet = false;

  constructor(private readonly sound: (alert: Alert) => void) {}

  update(r: CabinReadings, dt: number): void {
    const C = CABIN_SOUND;
    const count = Math.ceil(r.countdown);
    if (count !== this.count) {
      if (count > 0) this.ring('count');
      else this.ring('go');
      this.count = count;
    }

    // 到红线前一点响一下。自动挡会自己换,转速掉下来之后才能再响。
    const top = GEARBOX.ratios.length - 1;
    const limit = (r.gear === top - 1 ? GEARBOX.topGearUpshiftRpm : GEARBOX.upshiftRpm) * C.shiftAt;
    if (r.rpm >= limit && r.throttle > 0.5 && r.gear < top && this.armed) {
      this.armed = false;
      this.ring('shift');
    } else if (r.rpm < limit * 0.9) this.armed = true;

    const low = HUD_TUNING.cluster.fuelLowPercent / 100;
    const fuelStep = r.fuel <= low / 2 ? 2 : r.fuel <= low ? 1 : 0;
    if (fuelStep > this.fuelStep) this.ring('fuel');
    this.fuelStep = fuelStep;

    this.lamp('brake', r.brakeHeat, HUD_TUNING.lamps.brakeHot);
    this.lamp('tyre', r.tyreWear, HUD_TUNING.lamps.tyreWorn);

    const damageStep = Math.floor(r.damage / C.damageEvery);
    if (damageStep > this.damageStep) this.ring('damage');
    this.damageStep = damageStep;

    if (r.pitPhase !== this.pitPhase) {
      if (r.pitPhase === 'released') this.ring('released');
      this.pitPhase = r.pitPhase;
    }
    this.pitTick = r.inPit && r.pitPhase !== 'servicing' ? this.pitTick - dt : 0;
    if (this.pitTick < 0) {
      this.pitTick = C.pitEvery;
      this.ring('pit');
    }

    if (r.laps > this.laps) this.ring(r.best ? 'best' : 'lap');
    this.laps = r.laps;
  }

  /** 倒带之后:数字一下子变了,不要当成刚发生。 */
  sync(r: CabinReadings): void {
    this.quiet = true;
    this.update(r, 0);
    this.quiet = false;
  }

  private ring(alert: Alert): void {
    if (!this.quiet) this.sound(alert);
  }

  /** 亮了响一声,凉下来一截才算灭,免得在门槛上来回响。 */
  private lamp(name: Alert, value: number, limit: number): void {
    if (value >= limit && !this.lit.has(name)) {
      this.lit.add(name);
      this.ring(name);
    } else if (value < limit * 0.75) this.lit.delete(name);
  }
}

/** 一个音:[开始(秒), 长度(秒), 频率(Hz), 响度]。 */
type Note = readonly [at: number, length: number, frequency: number, level: number];

const TUNES: Readonly<Record<Alert, readonly Note[]>> = {
  shift: [[0, 0.055, 2100, 0.7]],
  fuel: [
    [0, 0.34, 988, 0.8],
    [0.22, 0.5, 784, 0.8],
  ],
  brake: [
    [0, 0.09, 1480, 0.8],
    [0.15, 0.09, 1480, 0.8],
    [0.3, 0.09, 1480, 0.8],
  ],
  tyre: [
    [0, 0.16, 880, 0.75],
    [0.2, 0.16, 660, 0.75],
  ],
  damage: [
    [0, 0.12, 1320, 0.9],
    [0.15, 0.12, 1047, 0.9],
    [0.3, 0.12, 1320, 0.9],
    [0.45, 0.2, 1047, 0.9],
  ],
  pit: [[0, 0.045, 1250, 0.45]],
  released: [
    [0, 0.1, 1175, 0.9],
    [0.12, 0.32, 1568, 0.9],
  ],
  lap: [[0, 0.24, 1319, 0.65]],
  best: [
    [0, 0.12, 1047, 0.75],
    [0.11, 0.12, 1319, 0.75],
    [0.22, 0.42, 1568, 0.8],
  ],
  count: [[0, 0.16, 880, 0.9]],
  go: [[0, 0.55, 1760, 1]],
};

export class CabinSound {
  private readonly out: GainNode;

  constructor(private readonly bus: AudioBus) {
    this.out = bus.context.createGain();
    this.out.gain.value = CABIN_SOUND.gain * CABIN_SOUND.outside;
    this.out.connect(bus.master);
  }

  /** 坐在车里听得清楚,车外只隐约听到。 */
  setInside(inside: boolean): void {
    this.out.gain.setTargetAtTime(CABIN_SOUND.gain * (inside ? 1 : CABIN_SOUND.outside), this.bus.context.currentTime, 0.1);
  }

  play(alert: Alert): void {
    const { context } = this.bus;
    const now = context.currentTime + 0.01;
    for (const [at, length, frequency, level] of TUNES[alert]) {
      const envelope = context.createGain();
      envelope.gain.setValueAtTime(0, now + at);
      envelope.gain.linearRampToValueAtTime(level, now + at + 0.004);
      envelope.gain.setValueAtTime(level, now + at + length * 0.4);
      envelope.gain.exponentialRampToValueAtTime(0.001, now + at + length);
      envelope.connect(this.out);
      // 基音加一点两倍、三倍频:纯正弦像听力测试,方波又太像玩具。
      for (const [multiple, share] of [[1, 0.75], [2, 0.18], [3, 0.07]] as const) {
        const tone = context.createOscillator();
        const part = context.createGain();
        tone.frequency.value = frequency * multiple;
        part.gain.value = share;
        tone.connect(part).connect(envelope);
        tone.start(now + at);
        tone.stop(now + at + length + 0.02);
        if (multiple === 1) tone.addEventListener('ended', () => envelope.disconnect());
      }
    }
  }

  dispose(): void {
    this.out.disconnect();
  }
}
