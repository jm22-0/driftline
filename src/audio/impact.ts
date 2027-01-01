import { lerp } from '../core/mathx';
import type { Rng } from '../core/rng';
import { AUDIO, CRASH } from '../game/tuning';
import type { AudioBus } from './context';
import { toBuffer } from './engine';
import { createNoiseBuffer } from './noise';
import { type CrashKind, renderCrash, renderSnap } from './synth';

interface LastHit {
  time: number;
  strength: number;
}

/**
 * 撞击音。波形在构造时由 `synth.ts` 渲染好,这里决定放哪一段、多响、多亮。
 *
 * 事件驱动,不在每帧路径上。持续贴着墙磨过去归 `ScrapeNoise`(见 `scrape.ts`)。
 *
 * ## 为什么不再现场拼「噪声 + 振荡器」
 *
 * 上一版量出来 90% 的能量在 8~17 毫秒里放完,120 Hz 以下一点没有 —— 人类听到的是
 * 「嗒」一声。真撞车有一声闷响打底,后面跟着零点几秒的钣金压皱和碎件落地,那是几百
 * 个不规则的小断裂,不是一个包络能捏出来的。
 *
 * ## 多硬 × 什么角度 × 撞上了什么
 *
 * - `strength = 法向速度 / impactRefNormalSpeed`:多硬,管音量、亮度、播放速度。
 * - `headOn = 法向 / (法向 + 切向)`:正面撞用「墙」那一段,擦过去用「蹭」那一段,
 *   中间按能量混合。
 * - 轮胎墙和车撞车各有自己的波形:前者只剩一声闷的,后者更空、更短。
 */
export class ImpactPlayer {
  private readonly bus: AudioBus;
  private readonly rng: Rng;
  private readonly noiseBuffer: AudioBuffer;
  private readonly crashes: Record<CrashKind, AudioBuffer[]>;
  private readonly snaps: readonly AudioBuffer[];
  /** 每种撞击上次放的是第几个变体,免得连着两下一模一样。 */
  private readonly lastVariant: Record<CrashKind, number> = { wall: -1, graze: -1, tires: -1, car: -1 };
  /**
   * 上一次真的出声的时间与强度,用于抑制磨墙时的机关枪式重复触发。墙和车各记各的:
   * 被人顶上墙时两件事在同一步发生,共用一份的话轻的那一声会被吞掉。
   */
  private readonly lastWall: LastHit = { time: Number.NEGATIVE_INFINITY, strength: 0 };
  private readonly lastCar: LastHit = { time: Number.NEGATIVE_INFINITY, strength: 0 };

  constructor(bus: AudioBus, rng: Rng) {
    this.bus = bus;
    this.rng = rng;
    this.noiseBuffer = createNoiseBuffer(bus.context, rng, 0.5);
    const render = (kind: CrashKind): AudioBuffer[] => {
      const list: AudioBuffer[] = [];
      for (let i = 0; i < CRASH.variants; i++) {
        list.push(toBuffer(bus.context, renderCrash(CRASH.sampleRate, rng, kind), CRASH.sampleRate));
      }
      return list;
    };
    this.crashes = {
      wall: render('wall'),
      graze: render('graze'),
      tires: render('tires'),
      car: render('car'),
    };
    this.snaps = Array.from({ length: CRASH.variants }, () => toBuffer(bus.context, renderSnap(CRASH.sampleRate, rng), CRASH.sampleRate));
  }

  /**
   * 撞墙。`normalSpeed`/`tangentSpeed` 都是 m/s,来自 `Vehicle.wallNormalSpeed` /
   * `wallTangentSpeed`;`soft` 表示撞的是轮胎墙。
   */
  play(normalSpeed: number, tangentSpeed: number, soft = false): void {
    const s = this.admit(normalSpeed, this.lastWall);
    if (s === 0) {
      return;
    }
    if (soft) {
      this.voice('tires', s, 1);
      return;
    }
    const headOn = normalSpeed / (normalSpeed + tangentSpeed);
    this.voice('wall', s, Math.sqrt(headOn));
    this.voice('graze', s, Math.sqrt(1 - headOn));
  }

  /** 撞断一棵树。`lost` 是丢了多少速度(m/s):越粗的树丢得越多,声音也越沉。 */
  playSnap(lost: number): void {
    const { context } = this.bus;
    const heavy = Math.min(1, lost / 4);
    const source = context.createBufferSource();
    source.buffer = this.snaps[this.rng.int(this.snaps.length)] ?? null;
    source.playbackRate.value = lerp(1.35, 0.75, heavy) * (1 + this.rng.range(-1, 1) * 0.08);
    const gain = context.createGain();
    gain.gain.value = AUDIO.impactGain * lerp(0.35, 0.9, heavy);
    source.connect(gain);
    gain.connect(this.bus.master);
    source.start(context.currentTime);
    source.addEventListener('ended', () => {
      source.disconnect();
      gain.disconnect();
    });
  }

  /** 车撞车。`speed` 是这一下让自己的速度变了多少(m/s)。 */
  playBump(speed: number): void {
    const s = this.admit(speed, this.lastCar);
    if (s > 0) {
      this.voice('car', s, 1);
    }
  }

  /** 够不够格出声:太轻、或者刚响过一下又没有明显更重,都返回 0。 */
  private admit(speed: number, last: LastHit): number {
    const s = Math.min(1, speed / AUDIO.impactRefNormalSpeed);
    if (s < AUDIO.impactMinStrength) {
      return 0;
    }
    const now = this.bus.context.currentTime;
    if (
      now - last.time < AUDIO.impactRetriggerTime &&
      s < last.strength * AUDIO.impactRetriggerRatio
    ) {
      return 0;
    }
    last.time = now;
    last.strength = s;
    return s;
  }

  private voice(kind: CrashKind, s: number, share: number): void {
    // 混合占比很小的那一段听不见,不值得开两个节点。
    if (share < 0.15) {
      return;
    }
    const context = this.bus.context;
    const now = context.currentTime;
    const list = this.crashes[kind];
    let pick = this.rng.int(list.length);
    if (pick === this.lastVariant[kind]) {
      pick = (pick + 1) % list.length;
    }
    this.lastVariant[kind] = pick;

    const source = context.createBufferSource();
    source.buffer = list[pick] ?? null;
    source.playbackRate.value =
      lerp(AUDIO.impactRateLight, AUDIO.impactRateHeavy, s) *
      (1 + this.rng.range(-1, 1) * AUDIO.impactRateJitter);
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 0.5;
    filter.frequency.value = lerp(AUDIO.impactCutoffMin, AUDIO.impactCutoffMax, s);
    const gain = context.createGain();
    gain.gain.value = AUDIO.impactGain * s ** AUDIO.impactGainCurve * share;

    source.connect(filter);
    filter.connect(gain);
    gain.connect(this.bus.master);
    source.start(now);
    source.addEventListener('ended', () => {
      source.disconnect();
      filter.disconnect();
      gain.disconnect();
    });
  }

  /**
   * 落地:腾空之后重新接地时悬挂被压到底的那一下。
   *
   * 和撞墙同属「一次性冲击」,但性格相反 —— 撞墙的重点是钣金碎裂,落地
   * 是**闷**的:低频车身为主,噪声层只是轮胎拍地的一点点质感,而且走低通
   * 不走高通。所以复用同一个噪声缓冲,但不复用 `play()` 的参数体系。
   *
   * `descentSpeed` 是接地那一帧的垂直下降速度(m/s,正值)。
   */
  playLanding(descentSpeed: number): void {
    if (descentSpeed < AUDIO.landingMinSpeed) {
      return;
    }
    const s = Math.min(1, descentSpeed / AUDIO.landingRefSpeed);
    const context = this.bus.context;
    const now = context.currentTime;
    const duration = lerp(AUDIO.landingDurationMin, AUDIO.landingDurationMax, s);

    // 车身:低频下滑音,比撞墙更低更闷。
    const osc = context.createOscillator();
    osc.type = 'sine';
    const endFreq = lerp(AUDIO.landingToneFreqMin, AUDIO.landingToneFreqMax, s);
    osc.frequency.setValueAtTime(endFreq * 2, now);
    osc.frequency.exponentialRampToValueAtTime(endFreq, now + duration * 0.5);

    const toneGain = context.createGain();
    toneGain.gain.setValueAtTime(AUDIO.landingGain * s, now);
    toneGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(toneGain);
    toneGain.connect(this.bus.master);
    osc.start(now);
    osc.stop(now + duration + 0.02);
    osc.addEventListener('ended', () => {
      osc.disconnect();
      toneGain.disconnect();
    });

    // 轮胎拍地:一小撮低通噪声,不是撞墙那种碎裂声。
    const noise = context.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const noiseFilter = context.createBiquadFilter();
    noiseFilter.type = 'lowpass';
    noiseFilter.frequency.value = AUDIO.landingFilterFreq;
    const noiseGain = context.createGain();
    noiseGain.gain.setValueAtTime(AUDIO.landingNoiseGain * s, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + duration * 0.6);

    noise.connect(noiseFilter);
    noiseFilter.connect(noiseGain);
    noiseGain.connect(this.bus.master);
    noise.start(now);
    noise.stop(now + duration * 0.6 + 0.02);
    noise.addEventListener('ended', () => {
      noise.disconnect();
      noiseFilter.disconnect();
      noiseGain.disconnect();
    });
  }
}
