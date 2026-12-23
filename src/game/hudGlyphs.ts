/**
 * 仪表数字:每个字是一条描边路径。
 *
 * 系统字体在不同机器上宽窄不一,而且没有赛车转播那种方正的宽体;引字体文件又是一个
 * 二进制素材。几条圆角折线就够画出 0~9,还天然等宽 —— 数字跳动时不会左右晃。
 */

const NS = 'http://www.w3.org/2000/svg';

/** 字身 19 × 16,基线在 y = 16。 */
const HEIGHT = 16;
const STROKE = 2.5;
const GAP = 5.5;

interface Glyph {
  readonly d: string;
  readonly width: number;
}

const LOOP = 'M4,0 H15 Q19,0 19,4 V12 Q19,16 15,16 H4 Q0,16 0,12 V4 Q0,0 4,0 Z';

const GLYPHS: Readonly<Record<string, Glyph>> = {
  '0': { d: LOOP, width: 19 },
  '1': { d: 'M6,0 H11 V16', width: 19 },
  '2': { d: 'M0,0 H15 Q19,0 19,4 Q19,8 15,8 H4 Q0,8 0,12 V16 H19', width: 19 },
  '3': { d: 'M0,0 H15 Q19,0 19,4 Q19,8 15,8 H5 M15,8 Q19,8 19,12 Q19,16 15,16 H0', width: 19 },
  '4': { d: 'M2,0 V7 Q2,11 6,11 H19 M14.5,3 V16', width: 19 },
  '5': { d: 'M19,0 H1 V7 H15 Q19,7 19,11 V12 Q19,16 15,16 H0', width: 19 },
  '6': { d: 'M17,0 H4 Q0,0 0,4 V12 Q0,16 4,16 H15 Q19,16 19,12 V11 Q19,7 15,7 H0', width: 19 },
  '7': { d: 'M0,0 H18 L10,16', width: 19 },
  '8': { d: `${LOOP} M1,8 H18`, width: 19 },
  '9': { d: 'M19,9 H4 Q0,9 0,5 V4 Q0,0 4,0 H15 Q19,0 19,4 V12 Q19,16 15,16 H2', width: 19 },
  R: { d: 'M0,16 V0 H15 Q19,0 19,4 V5 Q19,9 15,9 H0 M12,9 L18,16', width: 19 },
  '-': { d: 'M3,8 H16', width: 19 },
  "'": { d: 'M1.5,-1.5 V4', width: 3 },
  '.': { d: 'M0,16 H3.2', width: 3 },
  ' ': { d: '', width: 19 },
};

export type GlyphAlign = 'start' | 'middle' | 'end';

/** 一行仪表数字。只改动真的变了的那几个字。 */
export class GlyphText {
  readonly element: SVGGElement;

  private readonly slots: SVGPathElement[] = [];
  private readonly inner: SVGGElement;
  private readonly align: GlyphAlign;
  private text = '';
  private shape = '';

  /** `x`/`y` 是这一行的锚点(字顶),`size` 是字高,都用所在 SVG 的单位;`stroke` 按 16 高的字身算。 */
  constructor(x: number, y: number, size: number, align: GlyphAlign, maxChars: number, stroke = STROKE) {
    this.align = align;
    this.element = svg('g', { transform: `translate(${x} ${y}) scale(${size / HEIGHT})` });
    this.inner = svg('g', {
      fill: 'none',
      'stroke-width': String(stroke),
      'stroke-linejoin': 'round',
    });
    this.element.append(this.inner);
    for (let i = 0; i < maxChars; i++) {
      const slot = svg('path', { d: '' });
      this.slots.push(slot);
      this.inner.append(slot);
    }
  }

  set(text: string): void {
    if (text === this.text) {
      return;
    }
    const previous = this.text;
    this.text = text;
    // 读屏和测试读的是这一行,不是路径。
    this.element.setAttribute('aria-label', text);

    // 字宽只分「数字」和「标点」两种,排布没变就不用重写每个字的位置。
    const shape = text.replace(/[^'.]/g, '0');
    const moved = shape !== this.shape;
    this.shape = shape;
    let x = 0;
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      const char = text[i];
      if (slot === undefined) {
        continue;
      }
      if (char === undefined) {
        if (previous[i] !== undefined) {
          slot.setAttribute('d', '');
        }
        continue;
      }
      const glyph = GLYPHS[char] ?? (GLYPHS['-'] as Glyph);
      if (char !== previous[i]) {
        slot.setAttribute('d', glyph.d);
      }
      if (moved) {
        slot.setAttribute('transform', `translate(${x} 0)`);
      }
      x += glyph.width + GAP;
    }
    if (moved) {
      const width = Math.max(0, x - GAP);
      const shift = this.align === 'start' ? 0 : this.align === 'middle' ? -width / 2 : -width;
      this.inner.setAttribute('transform', `translate(${shift} 0)`);
    }
  }
}

/** 造一个 SVG 元素。 */
export function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attributes: Readonly<Record<string, string>> = {},
): SVGElementTagNameMap[K] {
  const element = document.createElementNS(NS, tag);
  for (const name of Object.keys(attributes)) {
    element.setAttribute(name, attributes[name] ?? '');
  }
  return element;
}
