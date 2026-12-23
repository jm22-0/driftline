import type { BufferGeometry } from 'three';

/*
 * 光追用的几何:减面,再排成一棵包围盒树(BVH),摊平成贴图里的一串浮点数。
 *
 * 树按深度优先排,每个节点记着「这一支整个跳过的话去哪」,着色器里就不需要栈:
 * 打中盒子走下一个,没打中跳过去。
 */

/** 一棵树里一个叶子最多几个三角形。 */
const LEAF = 4;

/** 三角形表:每个顶点 6 个数(位置、法线),每个三角形一个材质号。 */
export interface Triangles {
  readonly corners: number[];
  readonly kinds: number[];
}

/**
 * 按 `cell` 米的格子合并顶点。车壳近十万个三角形,倒影里只要轮廓对、法线顺;
 * 材质不同的分开合并,灯和玻璃的边界才还在。
 */
export function simplify(geometry: BufferGeometry, cell: number, into: Triangles): void {
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const index = geometry.getIndex();
  const total = index?.count ?? position.count;
  const groups = geometry.groups.length > 0 ? geometry.groups : [{ start: 0, count: total, materialIndex: 0 }];
  for (const { start, count, materialIndex = 0 } of groups) {
    const cells = new Map<number, number>();
    const sums: number[] = [];
    // 每个顶点平均被六个三角形用到,只算一次。0 是还没算。
    const known = new Uint32Array(position.count);
    const cellOf = (v: number): number => {
      const done = known[v] as number;
      if (done > 0) return done - 1;
      const x = position.getX(v);
      const y = position.getY(v);
      const z = position.getZ(v);
      const key = (Math.round(x / cell) + 512) * 1048576 + (Math.round(y / cell) + 512) * 1024 + Math.round(z / cell) + 512;
      let id = cells.get(key);
      if (id === undefined) {
        id = sums.length / 7;
        cells.set(key, id);
        sums.push(0, 0, 0, 0, 0, 0, 0);
      }
      const o = id * 7;
      sums[o] = (sums[o] as number) + x;
      sums[o + 1] = (sums[o + 1] as number) + y;
      sums[o + 2] = (sums[o + 2] as number) + z;
      sums[o + 3] = (sums[o + 3] as number) + normal.getX(v);
      sums[o + 4] = (sums[o + 4] as number) + normal.getY(v);
      sums[o + 5] = (sums[o + 5] as number) + normal.getZ(v);
      sums[o + 6] = (sums[o + 6] as number) + 1;
      known[v] = id + 1;
      return id;
    };
    const seen = new Set<number>();
    const ids: number[] = [];
    for (let i = start; i < start + count; i += 3) {
      const a = cellOf(index === null ? i : index.getX(i));
      const b = cellOf(index === null ? i + 1 : index.getX(i + 1));
      const c = cellOf(index === null ? i + 2 : index.getX(i + 2));
      if (a === b || b === c || c === a) continue;
      const lo = Math.min(a, b, c);
      const hi = Math.max(a, b, c);
      const key = (lo * 65536 + (a + b + c - lo - hi)) * 65536 + hi;
      if (seen.has(key)) continue;
      seen.add(key);
      into.kinds.push(materialIndex);
      ids.push(a, b, c);
    }
    // 全部合并完才知道每一格的平均位置。
    for (const id of ids) {
      const o = id * 7;
      const n = sums[o + 6] as number;
      const length = Math.hypot(sums[o + 3] as number, sums[o + 4] as number, sums[o + 5] as number) || 1;
      for (let c = 0; c < 3; c++) into.corners.push((sums[o + c] as number) / n);
      for (let c = 3; c < 6; c++) into.corners.push((sums[o + c] as number) / length);
    }
  }
}

/** 法线和材质号塞进一个浮点数(八面体展开,每个方向 10 位;材质号 4 位)。 */
export function packNormal(x: number, y: number, z: number, kind: number): number {
  const s = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1;
  let u = x / s;
  let v = y / s;
  if (z < 0) {
    const t = u;
    u = (1 - Math.abs(v)) * (t >= 0 ? 1 : -1);
    v = (1 - Math.abs(t)) * (v >= 0 ? 1 : -1);
  }
  const q = (w: number): number => Math.round((w * 0.5 + 0.5) * 1023);
  return kind * 1048576 + q(u) * 1024 + q(v);
}

/** `packNormal` 反过来,法线写进 `out[0..2]`。 */
export function unpackNormal(code: number, out: number[]): void {
  const rest = code % 1048576;
  const u = (Math.floor(rest / 1024) / 1023) * 2 - 1;
  const v = ((rest % 1024) / 1023) * 2 - 1;
  const z = 1 - Math.abs(u) - Math.abs(v);
  const x = z < 0 ? (1 - Math.abs(v)) * (u >= 0 ? 1 : -1) : u;
  const y = z < 0 ? (1 - Math.abs(u)) * (v >= 0 ? 1 : -1) : v;
  const length = Math.hypot(x, y, z) || 1;
  out[0] = x / length;
  out[1] = y / length;
  out[2] = z / length;
}

/** 几棵树挨着放:从第一棵的根走到底就走完全部。所有数都是格子号。 */
export interface Forest {
  /** 三角形从这儿开始,三格一个,`cuts[i]` 是第 i 棵的头一个,末尾多一个收尾。 */
  readonly cuts: readonly number[];
  /** 每棵树的根,末尾多一个收尾。 */
  readonly roots: readonly number[];
}

/** 平的盒子(地面、直墙)没有厚度,射线正好擦过会漏。 */
const SLACK = 1e-3;

/**
 * 三角形挪过之后把盒子重新量一遍,树的结构不动。`data` 四个数一格,格子号同 `RayData`。
 * 节点按深度优先排,从后往前走,轮到父节点时孩子都已经量好了。
 */
export function refit(data: Float32Array, root: number, end: number): void {
  for (let node = end - 2; node >= root; node -= 2) {
    const o = node * 4;
    const code = data[o + 3] as number;
    for (let c = 0; c < 3; c++) {
      let lo = Infinity;
      let hi = -Infinity;
      if (code >= 0) {
        const from = code >> 3;
        for (let v = from; v < from + (code & 7) * 3; v++) {
          lo = Math.min(lo, data[v * 4 + c] as number);
          hi = Math.max(hi, data[v * 4 + c] as number);
        }
        lo -= SLACK;
        hi += SLACK;
      } else {
        const left = o + 8;
        const right = (data[left + 7] as number) * 4;
        lo = Math.min(data[left + c] as number, data[right + c] as number);
        hi = Math.max(data[left + 4 + c] as number, data[right + 4 + c] as number);
      }
      data[o + c] = lo;
      data[o + 4 + c] = hi;
    }
  }
}

/** 一份摊平的数据,四个数一格。节点和三角形混放在一起,下标都是格子号。 */
export class RayData {
  readonly texels: number[] = [];

  /** 加一棵树,返回 [第一个节点的格子号, 结束的格子号]。 */
  add(triangles: Triangles): readonly [number, number] {
    const { roots } = this.plant([triangles]);
    return [roots[0] as number, roots[1] as number];
  }

  plant(trees: readonly Triangles[]): Forest {
    const cuts = [this.texels.length / 4];
    const nodes: number[] = [];
    const starts = [0];
    for (const tree of trees) {
      this.build(tree, nodes);
      cuts.push(this.texels.length / 4);
      starts.push(nodes.length / 4);
    }
    const root = this.texels.length / 4;
    for (let i = 7; i < nodes.length; i += 8) nodes[i] = (nodes[i] as number) + root;
    for (const value of nodes) this.texels.push(value);
    return { cuts, roots: starts.map((s) => s + root) };
  }

  /** 三角形直接写进 `texels`,节点接在 `nodes` 后面(跳转目标先按 `nodes` 里的位置写)。 */
  private build({ corners, kinds }: Triangles, nodes: number[]): void {
    const count = kinds.length;
    const box = new Float64Array(count * 6);
    for (let t = 0; t < count; t++) {
      for (let c = 0; c < 3; c++) {
        const [p, q, r] = [0, 6, 12].map((k) => corners[t * 18 + k + c] as number) as [number, number, number];
        box[t * 6 + c] = Math.min(p, q, r);
        box[t * 6 + 3 + c] = Math.max(p, q, r);
      }
    }
    // 三角形先占好位置,节点里要写它们的格子号。
    const base = this.texels.length / 4;
    const order: number[] = [];
    const build = (list: number[]): void => {
      const o = nodes.length;
      nodes.push(0, 0, 0, -1, 0, 0, 0, 0);
      const lo = [Infinity, Infinity, Infinity];
      const hi = [-Infinity, -Infinity, -Infinity];
      for (const t of list) {
        for (let c = 0; c < 3; c++) {
          lo[c] = Math.min(lo[c] as number, box[t * 6 + c] as number);
          hi[c] = Math.max(hi[c] as number, box[t * 6 + 3 + c] as number);
        }
      }
      for (let c = 0; c < 3; c++) {
        nodes[o + c] = (lo[c] as number) - SLACK;
        nodes[o + 4 + c] = (hi[c] as number) + SLACK;
      }
      if (list.length <= LEAF) {
        nodes[o + 3] = (base + order.length * 3) * 8 + list.length;
        order.push(...list);
      } else {
        let axis = 0;
        for (let c = 1; c < 3; c++) {
          if ((hi[c] as number) - (lo[c] as number) > (hi[axis] as number) - (lo[axis] as number)) axis = c;
        }
        const mid = (t: number): number => (box[t * 6 + axis] as number) + (box[t * 6 + 3 + axis] as number);
        list.sort((p, q) => mid(p) - mid(q));
        build(list.slice(0, list.length >> 1));
        build(list.slice(list.length >> 1));
      }
      nodes[o + 7] = nodes.length / 4;
    };
    if (count > 0) build(Array.from({ length: count }, (_, t) => t));
    for (const t of order) {
      for (let v = 0; v < 3; v++) {
        const o = t * 18 + v * 6;
        const [x, y, z, nx, ny, nz] = corners.slice(o, o + 6) as [number, number, number, number, number, number];
        this.texels.push(x, y, z, packNormal(nx, ny, nz, kinds[t] as number));
      }
    }
  }
}
