import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/core/rng';
import { AudioBus } from '../../src/audio/context';
import { EngineSound } from '../../src/audio/engine';
import { ImpactPlayer } from '../../src/audio/impact';
import { ScrapeNoise } from '../../src/audio/scrape';
import { TireSqueal } from '../../src/audio/skid';
import { SurfaceNoise } from '../../src/audio/surface';
import { createNoiseBuffer } from '../../src/audio/noise';
import type { CrashKind } from '../../src/audio/synth';
import { playUiClick } from '../../src/audio/ui';
import { renderCrowdLoop } from '../../src/audio/crowd';
import { renderRivalLoop, rivalLevel } from '../../src/audio/rivals';
import { WindNoise } from '../../src/audio/wind';
import { AUDIO, CROWD_SOUND, ENGINE_SOUND, GEARBOX, REFERENCE_TOP_SPEED } from '../../src/game/tuning';
import { normalize01 } from '../../src/core/mathx';

/*
 * ══════════════════════════════════════════════════════════════════════════
 * Node/vitest 没有真实的 Web Audio API,这里搭一套最小可用的假节点图:
 * 记录每次 setTargetAtTime/setValueAtTime 的目标值,断言合成器算出的参数
 * 方向对不对(速度越快音调/音量越高之类),而不是真的听声音。
 *
 * `npm run shoot`/`test:visual` 拍不出声音,这一层单测是「音频版的截图核验」——
 * 没有它,合成公式写错了(比如速度和音量的映射反了)只能靠人耳发现。
 *
 * 引擎和撞击的**波形**由 `tests/unit/synth.test.ts` 直接量,这里只管怎么放。
 * ══════════════════════════════════════════════════════════════════════════
 */

class FakeAudioParam {
  constructor(public value = 0) {}

  readonly targetCalls: { target: number; time: number; constant: number }[] = [];
  readonly valueAtTimeCalls: { value: number; time: number }[] = [];
  readonly rampCalls: { value: number; time: number }[] = [];

  setTargetAtTime(target: number, time: number, constant: number): AudioParam {
    this.targetCalls.push({ target, time, constant });
    this.value = target;
    return this as unknown as AudioParam;
  }

  setValueAtTime(value: number, time: number): AudioParam {
    this.valueAtTimeCalls.push({ value, time });
    this.value = value;
    return this as unknown as AudioParam;
  }

  exponentialRampToValueAtTime(value: number, time: number): AudioParam {
    this.rampCalls.push({ value, time });
    this.value = value;
    return this as unknown as AudioParam;
  }
}

class FakeAudioNode {
  connected: FakeAudioNode[] = [];
  disconnected = false;

  connect(target: FakeAudioNode): FakeAudioNode {
    this.connected.push(target);
    return target;
  }

  disconnect(): void {
    this.disconnected = true;
  }
}

class FakeGainNode extends FakeAudioNode {
  readonly gain = new FakeAudioParam();
}

class FakeBiquadFilterNode extends FakeAudioNode {
  type = 'lowpass';
  readonly frequency = new FakeAudioParam();
  readonly Q = new FakeAudioParam();
}

class FakeConvolverNode extends FakeAudioNode {
  normalize = true;
  /**
   * 规范里缩放系数是**赋 `buffer` 那一刻**按当时的 `normalize` 定下来的,之后再改
   * 不生效 —— 所以要记的是那一刻的值,不是最后的值。
   */
  normalizedOnAssign: boolean | null = null;
  private response: AudioBuffer | null = null;

  get buffer(): AudioBuffer | null {
    return this.response;
  }

  set buffer(value: AudioBuffer | null) {
    this.response = value;
    this.normalizedOnAssign = this.normalize;
  }
}

class FakeOscillatorNode extends FakeAudioNode {
  type = 'sine';
  readonly frequency = new FakeAudioParam();
  started = false;
  stopped = false;
  private endedHandler: (() => void) | null = null;

  start(): void {
    this.started = true;
  }

  stop(): void {
    this.stopped = true;
    this.endedHandler?.();
  }

  addEventListener(type: string, handler: () => void): void {
    if (type === 'ended') {
      this.endedHandler = handler;
    }
  }
}

class FakeBufferSourceNode extends FakeAudioNode {
  buffer: AudioBuffer | null = null;
  loop = false;
  readonly playbackRate = new FakeAudioParam(1);
  started = false;
  stopped = false;
  private endedHandler: (() => void) | null = null;

  start(): void {
    this.started = true;
  }

  stop(): void {
    this.stopped = true;
    this.endedHandler?.();
  }

  addEventListener(type: string, handler: () => void): void {
    if (type === 'ended') {
      this.endedHandler = handler;
    }
  }
}

class FakeAudioBuffer {
  private readonly data: Float32Array;

  constructor(
    length: number,
    readonly sampleRate: number,
  ) {
    this.data = new Float32Array(length);
  }

  getChannelData(_channel: number): Float32Array {
    return this.data;
  }
}

/**
 * 引擎的波形在构造时就按设备采样率整段渲染好。这里大多数断言只看「放了哪一段、
 * 多快」,和采样率无关,用低采样率省时间;真要量响度的那几条自己传
 * `REAL_SAMPLE_RATE`。
 */
const TEST_SAMPLE_RATE = 8000;
const REAL_SAMPLE_RATE = 44100;

class FakeAudioContext {
  readonly destination = new FakeAudioNode();
  state: 'suspended' | 'running' | 'closed' = 'suspended';
  currentTime = 0;

  constructor(readonly sampleRate = TEST_SAMPLE_RATE) {}

  createGain(): FakeGainNode {
    return new FakeGainNode();
  }

  createBiquadFilter(): FakeBiquadFilterNode {
    return new FakeBiquadFilterNode();
  }

  createOscillator(): FakeOscillatorNode {
    return new FakeOscillatorNode();
  }

  createBufferSource(): FakeBufferSourceNode {
    return new FakeBufferSourceNode();
  }

  createBuffer(_channels: number, length: number, sampleRate: number): FakeAudioBuffer {
    return new FakeAudioBuffer(length, sampleRate);
  }

  createConvolver(): FakeConvolverNode {
    return new FakeConvolverNode();
  }

  createDynamicsCompressor(): FakeAudioNode {
    const param = (): FakeAudioParam => new FakeAudioParam();
    return Object.assign(new FakeAudioNode(), { threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() });
  }

  resume(): Promise<void> {
    this.state = 'running';
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.state = 'closed';
    return Promise.resolve();
  }
}

/** 造一个假 localStorage,和 records.test.ts 同一个思路。 */
function installFakeStorage(): Map<string, string> {
  const store = new Map<string, string>();
  const storage: Storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear(),
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, writable: true, configurable: true });
  return store;
}

/** 把假 AudioContext 塞进一个 `AudioBus`,绕开真实构造函数里的 `new AudioContext()`。 */
/** `keepStorage`:接着用上一次的存档,相当于整页重开。 */
function makeBus(sampleRate?: number, keepStorage = false): { bus: AudioBus; context: FakeAudioContext } {
  if (!keepStorage) installFakeStorage();
  const context = new FakeAudioContext(sampleRate);
  const OriginalAudioContext = globalThis.AudioContext;
  (globalThis as unknown as { AudioContext: unknown }).AudioContext = function AudioContextStub() {
    return context;
  };
  const bus = new AudioBus();
  (globalThis as unknown as { AudioContext: unknown }).AudioContext = OriginalAudioContext;
  return { bus, context: context };
}

function samples(buffer: AudioBuffer | null): Float32Array {
  return buffer?.getChannelData(0) ?? new Float32Array();
}

function sameSamples(a: AudioBuffer | null, b: AudioBuffer | null): boolean {
  const x = samples(a);
  const y = samples(b);
  return x.length > 0 && x.length === y.length && x.every((v, i) => v === y[i]);
}

function peakOf(data: Float32Array): number {
  return data.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
}

/**
 * A 加权:人耳对几十赫兹远没有对一两千赫兹敏感。不加权的话,一声听不见的闷推能把
 * 「响度」撑得很高,而那正是比较谁盖过谁时最容易骗到自己的地方。
 */
function aWeighted(data: Float32Array, sampleRate: number): Float32Array {
  const out = Float32Array.from(data);
  for (const [corner, keepsLow] of [
    [20.6, false],
    [20.6, false],
    [107.7, false],
    [737.9, false],
    [12194, true],
    [12194, true],
  ] as const) {
    const k = 1 - Math.exp((-2 * Math.PI * corner) / sampleRate);
    let low = 0;
    for (let i = 0; i < out.length; i++) {
      const v = out[i] ?? 0;
      low += k * (v - low);
      out[i] = keepsLow ? low : v - low;
    }
  }
  return out;
}

/** 听到的响度(dBA,相对满刻度):A 加权之后最响的那 `window` 秒。 */
function loudness(data: Float32Array, sampleRate: number, window: number): number {
  const span = Math.min(data.length, Math.round(sampleRate * window));
  const weighted = aWeighted(data, sampleRate);
  let sum = 0;
  let best = 0;
  for (let i = 0; i < weighted.length; i++) {
    sum += (weighted[i] ?? 0) ** 2 - (i >= span ? (weighted[i - span] ?? 0) ** 2 : 0);
    best = Math.max(best, sum);
  }
  return 10 * Math.log10(best / span);
}

describe('createNoiseBuffer', () => {
  it('用注入的 Rng 填充,不产生越界值', () => {
    const context = new FakeAudioContext();
    const buffer = createNoiseBuffer(context as unknown as AudioContext, new Rng(1), 0.01);
    const data = (buffer as unknown as FakeAudioBuffer).getChannelData(0);
    expect(data.length).toBeGreaterThan(0);
    for (const sample of data) {
      expect(sample).toBeGreaterThanOrEqual(-1);
      expect(sample).toBeLessThanOrEqual(1);
    }
  });

  it('同一个 seed 生成完全相同的缓冲(确定性)', () => {
    const context = new FakeAudioContext();
    const a = createNoiseBuffer(context as unknown as AudioContext, new Rng(7), 0.01);
    const b = createNoiseBuffer(context as unknown as AudioContext, new Rng(7), 0.01);
    expect(Array.from((a as unknown as FakeAudioBuffer).getChannelData(0))).toEqual(
      Array.from((b as unknown as FakeAudioBuffer).getChannelData(0)),
    );
  });
});

describe('AudioBus', () => {
  it('音量/静音会存进 localStorage,下次构造时读回来', () => {
    const store = installFakeStorage();
    const context1 = new FakeAudioContext();
    const OriginalAudioContext = globalThis.AudioContext;
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = function AudioContextStub() {
      return context1;
    };
    const bus1 = new AudioBus();
    bus1.setVolume(0.3);
    bus1.setMuted(true);
    expect(store.get('driftline:audio')).toContain('0.3');

    const context2 = new FakeAudioContext();
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = function AudioContextStub() {
      return context2;
    };
    const bus2 = new AudioBus();
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = OriginalAudioContext;

    expect(bus2.currentVolume).toBeCloseTo(0.3, 5);
    expect(bus2.isMuted).toBe(true);
  });

  it('换场地时收声不算玩家静音:下一次打开还有声音;旧版本误存的静音不认', () => {
    const store = installFakeStorage();
    const { bus } = makeBus(undefined, true);
    bus.setVolume(0.4);
    bus.fadeOut();
    expect(bus.isMuted).toBe(false);
    expect(makeBus(undefined, true).bus.isMuted).toBe(false);
    store.set('driftline:audio', JSON.stringify({ volume: 0.4, muted: true }));
    const { bus: next } = makeBus(undefined, true);
    expect(next.isMuted).toBe(false);
    expect(next.currentVolume).toBeCloseTo(0.4, 5);
  });

  it('setVolume 钳到 0..1', () => {
    const { bus } = makeBus();
    bus.setVolume(5);
    expect(bus.currentVolume).toBe(1);
    bus.setVolume(-2);
    expect(bus.currentVolume).toBe(0);
  });

  it('resume() 把 suspended 的 context 变成 running', () => {
    const { bus, context } = makeBus();
    expect(context.state).toBe('suspended');
    bus.resume();
    expect(context.state).toBe('running');
  });
});

/** 两段循环 → 低通 → 固定响应 → 音量;进气是旁边单独的一层。 */
interface EngineNodes {
  onLoad: FakeBufferSourceNode;
  offLoad: FakeBufferSourceNode;
  onGain: FakeGainNode;
  offGain: FakeGainNode;
  filter: FakeBiquadFilterNode;
  body: FakeConvolverNode;
  gain: FakeGainNode;
  intakeFilter: FakeBiquadFilterNode;
  intakeGain: FakeGainNode;
}

function makeEngine(sampleRate?: number): {
  context: FakeAudioContext;
  nodes: EngineNodes;
  update: (rpm01: number, gear: number, throttle: number) => void;
  /** 喂一帧,返回这一帧的目标播放速度 —— 它就是音高。 */
  pitch: (rpm01: number, gear: number, throttle: number) => number;
} {
  const { bus, context } = makeBus(sampleRate);
  const engine = new EngineSound(bus, new Rng(5));
  const nodes = engine as unknown as EngineNodes;
  const update = (rpm01: number, gear: number, throttle: number): void => {
    engine.update(rpm01, gear, throttle, bus.context);
  };
  const pitch = (rpm01: number, gear: number, throttle: number): number => {
    update(rpm01, gear, throttle);
    return nodes.onLoad.playbackRate.value;
  };
  return { context, nodes, update, pitch };
}

/**
 * 把引擎这一刻听到的波形真的算出来(两段循环按播放速度重采样 → 卷积 → 音量)。
 *
 * 只看某个增益节点的数字判断不了谁更响:两段循环本身的强弱差着十来分贝,卷积响应
 * 也自带增益。省掉的只有低通 —— 它切的是最顶上那点,收油时切得更多,所以下面
 * 「收油更轻」的断言只会偏严,不会偏松。
 */
function renderEngineNow(nodes: EngineNodes, sampleRate = REAL_SAMPLE_RATE): Float32Array {
  const response = samples(nodes.body.buffer);
  const length = response.length + Math.round(0.25 * sampleRate);
  const dry = new Float32Array(length);
  for (const [source, level] of [
    [nodes.onLoad, nodes.onGain.gain.value],
    [nodes.offLoad, nodes.offGain.gain.value],
  ] as const) {
    const loop = samples(source.buffer);
    for (let i = 0; i < length; i++) {
      const at = (i * source.playbackRate.value) % loop.length;
      const whole = Math.floor(at);
      const a = loop[whole] ?? 0;
      const b = loop[(whole + 1) % loop.length] ?? 0;
      dry[i] = (dry[i] ?? 0) + level * (a + (b - a) * (at - whole));
    }
  }
  const out = new Float32Array(length - response.length);
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    for (let k = 0; k < response.length; k++) {
      sum += (response[k] ?? 0) * (dry[response.length + i - k] ?? 0);
    }
    out[i] = sum * nodes.gain.gain.value;
  }
  return out;
}

function engineLoudness(nodes: EngineNodes): number {
  return loudness(renderEngineNow(nodes), REAL_SAMPLE_RATE, 0.25);
}

describe('EngineSound', () => {
  it('转速越高,音高和音量越高,而且音高就是真实转速', () => {
    const { nodes, pitch } = makeEngine(REAL_SAMPLE_RATE);

    const idleRate = pitch(0, 1, 0);
    const idle = engineLoudness(nodes);
    const maxRate = pitch(1, 1, 1);

    expect(maxRate).toBeGreaterThan(idleRate);
    expect(engineLoudness(nodes)).toBeGreaterThan(idle + 3);
    // 循环按 baseRpm 渲染,播放速度乘回去就该是变速箱报的转速。
    expect(idleRate * ENGINE_SOUND.baseRpm).toBeCloseTo(GEARBOX.idleRpm, 3);
    expect(maxRate * ENGINE_SOUND.baseRpm).toBeCloseTo(GEARBOX.redlineRpm, 3);
  });

  it('松油门滑行(throttle=0)音量比同转速地板油低,但不是零', () => {
    const { nodes, update } = makeEngine(REAL_SAMPLE_RATE);

    update(0.6, 2, 0);
    const coast = engineLoudness(nodes);
    update(0.6, 2, 1);
    const full = engineLoudness(nodes);

    // 差 2 dB 以上才听得出「松了油」,差到 25 dB 就等于熄火了。
    expect(coast).toBeLessThan(full - 2);
    expect(coast).toBeGreaterThan(full - 25);
  });

  /*
   * 上一版的音高是转速和油门的加权混合,踩一脚油门音高**立刻**跳上去 —— 人类反馈
   * 「很假」的三条根因之一。真车的曲轴转速不会因为踩了一脚就瞬间变高,变的是音色。
   */
  it('同转速下踩不踩油门音高一样,变的是音色', () => {
    const { nodes, update, pitch } = makeEngine();
    for (const rpm01 of [0, 0.2, 0.5, 0.8, 1]) {
      const coast = pitch(rpm01, 2, 0);
      expect(pitch(rpm01, 2, 0.5)).toBe(coast);
      expect(pitch(rpm01, 2, 1)).toBe(coast);
    }

    update(0.5, 2, 0);
    const coastCutoff = nodes.filter.frequency.value;
    update(0.5, 2, 1);
    expect(nodes.filter.frequency.value).toBeGreaterThan(coastCutoff);
  });

  /*
   * 物理层的转速由轮速反推,静止时恒为怠速。真车起步时离合器在打滑,发动机先冲上去
   * 等车 —— 只有这一处允许油门带着音高走。
   */
  it('唯一的例外是一挡半联动:车还没跟上时油门先把转速顶起来', () => {
    const { pitch } = makeEngine();
    const { clutchRev } = ENGINE_SOUND;
    expect(pitch(0, 0, 1)).toBeGreaterThan(pitch(0, 0, 0));
    // 顶到 clutchRev 为止,不会一脚轰到红线。
    expect(pitch(0, 0, 1)).toBeCloseTo(pitch(clutchRev, 1, 1), 6);

    // 轮速跟上之后离合器咬死,油门不再管音高。
    const locked = (clutchRev + 1) / 2;
    expect(pitch(locked, 0, 1)).toBe(pitch(locked, 0, 0));
    // 别的挡位没有半联动。
    expect(pitch(0, 1, 1)).toBe(pitch(0, 1, 0));
  });

  it('全油门起步一路加速,音高只升不降 —— 离合器咬合那一下不能往回掉', () => {
    const { pitch } = makeEngine();
    let last = 0;
    for (let i = 0; i <= 50; i++) {
      const now = pitch(i / 50, 0, 1);
      expect(now).toBeGreaterThanOrEqual(last);
      last = now;
    }
  });

  /*
   * 更早一版叠了两个频率差 0.8% 的振荡器,人类听到的「颤音 / 干涉感」就是它们的拍频。
   * 现在又有两个声源同时在响,前提是任何时刻都严格同速、点火对齐。
   */
  it('踩油和收油两段循环始终同速播放,不会打出拍频', () => {
    const { context, nodes, update } = makeEngine();
    expect(nodes.onLoad.loop).toBe(true);
    expect(nodes.offLoad.loop).toBe(true);
    expect(nodes.onLoad.started).toBe(true);
    expect(nodes.offLoad.started).toBe(true);
    // 长度不一样的话,哪怕同速,循环点也会一圈一圈错开。
    expect(samples(nodes.onLoad.buffer).length).toBe(samples(nodes.offLoad.buffer).length);

    for (const [rpm01, gear, throttle] of [
      [0, 0, 1],
      [0.5, 0, 0.6],
      [0.95, 0, 1],
      [0.4, 1, 1],
      [0.8, 1, 0],
      [0.9, 0, 0.3],
    ] as const) {
      update(rpm01, gear, throttle);
      context.currentTime += 1 / 60;
    }
    expect(nodes.onLoad.playbackRate.targetCalls.length).toBeGreaterThan(0);
    expect(nodes.offLoad.playbackRate.targetCalls).toEqual(nodes.onLoad.playbackRate.targetCalls);
  });

  it('踩油与收油是交叉淡化:此消彼长,中途不塌', () => {
    const { nodes, update } = makeEngine();
    const at = (throttle: number): { on: number; off: number } => {
      update(0.6, 2, throttle);
      return { on: nodes.onGain.gain.value, off: nodes.offGain.gain.value };
    };
    const steps = [0, 0.25, 0.5, 0.75, 1].map(at);
    expect(steps[0]).toEqual({ on: 0, off: 1 });
    expect(steps[4]).toEqual({ on: 1, off: 0 });
    for (let i = 1; i < steps.length; i++) {
      const now = steps[i] ?? { on: 0, off: 0 };
      const before = steps[i - 1] ?? { on: 0, off: 0 };
      expect(now.on).toBeGreaterThan(before.on);
      expect(now.off).toBeLessThan(before.off);
      expect(now.on + now.off).toBeGreaterThan(0.9);
    }
  });

  it('排气管的共振是固定的,不跟着转速平移,音量也不让浏览器再缩放一遍', () => {
    const { nodes, update } = makeEngine();
    const response = nodes.body.buffer;
    expect(samples(response).length).toBeGreaterThan(0);
    // 必须在赋 buffer 之前就关掉,之后再关不生效(见 FakeConvolverNode)。
    expect(nodes.body.normalizedOnAssign).toBe(false);
    // 两段循环都要穿过它,否则有一段是干声。
    expect(nodes.onGain.connected).toContain(nodes.filter);
    expect(nodes.offGain.connected).toContain(nodes.filter);
    expect(nodes.filter.connected).toContain(nodes.body);
    expect(nodes.body.connected).toContain(nodes.gain);

    update(0, 1, 0);
    update(1, 1, 1);
    expect(nodes.body.buffer).toBe(response);
  });

  it('转速音域至少跨两个半八度——人耳对音高是对数感知的', () => {
    // 最早的版本只有 1.76 个八度,人类反馈"转速范围听不出来"。
    const { pitch } = makeEngine();
    expect(Math.log2(pitch(1, 2, 1) / pitch(0, 2, 1))).toBeGreaterThanOrEqual(2.5);
  });

  it('进气声走带通,跟着负荷和转速涨,但压在引擎本体之下', () => {
    const { nodes, update } = makeEngine();
    expect(nodes.intakeFilter.type).toBe('bandpass');

    update(0.3, 2, 1);
    const lowGain = nodes.intakeGain.gain.value;
    const lowFilter = nodes.intakeFilter.frequency.value;
    update(1, 2, 1);
    expect(nodes.intakeGain.gain.value).toBeGreaterThan(lowGain);
    expect(nodes.intakeFilter.frequency.value).toBeGreaterThan(lowFilter);
    // 噪声只是质感,盖过音调就变成嘶嘶声了。
    expect(nodes.intakeGain.gain.value).toBeLessThan(nodes.gain.gain.value);

    // 节气门关着就没有气流。
    update(1, 2, 0);
    expect(nodes.intakeGain.gain.value).toBeCloseTo(0, 6);
  });

  it('同一个 seed 渲染出的引擎声完全相同', () => {
    const a = makeEngine().nodes;
    const b = makeEngine().nodes;
    expect(sameSamples(a.onLoad.buffer, b.onLoad.buffer)).toBe(true);
    expect(sameSamples(a.offLoad.buffer, b.offLoad.buffer)).toBe(true);
    expect(sameSamples(a.body.buffer, b.body.buffer)).toBe(true);
  });

  /*
   * ── 变速箱 ──────────────────────────────────────────────────────────────
   *
   * 这一组原来测的是**音频自己那套假变速箱**(读归一化车速算挡位)。那套
   * 已经删了 —— 实测它 86% 的时间卡在六挡不动,因为 `speed01` 在 217 km/h
   * 以上就饱和了,而车能跑到 248。现在挡位和转速都由物理变速箱给,音频只
   * 负责跟随,所以这组改成测「跟随得对不对」。
   */
  it('升挡那一瞬音量被断油压低,过了断油窗口再恢复', () => {
    const { context, nodes, update } = makeEngine(REAL_SAMPLE_RATE);

    // 先喂一帧建立 lastGear,否则第一帧无从判断"换挡了"。
    update(0.9, 0, 1);
    const before = engineLoudness(nodes);
    // 转速不变、只换挡:音量差别只可能来自断油。
    update(0.9, 1, 1);
    expect(engineLoudness(nodes)).toBeLessThan(before - 3);

    context.currentTime += ENGINE_SOUND.shiftCutTime + 0.01;
    update(0.9, 1, 1);
    expect(engineLoudness(nodes)).toBeCloseTo(before, 6);
  });

  it('第一帧不断油 —— 刚进游戏不该无端塌一下音量', () => {
    const { nodes, update } = makeEngine();

    update(0.9, 3, 1);
    const first = nodes.gain.gain.value;
    update(0.9, 3, 1);
    expect(nodes.gain.gain.value).toBeCloseTo(first, 9);
  });

  it('降挡不断油 —— 真车降挡是补油,断一下听起来像卡顿', () => {
    const { nodes, update } = makeEngine();

    update(0.5, 3, 1);
    const before = nodes.gain.gain.value;
    update(0.5, 2, 1);
    expect(nodes.gain.gain.value).toBeCloseTo(before, 9);
  });

  it('音高跟着转速走 —— 锯齿由物理给,音频只负责跟随', () => {
    const { pitch } = makeEngine();

    // 挡内爬升 → 升挡后转速掉下来 → 再爬。这条锯齿现在来自 gearbox.ts。
    const low = pitch(0.5, 2, 1);
    const redline = pitch(0.95, 2, 1);
    const afterShift = pitch(0.36, 3, 1);

    expect(redline).toBeGreaterThan(low);
    expect(afterShift).toBeLessThan(redline);
  });

  /*
   * ↓ 这条是**回归守卫**,守的是人类反馈「听不出转速变化」那个 bug 本身。
   *
   * 老代码把 `speed01 = groundSpeed / REFERENCE_TOP_SPEED` 当转速代理,而
   * `REFERENCE_TOP_SPEED` 只是**参考**极速:`vehicle.ts` 的轮速上限是它的
   * 1.15 倍,车真能跑到 68.9 m/s。于是超过 60.3 之后 speed01 恒等于 1,
   * 音调、挡位、换挡声全部冻住 —— 实测常规驾驶车速中位数就是 65.9 m/s,
   * 一大半时间都在饱和区里。
   *
   * 现在的输入是物理转速,同样这段车速区间里它是**在动的**。
   */
  it('车速饱和的那一段里,转速仍然在动(这正是老代码的 bug)', () => {
    const saturated = [60.3, 63, 65.9, 68.9];
    const speed01 = saturated.map((v) => normalize01(v, 0, REFERENCE_TOP_SPEED));
    // 老的输入:整段都是 1,一点变化都没有。
    expect(new Set(speed01)).toEqual(new Set([1]));

    // 新的输入:同一段车速对应的转速跨越怠速到红线之间的一大片。实测常规
    // 驾驶 rpm 在 4400~6950 之间来回走。
    const rpm01 = [4404, 5600, 6521, 6952].map((r) =>
      normalize01(r, GEARBOX.idleRpm, GEARBOX.redlineRpm),
    );
    const spread = Math.max(...rpm01) - Math.min(...rpm01);
    expect(spread).toBeGreaterThan(0.35);

    const { pitch } = makeEngine();
    expect(pitch(Math.max(...rpm01), 4, 1) / pitch(Math.min(...rpm01), 4, 1)).toBeGreaterThan(1.15);
  });

  /*
   * 人类反馈「跑满之后引擎就一个声音不会变了」。极速时轮速钳死,转速一个数都不动,
   * 所以这时的变化只能由限速器收放油门来给;平时音高必须仍然严格等于转速。
   */
  it('跑满被限速时声音一直在变,没限速时音高一点不晃', () => {
    const { bus } = makeBus();
    const engine = new EngineSound(bus, new Rng(5));
    const nodes = engine as unknown as EngineNodes;
    const listen = (limit: number): { pitch: number; load: number } => {
      const pitches: number[] = [];
      const loads: number[] = [];
      for (let i = 0; i < 600; i++) {
        engine.update(0.92, 4, 1, bus.context, limit);
        pitches.push(nodes.onLoad.playbackRate.value);
        loads.push(nodes.onGain.gain.value);
      }
      const spread = (v: number[]): number => Math.max(...v) - Math.min(...v);
      return { pitch: spread(pitches) / (pitches[0] ?? 1), load: spread(loads) };
    };
    expect(listen(0)).toEqual({ pitch: 0, load: 0 });
    const limited = listen(1);
    expect(limited.load).toBeGreaterThan(0.3);
    expect(limited.pitch).toBeGreaterThan(0.01);
    // 晃过头就成了走音。半音是 6%。
    expect(limited.pitch).toBeLessThan(0.06);
  });
});

describe('对手与观众不盖过自己的引擎', () => {
  const scaled = (data: Float32Array, gain: number): Float32Array => data.map((v) => v * gain);

  it('并排的对手听得清,但比自己轻;观众全场欢呼也比自己轻', () => {
    const { nodes, update } = makeEngine(REAL_SAMPLE_RATE);
    update(0.7, 2, 1);
    const own = engineLoudness(nodes);

    // 低通只会让它更轻,省掉偏严。
    const rival = loudness(scaled(renderRivalLoop(REAL_SAMPLE_RATE, new Rng(5)), rivalLevel(3)), REAL_SAMPLE_RATE, 0.25);
    expect(rival).toBeLessThan(own - 2);
    expect(rival).toBeGreaterThan(own - 14);

    const rate = CROWD_SOUND.sampleRate;
    const bed = scaled(renderCrowdLoop(rate, new Rng(5), 'bed'), CROWD_SOUND.bedGain * (1 + CROWD_SOUND.bedLift));
    const cheer = scaled(renderCrowdLoop(rate, new Rng(6), 'cheer'), CROWD_SOUND.cheerGain);
    const both = cheer.map((v, i) => v + (bed[i] ?? 0));
    const crowd = loudness(both, rate, 0.25);
    expect(crowd).toBeLessThan(own - 3);
    expect(crowd).toBeGreaterThan(own - 20);
  });
});

describe('WindNoise', () => {
  it('速度越高,音量与滤波截止频率越高', () => {
    const { bus } = makeBus();
    const wind = new WindNoise(bus, new Rng(3));
    const gain = (wind as unknown as { gain: FakeGainNode }).gain;
    const filter = (wind as unknown as { filter: FakeBiquadFilterNode }).filter;

    wind.update(0, bus.context);
    expect(gain.gain.value).toBeCloseTo(0, 5);
    const idleFilter = filter.frequency.value;

    wind.update(1, bus.context);
    expect(gain.gain.value).toBeCloseTo(AUDIO.windMaxGain, 5);
    expect(filter.frequency.value).toBeGreaterThan(idleFilter);
  });
});

interface Voice {
  kind: CrashKind;
  buffer: AudioBuffer;
  rate: number;
  cutoff: number;
  gain: number;
}

/** 造一个撞击播放器,`voices` 里是构造之后真的放出来的每一段声音。 */
function makeImpact(seed = 1): {
  impact: ImpactPlayer;
  context: FakeAudioContext;
  crashes: Record<CrashKind, AudioBuffer[]>;
  voices: () => Voice[];
} {
  const { bus, context } = makeBus();
  const impact = new ImpactPlayer(bus, new Rng(seed));
  const { crashes } = impact as unknown as { crashes: Record<CrashKind, AudioBuffer[]> };
  const sources: FakeBufferSourceNode[] = [];
  const original = context.createBufferSource.bind(context);
  context.createBufferSource = () => {
    const source = original();
    sources.push(source);
    return source;
  };

  const kinds = Object.keys(crashes) as CrashKind[];
  const voices = (): Voice[] =>
    sources
      .filter((source) => source.started)
      .map((source) => {
        const { buffer } = source;
        const kind = kinds.find((k) => crashes[k].some((b) => b === buffer));
        // 顺着节点图走到主音量,而不是按创建顺序猜哪个是哪个。
        const filter = source.connected[0];
        const gain = filter?.connected[0];
        if (
          buffer === null ||
          kind === undefined ||
          !(filter instanceof FakeBiquadFilterNode) ||
          !(gain instanceof FakeGainNode) ||
          gain.connected[0] !== (bus.master as unknown as FakeGainNode)
        ) {
          throw new Error('撞击音应该是「合成好的波形 → 滤波 → 音量 → 主音量」');
        }
        return {
          kind,
          buffer,
          rate: source.playbackRate.value,
          cutoff: filter.frequency.value,
          gain: gain.gain.value,
        };
      });
  return { impact, context, crashes, voices };
}

/**
 * 依次来几下互不相干的撞击(间隔远大于冷却),返回每一下各自放出来的声音。
 * 共用一个播放器:渲染一整套波形要上百毫秒,每一下都重来太慢。
 */
function strikes(...actions: ((impact: ImpactPlayer) => void)[]): Voice[][] {
  const { impact, context, voices } = makeImpact();
  let heard = 0;
  return actions.map((action) => {
    context.currentTime += 10;
    action(impact);
    const fresh = voices().slice(heard);
    heard += fresh.length;
    return fresh;
  });
}

/** 几段一起放时的总音量(互不相关的声音按能量相加)。 */
function totalGain(voices: readonly Voice[]): number {
  return Math.hypot(...voices.map((v) => v.gain));
}

function loudestKind(voices: readonly Voice[]): CrashKind | undefined {
  return voices.slice().sort((a, b) => b.gain - a.gain)[0]?.kind;
}

describe('ImpactPlayer', () => {
  /** 刚好够格出声的速度(m/s)。 */
  const gate = AUDIO.impactMinStrength * AUDIO.impactRefNormalSpeed;

  it('太轻的擦碰不出声,过了阈值才出声', () => {
    const [below, above] = strikes(
      (p) => p.play(gate * 0.9, 0),
      (p) => p.play(gate * 1.1, 0),
    );
    expect(below).toEqual([]);
    expect(totalGain(above ?? [])).toBeGreaterThan(0);
  });

  it('越重越响、越亮、越沉,不只是音量', () => {
    // 各用一个同 seed 的播放器,抽到的变体和随机抖动都一样,差别只来自强度。
    const weak = strikes((p) => p.play(AUDIO.impactRefNormalSpeed * 0.3, 0))[0]?.[0];
    const hard = strikes((p) => p.play(AUDIO.impactRefNormalSpeed, 0))[0]?.[0];
    expect(hard?.gain ?? 0).toBeGreaterThan(weak?.gain ?? 0);
    expect(hard?.cutoff ?? 0).toBeGreaterThan(weak?.cutoff ?? 0);
    // 重撞是整台车在响,放得慢;轻碰是小件在响,放得快。
    expect(hard?.rate ?? 0).toBeLessThan(weak?.rate ?? 0);
  });

  /*
   * 下面这组守的是"碰撞是分为好几种的"那次反馈的修法:**同样的法向速度**下,
   * 擦过去和正面撞进去必须是两种声音,而不是一种声音调音量。
   */
  it('同样法向速度,擦过去和正面撞放的是两种波形', () => {
    const n = AUDIO.impactRefNormalSpeed * 0.5;
    const [headOn, graze, oblique] = strikes(
      (p) => p.play(n, 0),
      (p) => p.play(n, n * 6),
      (p) => p.play(n, n),
    );
    expect(loudestKind(headOn ?? [])).toBe('wall');
    expect(loudestKind(graze ?? [])).toBe('graze');
    // 斜着撞两样都有。
    expect(new Set(oblique?.map((v) => v.kind))).toEqual(new Set<CrashKind>(['wall', 'graze']));
  });

  it('强度只由法向速度决定,切向速度再大也不会把轻擦放成重撞', () => {
    const n = AUDIO.impactRefNormalSpeed * 0.5;
    const [tooLight, headOn, ...angled] = strikes(
      (p) => p.play(gate * 0.9, 80),
      ...[0, n * 0.5, n, n * 3, 80].map((tangent) => (p: ImpactPlayer) => p.play(n, tangent)),
    );
    // 法向在阈值以下:哪怕以 80 m/s 贴着墙飞过去也不该触发撞击事件
    // ——那是刮擦(ScrapeNoise)的活,不是撞击的。
    expect(tooLight).toEqual([]);

    // 过了阈值之后切向速度只改两种波形的配比,不改总音量。
    expect(angled.length).toBe(4);
    for (const voices of angled) {
      const ratio = totalGain(voices) / totalGain(headOn ?? []);
      expect(ratio).toBeGreaterThan(0.85);
      expect(ratio).toBeLessThan(1.15);
    }
  });

  it('轮胎墙只放轮胎那一段,不管什么角度都没有混凝土和钣金的声音', () => {
    const n = AUDIO.impactRefNormalSpeed * 0.5;
    const [tooLight, ...angles] = strikes(
      (p) => p.play(gate * 0.9, 0, true),
      ...[0, n, n * 6].map((tangent) => (p: ImpactPlayer) => p.play(n, tangent, true)),
    );
    expect(tooLight).toEqual([]);
    expect(angles.map((voices) => voices.map((v) => v.kind))).toEqual([['tires'], ['tires'], ['tires']]);
  });

  it('车撞车放自己那一段,同样越重越响,同样受阈值约束', () => {
    const [tooLight, weak, hard] = strikes(
      (p) => p.playBump(gate * 0.9),
      (p) => p.playBump(gate * 1.5),
      (p) => p.playBump(AUDIO.impactRefNormalSpeed),
    );
    expect(tooLight).toEqual([]);
    expect(weak?.map((v) => v.kind)).toEqual(['car']);
    expect(hard?.map((v) => v.kind)).toEqual(['car']);
    expect(totalGain(hard ?? [])).toBeGreaterThan(totalGain(weak ?? []));
  });

  /*
   * 下面这几条守的是"贴墙磨会连成机关枪"这个问题。实测 90% 的撞墙接触帧法向
   * 速度不到 0.16 m/s(见 tuning.ts 里那段标定注释),阈值之上的抖动仍然会
   * 每几帧触发一次,必须再加一道冷却。撞墙和车撞车都有这道门,但各记各的。
   */
  const hits: [string, (impact: ImpactPlayer, speed: number) => void][] = [
    ['撞墙', (p, speed) => p.play(speed, 0)],
    ['撞轮胎墙', (p, speed) => p.play(speed, 0, true)],
    ['车撞车', (p, speed) => p.playBump(speed)],
  ];

  it.each(hits)('%s:冷却窗口内的重复轻碰不会连发', (_name, hit) => {
    const { impact, context, voices } = makeImpact();
    hit(impact, AUDIO.impactRefNormalSpeed * 0.3);
    const first = voices().length;
    expect(first).toBeGreaterThan(0);
    // 后面 7 次全部落在同一个冷却窗口内(累计推进 0.7 个窗口)。
    for (let i = 0; i < 7; i++) {
      context.currentTime += AUDIO.impactRetriggerTime / 10;
      hit(impact, AUDIO.impactRefNormalSpeed * 0.3);
    }
    expect(voices().length).toBe(first);
  });

  it.each(hits)('%s:冷却窗口内明显更重的一下仍然放得出来,不会被前一下吃掉', (_name, hit) => {
    const { impact, voices } = makeImpact();
    const light = AUDIO.impactRefNormalSpeed * 0.2;
    hit(impact, light);
    const first = voices().length;
    hit(impact, light * AUDIO.impactRetriggerRatio * 1.2);
    expect(voices().length).toBeGreaterThan(first);
  });

  it.each(hits)('%s:冷却过后可以再次触发', (_name, hit) => {
    const { impact, context, voices } = makeImpact();
    hit(impact, AUDIO.impactRefNormalSpeed * 0.3);
    const first = voices().length;
    context.currentTime += AUDIO.impactRetriggerTime * 1.5;
    hit(impact, AUDIO.impactRefNormalSpeed * 0.3);
    expect(voices().length).toBe(first * 2);
  });

  /*
   * 被人顶上墙时,撞墙和车撞车发生在同一步。共用一份冷却的话,后喂的那一声只要没重
   * 出 1.6 倍就被吞掉 —— 玩家明明挨了两下,只听见一下。
   */
  it('被人顶上墙时两声都响:撞墙和车撞车互不占用对方的冷却', () => {
    const wall = (p: ImpactPlayer): void => p.play(AUDIO.impactRefNormalSpeed * 0.5, 0);
    const car = (p: ImpactPlayer): void => p.playBump(AUDIO.impactRefNormalSpeed * 0.3);
    for (const order of [
      [wall, car],
      [car, wall],
    ]) {
      const { impact, voices } = makeImpact();
      for (const hit of order) {
        hit(impact);
      }
      expect(new Set(voices().map((v) => v.kind))).toEqual(new Set<CrashKind>(['wall', 'car']));

      // 响过对方之后,自己那份冷却还在。
      const count = voices().length;
      for (const hit of order) {
        hit(impact);
      }
      expect(voices().length).toBe(count);
    }
  });

  it('挡得住磨墙那堆接触帧(实测 p90 = 0.16 m/s),又放得过真实撞击', () => {
    const { impact, context, voices } = makeImpact();
    // 贴着墙以 50 m/s 磨 10 秒,每一帧都报一次接触。
    for (let i = 0; i < 600; i++) {
      impact.play(0.16, 50);
      context.currentTime += 1 / 60;
    }
    expect(voices()).toEqual([]);

    // 真正的撞击绝大多数在 0.6~3 m/s,阈值不能把它们也挡掉。
    impact.play(1, 0);
    expect(voices().length).toBeGreaterThan(0);
  });

  it('连着两次撞击不放同一个变体,而且每个变体都轮得到', () => {
    const { impact, context, crashes, voices } = makeImpact();
    for (const list of Object.values(crashes)) {
      expect(list.length).toBeGreaterThan(1);
      expect(sameSamples(list[0] ?? null, list[1] ?? null)).toBe(false);
    }
    for (let i = 0; i < 40; i++) {
      impact.play(AUDIO.impactRefNormalSpeed * 0.5, 0);
      context.currentTime += AUDIO.impactRetriggerTime * 2;
    }
    const played = voices().map((v) => v.buffer);
    expect(played.length).toBe(40);
    for (let i = 1; i < played.length; i++) {
      expect(played[i]).not.toBe(played[i - 1]);
    }
    expect(new Set(played).size).toBe(crashes.wall.length);
  });

  /*
   * 两边都从真实波形算起:引擎循环要过一个有增益的卷积响应,只比 tuning 里的两个
   * 音量数字看不出谁更响。
   */
  it.each(hits)('%s:满强度的一下盖得过全油门红线的引擎与气流,否则撞了跟没撞一样', (_name, hit) => {
    const { nodes, update } = makeEngine(REAL_SAMPLE_RATE);
    update(1, 2, 1);
    const engine = renderEngineNow(nodes);

    const { bus } = makeBus(REAL_SAMPLE_RATE);
    const wind = new WindNoise(bus, new Rng(3));
    wind.update(1, bus.context);
    const windNodes = wind as unknown as { source: FakeBufferSourceNode; gain: FakeGainNode };
    const windData = samples(windNodes.source.buffer).map((v) => v * windNodes.gain.gain.value);

    const { impact, voices } = makeImpact();
    hit(impact, AUDIO.impactRefNormalSpeed);
    const crash = voices()[0];
    const crashData = samples(crash?.buffer ?? null).map((v) => v * (crash?.gain ?? 0));

    expect(peakOf(crashData)).toBeGreaterThan(peakOf(engine));
    expect(peakOf(crashData)).toBeGreaterThan(peakOf(windData));
    // 听的是最响的那一小段,不是某一个采样点。
    const crashLevel = loudness(crashData, crash?.buffer.sampleRate ?? 0, 0.05);
    expect(crashLevel).toBeGreaterThan(loudness(engine, REAL_SAMPLE_RATE, 0.05));
    expect(crashLevel).toBeGreaterThan(loudness(windData, REAL_SAMPLE_RATE, 0.05));
  });

  it('同一个 seed 渲染出的波形、抽到的变体和随机抖动完全相同', () => {
    const a = makeImpact(9);
    const b = makeImpact(9);
    for (const kind of Object.keys(a.crashes) as CrashKind[]) {
      expect(a.crashes[kind].every((buffer, i) => sameSamples(buffer, b.crashes[kind][i] ?? null))).toBe(
        true,
      );
    }
    for (const { impact, context } of [a, b]) {
      for (let i = 0; i < 6; i++) {
        impact.play(AUDIO.impactRefNormalSpeed * 0.5, i);
        context.currentTime += AUDIO.impactRetriggerTime * 2;
      }
    }
    const trace = ({ crashes, voices }: ReturnType<typeof makeImpact>): number[][] =>
      voices().map((v) => [crashes[v.kind].indexOf(v.buffer), v.rate, v.cutoff, v.gain]);
    expect(trace(a).length).toBeGreaterThan(0);
    expect(trace(a)).toEqual(trace(b));
  });
});

describe('ScrapeNoise', () => {
  it('切向速度越大,越响、越亮、越急;没接触时静音', () => {
    const { bus } = makeBus();
    const scrape = new ScrapeNoise(bus, new Rng(4));
    const gain = (scrape as unknown as { gain: FakeGainNode }).gain;
    const filter = (scrape as unknown as { filter: FakeBiquadFilterNode }).filter;
    const source = (scrape as unknown as { source: FakeBufferSourceNode }).source;

    scrape.update(0, bus.context);
    expect(gain.gain.value).toBeCloseTo(0, 5);
    const idleFilter = filter.frequency.value;
    const idleRate = source.playbackRate.value;

    scrape.update(AUDIO.scrapeRefSpeed, bus.context);
    expect(gain.gain.value).toBeCloseTo(AUDIO.scrapeMaxGain, 5);
    expect(filter.frequency.value).toBeGreaterThan(idleFilter);
    expect(source.playbackRate.value).toBeGreaterThan(idleRate);

    // 离开墙面立刻回到静音——刮擦是状态不是余响。
    scrape.update(0, bus.context);
    expect(gain.gain.value).toBeCloseTo(0, 5);
  });

  /*
   * 原来是「白噪声 + 高 Q 带通」,只有一个窄共振峰,听起来像吹哨。和气流的区分现在靠
   * 声源本身(粘住—滑脱的循环,波形见 synth.test.ts),不靠滤波器掐出一个音。
   */
  it('放的是合成好的刮擦循环,不是和气流一样的噪声,也不用窄带滤波掐出哨音', () => {
    const { bus } = makeBus();
    const scrape = new ScrapeNoise(bus, new Rng(4));
    const wind = new WindNoise(bus, new Rng(4));
    const nodes = scrape as unknown as { source: FakeBufferSourceNode; filter: FakeBiquadFilterNode };
    const windSource = (wind as unknown as { source: FakeBufferSourceNode }).source;
    expect(nodes.source.loop).toBe(true);
    expect(nodes.source.started).toBe(true);
    expect(sameSamples(nodes.source.buffer, windSource.buffer)).toBe(false);
    expect(nodes.filter.type).toBe('lowpass');
    expect(nodes.filter.Q.value).toBeLessThan(2);
  });

  it('跟随接触通断比气流快得多 —— 拖着尾巴就像刮擦声黏在车后面', () => {
    expect(AUDIO.scrapeSmoothing).toBeLessThan(AUDIO.windSmoothing);
  });
});

describe('TireSqueal(甩尾)', () => {
  function gainOf(squeal: TireSqueal): FakeGainNode {
    return (squeal as unknown as { gain: FakeGainNode }).gain;
  }

  /*
   * 这一组守的是「甩尾一直是静音的」那个洞。核心是**两个条件必须同时满足**:
   * 只看饱和度,低速原地打死方向也会满饱和;只看侧滑速度,高速正常过弯的
   * 横向分量会一路误触发。
   */
  it('抓地饱和但没真的滑出速度 —— 不叫', () => {
    const { bus } = makeBus();
    const squeal = new TireSqueal(bus, new Rng(2));
    squeal.update(1, 0, bus.context);
    expect(gainOf(squeal).gain.value).toBeCloseTo(0, 6);
    squeal.dispose();
  });

  it('滑得很快但抓地没饱和 —— 也不叫', () => {
    const { bus } = makeBus();
    const squeal = new TireSqueal(bus, new Rng(2));
    squeal.update(AUDIO.skidMinSaturation - 0.01, AUDIO.skidRefSlip, bus.context);
    expect(gainOf(squeal).gain.value).toBeCloseTo(0, 6);
    squeal.dispose();
  });

  it('两个条件同时满足才叫,而且滑得越狠越响', () => {
    const { bus } = makeBus();
    const squeal = new TireSqueal(bus, new Rng(2));

    squeal.update(1, AUDIO.skidRefSlip * 0.4, bus.context);
    const mild = gainOf(squeal).gain.value;
    expect(mild).toBeGreaterThan(0);

    squeal.update(1, AUDIO.skidRefSlip, bus.context);
    const hard = gainOf(squeal).gain.value;
    expect(hard).toBeGreaterThan(mild);
    expect(hard).toBeCloseTo(AUDIO.skidMaxGain, 5);
    squeal.dispose();
  });

  it('侧滑方向不影响音量 —— 往左甩和往右甩一样响', () => {
    const { bus } = makeBus();
    const squeal = new TireSqueal(bus, new Rng(2));
    squeal.update(1, AUDIO.skidRefSlip * 0.6, bus.context);
    const right = gainOf(squeal).gain.value;
    squeal.update(1, -AUDIO.skidRefSlip * 0.6, bus.context);
    expect(gainOf(squeal).gain.value).toBeCloseTo(right, 6);
    squeal.dispose();
  });

  it('滑得越快叫得越尖,而且是高 Q 带通的「叫」,和刮擦的宽频不是一种声音', () => {
    const { bus } = makeBus();
    const squeal = new TireSqueal(bus, new Rng(2));
    const filter = (squeal as unknown as { filter: FakeBiquadFilterNode }).filter;
    expect(filter.type).toBe('bandpass');
    const scrape = new ScrapeNoise(bus, new Rng(4));
    const scrapeFilter = (scrape as unknown as { filter: FakeBiquadFilterNode }).filter;
    expect(filter.Q.value).toBeGreaterThan(4);
    expect(filter.Q.value).toBeGreaterThan(scrapeFilter.Q.value);

    squeal.update(1, 0, bus.context);
    const low = filter.frequency.value;
    squeal.update(1, AUDIO.skidRefSlip, bus.context);
    expect(filter.frequency.value).toBeGreaterThan(low);
    squeal.dispose();
  });
});

describe('SurfaceNoise(出界)', () => {
  it('在赛道上静音,出界之后随速度出声', () => {
    const { bus } = makeBus();
    const surface = new SurfaceNoise(bus, new Rng(6));
    const gain = (surface as unknown as { gain: FakeGainNode }).gain;

    surface.update(0, 1, bus.context);
    expect(gain.gain.value).toBeCloseTo(0, 6);

    surface.update(1, 1, bus.context);
    expect(gain.gain.value).toBeCloseTo(AUDIO.surfaceMaxGain, 5);

    // 出界但停着不动也不该响。
    surface.update(1, 0, bus.context);
    expect(gain.gain.value).toBeCloseTo(0, 6);
    surface.dispose();
  });

  it('走低通,而且截止频率远低于气流 —— 出界要「变粗糙」不是「变吵」', () => {
    const { bus } = makeBus();
    const surface = new SurfaceNoise(bus, new Rng(6));
    const filter = (surface as unknown as { filter: FakeBiquadFilterNode }).filter;
    expect(filter.type).toBe('lowpass');
    expect(AUDIO.surfaceFilterFreq).toBeLessThan(AUDIO.windFilterMaxFreq);
    surface.dispose();
  });
});

describe('ImpactPlayer.playLanding(落地)', () => {
  it('轻微起伏不出声', () => {
    const { bus, context } = makeBus();
    let calls = 0;
    const before = context.createOscillator.bind(context);
    context.createOscillator = () => {
      calls++;
      return before();
    };
    const impact = new ImpactPlayer(bus, new Rng(1));
    impact.playLanding(AUDIO.landingMinSpeed - 0.01);
    expect(calls).toBe(0);
  });

  it('砸得越重音量越大、音调越高', () => {
    const capture = (descent: number): { gain: number; freq: number } => {
      const { bus, context } = makeBus();
      const gains: FakeGainNode[] = [];
      const oscs: FakeOscillatorNode[] = [];
      const og = context.createGain.bind(context);
      const oo = context.createOscillator.bind(context);
      const impact = new ImpactPlayer(bus, new Rng(1));
      context.createGain = () => {
        const g = og();
        gains.push(g);
        return g;
      };
      context.createOscillator = () => {
        const o = oo();
        oscs.push(o);
        return o;
      };
      impact.playLanding(descent);
      return {
        gain: gains[0]?.gain.valueAtTimeCalls[0]?.value ?? 0,
        freq: oscs[0]?.frequency.rampCalls[0]?.value ?? 0,
      };
    };
    const soft = capture(AUDIO.landingRefSpeed * 0.4);
    const hard = capture(AUDIO.landingRefSpeed);
    expect(hard.gain).toBeGreaterThan(soft.gain);
    expect(hard.freq).toBeGreaterThan(soft.freq);
  });

  it('落地是闷的:噪声只走低通,留轮胎拍地的那一点质感', () => {
    const { bus, context } = makeBus();
    const filters: FakeBiquadFilterNode[] = [];
    const of = context.createBiquadFilter.bind(context);
    const impact = new ImpactPlayer(bus, new Rng(1));
    context.createBiquadFilter = () => {
      const f = of();
      filters.push(f);
      return f;
    };
    impact.playLanding(AUDIO.landingRefSpeed);
    expect(filters.every((f) => f.type === 'lowpass')).toBe(true);
  });
});

describe('playUiClick', () => {
  it('发出一次短促脉冲', () => {
    const { bus, context } = makeBus();
    let oscCreated = 0;
    const originalOsc = context.createOscillator.bind(context);
    context.createOscillator = () => {
      oscCreated++;
      return originalOsc();
    };
    playUiClick(bus);
    expect(oscCreated).toBe(1);
  });
});
