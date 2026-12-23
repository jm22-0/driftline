import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/core/rng';
import {
  type CrashKind,
  renderCrash,
  renderEngineLoop,
  renderExhaustResponse,
  renderScrapeLoop,
  resonate,
  squash,
} from '../../src/audio/synth';
import { CRASH, ENGINE_SOUND } from '../../src/game/tuning';

/*
 * ══════════════════════════════════════════════════════════════════════════
 * 直接量合成出来的波形。
 *
 * 人类两次反馈「撞击声不行」,根因都是量得出来的:上一版 90% 的能量在 8~17 毫秒里
 * 放完、120 Hz 以下一点没有 —— 是「嗒」一声,不是撞车。`audio.test.ts` 那种只看节点
 * 参数的测试一条都没红,因为参数全对,错的是波形。
 *
 * 断言写的都是性质,留足余量,不钉当前读数 —— 调 `CRASH` / `ENGINE_SOUND` 不该把
 * 这里弄红,除非真的调回了「嗒」。
 * ══════════════════════════════════════════════════════════════════════════
 */

/** 引擎和刮擦按设备采样率渲染;撞击有自己固定的一档。 */
const RATE = 44100;
const SEEDS = [1, 2, 3, 4, 5];
const KINDS = Object.keys(CRASH.kinds) as CrashKind[];

function crash(kind: CrashKind, seed: number): Float32Array {
  return renderCrash(CRASH.sampleRate, new Rng(seed), kind);
}

const LOOPS: [string, (rng: Rng, sampleRate: number) => Float32Array][] = [
  ['踩油循环', (rng, rate) => renderEngineLoop(rate, rng, 1)],
  ['收油循环', (rng, rate) => renderEngineLoop(rate, rng, 0)],
  ['刮墙循环', (rng, rate) => renderScrapeLoop(rate, rng)],
];

/** 直接放出来听的波形。 */
const PLAYED: [string, (rng: Rng, sampleRate: number) => Float32Array][] = [
  ...LOOPS,
  ...KINDS.map((kind): [string, (rng: Rng, sampleRate: number) => Float32Array] => [
    `撞击 ${kind}`,
    (rng, rate) => renderCrash(rate, rng, kind),
  ]),
];

const WAVES: [string, (rng: Rng, sampleRate: number) => Float32Array][] = [
  ...PLAYED,
  ['排气响应', (rng, rate) => renderExhaustResponse(rate, rng)],
];

function energy(data: Float32Array): number {
  return data.reduce((sum, v) => sum + v * v, 0);
}

function peak(data: Float32Array): number {
  return data.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
}

function rms(data: Float32Array): number {
  return Math.sqrt(energy(data) / data.length);
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

function quantile(values: readonly number[], q: number): number {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(q * (sorted.length - 1))] ?? 0;
}

/** 单个频点的功率(Goertzel)。 */
function power(data: Float32Array, freq: number, sampleRate: number): number {
  const c = 2 * Math.cos((2 * Math.PI * freq) / sampleRate);
  let s1 = 0;
  let s2 = 0;
  for (const v of data) {
    const s = v + c * s1 - s2;
    s2 = s1;
    s1 = s;
  }
  return s1 * s1 + s2 * s2 - c * s1 * s2;
}

/** `[low, high)` 频段占总能量的比例。频段很宽时抽样估计,够看量级。 */
function share(data: Float32Array, low: number, high: number, sampleRate: number): number {
  const bin = sampleRate / data.length;
  const first = Math.max(1, Math.ceil(low / bin));
  const last = Math.ceil(high / bin);
  const step = Math.max(1, Math.floor((last - first) / 80));
  let sum = 0;
  let count = 0;
  for (let k = first; k < last; k += step) {
    sum += power(data, k * bin, sampleRate);
    count++;
  }
  // 帕塞瓦尔:正负频率各占一半,所以乘 2。
  return ((2 * sum) / count) * ((last - first) / data.length / energy(data));
}

/** 放完 90% 能量用了多少毫秒。 */
function bodyMs(data: Float32Array, sampleRate: number): number {
  const target = energy(data) * 0.9;
  let sum = 0;
  const at = data.findIndex((v) => {
    sum += v * v;
    return sum >= target;
  });
  return (at / sampleRate) * 1000;
}

describe('所有波形', () => {
  it.each(WAVES)('%s:没有 NaN,也不是一片静音', (_name, render) => {
    // 8 kHz 是「设备采样率低得离谱」的下限:超出范围的共振模态要跳过,不能发散。
    for (const rate of [8000, RATE]) {
      const data = render(new Rng(1), rate);
      expect(data.length).toBeGreaterThan(0);
      expect(data.every((v) => Number.isFinite(v))).toBe(true);
      expect(peak(data)).toBeGreaterThan(0);
    }
  });

  // 排气响应不在内:它只拿去卷积,从不直接播放,峰值没有「削波」这回事。
  it.each(PLAYED)('%s:不超过满刻度', (_name, render) => {
    for (const seed of SEEDS) {
      expect(peak(render(new Rng(seed), RATE))).toBeLessThanOrEqual(1 + 1e-6);
    }
  });

  it.each(WAVES)('%s:同 seed 逐样本相同,不同 seed 不同', (_name, render) => {
    const a = render(new Rng(7), RATE);
    const b = render(new Rng(7), RATE);
    const c = render(new Rng(8), RATE);
    expect(a.length).toBe(b.length);
    expect(a.every((v, i) => v === b[i])).toBe(true);
    expect(a.every((v, i) => v === c[i])).toBe(false);
  });
});

describe('renderCrash(撞击)', () => {
  it.each(['wall', 'car'] as const)('%s:是零点几秒的一场,不是「嗒」一声', (kind) => {
    for (const seed of SEEDS) {
      // 上一版是 8~17 毫秒。
      expect(bodyMs(crash(kind, seed), CRASH.sampleRate)).toBeGreaterThan(50);
    }
  });

  it.each(['wall', 'car'] as const)('%s:底下有分量,上面有钣金', (kind) => {
    for (const seed of SEEDS) {
      const data = crash(kind, seed);
      // 上一版 120 Hz 以下不到 1.5%。20 Hz 以下听不见,不算数。
      expect(share(data, 20, 120, CRASH.sampleRate)).toBeGreaterThan(0.05);
      expect(share(data, 1500, 6000, CRASH.sampleRate)).toBeGreaterThan(0.01);
    }
  });

  /*
   * 20 Hz 以下听不见,喇叭也放不出来,但它照样占峰值:归一化之后真正听得见的那部分
   * 就被压小了,音量调得再高也只是一声闷不响。
   */
  it.each(KINDS)('%s:过半能量落在听得见的频段,峰值没有浪费在次声上', (kind) => {
    for (const seed of SEEDS) {
      expect(share(crash(kind, seed), 0, 20, CRASH.sampleRate)).toBeLessThan(0.5);
    }
  });

  /** 从第 `from` 毫秒到第 `to` 毫秒那一段。 */
  const part = (data: Float32Array, from: number, to: number): Float32Array =>
    data.slice(Math.round((from / 1000) * CRASH.sampleRate), Math.round((to / 1000) * CRASH.sampleRate));

  it('撞墙有余响 —— 人类说上一版「像撞到纸壳子」,200 毫秒后就什么都不剩了', () => {
    const lows = SEEDS.map((seed) => {
      const data = crash('wall', seed);
      const level = (d: Float32Array): number =>
        rms(d) * Math.sqrt(share(d, 30, 120, CRASH.sampleRate));
      return 20 * Math.log10(level(part(data, 200, 500)) / level(part(data, 0, 60)));
    });
    // 上一版的低频这时掉了 26 dB。
    expect(mean(lows)).toBeGreaterThan(-18);
  });

  it('车撞车没有东西掉在地上 —— 人类说上一版「还有个螺丝钉的声音」', () => {
    for (const seed of SEEDS) {
      const tail = part(crash('car', seed), 400, 1200);
      const bright = rms(tail) * Math.sqrt(share(tail, 1500, 8000, CRASH.sampleRate));
      expect(20 * Math.log10(bright + 1e-9)).toBeLessThan(-58);
    }
  });

  it('轮胎墙比混凝土墙闷:橡胶吃掉了高频', () => {
    const brightness = (kind: CrashKind): number =>
      mean(
        SEEDS.map((seed) => {
          const data = crash(kind, seed);
          return share(data, 1500, 6000, CRASH.sampleRate) / share(data, 20, 500, CRASH.sampleRate);
        }),
      );
    expect(brightness('tires')).toBeLessThan(brightness('wall') / 2);
  });

  it.each(KINDS)('%s:结尾淡到无声,截断处不会「咔」一下', (kind) => {
    for (const seed of SEEDS) {
      const data = crash(kind, seed);
      expect(peak(data.slice(-Math.round(CRASH.sampleRate * 0.005)))).toBeLessThan(1e-3);
    }
  });
});

describe('循环波形', () => {
  it.each(LOOPS)('%s:首尾接得上,循环点不会「咔」', (_name, render) => {
    const seams: number[] = [];
    const inside: number[] = [];
    for (const seed of SEEDS) {
      const data = render(new Rng(seed), RATE);
      seams.push(Math.abs((data[0] ?? 0) - (data[data.length - 1] ?? 0)));
      for (let i = 1; i < data.length; i++) {
        inside.push(Math.abs((data[i] ?? 0) - (data[i - 1] ?? 0)));
      }
    }
    // 取几个 seed 的中位数:单次跳变碰巧大一点或小一点都说明不了问题。
    expect(quantile(seams, 0.5)).toBeLessThanOrEqual(quantile(inside, 0.95));
  });
});

describe('renderEngineLoop(引擎)', () => {
  /** 一个工作循环 = 曲轴两圈 = 四次点火。 */
  const cycle = Math.round((RATE * 120) / ENGINE_SOUND.baseRpm);

  /** 每一对相邻工作循环的差别,相对于波形本身的大小。 */
  function cycleChange(data: Float32Array): number[] {
    const changes: number[] = [];
    for (let at = 0; at + 2 * cycle <= data.length; at += cycle) {
      const a = data.slice(at, at + cycle);
      const b = data.slice(at + cycle, at + 2 * cycle);
      changes.push(rms(a.map((v, i) => v - (b[i] ?? 0))) / rms(a));
    }
    return changes;
  }

  it('没有两个相邻的工作循环是一样的 —— 每个周期都相同正是「很假」的来源', () => {
    for (const load of [0, 1] as const) {
      const changes = cycleChange(renderEngineLoop(RATE, new Rng(1), load));
      expect(changes.length).toBeGreaterThan(10);
      expect(Math.min(...changes)).toBeGreaterThan(0.03);
    }
  });

  it('收油时点火比踩油更散、更弱', () => {
    for (const seed of SEEDS) {
      const on = renderEngineLoop(RATE, new Rng(seed), 1);
      const off = renderEngineLoop(RATE, new Rng(seed), 0);
      expect(quantile(cycleChange(off), 0.5)).toBeGreaterThan(quantile(cycleChange(on), 0.5));
      expect(rms(off)).toBeLessThan(rms(on));
    }
  });

  /*
   * 世界 seed 决定这台车的声音长什么样,不该决定它有多响:踩油和收油的配比是照着某一个
   * seed 调的,换个 seed 差出好几分贝,等于没调。
   */
  it.each([
    ['踩油', 1],
    ['收油', 0],
  ] as const)('%s:换个 seed 响度几乎不变', (_name, load) => {
    const levels = Array.from(
      { length: 12 },
      (_, i) => 20 * Math.log10(rms(renderEngineLoop(RATE, new Rng(i + 1), load))),
    );
    expect(Math.max(...levels) - Math.min(...levels)).toBeLessThan(3);
  });

  it('基频落在点火频率上:四缸四冲程,曲轴每转点两次火', () => {
    const firing = ENGINE_SOUND.baseRpm / 30;
    for (const load of [0, 1] as const) {
      const data = renderEngineLoop(RATE, new Rng(1), load);
      // 以「半个曲轴转」为一阶,点火是第 4 阶;比它低的、夹在它和二次谐波之间的都是配角。
      const order = (n: number): number => power(data, (firing * n) / 4, RATE);
      const others = [1, 2, 3, 5, 6, 7].map(order);
      expect(Math.max(...others)).toBeLessThan(order(4));
      // 但不能干净到没有:缸与缸之间的差别留下的半阶成分,少了它就是风琴。
      expect(others.reduce((sum, v) => sum + v, 0)).toBeGreaterThan(order(4) * 0.005);
    }
  });
});

describe('renderExhaustResponse(排气管)', () => {
  it('响到最后已经衰减干净', () => {
    const data = renderExhaustResponse(RATE, new Rng(1));
    expect(peak(data.slice(-Math.round(RATE * 0.005)))).toBeLessThan(peak(data) * 1e-3);
  });

  /*
   * 卷积响应必须和 `AudioContext` 同采样率,没法像撞击那样固定一档渲染,而设备是
   * 16 kHz(蓝牙免提)到 96 kHz 都有。增益跟着采样率走的话,同一台车在不同设备上
   * 不一样响。
   */
  it('增益不随设备采样率变', () => {
    const level = (rate: number): number => {
      const data = renderExhaustResponse(rate, new Rng(1));
      return 10 * Math.log10(mean([150, 300, 600, 1200, 2400].map((freq) => power(data, freq, rate))));
    };
    expect(Math.abs(level(RATE * 2) - level(RATE))).toBeLessThan(1.5);
    expect(Math.abs(level(RATE / 2) - level(RATE))).toBeLessThan(1.5);
  });
});

describe('renderScrapeLoop(刮墙)', () => {
  /** 10 毫秒一格的音量起伏(标准差 / 均值)。 */
  function flutter(data: Float32Array): number {
    const span = Math.round(RATE * 0.01);
    const levels: number[] = [];
    for (let at = 0; at + span <= data.length; at += span) {
      levels.push(rms(data.slice(at, at + span)));
    }
    const centre = mean(levels);
    return Math.sqrt(mean(levels.map((v) => (v - centre) ** 2))) / centre;
  }

  it('是粘住—滑脱的断续刮擦,不是平稳的嘶声', () => {
    const noise = new Rng(1);
    const hiss = Float32Array.from({ length: RATE }, () => noise.range(-1, 1));
    for (const seed of SEEDS) {
      expect(flutter(renderScrapeLoop(RATE, new Rng(seed)))).toBeGreaterThan(flutter(hiss) * 3);
    }
  });
});

describe('合成的零件', () => {
  it('共振器在自己的频率上响得最厉害,超出采样率范围的模态直接跳过', () => {
    const click = new Float32Array(4000);
    click[0] = 1;
    const out = new Float32Array(click.length);
    resonate(click, [{ freq: 400, decay: 0.05, gain: 1 }], 8000, out);
    expect(power(out, 400, 8000)).toBeGreaterThan(power(out, 300, 8000) * 10);
    expect(power(out, 400, 8000)).toBeGreaterThan(power(out, 500, 8000) * 10);

    const silent = new Float32Array(click.length);
    resonate(click, [{ freq: 3900, decay: 0.05, gain: 1 }], 8000, silent);
    expect(peak(silent)).toBe(0);
  });

  it('软削波把峰值归一到指定值,越压越饱满;静音进静音出', () => {
    const tone = (): Float32Array => Float32Array.from({ length: 1000 }, (_, i) => 3 * Math.sin(i / 7));
    const gentle = squash(tone(), 0.5, 0.8);
    const hard = squash(tone(), 4, 0.8);
    expect(peak(gentle)).toBeCloseTo(0.8, 5);
    expect(peak(hard)).toBeCloseTo(0.8, 5);
    expect(rms(hard)).toBeGreaterThan(rms(gentle));
    expect(peak(squash(new Float32Array(10), 2))).toBe(0);
  });
});
