import { clamp, lerp, smoothstep } from '../core/mathx';
import { rubberLine } from '../gfx/trackMesh';
import type { Course } from './course';
import { STAGE_LOOK, STAGE_RUTS as S } from './tuning';

const fract = (x: number): number => x - Math.floor(x);

/** `WEAR_GLSL` 里 `wearHash`/`wearNoise` 的同一套算法:看见的辙和压到的辙得是同一条。 */
function wearHash(x: number, y: number): number {
  let a = fract(x * 0.1031);
  let b = fract(y * 0.1031);
  let c = a;
  const d = a * (b + 33.33) + b * (c + 33.33) + c * (a + 33.33);
  a += d;
  b += d;
  c += d;
  return fract((a + b) * c);
}

function wearNoise(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  let fx = x - ix;
  let fy = y - iy;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  return lerp(lerp(wearHash(ix, iy), wearHash(ix + 1, iy), fx), lerp(wearHash(ix, iy + 1), wearHash(ix + 1, iy + 1), fx), fy);
}

/** 轮辙的中线跟着走线偏多少(米,右为正)。赛段上车走得比赛道散,只偏一半。 */
export function stageLine(course: Course): Float32Array {
  return rubberLine(course).offset.map((v) => v * 0.5);
}

/**
 * 赛段跑烂以后的两道轮辙,给悬挂和轮胎用(2027-01 人类:「车辙影响手感」「但是不要太明显」)。
 *
 * 只算主辙,不算岔开的那一对浅辙。`level` 是比出发时多烂了几成:第一趟是 0,和没有辙逐位一样。
 */
export class StageRuts {
  level = 0;
  /** 上一次 `probe()` 那一点比路面低多少(米)。 */
  depth = 0;
  /** 上一次 `probe()` 那一点往辙底滑的坡度,右为正。 */
  pull = 0;

  constructor(private readonly line: Float32Array, private readonly spacing: number) {}

  /** `wear` 是 `wearStage()` 给出的那个 0..1。 */
  setWear(wear: number): void {
    this.level = clamp((wear - STAGE_LOOK.wearAtStart) / (1 - STAGE_LOOK.wearAtStart), 0, 1);
  }

  /** 中线在这里偏到哪(米,右为正),不含缓慢的左右飘。 */
  private lineAt(arc: number): number {
    const at = Math.max(0, arc / this.spacing);
    const i = Math.floor(at);
    const n = this.line.length;
    return lerp(this.line[i % n] ?? 0, this.line[(i + 1) % n] ?? 0, at - i);
  }

  /** 两道辙正中间那条线(米,右为正),和着色器里 `line + stageDrift().x` 一致。 */
  centre(arc: number): number {
    return this.lineAt(arc) + (wearNoise(arc * 0.045, 3) - 0.5) * 0.9 + (wearNoise(arc * 0.21, 9) - 0.5) * 0.25;
  }

  probe(arc: number, lateral: number): void {
    const off = lateral - this.centre(arc);
    const side = off < 0 ? -1 : 1;
    const x = (off - side * S.half) / S.width;
    if (x <= -1 || x >= 1) {
      this.depth = 0;
      this.pull = 0;
      return;
    }
    // 弯里比直道烂得快,和画面同一个系数。
    const deep = S.depth * this.level * (0.55 + 0.45 * smoothstep(0.25, 1, Math.abs(this.lineAt(arc))));
    const inside = 1 - x * x;
    // 辙底不平:一段深一段浅,顺着辙走才有颠。
    const rough = 1 + S.rough * (wearNoise(arc / S.roughLength, 41 + side) * 2 - 1);
    this.depth = deep * rough * inside * inside;
    this.pull = (-4 * deep * x * inside) / S.width;
  }
}
