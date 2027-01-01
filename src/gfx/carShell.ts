import { BufferAttribute, BufferGeometry, Uint16BufferAttribute, Uint32BufferAttribute, Vector3 } from 'three';
import { CAR } from '../game/tuning';

/*
 * 车壳网格的几何工具:规则网格 → 平滑法线 → **按轮廓切开分组**。
 *
 * 旧版按网格的格子分组,灯、车窗、格栅的边缘只能走网格线,做不出真车的窗线和灯形。
 * 这里每个区域是一个带符号的场(负 = 里面),三角形沿零线真正切开,边缘和网格疏密
 * 无关。切点只由边的两个端点决定,相邻三角形切出同一个点,变形时不会裂缝。
 */

/** 地面高度(车身局部坐标)。 */
export const GROUND_Y = -CAR.suspensionRest;

/** 材质分组。顺序就是 `addGroup` 的 materialIndex。 */
export const enum Part {
  Paint = 0,
  Trim = 1,
  Lamp = 2,
  TailLamp = 3,
  Glass = 4,
  Grille = 5,
  Drl = 6,
  /** 车右(−X)的尾灯,车尾撞坏时单独灭。 */
  TailLampRight = 7,
  TailHousing = 8,
  Reflector = 9,
}
const PART_COUNT = 10;
/** 切掉不要的部分(轮拱开口)。 */
export const HOLE = -1;

export type Line = readonly (readonly [number, number])[];

/** 单调三次插值(Fritsch–Carlson):过控制点、不过冲。特征线不能有波纹。 */
export function curve(points: Line): (x: number) => number {
  const n = points.length;
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    d.push(((ys[i + 1] as number) - (ys[i] as number)) / ((xs[i + 1] as number) - (xs[i] as number)));
  }
  const m: number[] = [d[0] as number];
  for (let i = 1; i < n - 1; i++) {
    const a = d[i - 1] as number;
    const b = d[i] as number;
    m.push(a * b <= 0 ? 0 : (2 * a * b) / (a + b));
  }
  m.push(d[n - 2] as number);
  return (x: number): number => {
    if (x <= (xs[0] as number)) return ys[0] as number;
    if (x >= (xs[n - 1] as number)) return ys[n - 1] as number;
    let i = 0;
    while (x > (xs[i + 1] as number)) i++;
    const x0 = xs[i] as number;
    const h = (xs[i + 1] as number) - x0;
    const t = (x - x0) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    return (
      (2 * t3 - 3 * t2 + 1) * (ys[i] as number) +
      (t3 - 2 * t2 + t) * h * (m[i] as number) +
      (-2 * t3 + 3 * t2) * (ys[i + 1] as number) +
      (t3 - t2) * h * (m[i + 1] as number)
    );
  };
}

/** 到闭合多边形的带符号距离(里面为负),外扩 `round` 得到圆角。 */
export function polygonField(points: Line, round = 0): (u: number, v: number) => number {
  const n = points.length;
  return (u: number, v: number): number => {
    let best = Infinity;
    let sign = 1;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const a = points[i] as readonly [number, number];
      const b = points[j] as readonly [number, number];
      const ex = b[0] - a[0];
      const ey = b[1] - a[1];
      const wx = u - a[0];
      const wy = v - a[1];
      const t = Math.min(1, Math.max(0, (wx * ex + wy * ey) / (ex * ex + ey * ey || 1)));
      const dx = wx - ex * t;
      const dy = wy - ey * t;
      best = Math.min(best, dx * dx + dy * dy);
      const up = v >= a[1];
      const down = v < b[1];
      const left = ex * wy > ey * wx;
      if ((up && down && left) || (!up && !down && !left)) sign = -sign;
    }
    return sign * Math.sqrt(best) - round;
  };
}

/** 车壳上的一个顶点:位置、法线、截面序号。 */
export interface ShellPoint {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  h: number;
}

export interface Region {
  readonly part: Part | typeof HOLE;
  /** 负 = 里面。 */
  readonly field: (p: ShellPoint) => number;
  /** `field` 的下界,要比它便宜得多:全车几万个点,绝大多数光看下界就知道离得远。 */
  readonly bound?: (p: ShellPoint) => number;
  /** 只在这几种材质上切;默认只切车漆。 */
  readonly on?: readonly Part[];
  /** 轮廓附近的三角形先细分到这个边长,小图形(灯珠)才切得圆。 */
  readonly detail?: number;
  /** 往里凹多少米,四周补一圈侧壁。默认沿 z(车头车尾)。 */
  readonly recess?: number | undefined;
  /** 侧面的开口沿 x(0)往里凹。 */
  readonly recessAxis?: 0 | 1 | 2;
}

const STRIDE = 7;

/** 两个编号合成一条边的键;编号不到四百万,双精度装得下。 */
export const EDGE_BASE = 4194304;
export const edgeKey = (a: number, b: number): number => (a < b ? a * EDGE_BASE + b : b * EDGE_BASE + a);

/** 顶点编号装进索引。和 three 自己从普通数组建的一样:有编号到了 65535 才用 32 位。 */
export function indexAttribute(values: Uint32Array): BufferAttribute {
  return values.some((i) => i >= 65535) ? new Uint32BufferAttribute(values, 1) : new Uint16BufferAttribute(values, 1);
}

/** 侧壁的材质编号另加这个数:输出时用平面法线。沿用车壳的平滑法线,凹口看起来还是平的。 */
const WALL = 100;

/** 下界和真值之间留的余量(米):两条路各自舍入,差的是最后几位。 */
const MARGIN = 1e-9;

/** 顶点上的场值知道多少:没算、只有下界、准的。 */
const enum Known {
  Nothing,
  Bound,
  Exact,
}

/**
 * 切割中的网格。七种车一共要切几百刀,每刀都扫一遍全车,所以放在类型化数组里、
 * 自己管容量:普通数组光是扩容和回收就占掉三成时间。
 */
class Shell {
  v = new Float64Array(STRIDE << 14);
  vertices = 0;
  tris = new Int32Array(3 << 15);
  parts = new Int16Array(1 << 15);
  /** 每个三角形最长边的四成,负的是还没量。 */
  private span = new Float64Array(1 << 15).fill(-1);
  triangles = 0;
  /** 正在切的那个区域在每个顶点上的值。 */
  f = new Float64Array(1 << 14);
  known = new Uint8Array(1 << 14);
  /** 每个顶点挂着哪些三角形的角,链表;存的是角的编号加一,0 是没有了。 */
  private first = new Int32Array(1 << 14);
  private next = new Int32Array(3 << 15);

  private room(): number {
    const i = this.vertices++;
    if (i >= this.f.length) {
      this.v = grown(this.v, new Float64Array(this.v.length * 2));
      this.f = grown(this.f, new Float64Array(this.f.length * 2));
      this.known = grown(this.known, new Uint8Array(this.known.length * 2));
      this.first = grown(this.first, new Int32Array(this.first.length * 2));
    }
    return i;
  }

  add(x: number, y: number, z: number, nx: number, ny: number, nz: number, h: number): number {
    const i = this.room();
    const { v } = this;
    const o = i * STRIDE;
    v[o] = x;
    v[o + 1] = y;
    v[o + 2] = z;
    v[o + 3] = nx;
    v[o + 4] = ny;
    v[o + 5] = nz;
    v[o + 6] = h;
    return i;
  }

  lerp(a: number, b: number, t: number): number {
    const i = this.room();
    const { v } = this;
    const o = i * STRIDE;
    for (let c = 0; c < STRIDE; c++) {
      const va = v[a * STRIDE + c] as number;
      v[o + c] = va + ((v[b * STRIDE + c] as number) - va) * t;
    }
    const l = Math.hypot(v[o + 3] as number, v[o + 4] as number, v[o + 5] as number) || 1;
    v[o + 3] = (v[o + 3] as number) / l;
    v[o + 4] = (v[o + 4] as number) / l;
    v[o + 5] = (v[o + 5] as number) / l;
    return i;
  }

  edge(a: number, b: number): number {
    const v = this.v;
    const x = (v[a * STRIDE] as number) - (v[b * STRIDE] as number);
    const y = (v[a * STRIDE + 1] as number) - (v[b * STRIDE + 1] as number);
    const z = (v[a * STRIDE + 2] as number) - (v[b * STRIDE + 2] as number);
    return Math.sqrt(x * x + y * y + z * z);
  }

  /** 离轮廓比这更远的三角形,`subdivide()` 不会动它的任何一条边。 */
  reach(t: number): number {
    let r = this.span[t] as number;
    if (r < 0) {
      const a = this.tris[t * 3] as number;
      const b = this.tris[t * 3 + 1] as number;
      const c = this.tris[t * 3 + 2] as number;
      r = Math.max(this.edge(a, b), this.edge(b, c), this.edge(c, a)) * REACH;
      this.span[t] = r;
    }
    return r;
  }

  triangle(a: number, b: number, c: number, part: number): void {
    const t = this.triangles++;
    if (t >= this.parts.length) {
      this.tris = grown(this.tris, new Int32Array(this.tris.length * 2));
      this.parts = grown(this.parts, new Int16Array(this.parts.length * 2));
      this.span = grown(this.span, new Float64Array(this.span.length * 2).fill(-1));
      this.next = grown(this.next, new Int32Array(this.next.length * 2));
    }
    this.parts[t] = part;
    this.fill(t, a, b, c);
  }

  /** 三角形换成另外三个顶点,材质不变。 */
  put(t: number, a: number, b: number, c: number): void {
    const { tris, first, next } = this;
    for (let corner = t * 3; corner < t * 3 + 3; corner++) {
      const i = tris[corner] as number;
      let at = first[i] as number;
      if (at === corner + 1) {
        first[i] = next[corner] as number;
        continue;
      }
      while (next[at - 1] !== corner + 1) at = next[at - 1] as number;
      next[at - 1] = next[corner] as number;
    }
    this.fill(t, a, b, c);
  }

  private fill(t: number, a: number, b: number, c: number): void {
    this.hang(t * 3, a);
    this.hang(t * 3 + 1, b);
    this.hang(t * 3 + 2, c);
    this.span[t] = -1;
  }

  private hang(corner: number, i: number): void {
    this.tris[corner] = i;
    this.next[corner] = this.first[i] as number;
    this.first[i] = corner + 1;
  }

  /** 带着 `a`、`b` 这条边的三角形,编号放进 `out`。 */
  sharing(a: number, b: number, out: Set<number>): void {
    const { tris, first, next } = this;
    for (let at = first[a] as number; at !== 0; at = next[at - 1] as number) {
      const t = Math.floor((at - 1) / 3);
      if (tris[t * 3] === b || tris[t * 3 + 1] === b || tris[t * 3 + 2] === b) out.add(t);
    }
  }
}

function grown<T extends Float64Array | Int32Array | Int16Array | Uint8Array>(from: T, to: T): T {
  to.set(from);
  return to;
}

const probe: ShellPoint = { x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, h: 0 };

function pointAt(shell: Shell, i: number): ShellPoint {
  const { v } = shell;
  const o = i * STRIDE;
  probe.x = v[o] as number;
  probe.y = v[o + 1] as number;
  probe.z = v[o + 2] as number;
  probe.nx = v[o + 3] as number;
  probe.ny = v[o + 4] as number;
  probe.nz = v[o + 5] as number;
  probe.h = v[o + 6] as number;
  return probe;
}

function exact(shell: Shell, region: Region, i: number): number {
  if (shell.known[i] !== Known.Exact) {
    shell.f[i] = region.field(pointAt(shell, i));
    shell.known[i] = Known.Exact;
  }
  return shell.f[i] as number;
}

/** 值或者它的下界:离得远的点有下界就够了。 */
function atLeast(shell: Shell, region: Region, i: number): number {
  if (shell.known[i] === Known.Nothing && region.bound !== undefined) {
    const low = region.bound(pointAt(shell, i));
    if (low > FAR) {
      shell.f[i] = low;
      shell.known[i] = Known.Bound;
    }
  }
  return shell.known[i] === Known.Nothing ? exact(shell, region, i) : (shell.f[i] as number);
}

/**
 * 把点插到已有的边上:`mids` 里有的边都断开,**不管三角形属于哪种材质**。返回换过的那些(原位的)。
 *
 * 只切要切的那种材质的话,邻区的长边对着这边的两条短边,撞变形时就裂开一道缝。
 */
function insertMidpoints(shell: Shell, mids: ReadonlyMap<number, number>): number[] {
  // 顺着断开的边找三角形,不扫全车:断的只有轮廓上那几百条。
  const hit = new Set<number>();
  for (const key of mids.keys()) shell.sharing(Math.floor(key / EDGE_BASE), key % EDGE_BASE, hit);
  // 新三角形接在末尾,先后跟着原来的编号走。
  const changed = [...hit].sort((p, q) => p - q);
  const mid = (p: number, q: number): number => mids.get(edgeKey(p, q)) as number;
  for (const t of changed) {
    let a = shell.tris[t * 3] as number;
    let b = shell.tris[t * 3 + 1] as number;
    let c = shell.tris[t * 3 + 2] as number;
    const s0 = mids.has(edgeKey(a, b));
    const s1 = mids.has(edgeKey(b, c));
    const s2 = mids.has(edgeKey(c, a));
    const n = Number(s0) + Number(s1) + Number(s2);
    const part = shell.parts[t] as number;
    if (n === 3) {
      const ab = mid(a, b);
      const bc = mid(b, c);
      const ca = mid(c, a);
      shell.put(t, a, ab, ca);
      shell.triangle(ab, b, bc, part);
      shell.triangle(ca, bc, c, part);
      shell.triangle(ab, bc, ca, part);
      continue;
    }
    // 转到「ab 要切」(切一条),或「ab、bc 要切」(切两条)。
    if (n === 1 ? s1 : !s0) [a, b, c] = [b, c, a];
    else if (n === 1 ? s2 : !s1) [a, b, c] = [c, a, b];
    const ab = mid(a, b);
    if (n === 1) {
      shell.put(t, a, ab, c);
      shell.triangle(ab, b, c, part);
    } else {
      const bc = mid(b, c);
      shell.put(t, ab, b, bc);
      shell.triangle(a, ab, bc, part);
      shell.triangle(a, bc, c, part);
    }
  }
  return changed;
}

/** 轮廓离一条边比边长的这么多倍还远,这条边就不用细分。 */
const REACH = 0.4;

/** 把轮廓附近的长边对半切,小图形才切得圆。 */
function subdivide(shell: Shell, region: Region, near: readonly number[], size: number, on: Uint8Array): void {
  let list = near;
  for (let pass = 0; pass < 5; pass++) {
    const mids = new Map<number, number>();
    const count = shell.vertices;
    for (const t of list) {
      if (on[(shell.parts[t] as number) + 1] === 0) continue;
      for (let k = 0; k < 3; k++) {
        const a = shell.tris[t * 3 + k] as number;
        const b = shell.tris[t * 3 + ((k + 1) % 3)] as number;
        const fa = shell.f[a] as number;
        const fb = shell.f[b] as number;
        const l = shell.edge(a, b);
        // 只管轮廓穿过的边和紧挨着的边,再远的细分了也看不出来,白占面数。
        if (l <= size || (fa * fb > 0 && Math.min(Math.abs(fa), Math.abs(fb)) > l * REACH)) continue;
        const key = edgeKey(a, b);
        if (mids.has(key)) continue;
        mids.set(key, shell.lerp(Math.min(a, b), Math.max(a, b), 0.5));
      }
    }
    if (mids.size === 0) return;
    const before = shell.triangles;
    const next = insertMidpoints(shell, mids);
    for (let i = count; i < shell.vertices; i++) {
      shell.known[i] = Known.Nothing;
      exact(shell, region, i);
    }
    // 这一遍没切的边下一遍也不会切(两头的值都没变),所以只看刚换过的三角形。
    for (let t = before; t < shell.triangles; t++) next.push(t);
    list = next;
  }
}

/** 沿 `f = 0` 把三角形切开;每个切点按边缓存,两侧共用。 */
function splitAt(shell: Shell, near: readonly number[]): void {
  const cuts = new Map<number, number>();
  const cut = (a: number, b: number): number => {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const key = edgeKey(lo, hi);
    let m = cuts.get(key);
    if (m === undefined) {
      const fa = shell.f[lo] as number;
      const fb = shell.f[hi] as number;
      m = shell.lerp(lo, hi, fa / (fa - fb));
      shell.f[m] = 0;
      shell.known[m] = Known.Exact;
      cuts.set(key, m);
    }
    return m;
  };
  const side = (i: number): number => {
    const d = shell.f[i] as number;
    return Math.abs(d) < 1e-6 ? 0 : Math.sign(d);
  };
  for (const t of near) {
    let a = shell.tris[t * 3] as number;
    let b = shell.tris[t * 3 + 1] as number;
    let c = shell.tris[t * 3 + 2] as number;
    const sa = side(a);
    const sb = side(b);
    const sc = side(c);
    if (Math.min(sa, sb, sc) >= 0 || Math.max(sa, sb, sc) <= 0) continue;
    const part = shell.parts[t] as number;
    if (sa === 0 || sb === 0 || sc === 0) {
      // 一个顶点正好在线上:转到 a,只切对边。
      if (sb === 0) [a, b, c] = [b, c, a];
      else if (sc === 0) [a, b, c] = [c, a, b];
      const m = cut(b, c);
      shell.put(t, a, b, m);
      shell.triangle(a, m, c, part);
      continue;
    }
    // 落单的那个顶点转到 a。
    if (sb !== sa && sb !== sc) [a, b, c] = [b, c, a];
    else if (sc !== sa && sc !== sb) [a, b, c] = [c, a, b];
    const ab = cut(a, b);
    const ca = cut(c, a);
    shell.put(t, a, ab, ca);
    shell.triangle(ab, b, c, part);
    shell.triangle(ab, c, ca, part);
  }
  // 切过的边已经不在自己这边了,剩下还带着它们的只有邻区。
  insertMidpoints(shell, cuts);
}

const PAINT_ONLY: readonly Part[] = [Part.Paint];

/** 下界到了这么远(米)才拿它顶替真值;再近就老实算,省得回头又要算一遍。 */
const FAR = 0.03;

/**
 * 这一刀够得着的三角形,从小到大。
 *
 * 其余的三个顶点都在外面、而且离轮廓比最长边的四成还远:细分、切开、换材质三步都不会碰它们,
 * 挨着的邻居也不会(同一条边两边算出来的一样)。一刀往往只动几百个三角形,全车有几万个。
 */
function reachable(shell: Shell, region: Region, on: Uint8Array, clear: number): number[] {
  const near: number[] = [];
  shell.known.fill(Known.Nothing, 0, shell.vertices);
  const whole = region.detail === undefined;
  const { tris, parts } = shell;
  for (let t = 0, count = shell.triangles; t < count; t++) {
    if (on[(parts[t] as number) + 1] === 0) continue;
    const a = tris[t * 3] as number;
    const b = tris[t * 3 + 1] as number;
    const c = tris[t * 3 + 2] as number;
    const low = Math.min(atLeast(shell, region, a), atLeast(shell, region, b), atLeast(shell, region, c));
    if (low > clear && (whole || low > shell.reach(t) + MARGIN)) continue;
    const sure = Math.min(exact(shell, region, a), exact(shell, region, b), exact(shell, region, c));
    if (sure > clear && (whole || sure > shell.reach(t) + MARGIN)) continue;
    near.push(t);
  }
  return near;
}

function carve(shell: Shell, region: Region): void {
  // 下标是材质编号加一:洞是 -1。
  const on = new Uint8Array(WALL + PART_COUNT + 1);
  for (const part of region.on ?? PAINT_ONLY) on[part + 1] = 1;
  const near = reachable(shell, region, on, 2e-6);
  let seen = shell.triangles;
  // 换出来的新三角形接在末尾,编号仍然从小到大。
  const follow = (): void => {
    for (; seen < shell.triangles; seen++) if (on[(shell.parts[seen] as number) + 1] === 1) near.push(seen);
  };
  if (region.detail !== undefined) {
    subdivide(shell, region, near, region.detail, on);
    follow();
  }
  splitAt(shell, near);
  follow();
  const { f, tris, parts } = shell;
  const inside: number[] = [];
  for (const t of near) {
    const a = f[tris[t * 3] as number] as number;
    const b = f[tris[t * 3 + 1] as number] as number;
    const c = f[tris[t * 3 + 2] as number] as number;
    if ((a + b + c) / 3 >= 0) continue;
    parts[t] = region.part;
    inside.push(t);
  }
  if (region.recess !== undefined) sink(shell, inside, region.recess, region.recessAxis ?? 2);
}

/** 把一片三角形往车里推 `depth`,边界上补侧壁。格栅因此真的有深度。 */
function sink(shell: Shell, inside: readonly number[], depth: number, axis: 0 | 1 | 2): void {
  const moved = new Map<number, number>();
  const push = (i: number): number => {
    let m = moved.get(i);
    if (m === undefined) {
      const { x, y, z, nx, ny, nz, h } = pointAt(shell, i);
      m = shell.add(x, y, z, nx, ny, nz, h);
      const at = m * STRIDE + axis;
      const p = shell.v[at] as number;
      shell.v[at] = p - Math.sign(p) * depth;
      moved.set(i, m);
    }
    return m;
  };
  const edges = new Map<number, [number, number]>();
  for (const t of inside) {
    for (let k = 0; k < 3; k++) {
      const a = shell.tris[t * 3 + k] as number;
      const b = shell.tris[t * 3 + ((k + 1) % 3)] as number;
      const back = b * EDGE_BASE + a;
      if (edges.has(back)) edges.delete(back);
      else edges.set(a * EDGE_BASE + b, [a, b]);
    }
  }
  for (const [a, b] of edges.values()) {
    shell.triangle(a, b, push(b), Part.Trim + WALL);
    shell.triangle(a, push(b), push(a), Part.Trim + WALL);
  }
  for (const t of inside) {
    shell.put(t, push(shell.tris[t * 3] as number), push(shell.tris[t * 3 + 1] as number), push(shell.tris[t * 3 + 2] as number));
  }
}

/** 两头的端面各有几圈,以及端面上的法线怎么算。三角又细又长,按面平均出来的法线会在漆面上留褶子。 */
export interface Ends {
  readonly rings: number;
  normal(sign: 1 | -1, x: number, y: number, out: Vector3): void;
}

export type RingPoint = readonly [number, number, number];

/**
 * 一串同样点数的圈(z 从后到前)→ 切好分组的几何体。
 *
 * 圈内从底部中线出发、先走 +X 侧再回来(从 +Z 看逆时针),这个约定定死了面朝向。
 * `h` 是半截面上的序号,镜像侧折回来。
 */
export function shellGeometry(rings: readonly (readonly RingPoint[])[], regions: readonly Region[], ends?: Ends): BufferGeometry {
  const size = (rings[0] as readonly RingPoint[]).length;
  const position = new Float32Array(rings.length * size * 3);
  let filled = 0;
  for (const ring of rings) {
    for (const p of ring) {
      position[filled++] = p[0];
      position[filled++] = p[1];
      position[filled++] = p[2];
    }
  }
  const index: number[] = [];
  // 端面收到一点上的那一圈只留一个顶点,不然同一处有几十个法线各异的点。
  const collapsed = rings.map((ring) => {
    const o = ring[0] as RingPoint;
    return ring.every((p) => Math.hypot(p[0] - o[0], p[1] - o[1], p[2] - o[2]) < 1e-6);
  });
  const at = (i: number, k: number): number => i * size + (collapsed[i] === true ? 0 : k % size);
  for (let i = 0; i + 1 < rings.length; i++) {
    for (let k = 0; k < size; k++) {
      const a = at(i, k);
      const b = at(i, k + 1);
      const c = at(i + 1, k);
      const d = at(i + 1, k + 1);
      if (a !== b) index.push(a, b, c);
      if (c !== d) index.push(b, d, c);
    }
  }
  const smooth = new BufferGeometry();
  smooth.setAttribute('position', new BufferAttribute(position, 3));
  smooth.setIndex(index);
  smooth.computeVertexNormals();
  const normal = smooth.getAttribute('normal').array;
  if (ends !== undefined) {
    const n = new Vector3();
    for (const sign of [-1, 1] as const) {
      for (let j = 0; j < ends.rings; j++) {
        const ring = sign < 0 ? j : rings.length - 1 - j;
        for (let i = ring * size; i < (ring + 1) * size; i++) {
          ends.normal(sign, position[i * 3] as number, position[i * 3 + 1] as number, n);
          normal[i * 3] = n.x;
          normal[i * 3 + 1] = n.y;
          normal[i * 3 + 2] = n.z;
        }
      }
    }
  }

  const shell = new Shell();
  for (let i = 0; i < rings.length * size; i++) {
    const k = i % size;
    shell.add(
      position[i * 3] as number,
      position[i * 3 + 1] as number,
      position[i * 3 + 2] as number,
      normal[i * 3] as number,
      normal[i * 3 + 1] as number,
      normal[i * 3 + 2] as number,
      k <= size / 2 ? k : size - k,
    );
  }
  /*
   * 倒角把中线附近的点挤到一处时,会有面积为零的三角形。光丢掉它们不行:叠在一起的
   * 两个点还是两个编号,网格从那儿断成两半,往里推的格栅会沿断口长出一道斜着的侧壁,
   * 车漆上则漏出一串亮点。所以先把重合的点并成一个。
   */
  const same = new Int32Array(rings.length * size);
  for (let i = 0; i < same.length; i++) same[i] = i;
  const root = (i: number): number => {
    let r = i;
    while (same[r] !== r) r = same[r] as number;
    return r;
  };
  const weld = (i: number, j: number): void => {
    const a = root(i);
    const b = root(j);
    if (a === b || shell.edge(a, b) >= 1e-6) return;
    same[Math.max(a, b)] = Math.min(a, b);
    const [keep, gone] = [Math.min(a, b) * STRIDE + 3, Math.max(a, b) * STRIDE + 3];
    const n = [0, 1, 2].map((c) => (shell.v[keep + c] as number) + (shell.v[gone + c] as number));
    const l = Math.hypot(...n) || 1;
    n.forEach((v, c) => (shell.v[keep + c] = v / l));
  };
  for (let t = 0; t < index.length; t += 3) {
    for (let k = 0; k < 3; k++) weld(index[t + k] as number, index[t + ((k + 1) % 3)] as number);
  }
  // 两头收成一条线的:上下两排逐点对上。左右两半各是一圈的一半。
  const half = size / 2;
  for (const i of [0, rings.length - 1]) {
    for (let k = 0; k <= half; k++) {
      weld(i * size + k, i * size + half - k);
      weld(i * size + ((size - k) % size), i * size + half + k);
    }
  }
  for (let t = 0; t < index.length; t += 3) {
    const a = root(index[t] as number);
    const b = root(index[t + 1] as number);
    const c = root(index[t + 2] as number);
    if (a === b || b === c || c === a) continue;
    shell.triangle(a, b, c, Part.Paint);
  }
  smooth.dispose();
  for (const region of regions) carve(shell, region);
  return emit(shell);
}

/** 每个材质组各留一份顶点:uv 按材质不同,边界两侧法线相同,看不出接缝。 */
function emit(shell: Shell): BufferGeometry {
  const { v, tris, parts } = shell;
  const corners = shell.triangles * 3;
  const positions = new Float32Array(corners * 3);
  const normals = new Float32Array(corners * 3);
  const uvs = new Float32Array(corners * 2);
  const index = new Uint32Array(corners);
  let used = 0;
  let filled = 0;
  const vertex = (x: number, y: number, z: number, nx: number, ny: number, nz: number, front: boolean): void => {
    positions[used * 3] = x;
    positions[used * 3 + 1] = y;
    positions[used * 3 + 2] = z;
    normals[used * 3] = nx;
    normals[used * 3 + 1] = ny;
    normals[used * 3 + 2] = nz;
    // uv 按米。车头车尾的格栅从正面看,其余从侧面看。
    uvs[used * 2] = front ? x : z;
    uvs[used * 2 + 1] = front ? y : y + Math.abs(x);
    used++;
  };
  const geometry = new BufferGeometry();
  // 顶点在这一组里的编号加一,0 是还没用过。
  const slot = new Int32Array(shell.vertices);
  const groups: number[][] = Array.from({ length: PART_COUNT }, () => []);
  for (let t = 0; t < shell.triangles; t++) {
    const code = parts[t] as number;
    if (code !== HOLE) (groups[code % WALL] as number[]).push(t);
  }
  for (let part = 0; part < PART_COUNT; part++) {
    const start = filled;
    slot.fill(0);
    for (const t of groups[part] as number[]) {
      if (parts[t] !== part) {
        const a = (tris[t * 3] as number) * STRIDE;
        const b = (tris[t * 3 + 1] as number) * STRIDE;
        const d = (tris[t * 3 + 2] as number) * STRIDE;
        const [ax, ay, az] = [v[a] as number, v[a + 1] as number, v[a + 2] as number];
        const [ux, uy, uz] = [(v[b] as number) - ax, (v[b + 1] as number) - ay, (v[b + 2] as number) - az];
        const [wx, wy, wz] = [(v[d] as number) - ax, (v[d + 1] as number) - ay, (v[d + 2] as number) - az];
        const nx = uy * wz - uz * wy;
        const ny = uz * wx - ux * wz;
        const nz = ux * wy - uy * wx;
        const l = Math.hypot(nx, ny, nz) || 1;
        for (const o of [a, b, d]) {
          index[filled++] = used;
          vertex(v[o] as number, v[o + 1] as number, v[o + 2] as number, nx / l, ny / l, nz / l, false);
        }
        continue;
      }
      for (let k = 0; k < 3; k++) {
        const i = tris[t * 3 + k] as number;
        if (slot[i] === 0) {
          const o = i * STRIDE;
          const nz = v[o + 5] as number;
          vertex(v[o] as number, v[o + 1] as number, v[o + 2] as number, v[o + 3] as number, v[o + 4] as number, nz, part === Part.Grille && Math.abs(nz) > 0.5);
          slot[i] = used;
        }
        index[filled++] = (slot[i] as number) - 1;
      }
    }
    if (filled > start) geometry.addGroup(start, filled - start, part);
  }
  geometry.setAttribute('position', new BufferAttribute(positions.slice(0, used * 3), 3));
  geometry.setAttribute('normal', new BufferAttribute(normals.slice(0, used * 3), 3));
  geometry.setAttribute('uv', new BufferAttribute(uvs.slice(0, used * 2), 2));
  geometry.setIndex(indexAttribute(index.subarray(0, filled)));
  return geometry;
}
