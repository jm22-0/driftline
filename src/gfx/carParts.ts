import { BufferAttribute, BufferGeometry, Group, type Material, Mesh, Vector3 } from 'three';
import { clamp } from '../core/mathx';
import type { DamageZones } from '../game/condition';
import { DAMAGE_LOOK, PART_BREAK } from '../game/tuning';
import { edgeKey, indexAttribute } from './carShell';

/*
 * 会掉的零件:尾翼、前唇、前保险杠、翼片、后视镜、侧裙、扩散器、车牌。
 *
 * 模型是按材质并在一起的(一整块碳纤维里有前唇也有尾翼),所以装车之后按**连通块**拆开:
 * 每一块看它的位置算哪个零件。同车型只拆一次,后面的车照着切。
 *
 * 一个零件先松动(歪掉、耷拉着),再脱落:`fallen` 由外面取走,变成地上的一块(`carDebris.ts`)。
 */

export type PartName = keyof typeof PART_BREAK;
const NAMES = Object.keys(PART_BREAK) as PartName[];

export interface CarPart {
  readonly name: PartName;
  /** 装着这个零件的节点;没松动时位姿是单位阵,网格直接在车身坐标里。 */
  readonly node: Group;
  readonly meshes: readonly Mesh[];
  /** 未变形时在车身坐标里的中心和半尺寸。 */
  readonly centre: Vector3;
  readonly half: Vector3;
  gone: boolean;
}

/** 一个连通块的包围盒 → 它属于哪个零件。盒子是车身坐标,左是 +X、前是 +Z。 */
function nameOf(lo: Vector3, hi: Vector3): PartName | null {
  const x = (lo.x + hi.x) / 2;
  const y = (lo.y + hi.y) / 2;
  const z = (lo.z + hi.z) / 2;
  const out = Math.min(Math.abs(lo.x), Math.abs(hi.x));
  if (lo.y > 0.45 && z < -1.5) return 'wing';
  if (hi.y < -0.23 && z > 1.5) return 'splitter';
  if (hi.y < -0.22 && Math.abs(x) > 0.7 && Math.abs(z) < 0.3) return x > 0 ? 'skirtLeft' : 'skirtRight';
  if (out > 0.78 && lo.y > 0.34 && z > 0.65 && z < 0.95) return x > 0 ? 'mirrorLeft' : 'mirrorRight';
  if (out > 0.66 && z > 1.6 && lo.y > -0.12 && hi.y < 0.13) return x > 0 ? 'canardLeft' : 'canardRight';
  // 进气口的横条、角上的小灯:装在保险杠上,跟着它一起掉。
  if (z > 1.6 && lo.y > -0.3 && hi.y < 0.08) return 'bumper';
  const reach = Math.max(Math.abs(lo.x), Math.abs(hi.x));
  if (z < -1.7 && y < -0.08 && hi.y < 0.03 && reach > 0.15 && reach < 0.7) return 'diffuser';
  if (z < -2 && Math.abs(x) < 0.05 && lo.y > 0.04 && hi.y < 0.3 && hi.x - lo.x < 0.6) return 'plate';
  return null;
}

/** 每个三角形属于第几个零件,-1 是不会掉的。 */
function sortTriangles(mesh: Mesh): Int8Array | null {
  const geometry = mesh.geometry;
  const position = geometry.getAttribute('position');
  const index = geometry.getIndex();
  const corners = index === null ? position.count : index.count;
  const corner = (i: number): number => (index === null ? i : index.getX(i));
  const parent = Int32Array.from({ length: position.count }, (_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i] as number] as number;
      i = parent[i] as number;
    }
    return i;
  };
  // 硬边两侧的顶点是分开的,位置相同就算连着。
  const seen = new Map<number, number>();
  const cell = (v: number): number => Math.round((v + 4) * 2000);
  for (let i = 0; i < position.count; i++) {
    const key = (cell(position.getX(i)) * 16384 + cell(position.getY(i))) * 16384 + cell(position.getZ(i));
    const other = seen.get(key);
    if (other === undefined) seen.set(key, i);
    else parent[root(i)] = root(other);
  }
  for (let i = 0; i < corners; i += 3) {
    parent[root(corner(i))] = root(corner(i + 1));
    parent[root(corner(i + 1))] = root(corner(i + 2));
  }
  mesh.updateMatrix();
  const boxes = new Map<number, { lo: Vector3; hi: Vector3 }>();
  const v = new Vector3();
  for (let i = 0; i < position.count; i++) {
    v.fromBufferAttribute(position, i).applyMatrix4(mesh.matrix);
    const box = boxes.get(root(i));
    if (box === undefined) boxes.set(root(i), { lo: v.clone(), hi: v.clone() });
    else {
      box.lo.min(v);
      box.hi.max(v);
    }
  }
  const part = new Map<number, number>();
  for (const [key, { lo, hi }] of boxes) {
    const name = nameOf(lo, hi);
    if (name !== null) part.set(key, NAMES.indexOf(name));
  }
  if (part.size === 0) return null;
  return Int8Array.from({ length: corners / 3 }, (_, t) => part.get(root(corner(t * 3))) ?? -1);
}

/** 挑一部分三角形出来单独成网格:用到的顶点按先后重新编号。 */
class Picked {
  /** 旧编号 → 新编号加一,0 是还没用过。 */
  private readonly slot: Int32Array;
  /** 新编号 → 旧编号。 */
  private readonly from: Int32Array;
  private readonly triangles: Uint32Array;
  private vertices = 0;
  corners = 0;

  constructor(private readonly source: BufferGeometry, corners: number) {
    const count = source.getAttribute('position').count;
    this.slot = new Int32Array(count);
    this.from = new Int32Array(count);
    this.triangles = new Uint32Array(corners);
  }

  add(from: number): void {
    if (this.slot[from] === 0) {
      this.from[this.vertices++] = from;
      this.slot[from] = this.vertices;
    }
    this.triangles[this.corners++] = (this.slot[from] as number) - 1;
  }

  build(out: BufferGeometry): BufferGeometry {
    const { from, vertices } = this;
    for (const [name, attribute] of Object.entries(this.source.attributes)) {
      const size = attribute.itemSize;
      const old = attribute.array;
      const data = new Float32Array(vertices * size);
      for (let i = 0, o = 0; i < vertices; i++) {
        for (let c = 0, at = (from[i] as number) * size; c < size; c++) data[o++] = old[at++] as number;
      }
      out.setAttribute(name, new BufferAttribute(data, size));
    }
    out.setIndex(indexAttribute(this.triangles.subarray(0, this.corners)));
    return out;
  }
}

function pick(source: BufferGeometry, sorted: Int8Array, want: number): BufferGeometry {
  const index = source.getIndex()?.array;
  const picked = new Picked(source, sorted.length * 3);
  for (let t = 0; t < sorted.length; t++) {
    if (sorted[t] !== want) continue;
    for (let c = t * 3; c < t * 3 + 3; c++) picked.add(index === undefined ? c : (index[c] as number));
  }
  return picked.build(new BufferGeometry());
}

/** 把尾翼那几块和其余的分开;哪一半没有就是 null。原来那份用完就扔。 */
export function splitWing(source: BufferGeometry): { wing: BufferGeometry | null; body: BufferGeometry | null } {
  const sorted = sortTriangles(new Mesh(source));
  const wing = NAMES.indexOf('wing');
  if (sorted === null || !sorted.includes(wing)) return { wing: null, body: source };
  const tail = sorted.map((name) => (name === wing ? 1 : 0));
  const halves = { wing: pick(source, tail, 1), body: tail.includes(0) ? pick(source, tail, 0) : null };
  source.dispose();
  return halves;
}

const sorting = new WeakMap<object, (Int8Array | null)[]>();

/** 把 `group` 里会掉的零件各拆成单独的网格。`model` 相同的车网格必须完全相同。`bumper` 是车壳上切下来的那一块。 */
export function carveParts(group: Group, model: object, bumper: Mesh | null): CarPart[] {
  const known = sorting.get(model) ?? [];
  sorting.set(model, known);
  const nodes = new Map<PartName, Group>();
  const nodeOf = (name: PartName): Group => {
    let node = nodes.get(name);
    if (node === undefined) {
      node = new Group();
      node.name = `part-${name}`;
      group.add(node);
      nodes.set(name, node);
    }
    return node;
  };
  if (bumper !== null) nodeOf('bumper').add(bumper);
  const candidates = group.children.filter(
    (child): child is Mesh<BufferGeometry, Material> => child instanceof Mesh && !Array.isArray(child.material) && child.userData['damage'] !== 'fixed',
  );
  candidates.forEach((mesh, slot) => {
    const sorted = known[slot] === undefined ? sortTriangles(mesh) : known[slot];
    known[slot] = sorted;
    if (sorted === null) return;
    const source = mesh.geometry;
    for (const which of new Set(sorted)) {
      const piece = new Mesh(pick(source, sorted, which), mesh.material);
      piece.name = mesh.name;
      piece.castShadow = mesh.castShadow;
      piece.receiveShadow = mesh.receiveShadow;
      piece.userData = { ...mesh.userData };
      mesh.matrix.decompose(piece.position, piece.quaternion, piece.scale);
      const name = NAMES[which];
      (name === undefined ? group : nodeOf(name)).add(piece);
    }
    group.remove(mesh);
    source.dispose();
  });
  const v = new Vector3();
  return [...nodes].map(([name, node]) => {
    const meshes = node.children as Mesh[];
    const lo = new Vector3(Infinity, Infinity, Infinity);
    const hi = lo.clone().negate();
    for (const mesh of meshes) {
      mesh.updateMatrix();
      const position = mesh.geometry.getAttribute('position');
      for (let i = 0; i < position.count; i++) {
        v.fromBufferAttribute(position, i).applyMatrix4(mesh.matrix);
        lo.min(v);
        hi.max(v);
      }
    }
    return { name, node, meshes, centre: lo.clone().add(hi).multiplyScalar(0.5), half: hi.sub(lo).multiplyScalar(0.5), gone: false };
  });
}

/** 这个零件受了多重的伤,1 就是掉。 */
export function strain(name: PartName, zones: DamageZones, spots: DamageZones): number {
  const spec = PART_BREAK[name];
  // 撞在左前角,右边那片翼片不该跟着掉。
  const load = (zones[spec.zone] * (1 + 0.6 * spots[spec.zone] * spec.corner)) / spec.at;
  // 尾翼比车顶还高,底朝天的时候它先着地。
  return name === 'wing' ? Math.max(load, (zones.roof ?? 0) / DAMAGE_LOOK.roofWing) : load;
}

/** 快掉的零件歪着挂在剩下的那个固定点上。 */
export function hang(part: CarPart, load: number): void {
  const spec = PART_BREAK[part.name];
  const t = clamp((load - DAMAGE_LOOK.loose) / (1 - DAMAGE_LOOK.loose), 0, 1);
  const { node, centre, half } = part;
  const [rx, ry, rz] = spec.hang;
  const [px, py, pz] = spec.pivot;
  node.rotation.set(rx * t, ry * t, rz * t);
  pivot.set(centre.x + half.x * px, centre.y + half.y * py, centre.z + half.z * pz);
  node.position.copy(pivot).sub(pivot.applyQuaternion(node.quaternion));
}
const pivot = new Vector3();

const BUMPER_BACK = 1.6;
const BUMPER_TOP = 0.09;

/** 沿 `axis = value` 这个平面把跨过它的三角形切开,切口才是一条直的板缝而不是锯齿。 */
function cutPlane(source: BufferGeometry, axis: 1 | 2, value: number): BufferGeometry {
  const index = source.getIndex();
  if (index === null) return source;
  const old = index.array;
  const position = source.getAttribute('position').array;
  const side = (v: number): number => (position[v * 3 + axis] as number) - value;
  const groups = source.groups.length > 0 ? source.groups : [{ start: 0, count: index.count, materialIndex: 0 }];
  /** 新顶点依次在哪条边(两个旧编号)的几成处。 */
  const made: [number, number, number][] = [];
  const known = new Map<number, number>();
  const first = source.getAttribute('position').count;
  const cross = (a: number, b: number): number => {
    const key = edgeKey(a, b);
    let v = known.get(key);
    if (v === undefined) {
      v = first + made.length;
      made.push([a, b, side(a) / (side(a) - side(b))]);
      known.set(key, v);
    }
    return v;
  };
  const triangles = new Uint32Array(groups.reduce((sum, group) => sum + group.count, 0) * 3);
  let filled = 0;
  const push = (a: number, b: number, c: number): void => {
    triangles[filled++] = a;
    triangles[filled++] = b;
    triangles[filled++] = c;
  };
  const out = new BufferGeometry();
  for (const group of groups) {
    const start = filled;
    for (let i = group.start; i < group.start + group.count; i += 3) {
      let a = old[i] as number;
      let b = old[i + 1] as number;
      let c = old[i + 2] as number;
      const [sa, sb, sc] = [side(a), side(b), side(c)];
      const above = Number(sa > 1e-5) + Number(sb > 1e-5) + Number(sc > 1e-5);
      const below = Number(sa < -1e-5) + Number(sb < -1e-5) + Number(sc < -1e-5);
      if (above + below < 3 || above === 0 || below === 0) {
        push(a, b, c);
        continue;
      }
      // 落单的那个顶点转到最前面,绕序不变。有顶点正好在平面上时不切,挨着的三角形也是同一个判断。
      const lone = above === 1 ? 1 : -1;
      if (sb * lone > 0) [a, b, c] = [b, c, a];
      else if (sc * lone > 0) [a, b, c] = [c, a, b];
      const ab = cross(a, b);
      const ca = cross(c, a);
      push(a, ab, ca);
      push(ab, b, c);
      push(ab, c, ca);
    }
    out.addGroup(start, filled - start, group.materialIndex);
  }
  for (const [name, attribute] of Object.entries(source.attributes)) {
    const size = attribute.itemSize;
    const from = attribute.array;
    const data = new Float32Array((first + made.length) * size);
    data.set(from);
    made.forEach(([a, b, t], i) => {
      for (let c = 0; c < size; c++) data[(first + i) * size + c] = (from[a * size + c] as number) * (1 - t) + (from[b * size + c] as number) * t;
    });
    out.setAttribute(name, new BufferAttribute(data, size));
  }
  out.setIndex(indexAttribute(triangles.subarray(0, filled)));
  return out;
}

/** 把车壳切成 [其余, 前保险杠],材质分组不变。法线是切之前平均好的,接缝看不出来。 */
export function splitBumper(whole: BufferGeometry): [BufferGeometry, BufferGeometry] {
  const shell = cutPlane(cutPlane(whole, 1, BUMPER_TOP), 2, BUMPER_BACK);
  const position = shell.getAttribute('position');
  const at = position.array;
  const index = shell.getIndex()?.array;
  const corners = index?.length ?? position.count;
  const groups = shell.groups.length > 0 ? shell.groups : [{ start: 0, count: corners, materialIndex: 0 }];
  const corner = (i: number): number => (index === undefined ? i : (index[i] as number));
  /** 车壳上属于前保险杠的三角形:轮拱以前、大灯以下。 */
  const front = new Uint8Array(corners / 3);
  for (let t = 0; t < front.length; t++) {
    const a = corner(t * 3) * 3;
    const b = corner(t * 3 + 1) * 3;
    const c = corner(t * 3 + 2) * 3;
    const y = ((at[a + 1] as number) + (at[b + 1] as number) + (at[c + 1] as number)) / 3;
    const z = ((at[a + 2] as number) + (at[b + 2] as number) + (at[c + 2] as number)) / 3;
    front[t] = z > BUMPER_BACK && y < BUMPER_TOP ? 1 : 0;
  }
  const half = (want: number): BufferGeometry => {
    const picked = new Picked(shell, corners);
    const out = new BufferGeometry();
    for (const group of groups) {
      const start = picked.corners;
      for (let i = group.start; i < group.start + group.count; i += 3) {
        if (front[i / 3] !== want) continue;
        for (let c = i; c < i + 3; c++) picked.add(corner(c));
      }
      if (picked.corners > start) out.addGroup(start, picked.corners - start, group.materialIndex);
    }
    return picked.build(out);
  };
  return [half(0), half(1)];
}
