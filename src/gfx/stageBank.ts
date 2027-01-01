import { BufferAttribute, BufferGeometry } from 'three';
import { plantHash } from '../core/hash';
import { clamp, lerp, smoothstep } from '../core/mathx';
import type { Course } from '../game/course';
import { inVillage } from '../game/villages';
import type { VergeSurface } from '../game/wildGround';

/*
 * 赛段路边的那条带。真实的林道是在山腰上切出来的:靠山那侧劈出土坎或石坎,临坡那侧只有一道草肩往下走;
 * 平地上两边是排水沟,压上去就过去了。哪一种由地势定(`Course.slopeAt()`),不是两边都堵着。
 * 石头、草、观众都问这里「这一处有多高」,不会浮着也不会埋进去。
 */

/** 横截面:离条带外缘多远、多高(米)。三种点数一样,按比例混。 */
type Point = readonly [number, number];
type Profile = readonly Point[];

/** 条带外缘上的一点和朝外的方向。 */
interface Edge {
  x: number;
  y: number;
  z: number;
  nx: number;
  nz: number;
}
const LOW: Profile = [[-0.7, -0.08], [-0.25, 0.06], [0.15, 0.2], [0.5, 0.36], [0.9, 0.48], [1.35, 0.54], [1.9, 0.54], [2.5, 0.44], [3.2, 0.26], [4, 0.04], [5, -0.2], [6, -0.5]];
const CUT: Profile = [[-0.5, -0.08], [-0.12, 0.14], [0.14, 0.42], [0.34, 0.72], [0.56, 0.94], [0.9, 1.07], [1.5, 1.08], [2.2, 0.94], [3, 0.68], [4, 0.3], [5, -0.05], [6, -0.5]];
const ROCK: Profile = [[-0.45, -0.1], [0, 0.3], [0.14, 0.72], [0.36, 1.1], [0.5, 1.6], [0.86, 1.95], [1.4, 2.1], [2.2, 2], [3.1, 1.6], [4.1, 0.95], [5.2, 0.25], [6.4, -0.5]];
/** 草肩、排水沟,外面就是地。 */
const DITCH: Profile = [[0, 0], [0.45, 0], [0.9, -0.05], [1.35, -0.2], [1.8, -0.31], [2.25, -0.31], [2.7, -0.18], [3.2, -0.03], [3.8, 0.03], [4.6, 0.02], [5.5, -0.04], [6, -0.5]];
/** 临坡:草肩直接顺下去。 */
const OPEN: Profile = [[0, 0], [0.4, 0.03], [0.8, 0.05], [1.2, 0.04], [1.7, 0], [2.2, -0.03], [2.8, -0.03], [3.4, 0], [4, 0.01], [4.6, 0], [5.5, -0.05], [6, -0.5]];
export const BANK_POINTS = LOW.length;
/** 这条带往外到哪儿为止(米)。 */
const WIDTH = 5.6;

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

export class Banks implements VergeSurface {
  readonly width = WIDTH;
  readonly rock: readonly [Float32Array, Float32Array];
  private readonly low: readonly [Float32Array, Float32Array];
  private readonly ditch: readonly [Float32Array, Float32Array];
  private readonly open: readonly [Float32Array, Float32Array];
  private readonly tall: readonly [Float32Array, Float32Array];
  /** 每米一列:沿路的点数,以及每个点离外缘多远、多高(世界坐标)、沿坎面走了多远。 */
  private readonly fine: number;
  private readonly outs: readonly [Float32Array, Float32Array];
  private readonly ups: readonly [Float32Array, Float32Array];
  private readonly alongs: readonly [Float32Array, Float32Array];

  constructor(
    private readonly course: Course,
    theme: string,
    /** 观众站的地方要有坎挡着车。 */
    galleries: readonly { readonly row: number; readonly side: -1 | 1 }[] = [],
  ) {
    const n = course.layout.samples.length;
    const from = rockFrom(theme);
    // 起终点接得上:最后六十米慢慢变回第 0 行的样子。
    const closed = (f: (row: number) => number): Float32Array =>
      Float32Array.from({ length: n }, (_, row) => lerp(f(row), f(0), smoothstep(n - 20, n, row)));
    const pair = (f: (row: number, side: number) => number): readonly [Float32Array, Float32Array] => [closed((r) => f(r, -1)), closed((r) => f(r, 1))];
    const { spacing } = course.layout;
    const guarded = (row: number, side: number): number =>
      galleries.reduce((most, g) => {
        if (g.side !== side) return most;
        const apart = Math.abs(((((row - g.row) % n) + n * 1.5) % n) - n / 2) * spacing;
        return Math.max(most, 1 - smoothstep(15, 24, apart));
      }, inVillage(course.layout, row));
    // 靠山的一侧才有坎;越陡劈得越深。
    const wall = (row: number, side: number): number => smoothstep(0.07, 0.15, course.slopeAt(row, side < 0 ? -1 : 1) + 0.05 * (wave(row / 9, side, 428) - 0.5));
    const rock = (row: number, side: number): number =>
      (1 - guarded(row, side)) * wall(row, side) * smoothstep(from, from + 0.1, 0.7 * wave(row / 34, side, 421) + 0.3 * wave(row / 11, side, 422));
    const low = (row: number, side: number): number => (1 - guarded(row, side)) * wall(row, side) * smoothstep(0.42, 0.6, wave(row / 27 + 5, side, 423)) * (1 - rock(row, side));
    const rest = (row: number, side: number): number => (1 - guarded(row, side)) * (1 - wall(row, side));
    const open = (row: number, side: number): number => smoothstep(0, 0.1, -course.slopeAt(row, side < 0 ? -1 : 1) + 0.12 * (wave(row / 21, side, 429) - 0.55));
    this.rock = pair(rock);
    this.low = pair(low);
    this.open = pair((row, side) => guarded(row, side) + rest(row, side) * open(row, side));
    this.ditch = pair((row, side) => rest(row, side) * (1 - open(row, side)));
    this.tall = pair((row, side) => (0.72 + 0.4 * wave(row / 17, side, 424) + 0.22 * wave(row / 5, side, 425)) * (1 + 0.35 * wall(row, side)));
    this.fine = Math.round(spacing);
    const points = (n * this.fine + 1) * BANK_POINTS;
    const tables = (): readonly [Float32Array, Float32Array] => [new Float32Array(points), new Float32Array(points)];
    this.outs = tables();
    this.ups = tables();
    this.alongs = tables();
    this.shape(-1);
    this.shape(1);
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
    const ditch = lerp(this.ditch[s][a] ?? 0, this.ditch[s][b] ?? 0, t);
    const open = lerp(this.open[s][a] ?? 0, this.open[s][b] ?? 0, t);
    const cut = Math.max(0, 1 - rock - low - ditch - open);
    const [l, c, r, d, o] = [LOW[j], CUT[j], ROCK[j], DITCH[j], OPEN[j]] as [Point, Point, Point, Point, Point];
    out[0] = l[0] * low + c[0] * cut + r[0] * rock + d[0] * ditch + o[0] * open;
    const up = l[1] * low + c[1] * cut + r[1] * rock + d[1] * ditch + o[1] * open;
    out[1] = up > 0 ? up * tall : up;
  }

  /** 路外 `out` 米处踩得着的高度(世界坐标)。`geometry()` 画的就是这一张面。 */
  heightAt(row: number, t: number, side: -1 | 1, out: number): number {
    const s = side > 0 ? 1 : 0;
    const at = (row + t) * this.fine;
    const line = Math.min(Math.floor(at), this.outs[s].length / BANK_POINTS - 2);
    return lerp(this.across(s, line, out), this.across(s, line + 1, out), at - line);
  }

  private across(s: 0 | 1, line: number, out: number): number {
    const outs = this.outs[s];
    const ups = this.ups[s];
    const q = line * BANK_POINTS;
    let j = 1;
    while (j < BANK_POINTS - 1 && (outs[q + j] as number) < out) j++;
    const a = outs[q + j - 1] as number;
    const b = outs[q + j] as number;
    return lerp(ups[q + j - 1] as number, ups[q + j] as number, clamp((out - a) / Math.max(1e-3, b - a), 0, 1));
  }

  /** 离条带外缘 `out` 米的地方,坎比路边高多少。 */
  rise(row: number, side: -1 | 1, out: number): number {
    const n = this.rock[0].length;
    const at = ((row % n) + n) % n;
    const a = Math.floor(at);
    return this.heightAt(a, at - a, side, out) - this.course.edgeHeight(a, at - a, side);
  }

  rocky(row: number, side: number): number {
    const band = this.rock[side > 0 ? 1 : 0];
    return band[((row % band.length) + band.length) % band.length] ?? 0;
  }

  /** 条带外缘上第 `line` 米那个点,和朝外的方向。两行之间是直的,坎照着同一条直线走,不然弯里会裂缝。 */
  private edgeAt(side: -1 | 1, line: number, out: Edge): void {
    const { samples } = this.course.layout;
    const n = samples.length;
    const row = Math.floor(line / this.fine);
    const t = line / this.fine - row;
    const a = samples[row % n] as (typeof samples)[number];
    const b = samples[(row + 1) % n] as (typeof samples)[number];
    const edge = side * this.course.outerHalfWidth;
    out.x = lerp(a.x - a.tangentZ * edge, b.x - b.tangentZ * edge, t);
    out.z = lerp(a.z + a.tangentX * edge, b.z + b.tangentX * edge, t);
    out.nx = -lerp(a.tangentZ, b.tangentZ, t) * side;
    out.nz = lerp(a.tangentX, b.tangentX, t) * side;
    out.y = this.course.edgeHeight(row % n, t, side);
  }

  private shape(side: -1 | 1): void {
    const { course } = this;
    const { spacing } = course.layout;
    const s = side > 0 ? 1 : 0;
    const n = this.rock[s].length;
    const e: Edge = { x: 0, y: 0, z: 0, nx: 0, nz: 0 };
    const p: [number, number] = [0, 0];
    for (let line = 0; line <= n * this.fine; line++) {
      this.edgeAt(side, line, e);
      const row = line / this.fine;
      const there = course.wild?.heightAt(e.x + e.nx * 3.2, e.z + e.nz * 3.2) ?? e.y;
      const arc = row * spacing;
      // 起终点两头的凹凸也要对上。
      const fade = Math.min(1, Math.min(row, n - row) / 2);
      const a = Math.floor(row) % n;
      const b = (a + 1) % n;
      const t = row - Math.floor(row);
      const rock = lerp(this.rock[s][a] ?? 0, this.rock[s][b] ?? 0, t);
      const soft = lerp((this.ditch[s][a] ?? 0) + (this.open[s][a] ?? 0), (this.ditch[s][b] ?? 0) + (this.open[s][b] ?? 0), t);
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
          // 草地上只有草墩子那么点起伏。
          const d = (big + small) * fade * Math.min(1, j / 2) * lerp(1, 0.3, soft);
          // 陡的地方往外凸,平的地方往上鼓。
          const steep = (j < 5 ? 0.65 : 0.2) * (1 - soft);
          out += d * steep;
          up += d * (1 - steep);
        }
        // 坎脚留在路面外面:贴着边跑不该蹭上。第一个点还在路边底下,不然中间露一道缝。
        if (j > 0) out += 1.2 * (1 - soft) * (1 - j / (BANK_POINTS - 1));
        // 石坎高的地方背坡也得在这条带里落回地面,不然外沿悬着一截。
        up = lerp(up, Math.min(up, -0.5), smoothstep(4.8, WIDTH, out));
        const base = out < 3.2 ? lerp(e.y, there, smoothstep(0.2, 3.2, out)) : (course.wild?.heightAt(e.x + e.nx * out, e.z + e.nz * out) ?? there);
        const q = line * BANK_POINTS + j;
        this.outs[s][q] = out;
        this.ups[s][q] = base + up;
        this.alongs[s][q] = along;
      }
    }
  }

  /**
   * 第 `from` 行起 `rows` 行的网格,沿路每米一列。`uv` 是米(沿路、沿坎面);
   * `bank` = 石头占几成、盖草占几成。
   */
  geometry(side: -1 | 1, from: number, rows: number): BufferGeometry {
    const s = side > 0 ? 1 : 0;
    const n = this.rock[s].length;
    const lines = rows * this.fine + 1;
    const pos = new Float32Array(lines * BANK_POINTS * 3);
    const uv = new Float32Array(lines * BANK_POINTS * 2);
    const bank = new Float32Array(lines * BANK_POINTS * 2);
    const index: number[] = [];
    const e: Edge = { x: 0, y: 0, z: 0, nx: 0, nz: 0 };
    for (let i = 0; i < lines; i++) {
      const line = from * this.fine + i;
      const a = Math.floor(line / this.fine) % n;
      const t = (line % this.fine) / this.fine;
      const rock = lerp(this.rock[s][a] ?? 0, this.rock[s][(a + 1) % n] ?? 0, t);
      const soft = lerp((this.ditch[s][a] ?? 0) + (this.open[s][a] ?? 0), (this.ditch[s][(a + 1) % n] ?? 0) + (this.open[s][(a + 1) % n] ?? 0), t);
      const arc = (line / this.fine) * this.course.layout.spacing;
      this.edgeAt(side, line, e);
      for (let j = 0; j < BANK_POINTS; j++) {
        const q = i * BANK_POINTS + j;
        const from = line * BANK_POINTS + j;
        const out = this.outs[s][from] as number;
        pos.set([e.x + e.nx * out, this.ups[s][from] as number, e.z + e.nz * out], q * 3);
        uv.set([arc, this.alongs[s][from] as number], q * 2);
        const ragged = (plantHash(Math.floor(arc / 2), side * 20 + j, 404) - 0.5) * 0.35;
        bank.set([rock, lerp(smoothstep(0.25, 0.75, j / 7 + ragged), clamp(0.72 + j / 9 + ragged, 0, 1), soft)], q * 2);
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
