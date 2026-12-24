import loops from './engineLoops.json';

/*
 * 引擎实录的分工:哪个转速放哪几圈、各放多响。纯算术,音频节点在 `RecordedEngine`。
 *
 * 踩油、收油各有几圈不同转速的录音(`tools/sound/make_engine.py`)。相邻两圈按转速交叉,每一圈只变速
 * 一点点,共振就基本留在原来的位置上;整段只用一圈变速的话,听着像把磁带快放。
 */

export interface EngineLoop {
  readonly kind: string;
  readonly rpm: number;
  /** 在音频文件里从哪儿起、多长(秒),从尖刺算起。 */
  readonly start: number;
  readonly length: number;
  /** 录音归一过响度,乘它补齐峰值封顶少掉的。 */
  readonly level: number;
}

export const ENGINE_LOOPS: readonly EngineLoop[] = loops;

const chain = (kind: string): readonly number[] =>
  ENGINE_LOOPS.flatMap((loop, i) => (loop.kind === kind || loop.kind === 'idle' ? [i] : [])).sort(
    (a, b) => (ENGINE_LOOPS[a]?.rpm ?? 0) - (ENGINE_LOOPS[b]?.rpm ?? 0),
  );
const ON = chain('load');
const OFF = chain('coast');

/**
 * 写进 `out`:每一圈的音量,和 `ENGINE_LOOPS` 同序。
 *
 * 相邻两圈的点火是对齐的,同一条谐波直接相加,所以交叉用线性、不用等功率。踩油和收油来自两次录音,也对过
 * 相位,一样处理。
 */
export function mixEngine(rpm: number, load: number, out: Float32Array): void {
  out.fill(0);
  spread(ON, rpm, load, out);
  spread(OFF, rpm, 1 - load, out);
}

function spread(order: readonly number[], rpm: number, share: number, out: Float32Array): void {
  for (let k = 0; k < order.length; k++) {
    const i = order[k] as number;
    const here = (ENGINE_LOOPS[i] as EngineLoop).rpm;
    const next = order[k + 1];
    if (k === 0 && rpm <= here) {
      add(out, i, share);
      return;
    }
    if (next === undefined) {
      add(out, i, share);
      return;
    }
    const above = (ENGINE_LOOPS[next] as EngineLoop).rpm;
    if (rpm >= here && rpm < above) {
      // 按音程算,不按转速差。
      const t = Math.log(rpm / here) / Math.log(above / here);
      add(out, i, share * (1 - t));
      add(out, next, share * t);
      return;
    }
  }
}

function add(out: Float32Array, i: number, amount: number): void {
  out[i] = (out[i] as number) + amount * (ENGINE_LOOPS[i] as EngineLoop).level;
}

/** 尖刺在解码后的第几个采样点。 */
export function findMark(data: Float32Array, rate: number): number {
  let at = 0;
  const end = Math.min(data.length, Math.round(rate * 0.25));
  for (let i = 1; i < end; i++) if (Math.abs(data[i] as number) > Math.abs(data[at] as number)) at = i;
  return at;
}
