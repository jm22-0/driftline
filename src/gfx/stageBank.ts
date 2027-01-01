import { BufferAttribute, BufferGeometry } from 'three';
import { plantHash } from '../core/hash';
import { clamp, lerp, smoothstep } from '../core/mathx';
import type { Course } from '../game/course';

/*
 * 赛段两边的坎:长草的矮坎、推土机推出来的土坎、从山里劈出来的石坎,沿路一段一段换。
 * 石头、草、观众都问这里「这一处有多高」,不会浮着也不会埋进去。
 */

/** 横截面:离条带外缘多远、多高(米)。三种点数一样,按比例混。 */
type Profile = readonly (readonly [number, number])[];
const LOW: Profile = [[-0.7, -0.08], [-0.25, 0.06], [0.15, 0.2], [0.5, 0.36], [0.9, 0.48], [1.35, 0.54], [1.9, 0.54], [2.5, 0.44], [3.2, 0.26], [4, 0.04], [5, -0.2], [6, -0.5]];
const CUT: Profile = [[-0.5, -0.08], [-0.12, 0.14], [0.14, 0.42], [0.34, 0.72], [0.56, 0.94], [0.9, 1.07], [1.5, 1.08], [2.2, 0.94], [3, 0.68], [4, 0.3], [5, -0.05], [6, -0.5]];
const ROCK: Profile = [[-0.45, -0.1], [0, 0.3], [0.14, 0.72], [0.36, 1.1], [0.5, 1.6], [0.86, 1.95], [1.4, 2.1], [2.2, 2], [3.1, 1.6], [4.1, 0.95], [5.2, 0.25], [6.4, -0.5]];
export const BANK_POINTS = LOW.length;

/** 哪儿开始出石坎:越小越多。荒漠是峡谷,火山是熔岩地,林道只偶尔劈一段。 */
const rockFrom = (theme: string): number => (theme === '荒漠' ? 0.5 : theme === '火山' ? 0.56 : 0.68);

const wave = (t: number, side: number, k: number): number => {
  const i = Math.floor(t);
  return lerp(plantHash(i, side, k), plantHash(i + 1, side, k), smoothstep(0, 1, t - i));
};

/** 坎面上的凹凸,−0.5..0.5。`u` 沿路、`v` 沿坎面(米)。 */
function bumps(u: number, v: number, side: number, cell: number, k: number): number {
  const j = Math.floor(v / cell);
  const t = smoothstep(0, 1, v / cell - j);
  return lerp(wave(u / cell, side * 97 + j, k), wave(u / cell, side * 97 + j + 1, k), t) - 0.5;
}

export class Banks {
  readonly rock: readonly [Float32Array, Float32Array];
  private readonly low: readonly [Float32Array, Float32Array];
  private readonly tall: readonly [Float32Array, Float32Array];

  constructor(
    private readonly course: Course,
    theme: string,
  ) {
    const n = course.layout.samples.length;
    const from = rockFrom(theme);
    // 起终点接得上:最后六十米慢慢变回第 0 行的样子。
    const closed = (f: (row: number) => number): Float32Array =>
      Float32Array.from({ length: n }, (_, row) => lerp(f(row), f(0), smoothstep(n - 20, n, row)));
    const pair = (f: (row: number, side: number) => number): readonly [Float32Array, Float32Array] => [closed((r) => f(r, -1)), closed((r) => f(r, 1))];
    const rock = (row: number, side: number): number => smoothstep(from, from + 0.1, 0.7 * wave(row / 34, side, 421) + 0.3 * wave(row / 11, side, 422));
    this.rock = pair(rock);
    this.low = pair((row, side) => smoothstep(0.42, 0.6, wave(row / 27 + 5, side, 423)) * (1 - rock(row, side)));
    this.tall = pair((row, side) => 0.72 + 0.4 * wave(row / 17, side, 424) + 0.22 * wave(row / 5, side, 425));
  }

  /** 第 `row` 行(可以带小数)第 `j` 个点:离外缘多远、比路边高多少,凹凸还没算。 */
  private point(row: number, s: 0 | 1, j: number, out: [number, number]): void {
    const n = this.rock[s].length;
    const a = Math.floor(row) % n;
    const b = (a + 1) % n;
    const t = row - Math.floor(row);
    const rock = lerp(this.rock[s][a] ?? 0, this.rock[s][b] ?? 0, t);
    const low = lerp(this.low[s][a] ?? 0, this.low[s][b] ?? 0, t);
    const tall = lerp(this.tall[s][a] ?? 1, this.tall[s][b] ?? 1, t);
    const cut = Math.max(0, 1 - rock - low);
    const [l, c, r] = [LOW[j], CUT[j], ROCK[j]] as [[number, number], [number, number], [number, number]];
    out[0] = l[0] * low + c[0] * cut + r[0] * rock;
    const up = l[1] * low + c[1] * cut + r[1] * rock;
    out[1] = up > 0 ? up * tall : up;
  }

  /** 离条带外缘 `out` 米的地方,坎比地面高多少。 */
  height(row: number, side: number, out: number): number {
    const s = side > 0 ? 1 : 0;
    const p: [number, number] = [0, 0];
    this.point(row, s, 0, p);
    let [px, py] = p;
    for (let j = 1; j < BANK_POINTS; j++) {
      this.point(row, s, j, p);
      if (out <= p[0]) return Math.max(0, lerp(py, p[1], clamp((out - px) / Math.max(1e-3, p[0] - px), 0, 1)));
      [px, py] = p;
    }
    return 0;
  }

  rocky(row: number, side: number): number {
    const band = this.rock[side > 0 ? 1 : 0];
    return band[((row % band.length) + band.length) % band.length] ?? 0;
  }

  /**
   * 第 `from` 行起 `rows` 行的网格,沿路每米一列。`uv` 是米(沿路、沿坎面);
   * `bank` = 石头占几成、盖草占几成。
   */
  geometry(side: -1 | 1, from: number, rows: number): BufferGeometry {
    const { course } = this;
    const { samples, spacing } = course.layout;
    const n = samples.length;
    const s = side > 0 ? 1 : 0;
    const fine = Math.round(spacing);
    const lines = rows * fine + 1;
    const pos = new Float32Array(lines * BANK_POINTS * 3);
    const uv = new Float32Array(lines * BANK_POINTS * 2);
    const bank = new Float32Array(lines * BANK_POINTS * 2);
    const index: number[] = [];
    const p: [number, number] = [0, 0];
    const edge = side * course.outerHalfWidth;
    for (let i = 0; i < lines; i++) {
      const row = from + i / fine;
      const a = samples[Math.floor(row) % n];
      const b = samples[(Math.floor(row) + 1) % n];
      if (a === undefined || b === undefined) continue;
      const t = row - Math.floor(row);
      // 条带的外缘在两行之间是直的,坎要照着同一条直线走,不然弯里会裂缝。
      const ax = a.x - a.tangentZ * edge;
      const az = a.z + a.tangentX * edge;
      const bx = b.x - b.tangentZ * edge;
      const bz = b.z + b.tangentX * edge;
      const ex = lerp(ax, bx, t);
      const ez = lerp(az, bz, t);
      const nx = -lerp(a.tangentZ, b.tangentZ, t) * side;
      const nz = lerp(a.tangentX, b.tangentX, t) * side;
      const here = course.groundHeightAt(ex - nx * 0.02, ez - nz * 0.02);
      const there = course.groundHeightAt(ex + nx * 3.2, ez + nz * 3.2);
      const last = course.groundHeightAt(ex + nx * 6, ez + nz * 6);
      const arc = row * spacing;
      // 起终点两头的凹凸也要对上。
      const fade = Math.min(1, Math.min(row, Math.abs(n - row)) / 2);
      const rock = lerp(this.rock[s][Math.floor(row) % n] ?? 0, this.rock[s][(Math.floor(row) + 1) % n] ?? 0, t);
      let along = 0;
      let px = 0;
      let py = 0;
      for (let j = 0; j < BANK_POINTS; j++) {
        this.point(row, s, j, p);
        let [out, up] = p;
        if (j > 0) along += Math.hypot(out - px, up - py);
        [px, py] = p;
        if (j > 0 && j < BANK_POINTS - 1) {
          const big = bumps(arc, along, side, 1.9, 426) * (0.34 + 0.5 * rock);
          const small = bumps(arc, along, side, 0.7, 427) * (0.16 + 0.24 * rock);
          const d = (big + small) * fade * Math.min(1, j / 2);
          // 陡的地方往外凸,平的地方往上鼓。
          const steep = j < 5 ? 0.65 : 0.2;
          out += d * steep;
          up += d * (1 - steep);
        }
        const q = i * BANK_POINTS + j;
        const base = out < 3.2 ? lerp(here, there, smoothstep(0.4, 3.2, out)) : lerp(there, last, clamp((out - 3.2) / 2.8, 0, 1));
        pos.set([ex + nx * out, base + up, ez + nz * out], q * 3);
        uv.set([arc, along], q * 2);
        bank.set([rock, smoothstep(0.25, 0.75, j / 7 + (plantHash(Math.floor(arc / 2), side * 20 + j, 404) - 0.5) * 0.35)], q * 2);
      }
      if (i + 1 < lines) {
        for (let j = 0; j + 1 < BANK_POINTS; j++) {
          const q = i * BANK_POINTS + j;
          const r = q + BANK_POINTS;
          if (side > 0) index.push(q, q + 1, r, r, q + 1, r + 1);
          else index.push(q, r, q + 1, r, r + 1, q + 1);
        }
      }
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(pos, 3));
    g.setAttribute('uv', new BufferAttribute(uv, 2));
    g.setAttribute('bank', new BufferAttribute(bank, 2));
    g.setIndex(index);
    g.computeVertexNormals();
    return g;
  }
}
