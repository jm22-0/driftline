import { FIXED_DT } from '../core/loop';
import { clamp, lerp } from '../core/mathx';
import type { Rng } from '../core/rng';
import { ENGINE_SOUND, GEARBOX, RIVAL_SOUND } from '../game/tuning';
import type { AudioBus } from './context';
import { cutEngine, loopSource, toBuffer } from './engine';
import { ENGINE_LOOPS } from './enginePlan';
import type { Samples } from './samples';
import { renderEngineLoop, resonate } from './synth';

interface Point {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** 听者就是玩家的车(不是相机):声像相对车头方向。`Vehicle` 直接满足。 */
export interface Listener {
  readonly position: Point;
  readonly velocity: Point;
  readonly yaw: number;
}

export interface RivalCar {
  readonly position: Point;
  readonly velocity: Point;
  readonly gearbox: { readonly rpm: number };
}

export interface Pedals {
  readonly throttle: number;
}

interface Voice {
  source: AudioBufferSourceNode;
  /** 播放速度为 1 时的转速。 */
  base: number;
  readonly filter: BiquadFilterNode;
  readonly gain: GainNode;
  readonly panner: StereoPannerNode;
  readonly detune: number;
  /** 正在唱哪辆车的下标,−1 = 空闲。 */
  car: number;
  /** 这辆车拿到声部多久了(秒)。 */
  held: number;
  /** 淡出还剩多久(秒),大于 0 表示正在让位。 */
  release: number;
}

/**
 * 对手车的引擎声:最近的几辆各占一个声部。
 *
 * 不给每辆车实例化 `EngineSound`:那是两段循环加一个卷积,7 辆车手机上扛不住。
 * 这里只在构造时把一段踩油的点火循环过一遍排气共振、烤进缓冲,每个声部只剩
 * 播放源、低通、音量、声像四个节点。代价是共振峰跟着转速平移 —— 远处的车听不出来。
 */
export class RivalEngines {
  private readonly voices: Voice[] = [];
  private gone = false;
  private readonly distances: number[] = [];

  constructor(bus: AudioBus, rng: Rng) {
    const context = bus.context;
    const loop = renderRivalLoop(context.sampleRate, rng);
    for (let i = 0; i < RIVAL_SOUND.voices; i++) {
      const source = loopSource(context, loop);
      const filter = context.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = RIVAL_SOUND.cutoffFar;
      filter.Q.value = 0.5;
      const gain = context.createGain();
      gain.gain.value = 0;
      const panner = context.createStereoPanner();
      source.connect(filter);
      filter.connect(gain);
      gain.connect(panner);
      panner.connect(bus.master);
      // 错开起点:同一段缓冲同时起播的话,几个声部的点火是对齐的。
      source.start(0, (i / RIVAL_SOUND.voices) * (loop.length / context.sampleRate));
      this.voices.push({
        source,
        base: ENGINE_SOUND.baseRpm,
        filter,
        gain,
        panner,
        detune: RIVAL_SOUND.detune[i % RIVAL_SOUND.detune.length] ?? 1,
        car: -1,
        held: 0,
        release: 0,
      });
    }
  }

  /** 换成真车录音,几个声部各用一圈不同转速的,音色不一样。拿不到就一直用合成的。 */
  async useRecordings(samples: Pick<Samples, 'load'>, context: AudioContext): Promise<void> {
    const sheet = await samples.load('engine');
    if (sheet === null || this.gone) return;
    const loops = cutEngine(context, sheet);
    const picks = ENGINE_LOOPS.flatMap(({ kind, rpm }, i) => (kind === 'load' && rpm > 3000 ? [i] : []));
    this.voices.forEach((voice, i) => {
      const pick = picks[i % picks.length] as number;
      const data = (loops[pick] as AudioBuffer).getChannelData(0).slice();
      let energy = 0;
      for (const v of data) energy += v * v;
      const scale = RIVAL_SOUND.loopRms / Math.sqrt(energy / data.length || 1);
      for (let k = 0; k < data.length; k++) data[k] = (data[k] as number) * scale;
      const source = context.createBufferSource();
      source.buffer = toBuffer(context, data, sheet.sampleRate);
      source.loop = true;
      source.connect(voice.filter);
      source.start(0, (i / this.voices.length) * (data.length / sheet.sampleRate));
      voice.source.stop();
      voice.source.disconnect();
      voice.source = source;
      voice.base = (ENGINE_LOOPS[pick] as (typeof ENGINE_LOOPS)[number]).rpm;
    });
  }

  /** 每个固定步调一次。`controls` 和 `cars` 同序。 */
  update(
    listener: Listener,
    cars: readonly RivalCar[],
    controls: readonly Pedals[],
    context: AudioContext,
  ): void {
    const R = RIVAL_SOUND;
    const now = context.currentTime;
    const from = listener.position;
    this.distances.length = cars.length;
    for (let i = 0; i < cars.length; i++) {
      const at = (cars[i] as RivalCar).position;
      this.distances[i] = Math.hypot(at.x - from.x, at.y - from.y, at.z - from.z);
    }
    this.assign(cars.length);

    const rightX = -Math.cos(listener.yaw);
    const rightZ = Math.sin(listener.yaw);
    for (const voice of this.voices) {
      const car = voice.car >= 0 ? cars[voice.car] : undefined;
      if (car === undefined || voice.release > 0) {
        voice.gain.gain.setTargetAtTime(0, now, R.releaseSeconds / 4);
        continue;
      }
      const d = this.distances[voice.car] ?? Infinity;
      const dx = car.position.x - from.x;
      const dy = car.position.y - from.y;
      const dz = car.position.z - from.z;
      const throttle = clamp(controls[voice.car]?.throttle ?? 0, 0, 1);
      const far = clamp((d - R.near) / (R.range - R.near), 0, 1);

      // 正 = 正在靠近。
      const closing =
        d > 1e-3
          ? -(
              dx * (car.velocity.x - listener.velocity.x) +
              dy * (car.velocity.y - listener.velocity.y) +
              dz * (car.velocity.z - listener.velocity.z)
            ) / d
          : 0;
      const doppler = clamp(R.soundSpeed / (R.soundSpeed - closing), 1 - R.dopplerLimit, 1 + R.dopplerLimit);
      const rpm = clamp(car.gearbox.rpm, GEARBOX.idleRpm, GEARBOX.redlineRpm);
      voice.source.playbackRate.setTargetAtTime(
        (rpm / voice.base) * voice.detune * doppler,
        now,
        R.smoothing,
      );
      voice.filter.frequency.setTargetAtTime(
        R.cutoffNear * (R.cutoffFar / R.cutoffNear) ** Math.sqrt(far) * lerp(R.coastCutoff, 1, throttle),
        now,
        R.smoothing,
      );
      voice.gain.gain.setTargetAtTime(rivalLevel(d) * lerp(R.coastGain, 1, throttle), now, R.smoothing);
      const side = (dx * rightX + dz * rightZ) / Math.hypot(dx, dz, R.panSoftness);
      voice.panner.pan.setTargetAtTime(clamp(side, -1, 1) * R.panWidth, now, R.smoothing);
    }
  }

  /**
   * 分配声部。已经在唱的车不因为排名变了一下就换掉:要近得明显、且旧车拿着声部
   * 够久才换,换之前先淡出,一次只换一个。
   */
  private assign(count: number): void {
    const R = RIVAL_SOUND;
    let releasing = false;
    for (const voice of this.voices) {
      voice.held += FIXED_DT;
      if (voice.release > 0) {
        voice.release -= FIXED_DT;
        if (voice.release <= 0) {
          voice.release = 0;
          voice.car = -1;
        } else {
          releasing = true;
        }
      } else if (voice.car >= count || (voice.car >= 0 && (this.distances[voice.car] ?? Infinity) > R.range)) {
        // 出了可闻距离时音量早已是零,直接收回。
        voice.car = -1;
      }
    }

    for (const voice of this.voices) {
      if (voice.car < 0) {
        voice.car = this.nearestSilent(count);
        voice.held = 0;
      }
    }

    const next = this.nearestSilent(count);
    if (releasing || next < 0) {
      return;
    }
    let farthest: Voice | null = null;
    let farthestDistance = 0;
    for (const voice of this.voices) {
      const d = this.distances[voice.car] ?? 0;
      if (voice.car >= 0 && d > farthestDistance) {
        farthest = voice;
        farthestDistance = d;
      }
    }
    const d = this.distances[next] ?? Infinity;
    if (
      farthest !== null &&
      farthest.held >= R.holdSeconds &&
      d < farthestDistance - R.swapMetres &&
      d < farthestDistance * R.swapRatio
    ) {
      farthest.release = R.releaseSeconds;
    }
  }

  /** 可闻距离内、还没有声部的车里最近的一辆;没有就是 −1。 */
  private nearestSilent(count: number): number {
    let best = -1;
    let bestDistance: number = RIVAL_SOUND.range;
    for (let i = 0; i < count; i++) {
      const d = this.distances[i] ?? Infinity;
      if (d < bestDistance && !this.isPlaying(i)) {
        best = i;
        bestDistance = d;
      }
    }
    return best;
  }

  private isPlaying(car: number): boolean {
    for (const voice of this.voices) {
      if (voice.car === car) {
        return true;
      }
    }
    return false;
  }

  dispose(): void {
    this.gone = true;
    for (const voice of this.voices) {
      voice.source.stop();
      voice.source.disconnect();
      voice.filter.disconnect();
      voice.gain.disconnect();
      voice.panner.disconnect();
    }
  }
}

/** 距离 → 音量。到 `range` 处严格为零。 */
export function rivalLevel(distance: number): number {
  const R = RIVAL_SOUND;
  const fade = clamp((R.range - distance) / (R.range - R.fadeFrom), 0, 1);
  return R.gain * (R.near / Math.max(R.near, distance)) ** R.rolloff * fade;
}

/** 踩油的点火循环过排气共振,首尾仍然相接。 */
export function renderRivalLoop(sampleRate: number, rng: Rng): Float32Array {
  const R = RIVAL_SOUND;
  const dry = renderEngineLoop(sampleRate, rng, 1);
  const length = dry.length;
  // 接两遍、取后一遍:滤波器在循环点上的状态就是连续的。
  const twice = new Float32Array(length * 2);
  twice.set(dry);
  twice.set(dry, length);
  const wet = new Float32Array(length * 2);
  resonate(twice, ENGINE_SOUND.exhaustModes, sampleRate, wet);
  const k = 1 - Math.exp((-2 * Math.PI * R.highpass) / sampleRate);
  let low = 0;
  let energy = 0;
  for (let i = 0; i < wet.length; i++) {
    const v = (wet[i] ?? 0) + (twice[i] ?? 0) * R.direct;
    low += k * (v - low);
    wet[i] = v - low;
    if (i >= length) {
      energy += (v - low) ** 2;
    }
  }
  const out = wet.slice(length);
  const scale = R.loopRms / Math.sqrt(energy / length);
  for (let i = 0; i < length; i++) {
    out[i] = Math.tanh((out[i] ?? 0) * scale);
  }
  return out;
}
