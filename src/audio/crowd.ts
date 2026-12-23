import { clamp } from '../core/mathx';
import type { Rng } from '../core/rng';
import { CROWD_SOUND } from '../game/tuning';
import type { AudioBus } from './context';
import { toBuffer } from './engine';
import type { Samples } from './samples';

/** 一处观众:位置,和它有多大(0..1,大看台是 1)。 */
export interface CrowdSource {
  readonly x: number;
  readonly z: number;
  readonly size: number;
}

/**
 * 观众的情绪:离人群多近(`closeness`)、有多激动(`excitement`),都是 0..1。
 * 只吃普通数字,不碰 Web Audio。
 */
export class CrowdMood {
  closeness = 0;
  excitement = 0;
  private burst = 0;
  private armed = true;
  private cooldown = 0;
  /** 上一步的名次与圈数,0 / −1 = 还没收到过。 */
  private position = 0;
  private laps = -1;

  constructor(private readonly sources: readonly CrowdSource[]) {}

  /**
   * 每个固定步调一次。`position` 是名次(0 = 没有名次),`totalLaps` 是赛程圈数。
   */
  update(
    x: number,
    z: number,
    speed: number,
    position: number,
    laps: number,
    totalLaps: number,
    dt: number,
  ): void {
    const C = CROWD_SOUND;
    let closeness = 0;
    for (const source of this.sources) {
      const d = Math.hypot(source.x - x, source.z - z);
      const t = clamp((C.farMetres - d) / (C.farMetres - C.nearMetres), 0, 1);
      closeness = Math.max(closeness, source.size * t * t);
    }
    this.closeness = closeness;
    this.burst *= Math.exp(-dt / C.excitementDecay);
    this.cooldown = Math.max(0, this.cooldown - dt);
    const pace = clamp(speed / C.fullSpeed, 0, 1);

    if (this.armed && closeness >= C.passOn && speed >= C.passSpeed) {
      this.armed = false;
      this.boost(C.passBoost * closeness * pace);
    } else if (closeness < C.passOff) {
      this.armed = true;
    }

    // 名次来回交换(并排缠斗)不能每次都欢呼,所以有冷却;静止时的名次变化是重开。
    if (
      position > 0 &&
      position < this.position &&
      speed >= C.overtakeSpeed &&
      closeness >= C.overtakeCloseness &&
      this.cooldown === 0
    ) {
      this.cooldown = C.overtakeCooldown;
      this.boost(C.overtakeBoost);
    }
    this.position = position;

    if (this.laps >= 0 && laps > this.laps) {
      this.boost(laps >= totalLaps && totalLaps > 0 ? 1 : C.lapBoost);
    }
    this.laps = laps;

    this.excitement = Math.max(this.burst, C.sustain * closeness * pace);
  }

  private boost(amount: number): void {
    this.burst = Math.max(this.burst, clamp(amount, 0, 1));
  }
}

/**
 * 观众声:两段首尾相接的循环,构造时合成好 —— 一段人群闲聊的底噪,一段喊叫。
 * 每帧只调两个音量。
 */
export class CrowdSound {
  private bed: AudioBufferSourceNode;
  private cheer: AudioBufferSourceNode;
  private readonly bedGain: GainNode;
  private readonly cheerGain: GainNode;
  private lastExcitement = 0;
  /** 惊呼、掌声这些只响一次的。 */
  private readonly shots = new Map<string, AudioBuffer>();
  private readonly shotGain: GainNode;
  private near = 0;

  constructor(
    private readonly bus: AudioBus,
    rng: Rng,
  ) {
    const context = bus.context;
    const C = CROWD_SOUND;
    const loop = (data: Float32Array, gain: GainNode): AudioBufferSourceNode => {
      const source = context.createBufferSource();
      source.buffer = toBuffer(context, data, C.sampleRate);
      source.loop = true;
      source.connect(gain);
      gain.gain.value = 0;
      gain.connect(bus.master);
      source.start();
      return source;
    };
    this.bedGain = context.createGain();
    this.cheerGain = context.createGain();
    this.bed = loop(renderCrowdLoop(C.sampleRate, rng, 'bed'), this.bedGain);
    this.cheer = loop(renderCrowdLoop(C.sampleRate, rng, 'cheer'), this.cheerGain);
    this.shotGain = context.createGain();
    this.shotGain.connect(bus.master);
  }

  /** 实录到了就换掉合成的那两段。没到或者解不开,合成的一直用着。 */
  async useRecordings(samples: Samples): Promise<void> {
    const [bed, roar] = await Promise.all([samples.load('crowd-bed'), samples.load('crowd-roar')]);
    if (bed !== null) this.bed = this.swap(this.bed, bed, this.bedGain);
    if (roar !== null) this.cheer = this.swap(this.cheer, roar, this.cheerGain);
    for (const name of CROWD_SOUND.shots) {
      const buffer = await samples.load(name);
      if (buffer !== null) this.shots.set(name, buffer);
    }
  }

  private swap(old: AudioBufferSourceNode, buffer: AudioBuffer, gain: GainNode): AudioBufferSourceNode {
    old.stop();
    old.disconnect();
    const source = loopRecording(this.bus.context, buffer);
    source.connect(gain);
    source.start(0, source.loopStart);
    return source;
  }

  /**
   * 出了件大事,看台上「轰」的一声。大事整个场地都听得见,只是远处小得多。
   * `pick` 0..1 挑哪一段,`level` 0..1 多大声。
   */
  react(kind: 'cheer' | 'gasp', level: number, pick: number): void {
    const names = kind === 'gasp' ? ['gasp'] : CROWD_SOUND.shots.filter((name) => name !== 'gasp');
    const buffer = this.shots.get(names[Math.min(names.length - 1, Math.floor(pick * names.length))] as string);
    if (buffer === undefined) return;
    const C = CROWD_SOUND;
    const { context } = this.bus;
    const source = context.createBufferSource();
    const gain = context.createGain();
    gain.gain.value = C.shotGain * level * Math.max(C.shotFar, Math.sqrt(this.near));
    source.buffer = buffer;
    // 每次高低差一点点,同一段听不出是同一段。
    source.playbackRate.value = 0.94 + 0.12 * ((pick * 7.3) % 1);
    source.connect(gain);
    gain.connect(this.shotGain);
    source.onended = () => gain.disconnect();
    source.start();
  }

  /** `duck` 0..1:解说在说话,观众小声一点。 */
  update(closeness: number, excitement: number, context: AudioContext, duck = 0): void {
    const C = CROWD_SOUND;
    const now = context.currentTime;
    const near = clamp(closeness, 0, 1);
    this.near = near;
    const quiet = 1 - C.duck * duck;
    const mood = clamp(excitement, 0, 1);
    this.bedGain.gain.setTargetAtTime(quiet * C.bedGain * near * (1 + C.bedLift * mood), now, C.bedSmoothing);
    this.cheerGain.gain.setTargetAtTime(
      quiet * C.cheerGain * mood * Math.sqrt(near),
      now,
      mood > this.lastExcitement ? C.attackSmoothing : C.releaseSmoothing,
    );
    this.lastExcitement = mood;
  }

  dispose(): void {
    for (const node of [this.bed, this.cheer]) {
      node.stop();
      node.disconnect();
    }
    this.shotGain.disconnect();
    this.bedGain.disconnect();
    this.cheerGain.disconnect();
  }
}

/** 录音循环:只转中间那个完整的周期,两头各 `loopPad` 秒是多抄的(`tools/sound/make_crowd.py`)。 */
export function loopRecording(context: AudioContext, buffer: AudioBuffer): AudioBufferSourceNode {
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  source.loopStart = CROWD_SOUND.loopPad;
  source.loopEnd = source.loopStart + Math.round(buffer.duration - 2 * CROWD_SOUND.loopPad);
  return source;
}

/**
 * 一大群声音叠成的循环。每个「人」是一小段嗓音:锯齿波加气声,过三个元音共振峰,
 * 起落是一个拱形。写入时下标对长度取模,所以首尾天然相接。
 */
export function renderCrowdLoop(sampleRate: number, rng: Rng, kind: 'bed' | 'cheer'): Float32Array {
  const C = CROWD_SOUND;
  const cheer = kind === 'cheer';
  const length = Math.round(sampleRate * (cheer ? C.cheerSeconds : C.bedSeconds));
  const out = new Float32Array(length);
  const grains = cheer ? C.cheerGrains : C.bedGrains;
  const pitch = cheer ? C.cheerPitch : C.bedPitch;
  const duration = cheer ? C.cheerDuration : C.bedDuration;
  const a1 = new Float64Array(3);
  const a2 = new Float64Array(3);
  const gain = new Float64Array(3);

  for (let g = 0; g < grains; g++) {
    const vowel = rng.pick(C.vowels);
    // 每个人的声道长短不一,共振峰整体高低一点。
    const tract = rng.range(0.85, 1.18);
    for (let f = 0; f < 3; f++) {
      const r = Math.exp((-Math.PI * (C.formantBandwidth[f] ?? 100)) / sampleRate);
      a1[f] = 2 * r * Math.cos((2 * Math.PI * (vowel[f] ?? 1000) * tract) / sampleRate);
      a2[f] = -r * r;
      gain[f] = (1 - r) * (C.formantGain[f] ?? 1);
    }
    const span = Math.min(length, Math.round(sampleRate * rng.range(duration[0], duration[1])));
    const start = rng.int(length);
    const f0 = rng.range(pitch[0], pitch[1]) / sampleRate;
    // 音调在一声里滑动:喊叫往上扬,闲聊有升有降。
    const glide = cheer ? rng.range(0, 0.35) : rng.range(-0.25, 0.25);
    const amp = rng.range(0.25, 1) ** 2;
    let phase = rng.next();
    // 最内层循环:三个共振器展开成局部变量,构造耗时省一半多。
    const p1 = a1[0] as number;
    const q1 = a2[0] as number;
    const b1 = gain[0] as number;
    const p2 = a1[1] as number;
    const q2 = a2[1] as number;
    const b2 = gain[1] as number;
    const p3 = a1[2] as number;
    const q3 = a2[2] as number;
    const b3 = gain[2] as number;
    let u1 = 0;
    let u2 = 0;
    let v1 = 0;
    let v2 = 0;
    let w1 = 0;
    let w2 = 0;
    let x1 = 0;
    let x2 = 0;
    let at = start;
    for (let i = 0; i < span; i++) {
      const t = i / span;
      phase += f0 * (1 + glide * t);
      if (phase >= 1) {
        phase -= 1;
      }
      const x = 1 - 2 * phase + C.breath * rng.range(-1, 1);
      // 输入取隔一个样本的差:直流处是零点,锯齿波的低频才不会糊成一团。
      const edge = x - x2;
      x2 = x1;
      x1 = x;
      const u = b1 * edge + p1 * u1 + q1 * u2;
      u2 = u1;
      u1 = u;
      const v = b2 * edge + p2 * v1 + q2 * v2;
      v2 = v1;
      v1 = v;
      const w = b3 * edge + p3 * w1 + q3 * w2;
      w2 = w1;
      w1 = w;
      // 抛物线拱形,两端都是零。
      out[at] = (out[at] as number) + amp * 4 * t * (1 - t) * (u + v + w);
      if (++at === length) {
        at = 0;
      }
    }
  }

  addWash(out, sampleRate, rng);

  let energy = 0;
  for (const v of out) {
    energy += v * v;
  }
  const scale = C.loopRms / Math.sqrt(energy / length);
  for (let i = 0; i < length; i++) {
    out[i] = Math.tanh((out[i] as number) * scale);
  }
  return out;
}

/** 远处分不出个体的那层「哗」:带通噪声,滤波器绕两圈让循环点连续。 */
function addWash(out: Float32Array, sampleRate: number, rng: Rng): void {
  const C = CROWD_SOUND;
  const length = out.length;
  const noise = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    noise[i] = rng.range(-1, 1);
  }
  const kLow = 1 - Math.exp((-2 * Math.PI * C.washLow) / sampleRate);
  const kHigh = 1 - Math.exp((-2 * Math.PI * C.washHigh) / sampleRate);
  const wash = new Float32Array(length);
  let low = 0;
  let high = 0;
  for (let i = 0; i < length * 2; i++) {
    const at = i % length;
    high += kHigh * ((noise[at] as number) - high);
    low += kLow * (high - low);
    wash[at] = high - low;
  }
  let voices = 0;
  let noisy = 0;
  for (let i = 0; i < length; i++) {
    voices += (out[i] as number) ** 2;
    noisy += (wash[i] as number) ** 2;
  }
  const scale = C.wash * Math.sqrt(voices / noisy);
  for (let i = 0; i < length; i++) {
    out[i] = (out[i] as number) + scale * (wash[i] as number);
  }
}
