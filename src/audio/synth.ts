import { clamp } from '../core/mathx';
import type { Rng } from '../core/rng';
import { CRASH, ENGINE_SOUND } from '../game/tuning';

/**
 * 波形合成:引擎爆震脉冲、排气管响应、撞击。全是纯函数,只吃 `Rng` 和采样率,
 * 不碰 Web Audio —— 单测在 Node 里就能直接量波形(见 `tests/unit/synth.test.ts`)。
 *
 * 这些声音没法靠「振荡器 + 滤波噪声」拼出来(HANDOFF 第一百零九节):它们的质感
 * 来自大量不规则的小事件 —— 每一次点火都不一样、每一片钣金在不同时刻折断。所以
 * 在构造时一次算好存进缓冲,播放时只调速度、音量和滤波,每帧没有额外开销。
 */

/** 一个共振模态:频率(Hz)、衰减时间常数(秒)、幅度。 */
export interface Mode {
  freq: number;
  decay: number;
  gain: number;
}

/** 让激励信号穿过一排并联的共振器,累加进 `out`。 */
export function resonate(input: Float32Array, modes: readonly Mode[], sampleRate: number, out: Float32Array): void {
  let last = input.length - 1;
  while (last > 0 && input[last] === 0) {
    last--;
  }
  for (const mode of modes) {
    if (mode.freq >= sampleRate * 0.45) {
      continue;
    }
    const r = Math.exp(-1 / (mode.decay * sampleRate));
    const a1 = 2 * r * Math.cos((2 * Math.PI * mode.freq) / sampleRate);
    const a2 = -r * r;
    // (1 - r) 让不同衰减的模态在同样激励下峰值相近,`gain` 才有可比的含义。
    const gain = mode.gain * (1 - r) * 2;
    let y1 = 0;
    let y2 = 0;
    // 激励停了之后衰减到 -120 dB 就不用再算:尾巴会掉进非规格化浮点数,慢几十倍。
    const end = Math.min(input.length, last + Math.ceil(mode.decay * sampleRate * 14));
    for (let i = 0; i < end; i++) {
      const y = (input[i] ?? 0) * gain + a1 * y1 + a2 * y2;
      y2 = y1;
      y1 = y;
      out[i] = (out[i] ?? 0) + y;
    }
  }
}

/** 软削波后把峰值归一到 `peak`。`drive` 越大越「压」,听起来越响、越粗。 */
export function squash(data: Float32Array, drive: number, peak = 1): Float32Array {
  let max = 0;
  for (const v of data) {
    max = Math.max(max, Math.abs(v));
  }
  if (max === 0) {
    return data;
  }
  const norm = Math.tanh(drive);
  for (let i = 0; i < data.length; i++) {
    data[i] = (peak * Math.tanh((drive * (data[i] ?? 0)) / max)) / norm;
  }
  return data;
}

/** 就地一阶低通。 */
function lowpass(data: Float32Array, cutoff: number, sampleRate: number): void {
  const k = 1 - Math.exp((-2 * Math.PI * cutoff) / sampleRate);
  let y = 0;
  for (let i = 0; i < data.length; i++) {
    y += k * ((data[i] ?? 0) - y);
    data[i] = y;
  }
}

/** 就地一阶高通。 */
function highpass(data: Float32Array, cutoff: number, sampleRate: number): void {
  const k = 1 - Math.exp((-2 * Math.PI * cutoff) / sampleRate);
  let low = 0;
  for (let i = 0; i < data.length; i++) {
    const v = data[i] ?? 0;
    low += k * (v - low);
    data[i] = v - low;
  }
}

/**
 * 一段首尾相接的点火脉冲串,按 `ENGINE_SOUND.baseRpm` 渲染。播放时
 * `playbackRate = rpm / baseRpm`,所以音高就是真实的点火频率。
 *
 * - 四缸四冲程:曲轴每转两圈是一个循环,点火四次。
 * - 每个缸的强弱、时刻固定地略有不同(进排气歧管长短不一),这会在点火频率之间
 *   留下半阶的低频成分 —— 没有它听起来就是风琴,不是发动机。
 * - 每个循环再随机抖一点:燃烧本来就不会两次一样。
 * - `load` 1 = 踩着油:脉冲又硬又整齐。0 = 收油:弱、散,偶尔有一下没烧净的「啪」。
 */
export function renderEngineLoop(sampleRate: number, rng: Rng, load: 0 | 1): Float32Array {
  const E = ENGINE_SOUND;
  const cycle = Math.round((sampleRate * 120) / E.baseRpm);
  const length = cycle * E.loopCycles;
  const out = new Float32Array(length);
  const degree = cycle / 720;
  const shape = load === 1 ? E.onLoad : E.offLoad;
  const rise = shape.riseDegrees * degree;
  const decay = shape.decayDegrees * degree;
  const span = Math.round(decay * 7);

  for (let c = 0; c < E.loopCycles; c++) {
    for (let k = 0; k < 4; k++) {
      const jitter = rng.range(-1, 1) * shape.timingJitter;
      const start = Math.round(cycle * (c + k / 4 + (E.cylinderTiming[k] ?? 0) + jitter));
      let amp = (E.cylinderGain[k] ?? 1) * (1 + rng.range(-1, 1) * shape.gainJitter);
      let hiss = shape.hiss;
      if (rng.next() < shape.popChance) {
        amp *= shape.popGain;
        hiss *= 2;
      }
      let smooth = 0;
      for (let i = 0; i < span; i++) {
        const pulse = Math.exp(-i / decay) - Math.exp(-i / rise);
        // 排气门打开后的压力波会从管口反射成负压,跟在后面抵掉一部分。
        const back = i - decay * 1.6;
        const rebound = back > 0 ? Math.exp(-back / (decay * 1.5)) - Math.exp(-back / (rise * 3)) : 0;
        smooth += 0.45 * (rng.range(-1, 1) - smooth);
        const at = (((start + i) % length) + length) % length;
        out[at] = (out[at] ?? 0) + amp * (pulse - 0.55 * rebound + hiss * smooth * pulse);
      }
    }
  }

  // 去直流:脉冲串全是正的,直流分量会让后面的削波只削一边。
  let mean = 0;
  for (const v of out) {
    mean += v / length;
  }
  for (let i = 0; i < length; i++) {
    out[i] = (out[i] ?? 0) - mean;
  }
  // 按均方根而不是峰值归一:峰值由运气最好的那一下「啪」决定,换个 seed 差 5 dB 多。
  let energy = 0;
  for (const v of out) {
    energy += v * v;
  }
  const reference = Math.sqrt(energy / length) * shape.crest;
  for (let i = 0; i < length; i++) {
    out[i] = Math.tanh((shape.drive * (out[i] ?? 0)) / reference);
  }
  return out;
}

/**
 * 排气管 + 车身的脉冲响应,给 `ConvolverNode` 用。
 *
 * 共振频率由管长决定,**不跟着转速走** —— 转速往上爬时脉冲从一个个固定的共振峰
 * 底下扫过去,音色一路在变,这正是真引擎的听感。
 */
export function renderExhaustResponse(sampleRate: number, rng: Rng): Float32Array {
  const E = ENGINE_SOUND;
  const length = Math.round(sampleRate * E.responseSeconds);
  const out = new Float32Array(length);
  const click = new Float32Array(length);
  click[0] = 1;
  resonate(click, E.exhaustModes, sampleRate, out);
  // 管口往外辐射的是流量的**变化率**,低频天然传不出来。少了这道高通,九成能量都
  // 堆在 400 Hz 以下,笔记本喇叭上只剩一团闷响。
  const k = 1 - Math.exp((-2 * Math.PI * E.radiationCutoff) / sampleRate);
  let low = 0;
  let energy = 0;
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const diffuse = rng.range(-1, 1) * E.diffuse * Math.exp(-t / E.diffuseDecay);
    const flow = (out[i] ?? 0) + (i === 0 ? E.direct : 0) + diffuse;
    low += k * (flow - low);
    out[i] = (flow - low) * (1 - i / length);
    energy += (out[i] ?? 0) ** 2;
  }
  // 卷积是逐样本求和:采样率翻倍,同样的响应就多加一倍的项,得除回去。
  const scale = Math.sqrt(E.responseReferenceRate / sampleRate / energy);
  for (let i = 0; i < length; i++) {
    out[i] = (out[i] ?? 0) * scale;
  }
  return out;
}

export type CrashKind = keyof typeof CRASH.kinds;

/**
 * 一次撞击。五样东西按真实的先后叠起来:
 *
 * 1. **闷响** —— 整台车的结构被砸了一下:几十到两百赫兹,零点几秒,没有音高。
 * 2. **接触的一瞬** —— 几毫秒的宽频冲击,「硬」就硬在这里。
 * 3. **钣金压皱** —— 几十上百个小断裂,开头密、后面稀,每一个都敲响一块板;底下
 *    垫着一层连续的撕扯。只有断裂没有撕扯,就是一把豆子撒在板上。
 * 4. **碎件** —— 玻璃和塑料渣,只有「沙」没有音高。原来每片都有自己的共振,人类听到的
 *    是「螺丝钉」。
 * 5. **场地** —— 护墙和看台弹回来的声音。一点回声都没有的撞击,听起来只有纸盒那么大。
 */
export function renderCrash(sampleRate: number, rng: Rng, kind: CrashKind): Float32Array {
  const spec = CRASH.kinds[kind];
  const length = Math.round(sampleRate * CRASH.seconds);
  const out = new Float32Array(length);

  // ── 1. 闷响:用低通噪声去敲低频模态,不用下滑的振荡器 —— 那是电子鼓。 ──
  const push = new Float32Array(length);
  const pushSpan = Math.round(sampleRate * spec.thumpPush);
  for (let i = 0; i < pushSpan; i++) {
    push[i] = Math.sin((Math.PI * i) / pushSpan) * (1 + 0.6 * rng.range(-1, 1));
  }
  const body = new Float32Array(length);
  resonate(push, spec.thumpModes, sampleRate, body);
  addPeak(out, body, spec.thump);

  // ── 2. 接触的一瞬 ──
  const hit = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    if (t > spec.contactDecay * 8) {
      break;
    }
    hit[i] = rng.range(-1, 1) * Math.exp(-t / spec.contactDecay);
  }
  lowpass(hit, spec.contactCutoff, sampleRate);
  addPeak(out, hit, spec.contact);

  // ── 3. 钣金压皱:分给几块音色不同的板。 ──
  const crumple = new Float32Array(length);
  for (let p = 0; p < CRASH.panels; p++) {
    const excite = new Float32Array(length);
    for (let g = 0; g < spec.grains / CRASH.panels; g++) {
      const at = spec.crumpleSpan * rng.next() ** 1.7;
      const amp = rng.range(0.15, 1) ** 2 * (1 - 0.75 * (at / spec.crumpleSpan));
      addBurst(excite, rng, sampleRate, at, amp, rng.range(0.0004, 0.004));
    }
    addTearing(excite, rng, sampleRate, spec.tear, spec.crumpleSpan);
    resonate(excite, panelModes(rng, spec.panelLow, spec.panelHigh, spec.panelDecay, CRASH.crumpleTilt), sampleRate, crumple);
    // 板子敲响之外还有断裂本身的声音,不过共振器。
    for (let i = 0; i < length; i++) {
      crumple[i] = (crumple[i] ?? 0) + (excite[i] ?? 0) * spec.fracture;
    }
  }
  addPeak(out, crumple, spec.crumple);

  // ── 4. 碎件 ──
  if (spec.debris > 0) {
    const bits = new Float32Array(length);
    for (let g = 0; g < spec.debrisCount; g++) {
      const at = rng.next() ** 1.6 * spec.debrisSpan;
      const amp = rng.range(0.2, 1) ** 2 * (1 - 0.8 * (at / spec.debrisSpan));
      addBurst(bits, rng, sampleRate, 0.06 + at, amp, rng.range(0.002, 0.012));
    }
    highpass(bits, spec.debrisCutoff, sampleRate);
    addPeak(out, bits, spec.debris);
  }

  // ── 5. 场地 ──
  addSpace(out, sampleRate, spec.space, spec.spaceDecay);

  // 推力是单向的,会在共振之外留下一个几十毫秒的次声鼓包:听不见,却占满峰值。
  highpass(out, CRASH.subsonicCutoff, sampleRate);
  highpass(out, CRASH.subsonicCutoff, sampleRate);
  squash(out, spec.drive);
  // 末尾淡出,免得截断处「咔」一下。
  const fade = Math.round(sampleRate * 0.08);
  for (let i = 0; i < fade; i++) {
    out[length - 1 - i] = (out[length - 1 - i] ?? 0) * (i / fade);
  }
  return out;
}

/** 首尾相接的金属刮墙声:粘住—滑脱的碎裂不断地敲一块薄板。 */
export function renderScrapeLoop(sampleRate: number, rng: Rng): Float32Array {
  const length = Math.round(sampleRate * CRASH.scrapeSeconds);
  const wrap = Math.round(sampleRate * 0.25);
  const excite = new Float32Array(length + wrap);
  let env = 0;
  let target = 0;
  let hold = 0;
  for (let i = 0; i < excite.length; i++) {
    if (hold-- <= 0) {
      target = rng.next() ** 2;
      hold = Math.round(sampleRate * rng.range(0.002, 0.03));
    }
    env += 0.01 * (target - env);
    excite[i] = rng.range(-1, 1) * (0.15 + env);
  }
  const wet = new Float32Array(excite.length);
  resonate(excite, panelModes(rng, CRASH.scrapePanelLow, CRASH.scrapePanelHigh, 0.006, 0.38), sampleRate, wet);
  // 板子只给音色,「沙」的那一层是碎屑本身。
  for (let i = 0; i < wet.length; i++) {
    wet[i] = (wet[i] ?? 0) + (excite[i] ?? 0) * CRASH.scrapeGrit;
  }
  // 结尾那段和开头交叉淡化,循环点才听不出来。
  const out = wet.slice(wrap);
  for (let i = 0; i < wrap; i++) {
    const t = i / wrap;
    const j = length - wrap + i;
    out[j] = (out[j] ?? 0) * Math.sqrt(1 - t) + (wet[i] ?? 0) * Math.sqrt(t);
  }
  return squash(out, 1.6);
}

/**
 * 一块板的共振模态:频率不成倍数关系,所以听不出音高,只听得出「是金属」。
 * `tilt` 越大,高频相对低频衰减得越快。
 */
function panelModes(rng: Rng, low: number, high: number, decay: number, tilt: number): Mode[] {
  const modes: Mode[] = [];
  for (let m = 0; m < CRASH.panelModes; m++) {
    const freq = low * (high / low) ** ((m + rng.range(0.1, 0.9)) / CRASH.panelModes);
    const drop = (low / freq) ** tilt;
    modes.push({ freq, decay: decay * drop * rng.range(0.5, 1.4), gain: rng.range(0.4, 1) });
  }
  return modes;
}

/** 连续的撕扯:粘住—滑脱,越往后越弱。和断裂敲的是同一块板。 */
function addTearing(target: Float32Array, rng: Rng, sampleRate: number, amount: number, span: number): void {
  if (amount === 0) {
    return;
  }
  const length = Math.min(target.length, Math.round(sampleRate * span * 1.4));
  let env = 0;
  let goal = 0;
  let hold = 0;
  for (let i = 0; i < length; i++) {
    if (hold-- <= 0) {
      goal = rng.next() ** 2;
      hold = Math.round(sampleRate * rng.range(0.003, 0.02));
    }
    env += 0.02 * (goal - env);
    target[i] = (target[i] ?? 0) + amount * env * (1 - i / length) ** 1.5 * rng.range(-1, 1);
  }
}

/**
 * 露天赛道的回声:几下早期反射,接一段越来越闷的尾巴(四个带低通的梳状滤波器)。
 * `decay` 是尾巴掉 60 dB 要多少秒。
 */
function addSpace(data: Float32Array, sampleRate: number, wet: number, decay: number): void {
  if (wet === 0) {
    return;
  }
  const dry = data.slice();
  for (const [delay, gain] of CRASH.reflections) {
    const offset = Math.round(delay * sampleRate);
    let smooth = 0;
    for (let i = offset; i < data.length; i++) {
      smooth += 0.45 * ((dry[i - offset] ?? 0) - smooth);
      data[i] = (data[i] ?? 0) + wet * gain * smooth;
    }
  }
  for (const delay of CRASH.combs) {
    const offset = Math.round(delay * sampleRate);
    const line = new Float32Array(data.length);
    const feedback = 10 ** ((-3 * delay) / decay);
    let smooth = 0;
    for (let i = offset; i < data.length; i++) {
      smooth += 0.35 * ((line[i - offset] ?? 0) - smooth);
      line[i] = (dry[i - offset] ?? 0) + feedback * smooth;
      data[i] = (data[i] ?? 0) + (wet / CRASH.combs.length) * (line[i] ?? 0);
    }
  }
}

function addBurst(
  target: Float32Array,
  rng: Rng,
  sampleRate: number,
  at: number,
  amp: number,
  decay: number,
): void {
  const start = Math.round(at * sampleRate);
  const span = Math.round(decay * 5 * sampleRate);
  for (let i = 0; i < span && start + i < target.length; i++) {
    target[start + i] =
      (target[start + i] ?? 0) + amp * rng.range(-1, 1) * Math.exp(-i / (decay * sampleRate));
  }
}

/** 把 `source` 归一到峰值 `peak` 再加进 `target`,各层的比例才由数值说了算。 */
function addPeak(target: Float32Array, source: Float32Array, peak: number): void {
  let max = 0;
  for (const v of source) {
    max = Math.max(max, Math.abs(v));
  }
  if (max === 0 || peak === 0) {
    return;
  }
  const scale = peak / max;
  for (let i = 0; i < target.length; i++) {
    target[i] = clamp((target[i] ?? 0) + (source[i] ?? 0) * scale, -8, 8);
  }
}

/**
 * 树干折断:木纤维一束一束地断,十分之一秒里十几声干裂,一声比一声密,最后一下最响,
 * 底下垫一记树干撞上保险杠的闷响。木头没有余音。
 */
export function renderSnap(sampleRate: number, rng: Rng): Float32Array {
  const length = Math.round(sampleRate * 0.5);
  const cracks = new Float32Array(length);
  const count = 9 + rng.int(6);
  for (let k = 0; k < count; k++) {
    const last = k === count - 1;
    const start = Math.round(sampleRate * 0.13 * Math.sqrt(k / count) * (0.85 + 0.15 * rng.next()));
    const gain = last ? 1 : 0.2 + 0.5 * rng.next();
    const span = Math.round(sampleRate * (last ? 0.006 : 0.0015 + 0.002 * rng.next()));
    for (let i = 0; i < span && start + i < length; i++) cracks[start + i] = (cracks[start + i] ?? 0) + gain * rng.range(-1, 1) * (1 - i / span);
  }
  const thump = new Float32Array(length);
  for (let i = 0; i < sampleRate * 0.008; i++) thump[i] = 1;
  const out = new Float32Array(length);
  const pitch = 0.9 + 0.3 * rng.next();
  resonate(cracks, [
    { freq: 430 * pitch, decay: 0.022, gain: 1 },
    { freq: 910 * pitch, decay: 0.014, gain: 1.1 },
    { freq: 1740 * pitch, decay: 0.008, gain: 1 },
    { freq: 3150 * pitch, decay: 0.005, gain: 0.8 },
  ], sampleRate, out);
  resonate(thump, [{ freq: 74, decay: 0.05, gain: 0.5 }, { freq: 128, decay: 0.03, gain: 0.3 }], sampleRate, out);
  return squash(out, 1.6);
}
