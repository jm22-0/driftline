import { addMud, type CarMud } from './carMud';
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  DoubleSide,
  Group,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  RepeatWrapping,
  SRGBColorSpace,
} from 'three';
import { clamp } from '../core/mathx';
import { CAR } from '../game/tuning';
import { ARCH_INNER, ARCH_R, type BodyShape, bodyHalfSection, TIRE_WIDTH, VISUAL_WHEEL_R, WHEEL_Y } from './carBody';
import type { CarStyle } from './carStyles';
import { SignCanvas, textWidth } from './signText';

/*
 * 轮胎、轮毂、刹车和轮拱内衬。
 *
 * 轮子局部坐标:轮轴沿 X,外侧朝 +X;角度 a 从 +Y 起转向 +Z,半径 r 处的点是
 * (x, r·cos a, r·sin a)。右侧轮子整个绕 Y 转半圈,不用负缩放。
 */

type WheelStyle = CarStyle['wheel'];
type Rgb = readonly [number, number, number];

const R = VISUAL_WHEEL_R;
const HALF_WIDTH = TIRE_WIDTH / 2;
/** 轮圈外唇半径。 */
const RIM_R = R * 0.765;
/** 辐条梢部插进轮圈的半径。 */
const SPOKE_END = 0.222;
const HUB_R = 0.07;
const DISC_R = 0.196;
/** 盘帽半径:往里是盘帽,往外到 `DISC_R` 是摩擦环。 */
const HAT_R = 0.102;
const CALIPER_ANGLE = 1.05;

/** 攒顶点用:位置、法线、顶点色、uv。 */
class Mold {
  private readonly position: number[] = [];
  private readonly normal: number[] = [];
  private readonly color: number[] = [];
  private readonly uv: number[] = [];
  private readonly index: number[] = [];

  private vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, c: Rgb, u = 0, v = 0): number {
    this.position.push(x, y, z);
    this.normal.push(nx, ny, nz);
    this.color.push(c[0], c[1], c[2]);
    this.uv.push(u, v);
    return this.position.length / 3 - 1;
  }

  /**
   * 绕轮轴车出一段面。`profile` 是 [x, r],沿着走时可见面在「x 增大则朝外」那一侧。
   * `smooth` 时相邻线段共用法线(轮胎);否则每段单独出,台阶的棱是利的。
   */
  lathe(
    profile: readonly (readonly [number, number])[],
    segments: number,
    color: Rgb,
    smooth = false,
    v: readonly number[] = [],
    centre: readonly [number, number] = [0, 0],
  ): void {
    const [cy, cz] = centre;
    const along = profile.slice(1).map((p, i) => {
      const q = profile[i] as readonly [number, number];
      const dx = p[0] - q[0];
      const dr = p[1] - q[1];
      const l = Math.hypot(dx, dr) || 1;
      return [-dr / l, dx / l] as const;
    });
    for (let s = 0; s + 1 < profile.length; s++) {
      const base = this.position.length / 3;
      for (let i = 0; i <= segments; i++) {
        const a = (i / segments) * Math.PI * 2;
        const c = Math.cos(a);
        const t = Math.sin(a);
        for (let k = 0; k < 2; k++) {
          const [x, r] = profile[s + k] as readonly [number, number];
          let [nx, nr] = along[s] as readonly [number, number];
          if (smooth) {
            const other = along[k === 0 ? s - 1 : s + 1];
            if (other !== undefined) {
              const l = Math.hypot(nx + other[0], nr + other[1]) || 1;
              [nx, nr] = [(nx + other[0]) / l, (nr + other[1]) / l];
            }
          }
          this.vertex(x, cy + r * c, cz + r * t, nx, nr * c, nr * t, color, i / segments, v[s + k] ?? 0);
        }
      }
      for (let i = 0; i < segments; i++) {
        const a = base + i * 2;
        this.index.push(a, a + 2, a + 1, a + 2, a + 3, a + 1);
      }
    }
  }

  /** 平面四边形,法线按绕序算;`outward` 给出大致朝向,反了就翻。 */
  quad(p: readonly (readonly [number, number, number])[], color: Rgb, outward: readonly [number, number, number]): void {
    const [a, b, c, d] = p as [[number, number, number], [number, number, number], [number, number, number], [number, number, number]];
    const ux = c[0] - a[0];
    const uy = c[1] - a[1];
    const uz = c[2] - a[2];
    const vx = d[0] - b[0];
    const vy = d[1] - b[1];
    const vz = d[2] - b[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const flip = nx * outward[0] + ny * outward[1] + nz * outward[2] < 0;
    const l = (flip ? -1 : 1) * (Math.hypot(nx, ny, nz) || 1);
    nx /= l;
    ny /= l;
    nz /= l;
    const ids = [a, b, c, d].map((q) => this.vertex(q[0], q[1], q[2], nx, ny, nz, color));
    const [i0, i1, i2, i3] = ids as [number, number, number, number];
    if (flip) this.index.push(i0, i2, i1, i0, i3, i2);
    else this.index.push(i0, i1, i2, i0, i2, i3);
  }

  build(attributes: { color?: boolean; uv?: boolean }): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.position), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.normal), 3));
    if (attributes.color) g.setAttribute('color', new BufferAttribute(new Float32Array(this.color), 3));
    if (attributes.uv) g.setAttribute('uv', new BufferAttribute(new Float32Array(this.uv), 2));
    g.setIndex(this.index);
    return g;
  }
}

const WHITE: Rgb = [1, 1, 1];
const scaled = (c: Rgb, k: number): Rgb => [c[0] * k, c[1] * k, c[2] * k];

/** 胎侧两段在贴图 v 上各占的比例。 */
const WALL_V = 0.2;
const WALL_IN = 0.24;
const WALL_OUT = 0.305;

/** 轮胎:带轮缘保护圈、鼓胎侧和圆胎肩的截面。 */
function createTireGeometry(): BufferGeometry {
  const w = HALF_WIDTH;
  // [x, r, v],只写内侧一半,外侧镜像。
  const half: readonly (readonly [number, number, number])[] = [
    [-w + 0.016, WALL_IN, 0],
    [-w + 0.004, 0.251, 0.04],
    [-w - 0.003, 0.257, 0.06],
    [-w + 0.003, 0.264, 0.075],
    [-w - 0.001, 0.284, 0.136],
    [-w + 0.002, 0.297, 0.175],
    [-w + 0.008, WALL_OUT, WALL_V],
    [-w + 0.018, R - 0.007, 0.25],
    [-w + 0.034, R, 0.3],
  ];
  const full = [...half, ...[...half].reverse().map(([x, r, v]) => [-x, r, 1 - v] as const)];
  const mold = new Mold();
  mold.lathe(
    full.map(([x, r]) => [x, r] as const),
    64,
    WHITE,
    true,
    full.map((p) => p[2]),
  );
  return mold.build({ uv: true });
}

const TIRE_TEX_W = 3072;
const TIRE_TEX_H = 512;
const RUBBER: Rgb = [40, 40, 42];
/** 胎面跑过,磨得比胎侧发灰;沟底照不到光。 */
const SCRUBBED: Rgb = [54, 53, 52];
const GROOVE: Rgb = [16, 16, 17];
/** 厂里印的白字,不会是纯白。 */
const LETTERS: Rgb = [196, 195, 188];

/**
 * 轮胎的颜色图和凹凸图:x 绕一圈,y 沿剖面,内外两半对称。
 * 两面胎侧的字分别按各自外面看过去的方向排,不然有一面是镜像字。
 */
function tirePixels(): { readonly color: Uint8Array; readonly bump: Uint8Array } {
  const color = new Uint8Array(TIRE_TEX_W * TIRE_TEX_H * 4);
  const bump = new Uint8Array(TIRE_TEX_W * TIRE_TEX_H * 4);
  const wall = Math.round(WALL_V * TIRE_TEX_H);
  const rowAt = (r: number): number => ((r - WALL_IN) / (WALL_OUT - WALL_IN)) * wall;

  // 一面胎侧先单独画好,再正反各贴一次。
  const side = new Uint8Array(TIRE_TEX_W * wall * 4);
  const relief = new Uint8Array(TIRE_TEX_W * wall * 4);
  const paint = new SignCanvas(side, TIRE_TEX_W, 0, 0, TIRE_TEX_W, wall);
  const mold = new SignCanvas(relief, TIRE_TEX_W, 0, 0, TIRE_TEX_W, wall);
  paint.fill(RUBBER, () => 1);
  mold.fill([120, 120, 120], () => 1);
  for (const r of [0.2615, 0.2965]) mold.fill([190, 190, 190], (_, y) => 2 - Math.abs(y - rowAt(r)), { y0: rowAt(r) - 4, y1: rowAt(r) + 4 });
  const big = rowAt(0.291) - rowAt(0.267);
  const small = big * 0.36;
  for (const turn of [0, TIRE_TEX_W / 2]) {
    const width = textWidth('DRIFTLINE', big, 0);
    for (const [canvas, ink] of [[paint, LETTERS], [mold, [210, 210, 210]]] as const) canvas.text('DRIFTLINE', turn + 60, rowAt(0.267), big, 0.19, ink, 0);
    // 规格和旋向只是同色的凸字,凑近才看得见。
    const start = turn + 60 + width + 150;
    mold.text('265/35 R18 97Y', start, rowAt(0.28), small, 0.15, [215, 215, 215], 0);
    mold.text('SPORT CUP', start, rowAt(0.268), small, 0.15, [215, 215, 215], 0);
  }

  // 沿胎宽 t = 0..1(中线到胎肩)的半热熔花纹:两条主沟,中间一圈实心,外面是斜着甩出去的刀槽。
  const cuts = 44;
  const tread = (u: number, t: number, flip: number): number => {
    for (const g of [0.2, 0.56]) if (Math.abs(t - g) < 0.035) return 1;
    const phase = (u * cuts + flip) % 1;
    const at = (start: number, slope: number, from: number, to: number, width: number): boolean => {
      if (t < from || t > to) return false;
      const d = Math.abs((((phase - start - (t - from) * slope) % 1) + 1.5) % 1 - 0.5);
      // 刀槽两头收尖。
      const k = (t - from) / (to - from);
      return d < width * Math.min(1, 6 * k, 6 * (1 - k));
    };
    return at(0.1, 1.1, 0.26, 0.74, 0.055) || at(0.6, 0.5, 0.64, 1.3, 0.06) ? 1 : 0;
  };
  for (let y = 0; y < TIRE_TEX_H; y++) {
    const v = (y + 0.5) / TIRE_TEX_H;
    const inner = v < 0.5;
    const row = inner ? y : TIRE_TEX_H - 1 - y;
    const t = (0.5 - Math.min(v, 1 - v)) / 0.2;
    for (let x = 0; x < TIRE_TEX_W; x++) {
      const o = (y * TIRE_TEX_W + x) * 4;
      if (row < wall) {
        const from = (row * TIRE_TEX_W + (inner ? x : TIRE_TEX_W - 1 - x)) * 4;
        for (let c = 0; c < 4; c++) {
          color[o + c] = side[from + c] as number;
          bump[o + c] = relief[from + c] as number;
        }
        continue;
      }
      const cut = tread((x + 0.5) / TIRE_TEX_W, t, inner ? 0 : 0.5);
      // 胎肩往胎侧过渡,磨痕慢慢没了。
      const worn = clamp((1.45 - t) / 0.3, 0, 1);
      for (let c = 0; c < 3; c++) {
        const base = (RUBBER[c] as number) + ((SCRUBBED[c] as number) - (RUBBER[c] as number)) * worn;
        color[o + c] = cut > 0 ? (GROOVE[c] as number) : base;
        bump[o + c] = cut > 0 ? 0 : 120;
      }
      color[o + 3] = bump[o + 3] = 255;
    }
  }
  return { color, bump };
}

const DISC_TEX = 256;

/** 刹车盘面(正投影):磨亮的摩擦环带细车纹和两圈钻孔,里面是深色盘帽。 */
function discPixels(): Uint8Array {
  const data = new Uint8Array(DISC_TEX * DISC_TEX * 4);
  const hat = HAT_R / DISC_R;
  for (let y = 0; y < DISC_TEX; y++) {
    for (let x = 0; x < DISC_TEX; x++) {
      const px = ((x + 0.5) / DISC_TEX) * 2 - 1;
      const py = ((y + 0.5) / DISC_TEX) * 2 - 1;
      const r = Math.hypot(px, py);
      let lum: number;
      if (r <= hat + 0.02) lum = r > hat - 0.04 ? 40 : 75;
      else {
        lum = 205 + Math.round(20 * Math.sin(r * 190) + 14 * Math.sin(r * 67));
        const a = Math.atan2(py, px) / (Math.PI * 2);
        for (const [ring, shift] of [[0.68, 0], [0.84, 0.5]] as const) {
          const k = a * 18 + shift + r * 2;
          const da = (k - Math.round(k)) / 18;
          if (Math.hypot(da * Math.PI * 2 * r, r - ring) < 0.032) lum = 25;
        }
      }
      const o = (y * DISC_TEX + x) * 4;
      data[o] = lum;
      data[o + 1] = lum;
      data[o + 2] = lum;
      data[o + 3] = 255;
    }
  }
  return data;
}

const RING_TEX = 64;

function ringPixels(): Uint8Array {
  const data = new Uint8Array(RING_TEX * RING_TEX * 4);
  for (let i = 0; i < RING_TEX * RING_TEX; i++) {
    const r = Math.hypot((((i % RING_TEX) + 0.5) / RING_TEX) * 2 - 1, ((Math.floor(i / RING_TEX) + 0.5) / RING_TEX) * 2 - 1);
    // 摩擦环中段最热,往盘帽和外沿两边散。
    const inner = HAT_R / DISC_R;
    const t = clamp((r - inner) / (1 - inner), 0, 1);
    data.fill(Math.round(255 * Math.min(1, Math.sin(Math.PI * Math.min(1, t * 0.86 + 0.07)) * 1.25)), i * 4, i * 4 + 3);
    data[i * 4 + 3] = 255;
  }
  return data;
}

/** 铸铁的颜色跟着温度走:暗红 → 橙 → 发黄。 */
function glowDisc(material: MeshStandardMaterial, level: number): void {
  const t = clamp(level, 0, 1);
  material.emissive.setRGB(4.5 * t * t, 0.95 * t ** 3, 0.1 * t ** 5);
}

/** 刹车盘:摩擦环加凸起的盘帽。uv 是沿轮轴方向的正投影。 */
function createDiscGeometry(): BufferGeometry {
  const mold = new Mold();
  mold.lathe(
    [
      [-0.036, DISC_R],
      [-0.008, DISC_R],
      [-0.006, DISC_R - 0.003],
      [-0.006, HAT_R],
      [0.018, HAT_R - 0.008],
      [0.022, 0.05],
      [0.022, 0.001],
    ],
    48,
    WHITE,
  );
  const g = mold.build({ uv: true });
  const position = g.getAttribute('position');
  const uv = g.getAttribute('uv');
  for (let i = 0; i < position.count; i++) {
    uv.setXY(i, 0.5 + position.getZ(i) / (2 * DISC_R), 0.5 + position.getY(i) / (2 * DISC_R));
  }
  return g;
}

/** 卡钳:抱着盘外缘的一段弧形体,中心在角度 0(正上方)。 */
function createCaliperGeometry(): BufferGeometry {
  const mold = new Mold();
  // 截面 [x, r],绕一圈闭合;外侧面中间起一道台。
  const section: readonly (readonly [number, number])[] = [
    [-0.048, 0.142],
    [-0.052, 0.195],
    [-0.034, 0.21],
    [0.01, 0.211],
    [0.024, 0.202],
    [0.026, 0.178],
    [0.018, 0.17],
    [0.018, 0.15],
    [0.01, 0.142],
  ];
  const span = 0.55;
  const steps = 10;
  const at = (i: number, k: number): [number, number, number] => {
    const t = (i / steps) * 2 - 1;
    const a = t * span;
    const [x, r] = section[k % section.length] as readonly [number, number];
    // 两头收薄、收窄,侧看是腰子形而不是切下来的一段环。
    const taper = 1 - 0.35 * t ** 6;
    const rr = 0.176 + (r - 0.176) * taper;
    return [x * (1 - 0.15 * t ** 6), rr * Math.cos(a), rr * Math.sin(a)];
  };
  for (let i = 0; i < steps; i++) {
    const a = (((i + 0.5) / steps) * 2 - 1) * span;
    for (let k = 0; k < section.length; k++) {
      const [x0, r0] = section[k] as readonly [number, number];
      const [x1, r1] = section[(k + 1) % section.length] as readonly [number, number];
      const nx = r0 - r1;
      const nr = x1 - x0;
      mold.quad([at(i, k), at(i + 1, k), at(i + 1, k + 1), at(i, k + 1)], WHITE, [nx, nr * Math.cos(a), nr * Math.sin(a)]);
    }
  }
  for (const [i, sign] of [[0, -1], [steps, 1]] as const) {
    const a = sign * span;
    const out = [0, -Math.sin(a) * sign, Math.cos(a) * sign] as const;
    for (let k = 1; k + 2 < section.length; k += 2) mold.quad([at(i, 0), at(i, k), at(i, k + 1), at(i, k + 2)], WHITE, out);
  }
  // 两颗固定销。
  for (const a of [-0.3, 0.3]) {
    mold.lathe([[0.024, 0.009], [0.032, 0.007], [0.032, 0.001]], 8, WHITE, false, [], [0.19 * Math.cos(a), 0.19 * Math.sin(a)]);
  }
  return mold.build({});
}

/** 一根辐条:俯看轮面从 [r, a] 到 [r, a],`width` 是根部和梢部的半宽。 */
interface Spoke {
  readonly from: readonly [number, number];
  readonly to: readonly [number, number];
  readonly width: readonly [number, number];
  /** 叠在别的辐条下面时往里沉一点,免得两张面打架。 */
  readonly sink?: number;
}

/** 每种轮毂的造型参数:碗深(根部和梢部的 x)和辐条排布。 */
interface Design {
  readonly hubX: number;
  readonly endX: number;
  readonly spokes: readonly Spoke[];
}

const around = (n: number, make: (a: number) => Spoke[]): Spoke[] =>
  Array.from({ length: n }, (_, i) => make((i / n) * Math.PI * 2)).flat();

const DESIGNS: Readonly<Record<WheelStyle['kind'], Design>> = {
  // 五组细双辐,根部分开、往外略张。
  twin: {
    hubX: 0.048,
    endX: 0.096,
    spokes: around(5, (a) =>
      [-1, 1].map((s) => ({ from: [0.05, a + s * 0.23], to: [SPOKE_END, a + s * 0.135], width: [0.0085, 0.0095] })),
    ),
  },
  // 砂石路用的小孔厚圈:十二根粗短辐,中间几乎是一块整盘,石头不容易卡进去。
  gravel: {
    hubX: 0.034,
    endX: 0.05,
    spokes: around(12, (a) => [{ from: [0.05, a], to: [SPOKE_END, a], width: [0.0125, 0.0185] }]),
  },
  // 十根直辐,碗深。
  ten: {
    hubX: 0.038,
    endX: 0.097,
    spokes: around(10, (a) => [{ from: [0.055, a], to: [SPOKE_END, a], width: [0.0085, 0.0115] }]),
  },
  // 五根宽辐,从根到梢收窄。
  five: {
    hubX: 0.043,
    endX: 0.096,
    spokes: around(5, (a) => [{ from: [0.04, a], to: [SPOKE_END, a], width: [0.029, 0.018] }]),
  },
  // Y 形:一根主干分两叉。
  y: {
    hubX: 0.04,
    endX: 0.097,
    spokes: around(5, (a) => [
      { from: [0.045, a], to: [0.125, a], width: [0.021, 0.015] },
      ...[-1, 1].map((s) => ({
        from: [0.108, a] as const,
        to: [SPOKE_END, a + s * 0.33] as const,
        width: [0.01, 0.0095] as const,
        sink: 0.0012 * (s + 2),
      })),
    ]),
  },
  // 细 Y 辐七根:主干短,分叉张得开,梢部两两挨近,是锻造轻量圈的样子。
  fork: {
    hubX: 0.036,
    endX: 0.098,
    spokes: around(7, (a) => [
      { from: [0.045, a], to: [0.112, a], width: [0.0135, 0.0115] },
      ...[-1, 1].map((s) => ({
        from: [0.1, a] as const,
        to: [SPOKE_END, a + s * 0.27] as const,
        width: [0.0085, 0.008] as const,
        sink: 0.0012 * (s + 2),
      })),
    ]),
  },
  // 网格:两组反向斜辐交叉,面平、外唇深。
  mesh: {
    hubX: 0.054,
    endX: 0.07,
    spokes: around(10, (a) =>
      [-1, 1].map((s) => ({
        from: [0.058, a],
        to: [SPOKE_END, a + s * 0.46],
        width: [0.0058, 0.0058],
        sink: s > 0 ? 0 : 0.004,
      })),
    ),
  },
  // 五组宽双辐,中间一道横梁,围出长孔。
  austin: {
    hubX: 0.05,
    endX: 0.094,
    spokes: around(5, (a) => [
      ...[-1, 1].map((s) => ({ from: [0.048, a + s * 0.33] as const, to: [SPOKE_END, a + s * 0.14] as const, width: [0.0125, 0.0125] as const })),
      { from: [0.168, a - 0.14], to: [0.168, a + 0.14], width: [0.011, 0.011], sink: 0.004 },
    ]),
  },
};

/** 辐条截面:[横向(半宽的倍数), 往里多深]。中间起脊、两边倒角。 */
const SECTION: readonly (readonly [number, number])[] = [
  [-0.62, 0.036],
  [-1, 0.009],
  [-0.66, 0],
  [0, -0.0045],
  [0.66, 0],
  [1, 0.009],
  [0.62, 0.036],
];

function addSpoke(mold: Mold, design: Design, spoke: Spoke, color: Rgb, face: Rgb, stations: number): void {
  const [r0, a0] = spoke.from;
  const [r1, a1] = spoke.to;
  const y0 = r0 * Math.cos(a0);
  const z0 = r0 * Math.sin(a0);
  const dy = r1 * Math.cos(a1) - y0;
  const dz = r1 * Math.sin(a1) - z0;
  const length = Math.hypot(dy, dz);
  // 横向(垂直于辐条走向,在轮面里)。
  const sy = -dz / length;
  const sz = dy / length;
  const point = (i: number, k: number): [number, number, number] => {
    const s = i / stations;
    const y = y0 + dy * s;
    const z = z0 + dz * s;
    const t = Math.min(1, Math.max(0, (Math.hypot(y, z) - HUB_R) / (SPOKE_END - HUB_R)));
    const x = design.hubX + (design.endX - design.hubX) * t ** 1.6 - (spoke.sink ?? 0);
    const [w0, w1] = spoke.width;
    // 两头外扩,和轮毂、轮圈圆滑接上。
    const half = (w0 + (w1 - w0) * s) * (1 + 0.55 * (1 - s) ** 4 + 0.65 * s ** 5);
    const [across, depth] = SECTION[k % SECTION.length] as readonly [number, number];
    return [x - depth, y + sy * half * across, z + sz * half * across];
  };
  for (let i = 0; i < stations; i++) {
    for (let k = 0; k < SECTION.length; k++) {
      const [c0, d0] = SECTION[k] as readonly [number, number];
      const [c1, d1] = SECTION[(k + 1) % SECTION.length] as readonly [number, number];
      // 截面外法线:[横向, x]。
      const across = d1 - d0;
      const out = (c1 - c0) * spoke.width[0];
      const front = d0 <= 0.001 && d1 <= 0.001;
      mold.quad([point(i, k), point(i + 1, k), point(i + 1, k + 1), point(i, k + 1)], front ? face : color, [
        out,
        sy * across,
        sz * across,
      ]);
    }
  }
}

/** 轮圈(外唇台阶 + 深筒)、辐条、轮毂、中心盖和螺栓,合成一个网格,靠顶点色分件。 */
function createRimGeometry(style: WheelStyle): BufferGeometry {
  const design = DESIGNS[style.kind];
  const { color, face } = style;
  const mold = new Mold();
  const lipX = HALF_WIDTH - 0.004;
  // 外唇:最外沿一圈、一道台阶,再落到辐条梢部。
  mold.lathe(
    [
      [lipX - 0.014, RIM_R + 0.003],
      [lipX, RIM_R + 0.002],
      [lipX + 0.002, RIM_R - 0.004],
      [lipX - 0.002, RIM_R - 0.01],
      [lipX - 0.011, RIM_R - 0.012],
      [lipX - 0.011, RIM_R - 0.019],
      [design.endX + 0.002, RIM_R - 0.026],
    ],
    48,
    face,
  );
  // 深筒:内壁压暗,辐条之间看进去才有纵深。
  mold.lathe(
    [
      [design.endX + 0.002, RIM_R - 0.026],
      [design.endX - 0.028, RIM_R - 0.029],
    ],
    48,
    scaled(color, 0.7),
  );
  mold.lathe(
    [
      [design.endX - 0.028, RIM_R - 0.029],
      [-HALF_WIDTH + 0.012, RIM_R - 0.031],
    ],
    48,
    scaled(color, 0.22),
  );
  // 侧面压暗一档:单色轮毂在平光下也分得出正面和厚度。
  const flank = scaled(color, 0.6);
  // 网格轮辐又细又多,分段少一点,不然一台车的三角形超预算。
  const stations = style.kind === 'mesh' ? 4 : 6;
  for (const spoke of design.spokes) addSpoke(mold, design, spoke, flank, face, stations);

  const x = design.hubX;
  mold.lathe(
    [
      [x - 0.034, HUB_R + 0.008],
      [x - 0.006, HUB_R + 0.003],
      [x + 0.005, HUB_R - 0.007],
      [x + 0.006, 0.001],
    ],
    30,
    color,
  );
  const dark: Rgb = [0.05, 0.05, 0.055];
  if (style.centerLock === true) {
    mold.lathe([[x + 0.004, 0.05], [x + 0.014, 0.046], [x + 0.014, 0.037]], 30, dark);
    // 中央锁止螺母:六角。
    mold.lathe([[x + 0.006, 0.036], [x + 0.03, 0.034], [x + 0.034, 0.028], [x + 0.034, 0.019]], 6, [0.32, 0.32, 0.34]);
    mold.lathe([[x + 0.034, 0.019], [x + 0.024, 0.016], [x + 0.024, 0.001]], 18, dark);
  } else {
    mold.lathe([[x + 0.004, 0.029], [x + 0.015, 0.027], [x + 0.018, 0.022]], 20, face);
    mold.lathe([[x + 0.018, 0.022], [x + 0.02, 0.012], [x + 0.02, 0.001]], 20, dark);
    for (let i = 0; i < 5; i++) {
      const a = ((i + 0.5) / 5) * Math.PI * 2;
      const at: [number, number] = [0.047 * Math.cos(a), 0.047 * Math.sin(a)];
      // 沉孔一圈黑,中间是六角螺栓头。
      mold.lathe([[x + 0.0066, 0.0135], [x + 0.0068, 0.008]], 10, scaled(dark, 0.3), false, [], at);
      mold.lathe([[x + 0.006, 0.0085], [x + 0.017, 0.0075], [x + 0.018, 0.001]], 6, [0.35, 0.35, 0.37], false, [], at);
    }
  }
  if (style.kind === 'mesh') {
    // 三片式轮毂拼合处的一圈小螺栓。
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * Math.PI * 2;
      const r = RIM_R - 0.02;
      mold.lathe([[lipX - 0.014, 0.0052], [lipX - 0.006, 0.0042], [lipX - 0.006, 0.0005]], 6, [0.34, 0.34, 0.36], false, [], [r * Math.cos(a), r * Math.sin(a)]);
    }
  }
  return mold.build({ color: true });
}

/** 车壳在截面 z、高度 y 处最靠外的半宽。 */
export function skinAt(shape: BodyShape, z: number, y: number): number {
  const section = bodyHalfSection(shape, z);
  let x = 0;
  for (let i = 1; i < section.length; i++) {
    const a = section[i - 1];
    const b = section[i];
    if (a === undefined || b === undefined || (a.y - y) * (b.y - y) > 0 || a.y === b.y) continue;
    x = Math.max(x, a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y));
  }
  return x;
}

/**
 * 轮拱内衬:每个轮子一个半圆筒加一面内墙,四个并成一个网格。外缘逐点缩在车壳里,
 * 车壳下半往里收的地方不然会戳出一排黑刺。
 * 不受光:受光的黑塑料在掠射角上反天空,轮胎周围是一圈蓝色亮片。
 */
function createArchLinerGeometry(shape: BodyShape, back = false): BufferGeometry {
  const r = ARCH_R + (back ? 0.01 : 0.004);
  const steps = 24;
  const positions: number[] = [];
  const index: number[] = [];
  // 从水平线再往下延一点,接住门槛。
  const from = -0.5;
  for (const centre of back ? [CAR.wheelBase / 2] : [CAR.wheelBase / 2, -CAR.wheelBase / 2]) {
    for (const sign of [-1, 1]) {
      const base = positions.length / 3;
      for (let i = 0; i <= steps; i++) {
        const a = from + (Math.PI - 2 * from) * (i / steps);
        const y = WHEEL_Y + Math.sin(a) * r;
        const z = centre + Math.cos(a) * r;
        const outer = Math.max(ARCH_INNER, Math.min(CAR.bodyWidth / 2 - 0.012, skinAt(shape, z, y) - 0.012));
        positions.push(sign * ARCH_INNER, y, z, sign * outer, y, z);
      }
      for (let i = 0; i < steps; i++) {
        const a = base + i * 2;
        index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
      if (back) continue;
      const hub = positions.length / 3;
      positions.push(sign * ARCH_INNER, WHEEL_Y, centre);
      for (let i = 0; i < steps; i++) index.push(hub, base + i * 2, base + i * 2 + 2);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

/** 前轮拱内衬朝车头的那一面:保险杠掉了才看得见,是一块受光的黑塑料。 */
export function createArchBacks(shape: BodyShape): Mesh {
  return new Mesh(createArchLinerGeometry(shape, true), new MeshStandardMaterial({ color: 0x2b2d30, roughness: 0.85, side: DoubleSide }));
}

export function createArchLiners(shape: BodyShape): Mesh {
  const mesh = new Mesh(createArchLinerGeometry(shape), new MeshBasicMaterial({ color: new Color(0.004, 0.004, 0.0045), side: DoubleSide }));
  mesh.userData['damage'] = 'fixed';
  return mesh;
}

interface WheelGeometry {
  readonly tire: BufferGeometry;
  readonly rim: BufferGeometry;
  readonly disc: BufferGeometry;
  readonly caliper: BufferGeometry;
}

/** 按车型缓存的母版;拿到的是拷贝,每辆车单独释放(和车壳一样)。 */
const masters = new WeakMap<WheelStyle, WheelGeometry>();
let pixels: { readonly tire: ReturnType<typeof tirePixels>; readonly disc: Uint8Array } | undefined;

function wheelGeometry(style: WheelStyle): WheelGeometry {
  let m = masters.get(style);
  if (m === undefined) {
    m = { tire: createTireGeometry(), rim: createRimGeometry(style), disc: createDiscGeometry(), caliper: createCaliperGeometry() };
    masters.set(style, m);
  }
  return { tire: m.tire.clone(), rim: m.rim.clone(), disc: m.disc.clone(), caliper: m.caliper.clone() };
}

function mipped(data: Uint8Array, width: number, height: number): DataTexture {
  const t = new DataTexture(data, width, height);
  t.generateMipmaps = true;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  // 胎侧和盘面大多是斜着看的,没有各向异性字会糊成一圈灰。
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

/** 一个车轮的两级节点:外层管转向(绕车身 Y),内层管滚转(绕轮轴 X)。 */
interface WheelNode {
  readonly steer: Group;
  readonly roll: Group;
  /** 完好时在车身坐标的前后位置。 */
  readonly home: number;
}

export interface Wheels {
  readonly nodes: readonly WheelNode[];
  /** 刹车盘烧红的程度 0..1。后轮分到的制动力少,红得也浅。 */
  setBrakeGlow(level: number): void;
}

/** 四个轮子共用同一份几何与材质。 */
export function createWheels(parent: Group, style: WheelStyle, mud: CarMud | null = null): Wheels {
  const geometry = wheelGeometry(style);
  pixels ??= { tire: tirePixels(), disc: discPixels() };

  const tireTex = mipped(pixels.tire.color, TIRE_TEX_W, TIRE_TEX_H);
  tireTex.colorSpace = SRGBColorSpace;
  const tireBump = mipped(pixels.tire.bump, TIRE_TEX_W, TIRE_TEX_H);
  for (const t of [tireTex, tireBump]) t.wrapS = RepeatWrapping;
  const discTex = mipped(pixels.disc, DISC_TEX, DISC_TEX);
  discTex.colorSpace = SRGBColorSpace;
  const tire = new MeshStandardMaterial({
    map: tireTex,
    bumpMap: tireBump,
    bumpScale: 2,
    roughness: 0.82,
    metalness: 0,
  });
  /*
   * 轮辋不给高 metalness:强 IBL 下高金属度轮辋会反射整片天空、烧成一块白饼
   * (这个坑踩过三次)。真铝合金轮毂有涂层,漫反射占大头。
   */
  const rim = new MeshStandardMaterial({ vertexColors: true, roughness: 0.32, metalness: 0.72 });
  const disc = new MeshStandardMaterial({ color: new Color(0.42, 0.41, 0.4), map: discTex, roughness: 0.42, metalness: 0.75 });
  // 碳陶盘是暗灰的,也没有铸铁那么亮。
  if (style.ceramic === true) {
    disc.color.multiplyScalar(0.3);
    disc.metalness = 0.3;
  }
  // 只有摩擦环会红,中间的盘帽不会。
  const ringTex = mipped(ringPixels(), RING_TEX, RING_TEX);
  disc.emissiveMap = ringTex;
  disc.emissive.setRGB(0, 0, 0);
  const rearDisc = disc.clone();
  const caliper = new MeshStandardMaterial({ color: new Color(...style.caliper), roughness: 0.35, metalness: 0.25 });

  if (mud !== null) for (const material of [tire, rim]) addMud(material, mud, 'wheel');

  const halfBase = CAR.wheelBase / 2;
  const halfTrack = CAR.trackWidth / 2;
  // 顺序必须与 vehicle.ts 的 wheels 数组一致:前右、前左、后右、后左。
  // +X 是车左,所以「右」在 −X;这里沿用原实现的符号(物理侧已验证过)。
  const layout: readonly (readonly [number, number])[] = [
    [halfTrack, halfBase],
    [-halfTrack, halfBase],
    [halfTrack, -halfBase],
    [-halfTrack, -halfBase],
  ];

  const nodes: WheelNode[] = [];
  for (const [x, z] of layout) {
    const turn = x > 0 ? 0 : Math.PI;
    const steer = new Group();
    steer.name = 'craft-wheel';
    steer.position.set(x, 0, z);

    const roll = new Group();
    const tireMesh = new Mesh(geometry.tire, tire);
    const rimMesh = new Mesh(geometry.rim, rim);
    const discMesh = new Mesh(geometry.disc, z > 0 ? disc : rearDisc);
    for (const mesh of [rimMesh, discMesh]) mesh.rotation.y = turn;
    for (const mesh of [tireMesh, rimMesh]) mesh.castShadow = true;
    for (const mesh of [tireMesh, rimMesh, discMesh]) mesh.receiveShadow = true;
    roll.add(tireMesh, rimMesh, discMesh);
    steer.add(roll);

    // 卡钳跟着转向、不跟着滚,在盘的朝车身中部那一侧靠上。
    const caliperMesh = new Mesh(geometry.caliper, caliper);
    caliperMesh.rotation.set(-Math.sign(z) * CALIPER_ANGLE, turn, 0);
    caliperMesh.receiveShadow = true;
    steer.add(caliperMesh);

    parent.add(steer);
    nodes.push({ steer, roll, home: z });
  }
  return {
    nodes,
    setBrakeGlow(level): void {
      glowDisc(disc, level);
      glowDisc(rearDisc, level * 0.62);
    },
  };
}
