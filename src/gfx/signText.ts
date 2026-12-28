/*
 * 围挡用的矢量字和图形:**代码里的折线**,不是字体文件。
 *
 * 点阵字放大了是锯齿方块 —— 追尾视角里围挡离镜头只有几米,一眼就看出是像素画。
 * 这里每个字母是几条折线,逐像素算到折线的距离得到抗锯齿的笔画,贴图多大都干净。
 * 折角代替圆弧,正好是赛车涂装常见的那种切角字。
 */

type Rgb = readonly [number, number, number];

/** 字框高 1、宽 0.6;每个数组是一条折线的 x,y 交替坐标,y 向上。 */
const GLYPHS: Readonly<Record<string, readonly (readonly number[])[]>> = {
  '0': [[0.15, 0, 0, 0.18, 0, 0.82, 0.15, 1, 0.45, 1, 0.6, 0.82, 0.6, 0.18, 0.45, 0, 0.15, 0]],
  '1': [
    [0.1, 0.8, 0.32, 1, 0.32, 0],
    [0.08, 0, 0.56, 0],
  ],
  '2': [[0, 0.82, 0.15, 1, 0.45, 1, 0.6, 0.84, 0.6, 0.62, 0, 0.12, 0, 0, 0.6, 0]],
  '3': [[0.03, 0.9, 0.16, 1, 0.44, 1, 0.6, 0.86, 0.6, 0.66, 0.46, 0.53, 0.24, 0.53], [0.46, 0.53, 0.6, 0.4, 0.6, 0.14, 0.44, 0, 0.14, 0, 0, 0.12]],
  '4': [[0.44, 0, 0.44, 1, 0, 0.32, 0, 0.26, 0.6, 0.26]],
  '5': [[0.56, 1, 0.04, 1, 0, 0.58, 0.42, 0.58, 0.6, 0.42, 0.6, 0.18, 0.45, 0, 0.15, 0, 0, 0.16]],
  '6': [[0.56, 0.88, 0.44, 1, 0.16, 1, 0, 0.84, 0, 0.16, 0.15, 0, 0.45, 0, 0.6, 0.16, 0.6, 0.4, 0.45, 0.55, 0.15, 0.55, 0, 0.42]],
  '7': [[0, 1, 0.6, 1, 0.6, 0.86, 0.22, 0]],
  '8': [
    [0.15, 0.53, 0.03, 0.66, 0.03, 0.86, 0.16, 1, 0.44, 1, 0.57, 0.86, 0.57, 0.66, 0.45, 0.53, 0.15, 0.53],
    [0.15, 0.53, 0, 0.38, 0, 0.15, 0.15, 0, 0.45, 0, 0.6, 0.15, 0.6, 0.38, 0.45, 0.53],
  ],
  '9': [[0.04, 0.12, 0.16, 0, 0.44, 0, 0.6, 0.16, 0.6, 0.84, 0.45, 1, 0.15, 1, 0, 0.84, 0, 0.6, 0.15, 0.45, 0.45, 0.45, 0.6, 0.58]],
  A: [
    [0, 0, 0, 0.72, 0.18, 1, 0.42, 1, 0.6, 0.72, 0.6, 0],
    [0, 0.4, 0.6, 0.4],
  ],
  B: [
    [0, 0.53, 0.42, 0.53, 0.56, 0.66, 0.56, 0.87, 0.42, 1, 0, 1, 0, 0, 0.45, 0, 0.6, 0.14, 0.6, 0.39, 0.42, 0.53],
  ],
  C: [[0.6, 0.18, 0.45, 0, 0.15, 0, 0, 0.18, 0, 0.82, 0.15, 1, 0.45, 1, 0.6, 0.82]],
  D: [[0, 0, 0, 1, 0.4, 1, 0.6, 0.78, 0.6, 0.22, 0.4, 0, 0, 0]],
  E: [
    [0.58, 0, 0, 0, 0, 1, 0.58, 1],
    [0, 0.5, 0.48, 0.5],
  ],
  F: [
    [0, 0, 0, 1, 0.58, 1],
    [0, 0.5, 0.48, 0.5],
  ],
  G: [[0.6, 0.82, 0.45, 1, 0.15, 1, 0, 0.82, 0, 0.18, 0.15, 0, 0.45, 0, 0.6, 0.18, 0.6, 0.48, 0.34, 0.48]],
  H: [
    [0, 0, 0, 1],
    [0.6, 0, 0.6, 1],
    [0, 0.5, 0.6, 0.5],
  ],
  I: [[0.06, 0, 0.06, 1]],
  J: [[0.56, 1, 0.56, 0.18, 0.42, 0, 0.15, 0, 0, 0.17]],
  K: [
    [0, 0, 0, 1],
    [0.6, 1, 0, 0.42],
    [0.2, 0.61, 0.6, 0],
  ],
  L: [[0, 1, 0, 0, 0.56, 0]],
  M: [[0, 0, 0, 1, 0.3, 0.45, 0.6, 1, 0.6, 0]],
  N: [[0, 0, 0, 1, 0.6, 0, 0.6, 1]],
  O: [[0.15, 0, 0, 0.18, 0, 0.82, 0.15, 1, 0.45, 1, 0.6, 0.82, 0.6, 0.18, 0.45, 0, 0.15, 0]],
  P: [[0, 0, 0, 1, 0.44, 1, 0.6, 0.86, 0.6, 0.58, 0.44, 0.44, 0, 0.44]],
  Q: [
    [0.15, 0, 0, 0.18, 0, 0.82, 0.15, 1, 0.45, 1, 0.6, 0.82, 0.6, 0.18, 0.45, 0, 0.15, 0],
    [0.34, 0.3, 0.62, 0],
  ],
  R: [
    [0, 0, 0, 1, 0.44, 1, 0.6, 0.86, 0.6, 0.58, 0.44, 0.44, 0, 0.44],
    [0.28, 0.44, 0.6, 0],
  ],
  S: [[0.6, 0.84, 0.45, 1, 0.15, 1, 0, 0.84, 0, 0.64, 0.14, 0.52, 0.46, 0.48, 0.6, 0.36, 0.6, 0.16, 0.45, 0, 0.15, 0, 0, 0.16]],
  U: [[0, 1, 0, 0.18, 0.15, 0, 0.45, 0, 0.6, 0.18, 0.6, 1]],
  V: [[0, 1, 0.3, 0, 0.6, 1]],
  W: [[0, 1, 0.13, 0, 0.3, 0.58, 0.47, 0, 0.6, 1]],
  Y: [
    [0, 1, 0.3, 0.52, 0.6, 1],
    [0.3, 0.52, 0.3, 0],
  ],
  T: [
    [0, 1, 0.6, 1],
    [0.3, 1, 0.3, 0],
  ],
  X: [
    [0, 0, 0.6, 1],
    [0, 1, 0.6, 0],
  ],
  Z: [[0, 1, 0.6, 1, 0, 0, 0.6, 0]],
};

const ADVANCE = 0.86;
/** I 只有一竖,按等宽排两边会空出一大块。 */
const NARROW_ADVANCE = 0.38;

function advance(letter: string): number {
  return letter === 'I' ? NARROW_ADVANCE : letter === ' ' ? ADVANCE * 0.7 : ADVANCE;
}

/** 向右斜的字:赛车赞助字样几乎都是斜体。 */
const SLANT = 0.2;

/** 这个词缺哪些字母的字形。导出给单测:缺字只会静悄悄地少一个字母。 */
export function missingGlyphs(text: string): string[] {
  return [...text].filter((c) => c !== ' ' && GLYPHS[c] === undefined);
}

/** 笔画的一段占几个数:起点、方向、长度平方、碰得到它的左右下上四条边界。 */
const SEGMENT = 9;

/** `reach` 是笔画边缘(连抗锯齿那半个像素)离中线多远。一块牌子几万个像素,挨着某一笔的没几个:先比框再开方。 */
function segmentsOf(strokes: readonly (readonly number[])[], reach: number): Float64Array {
  const out: number[] = [];
  // 多留一点,框外的点算出来一定是「一点颜色都没有」。
  const spare = reach + 1e-6;
  for (const s of strokes) {
    for (let i = 0; i + 3 < s.length; i += 2) {
      const ax = s[i] ?? 0;
      const ay = s[i + 1] ?? 0;
      const bx = s[i + 2] ?? 0;
      const by = s[i + 3] ?? 0;
      const dx = bx - ax;
      const dy = by - ay;
      out.push(ax, ay, dx, dy, dx * dx + dy * dy || 1, Math.min(ax, bx) - spare, Math.max(ax, bx) + spare, Math.min(ay, by) - spare, Math.max(ay, by) + spare);
    }
  }
  return Float64Array.from(out);
}

/** 到最近一笔中线的距离;比 `reach` 远就不保证是多少。 */
function strokeDistance(px: number, py: number, s: Float64Array): number {
  let best = Infinity;
  for (let i = 0; i < s.length; i += SEGMENT) {
    if (px < (s[i + 5] as number) || px > (s[i + 6] as number) || py < (s[i + 7] as number) || py > (s[i + 8] as number)) continue;
    const ax = s[i] as number;
    const ay = s[i + 1] as number;
    const dx = s[i + 2] as number;
    const dy = s[i + 3] as number;
    const t = Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / (s[i + 4] as number)));
    best = Math.min(best, Math.hypot(px - ax - dx * t, py - ay - dy * t));
  }
  return best;
}

/** 画布上的一块,像素下标,含头不含尾。 */
export interface Patch {
  readonly x0?: number;
  readonly x1?: number;
  readonly y0?: number;
  readonly y1?: number;
}

/** RGBA 画布的一块矩形区域。坐标都是区域内的像素,y 向上(DataTexture 第 0 行在底部)。 */
export class SignCanvas {
  constructor(
    private readonly data: Uint8Array,
    private readonly stride: number,
    private readonly x0: number,
    private readonly y0: number,
    readonly width: number,
    readonly height: number,
  ) {}

  /** 按覆盖率(0..1)把颜色混上去。`cover` 收到的是像素中心;`patch` 以外它必须一处都不给颜色。 */
  fill(colour: Rgb, cover: (x: number, y: number) => number, patch: Patch = {}): void {
    const from = Math.max(0, Math.floor(patch.x0 ?? 0));
    const to = Math.min(this.width, Math.ceil(patch.x1 ?? this.width));
    const top = Math.min(this.height, Math.ceil(patch.y1 ?? this.height));
    for (let y = Math.max(0, Math.floor(patch.y0 ?? 0)); y < top; y++) {
      for (let x = from; x < to; x++) {
        const a = Math.min(1, Math.max(0, cover(x + 0.5, y + 0.5)));
        if (a <= 0) continue;
        const o = ((this.y0 + y) * this.stride + this.x0 + x) * 4;
        for (let c = 0; c < 3; c++) {
          const under = this.data[o + c] ?? 0;
          this.data[o + c] = Math.round(under + ((colour[c] ?? 0) - under) * a);
        }
        this.data[o + 3] = 255;
      }
    }
  }

  /** 一行字。`left`/`base` 是左下角,`size` 是字高(像素)。 */
  text(
    text: string,
    left: number,
    base: number,
    size: number,
    weight: number,
    colour: Rgb,
    slant = SLANT,
  ): void {
    const half = (weight * size) / 2;
    let pen = left;
    for (const letter of text) {
      const x0 = pen;
      pen += advance(letter) * size;
      const strokes = GLYPHS[letter];
      if (strokes === undefined) continue;
      const segments = segmentsOf(strokes, (half + 0.5) / size);
      this.fill(
        colour,
        (x, y) => {
          const gy = (y - base) / size;
          if (gy < -0.2 || gy > 1.2) return 0;
          const gx = (x - x0) / size - gy * slant;
          if (gx < -0.2 || gx > 0.8) return 0;
          return half - strokeDistance(gx, gy, segments) * size + 0.5;
        },
        // 和上面两条判断是同一个框,多留一个像素。
        {
          x0: x0 + (Math.min(-0.2 * slant, 1.2 * slant) - 0.2) * size - 1,
          x1: x0 + (Math.max(-0.2 * slant, 1.2 * slant) + 0.8) * size + 1,
          y0: base - 0.2 * size - 1,
          y1: base + 1.2 * size + 1,
        },
      );
    }
  }
}

export function textWidth(text: string, size: number, slant = SLANT): number {
  let width = 0;
  for (const letter of text) width += advance(letter);
  // 最后一个字母后面不留字距。
  return (width - (ADVANCE - 0.6) + slant) * size;
}
