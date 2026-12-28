import { FIXED_DT } from '../core/loop';
import { clamp, lerp } from '../core/mathx';
import type { Rng } from '../core/rng';
import { ENGINE_SOUND, GEARBOX } from '../game/tuning';
import type { AudioBus } from './context';
import { ENGINE_LOOPS, findMark, mixEngine } from './enginePlan';
import { createNoiseBuffer } from './noise';
import type { Samples } from './samples';
import { renderEngineLoop, renderExhaustResponse } from './synth';

/**
 * 引擎音:点火脉冲(声源)→ 排气管与车身的固定共振(滤波)。
 *
 * ## 为什么不再用振荡器
 *
 * 上一版是一个固定谐波表的振荡器加一层带通噪声。人类反馈「很假」,三条都查得出来:
 *
 * 1. 每个周期一模一样。真发动机每次点火的强弱、时刻都不同。
 * 2. 音高 = 转速和油门的加权混合,踩一脚油门音高**立刻**跳上去。真车的音高只由
 *    转速决定,油门改变的是音色 —— 从散变硬、从闷变亮。
 * 3. 音色跟着音高整体平移,像把录音快放。真车的共振由管长决定,不动。
 *
 * 现在有两段脉冲循环,一段踩着油、一段收着油,按油门交叉淡化,播放速度就是转速;
 * 后面接一个固定的卷积响应。两段循环从同一时刻开始、同速播放,点火始终对齐,
 * 混在一起不会有拍频(那是更早一版的毛病)。
 *
 * ## 跑满之后为什么还要有变化
 *
 * 极速时轮速是钳死的,转速一个数都不动,人类听到的是「就一个声音不会变了」。真车这时
 * 是电子限速器在收放油门,所以 `limit` 让负荷来回游走、转速轻轻晃。平时音高严格等于
 * 真实转速,只有音量带一点起伏 —— 路面、风、燃烧没有一样是恒定的。
 *
 * ## 实录
 *
 * `useRecordings()` 下好真车录音之后,声源换成十几圈实录(分工见 `enginePlan.ts`),上面那两段合成的停掉;
 * 起步、换挡、限速器这些全都照旧。下载失败就一直用合成的。
 */
export class EngineSound {
  private readonly onLoad: AudioBufferSourceNode;
  private readonly offLoad: AudioBufferSourceNode;
  private readonly onGain: GainNode;
  private readonly offGain: GainNode;
  private readonly filter: BiquadFilterNode;
  private readonly body: ConvolverNode;
  private readonly gain: GainNode;
  /** 自然起伏单独一级:`gain` 只由转速、油门、换挡决定,读数才可预测。 */
  private readonly flutter: GainNode;
  private readonly intake: AudioBufferSourceNode;
  private readonly intakeFilter: BiquadFilterNode;
  private readonly intakeGain: GainNode;
  /** 实录的十几圈,和 `ENGINE_LOOPS` 同序。空的 = 还在用合成的。 */
  private tape: { readonly source: AudioBufferSourceNode; readonly gain: GainNode }[] = [];
  private readonly mix = new Float32Array(ENGINE_LOOPS.length);
  private readonly tone: BiquadFilterNode;
  private shownRpm: number = GEARBOX.idleRpm;
  private gone = false;
  /** 上一帧的挡位,用来抓「换挡了」这个瞬间。−1 = 还没收到过。 */
  private lastGear = -1;
  /** 换挡断油持续到的绝对时间(`context.currentTime` 同一时基),没在换挡就是 0。 */
  private shiftCutUntil = 0;
  private readonly rng: Rng;
  private driftFast = 0;
  private driftSlow = 0;

  constructor(bus: AudioBus, rng: Rng) {
    const context = bus.context;
    const rate = context.sampleRate;
    this.rng = rng;

    this.filter = context.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.frequency.value = ENGINE_SOUND.cutoffIdle;
    this.filter.Q.value = 0.5;

    this.body = context.createConvolver();
    // 响应自己归一过能量,别让浏览器再猜一遍。必须在赋 buffer 之前关。
    this.body.normalize = false;
    this.body.buffer = toBuffer(context, renderExhaustResponse(rate, rng));

    this.gain = context.createGain();
    this.gain.gain.value = 0;

    this.onGain = context.createGain();
    this.onGain.gain.value = 0;
    this.offGain = context.createGain();
    this.offGain.gain.value = 1;
    this.onLoad = loopSource(context, renderEngineLoop(rate, rng, 1));
    this.offLoad = loopSource(context, renderEngineLoop(rate, rng, 0));

    this.onLoad.connect(this.onGain);
    this.offLoad.connect(this.offGain);
    this.onGain.connect(this.filter);
    this.offGain.connect(this.filter);
    this.filter.connect(this.body);
    this.body.connect(this.gain);
    this.flutter = context.createGain();
    this.gain.connect(this.flutter);
    this.tone = context.createBiquadFilter();
    this.tone.type = 'lowpass';
    this.tone.frequency.value = ENGINE_SOUND.tapeCutoffCoast;
    this.tone.Q.value = 0.5;
    this.tone.connect(this.gain);
    this.flutter.connect(bus.master);
    this.onLoad.start();
    this.offLoad.start();

    this.intake = context.createBufferSource();
    this.intake.buffer = createNoiseBuffer(context, rng);
    this.intake.loop = true;
    this.intakeFilter = context.createBiquadFilter();
    this.intakeFilter.type = 'bandpass';
    this.intakeFilter.frequency.value = ENGINE_SOUND.intakeFreqIdle;
    this.intakeFilter.Q.value = ENGINE_SOUND.intakeQ;
    this.intakeGain = context.createGain();
    this.intakeGain.gain.value = 0;
    this.intake.connect(this.intakeFilter);
    this.intakeFilter.connect(this.intakeGain);
    this.intakeGain.connect(bus.master);
    this.intake.start();
  }

  /** 换成真车录音。拿不到就什么都不变。 */
  async useRecordings(samples: Pick<Samples, 'load'>, context: AudioContext): Promise<void> {
    const sheet = await samples.load('engine');
    if (sheet === null || this.gone) return;
    const loops = cutEngine(context, sheet);
    // 同一刻起播、各按转速变速,点火才一直对齐。
    const when = context.currentTime + 0.05;
    this.tape = loops.map((buffer, i) => {
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      source.playbackRate.value = this.shownRpm / (ENGINE_LOOPS[i]?.rpm ?? this.shownRpm);
      const gain = context.createGain();
      gain.gain.value = 0;
      source.connect(gain);
      gain.connect(this.tone);
      source.start(when);
      return { source, gain };
    });
    for (const source of [this.onLoad, this.offLoad]) {
      source.stop();
      source.disconnect();
    }
  }

  /**
   * `rpm01` 是物理变速箱的转速归一化到怠速..红线(0..1),`gear` 是它的挡位
   * 下标,`throttle` 是 0..1,`limit` 是限速器介入了多少(0..1)。每个固定步调一次,
   * 和物理同频率。
   */
  update(rpm01: number, gear: number, throttle: number, context: AudioContext, limit = 0): void {
    const E = ENGINE_SOUND;
    const now = context.currentTime;
    // 升挡才断油;降挡在真车上是补油,这里不做,免得听起来像卡顿。
    if (this.lastGear >= 0 && gear > this.lastGear) {
      this.shiftCutUntil = now + E.shiftCutTime;
    }
    this.lastGear = gear;

    // 物理层的转速直接由轮速反推,静止时恒为怠速。真车起步时离合器在打滑,
    // 发动机先冲上去等车 —— 不补这一下,全油门起步听起来像要熄火。
    const wheels = clamp(rpm01, 0, 1);
    const clutch = gear === 0 ? clamp(throttle, 0, 1) * E.clutchRev : 0;
    const slipping = clutch > wheels;
    const revs = Math.max(wheels, clutch);

    const cut = now < this.shiftCutUntil;
    this.driftFast = wander(this.driftFast, E.driftFast, this.rng);
    this.driftSlow = wander(this.driftSlow, E.driftSlow, this.rng);
    const drift = clamp(this.driftSlow + 0.5 * this.driftFast, -1.5, 1.5);
    const held = lerp(1, clamp(E.limiterLoad + E.limiterSwing * drift, 0, 1), limit);
    const load = cut ? 0 : clamp(throttle, 0, 1) * held;
    const rpm =
      lerp(GEARBOX.idleRpm, GEARBOX.redlineRpm, revs) *
      (1 + this.driftSlow * E.limiterDrift * limit);
    const taped = this.tape.length > 0;
    const level =
      (taped
        ? lerp(E.tapeIdle, E.tapeMax, Math.sqrt(revs)) * lerp(E.tapeCoast, 1, load)
        : lerp(E.idleGain, E.maxGain, revs) * lerp(E.coastGain, 1, load)) * (cut ? E.shiftCutGain : 1);

    const rpmTau = slipping ? E.clutchSmoothing : E.rpmSmoothing;
    this.shownRpm = rpm;
    if (taped) {
      mixEngine(rpm, load, this.mix);
      for (let i = 0; i < this.tape.length; i++) {
        const { source, gain } = this.tape[i] as (typeof this.tape)[number];
        source.playbackRate.setTargetAtTime(rpm / (ENGINE_LOOPS[i]?.rpm ?? rpm), now, rpmTau);
        gain.gain.setTargetAtTime(this.mix[i] as number, now, E.loadSmoothing);
      }
      this.tone.frequency.setTargetAtTime(lerp(E.tapeCutoffCoast, E.tapeCutoffLoad, load), now, E.loadSmoothing);
    } else {
      const speed = rpm / E.baseRpm;
      this.onLoad.playbackRate.setTargetAtTime(speed, now, rpmTau);
      this.offLoad.playbackRate.setTargetAtTime(speed, now, rpmTau);
      this.onGain.gain.setTargetAtTime(load, now, E.loadSmoothing);
      this.offGain.gain.setTargetAtTime(1 - load, now, E.loadSmoothing);
    }
    this.filter.frequency.setTargetAtTime(
      lerp(E.cutoffIdle, lerp(E.cutoffCoast, E.cutoffLoad, load), 0.25 + 0.75 * revs),
      now,
      E.loadSmoothing,
    );
    this.gain.gain.setTargetAtTime(level, now, E.loadSmoothing);
    this.flutter.gain.setTargetAtTime(1 + E.levelDrift * drift, now, E.loadSmoothing);
    this.intakeFilter.frequency.setTargetAtTime(
      lerp(E.intakeFreqIdle, E.intakeFreqMax, revs),
      now,
      E.rpmSmoothing,
    );
    this.intakeGain.gain.setTargetAtTime(E.intakeGain * (taped ? E.tapeIntake : 1) * load * revs, now, E.loadSmoothing);
  }

  dispose(): void {
    this.gone = true;
    for (const { source, gain } of this.tape) {
      source.stop();
      source.disconnect();
      gain.disconnect();
    }
    for (const source of this.tape.length > 0 ? [this.intake] : [this.onLoad, this.offLoad, this.intake]) {
      source.stop();
      source.disconnect();
    }
    for (const node of [
      this.onGain,
      this.offGain,
      this.filter,
      this.tone,
      this.body,
      this.gain,
      this.flutter,
      this.intakeFilter,
      this.intakeGain,
    ]) {
      node.disconnect();
    }
  }
}

/** 把一整张录音按 `ENGINE_LOOPS` 切开。 */
export function cutEngine(context: AudioContext, sheet: AudioBuffer): AudioBuffer[] {
  const data = sheet.getChannelData(0);
  const mark = findMark(data, sheet.sampleRate);
  return ENGINE_LOOPS.map(({ start, length }) => {
    const from = mark + Math.round(start * sheet.sampleRate);
    return toBuffer(context, data.slice(from, from + Math.round(length * sheet.sampleRate)), sheet.sampleRate);
  });
}

/** 一阶随机游走,均方根恒为约 0.5,时间常数 `tau` 秒。 */
function wander(value: number, tau: number, rng: Rng): number {
  const keep = Math.exp(-FIXED_DT / tau);
  // 均匀分布的均方根是 1/√3,乘 √3/2 折到 0.5。
  return value * keep + Math.sqrt(1 - keep * keep) * rng.range(-1, 1) * 0.866;
}

/** 合成好的波形装进单声道缓冲。 */
export function toBuffer(
  context: AudioContext,
  data: Float32Array,
  sampleRate = context.sampleRate,
): AudioBuffer {
  const buffer = context.createBuffer(1, data.length, sampleRate);
  buffer.getChannelData(0).set(data);
  return buffer;
}

export function loopSource(context: AudioContext, data: Float32Array): AudioBufferSourceNode {
  const source = context.createBufferSource();
  source.buffer = toBuffer(context, data);
  source.loop = true;
  return source;
}
