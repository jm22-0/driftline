import { hash } from '../core/hash';
import { BufferAttribute, type BufferGeometry, Matrix3, Matrix4, type Mesh, Quaternion, Vector3 } from 'three';
import { clamp, smoothstep as smooth } from '../core/mathx';
import type { DamageZones } from '../game/condition';
import { CAR, DAMAGE_LOOK } from '../game/tuning';
import { WHEEL_Y } from './carBody';
import { edgeKey, indexAttribute } from './carShell';

/*
 * 车身变形。
 *
 * 整件事是一个**位置 → 位移**的纯函数(`damageField`),车壳、座舱和贴在表面的
 * 零件全部查同一个函数。位移只看位置,所以同一处的顶点必然一起走,接缝不会裂、
 * 零件不会浮空。
 *
 * 法线不重算,而是用位移场的雅可比把**原法线**变过去:`carBody.ts` 的平滑法线
 * 是网格自己平均出来的,分开的网格(车壳/座舱/贴片)各自重算会在交界处留亮线。
 */

const HALF_LENGTH = CAR.bodyLength / 2;
const HALF_BASE = CAR.wheelBase / 2;

/** 轮心周围这个半径内的车身一动不动,到 `ARCH_FREE` 才完全放开。 */
const ARCH_FIXED = 0.365;
const ARCH_FREE = 0.52;

/**
 * 揉皱的钣金,0..1:斜三角晶格上的**线性**插值,得到一块块平面和直的折线。
 * 平滑噪声读起来像融化的蜡,高频噪声像毛刺。`u`/`v` 的单位是「一块板」。
 */
function crumple(u: number, v: number): number {
  const su = u + v * 0.5;
  const sv = v - u * 0.21;
  const iu = Math.floor(su);
  const iv = Math.floor(sv);
  const fu = su - iu;
  const fv = sv - iv;
  if (fu + fv < 1) {
    const a = hash(iu, iv);
    return a + (hash(iu + 1, iv) - a) * fu + (hash(iu, iv + 1) - a) * fv;
  }
  const d = hash(iu + 1, iv + 1);
  return d + (hash(iu, iv + 1) - d) * (1 - fu) + (hash(iu + 1, iv) - d) * (1 - fv);
}

/** 一道折痕:中心高 1,两侧直线落到 0。 */
function ridge(t: number, width: number): number {
  return Math.max(0, 1 - (Math.sqrt(t * t + 0.0003) - 0.0173) / width);
}

/** 圆滑的折痕。车门是大平面,网格又粗,直棱的法线会断成一级级台阶。 */
function swell(t: number, width: number): number {
  return Math.exp(-((t / width) ** 2));
}

/** 离最近轮心的侧视距离决定的放行系数;车身中间(轮子够不到)不受限。 */
function archMask(x: number, y: number, z: number): number {
  const near = smooth(0.45, 0.62, Math.abs(x));
  if (near === 0) return 1;
  const d = Math.hypot(y - WHEEL_Y, Math.abs(z) - HALF_BASE);
  return 1 - near * (1 - smooth(ARCH_FIXED, ARCH_FREE, d));
}

/** 正中间挨的撞击。 */
const CENTRED: DamageZones = { front: 0, rear: 0, left: 0, right: 0 };

/**
 * 车身局部坐标 (x, y, z) 处的位移写进 `out[0..2]`,漆面破损程度写进 `out[3]`。
 * `spots` 是每个区撞在哪儿(见 `CarCondition.spots`),凹坑长在那儿。
 */
export function damageField(
  x: number,
  y: number,
  z: number,
  zones: DamageZones,
  out: Float64Array,
  spots: DamageZones = CENTRED,
): void {
  let dx = 0;
  let dy = 0;
  let dz = 0;
  let paint = 0;
  const end = z > 0 ? 1 : -1;
  const a = z > 0 ? zones.front : zones.rear;
  const along = Math.abs(z);
  // 尾翼架在支柱上,车尾挨撞它是整片断掉,不跟着钣金起皱。
  const reach = z > 0 ? 1 : 1 - smooth(0.4, 0.47, y);
  if (a > 0 && along > 1.3 && reach > 0) {
    const dyWheel = y - WHEEL_Y;
    // 压缩从轮拱开口**外面**才开始:靠「够不着」保证不穿轮,而不是事后遮罩 ——
    // 遮罩会在轮拱边上把钣金折叠过来。
    const start = Math.max(1.38, HALF_BASE + 0.012 + Math.sqrt(Math.max(0, 0.137 - dyWheel * dyWheel)));
    const u = clamp((along - start) / (HALF_LENGTH - start), 0, 1);
    // 接近直线的剖面:斜率始终小于 1/最大压缩量,站位之间不会互相穿越。
    const profile = 0.7 * u + 0.3 * u * u * (3 - 2 * u);
    // 压入深度只看 (x, y),不看 z —— 同样是为了不翻面。
    const at = z > 0 ? spots.front : spots.rear;
    const centre = at * 0.62 - end * 0.12;
    const hit = Math.exp(-((x - centre) ** 2) / 0.1);
    // 撞在角上:那个角整个缩进去,另一头几乎不动。
    const lean = at * clamp(x / 0.7, -1, 1);
    const facet = crumple(x * 2.6 + end * 3.1, y * 3.4);
    dz = -end * DAMAGE_LOOK.endCrush * a * reach * clamp(0.3 + 0.36 * lean + 0.5 * hit + 0.16 * facet, 0.06, 1) * profile;

    const mask = archMask(x, y, z);
    const top = smooth(0.03, 0.17, y);
    // 机盖/尾盖折成一顶帐篷:折线从撞击点斜着往两边跑,中间拱、两头平。横贯的平行
    // 皱褶读起来像一张嘴。
    const off = Math.abs(x - centre);
    const bend = 0.34 * off + 0.05 * (crumple(x * 2.5 + 11, end * 5) - 0.5);
    const tent = 1 - 0.75 * smooth(0.1, 0.75, off);
    const buckle =
      0.15 * tent * ridge(along - 1.6 - bend, 0.18) +
      0.05 * ridge(x - centre * 0.8 - 0.25 * (along - 1.7), 0.12) * smooth(1.5, 1.7, along) -
      0.03 * ridge(x - centre * 0.8 + 0.3 + 0.5 * (along - 1.7), 0.1) * smooth(1.55, 1.75, along);
    const envelope = smooth(1.4, 1.75, along);
    // 细皱只长在机盖、尾盖上。竖着的那一面(保险杠、尾灯条)皱成波浪就像塑料膜。
    const wrinkle = envelope * 0.07 * (0.15 + 0.85 * top) * (crumple(x * 4.4 + y, z * 4.6) - 0.5);
    // 折痕到端面前收掉,不然尾灯条、机盖前沿会被折成 W 形。
    const inboard = 1 - smooth(1.78, 1.98, along);
    dy = a * reach * mask * (buckle * top * inboard - 0.07 * profile * (0.4 + 0.6 * hit) + wrinkle);
    dx = a * reach * mask * envelope * 0.05 * (crumple(z * 3.2 + 5, y * 4) - 0.5);
    paint = a * reach * smooth(1.3, 1.9, along) * clamp(0.42 + 0.4 * lean + 0.6 * hit, 0.1, 1);
  }

  const side = x > 0 ? 1 : -1;
  const b = x > 0 ? zones.left : zones.right;
  if (b > 0) {
    const env =
      smooth(0.42, 0.72, Math.abs(x)) *
      (1 - smooth(0.42, 0.64, y)) *
      (1 - smooth(0.55, 1.3, Math.abs(z + 0.05)));
    if (env > 0) {
      const at = x > 0 ? spots.left : spots.right;
      const mask = archMask(x, y, z);
      const uneven = 0.5 + 0.5 * Math.sin(z * 7.3 + side * 2.1 + y * 5) * Math.cos(z * 3.1 - y * 9);
      // 撞击点一个大坑,外加一道顺着车身斜下去的折线 —— 「侧面被别车怼过」的形状。
      const bowl = 1 - smooth(0.2, 0.56, Math.hypot(z - at * 0.55 + 0.1 + (y - 0.1) * 0.35, (y - 0.08) * 1.5));
      const crease = swell(y - 0.12 - 0.14 * (z - at * 0.55), 0.06);
      const lip = swell(y - 0.29 + 0.05 * z, 0.055);
      const depth =
        DAMAGE_LOOK.sideCrush * clamp(0.1 + 0.6 * bowl + 0.1 * uneven + 0.3 * crease - 0.25 * lip, 0, 1);
      dx -= side * b * env * mask * depth;
      dy += b * env * mask * 0.02 * (uneven - 0.5);
      paint = Math.max(paint, clamp(b * env * (0.45 + 0.4 * bowl + 0.8 * crease), 0, 1));
    }
  }
  const c = zones.roof ?? 0;
  if (c > 0) {
    // 腰线以上越高塌得越多;尾翼不算,它是整片断掉。立柱跟着往里折,车顶往没着地的那边歪。
    const high = smooth(0.4, 0.72, y) * (1 - smooth(1.45, 1.62, along));
    if (high > 0) {
      const at = spots.roof ?? 0;
      const lean = at * clamp(x / 0.5, -1, 1);
      const facet = crumple(x * 2.3 + 7, z * 1.9);
      const fold = swell(z + 0.15 + 0.3 * x, 0.2);
      dy -= c * high * DAMAGE_LOOK.roofCrush * clamp(0.42 + 0.4 * lean + 0.3 * facet + 0.25 * fold, 0.05, 1.15);
      dx -= c * high * DAMAGE_LOOK.roofLean * (at + 0.25 * (crumple(z * 2.7, y * 3 + 4) - 0.5));
      dz -= c * high * 0.05 * (0.5 + facet);
      paint = Math.max(paint, clamp(c * high * (0.75 + 0.5 * lean + 0.5 * facet), 0, 1));
    }
  }
  out[0] = dx;
  out[1] = dy;
  out[2] = dz;
  out[3] = paint;
}

/** 超过这个尺寸的零件逐顶点变形,小的按中心整体挪。 */
const RIGID_SIZE = 0.2;
/** 折痕要折得出棱角,网格得比折痕细。 */
const MAX_EDGE = 0.085;
/** 贴在表面的件切得更细,折痕处的弦高差才不会让车身从底下顶出来。 */
const MAX_EDGE_DECAL = 0.045;
/** 表面件额外抬起(米,按损伤程度),同样是盖住弦高差。 */
const DECAL_LIFT = 0.009;
const EPS = 0.006;
/** 变形最多把钣金顶出去多远(米)。 */
const SWELL = 0.3;

/**
 * 把过大的三角形对半切开。车头尾端盖、前格栅板、尾灯盒原本只有一圈轮廓点,
 * 没有内部顶点就没法皱。按**边长**决定切不切,相邻三角形(包括不共享顶点的)
 * 得到同样的切法,不会裂缝。
 */
function refineGeometry(geometry: BufferGeometry, maxEdge: number): void {
  const names = ['position', 'normal', 'uv'].filter((n) => geometry.getAttribute(n) !== undefined);
  const sizes = names.map((n) => geometry.getAttribute(n).itemSize);
  // 中点按双精度往下接着算,最后才落回单精度:中途舍入的话,两侧各算各的边会差一位。
  const data = names.map((n) => Float64Array.from(geometry.getAttribute(n).array));
  const source = geometry.getIndex();
  if (source === null) return;
  const groups = geometry.groups.length > 0 ? geometry.groups : [{ start: 0, count: source.count, materialIndex: 0 }];
  let vertices = geometry.getAttribute('position').count;
  const mids = new Map<number, number>();
  // 平方和离门槛远就不用真去开方;贴着门槛的才按 `Math.hypot` 定,切法差一条边整张网格就变了。
  const [surely, hardly] = [maxEdge * maxEdge * (1 + 1e-12), maxEdge * maxEdge * (1 - 1e-12)];
  const long = (a: number, b: number): boolean => {
    const pos = data[0] as Float64Array;
    const x = (pos[a * 3] as number) - (pos[b * 3] as number);
    const y = (pos[a * 3 + 1] as number) - (pos[b * 3 + 1] as number);
    const z = (pos[a * 3 + 2] as number) - (pos[b * 3 + 2] as number);
    const square = x * x + y * y + z * z;
    return square > surely || (square >= hardly && Math.hypot(x, y, z) > maxEdge);
  };
  const mid = (a: number, b: number): number => {
    const key = edgeKey(a, b);
    const known = mids.get(key);
    if (known !== undefined) return known;
    const index = vertices++;
    for (let i = 0; i < data.length; i++) {
      const size = sizes[i] as number;
      let d = data[i] as Float64Array;
      if ((index + 1) * size > d.length) {
        const wider = new Float64Array(d.length * 2);
        wider.set(d);
        data[i] = d = wider;
      }
      for (let c = 0; c < size; c++) d[index * size + c] = ((d[a * size + c] as number) + (d[b * size + c] as number)) / 2;
    }
    mids.set(key, index);
    return index;
  };
  let parts = groups.map((g): Batch => {
    const tris = Int32Array.from(source.array.slice(g.start, g.start + g.count));
    return { tris, short: new Uint8Array(Math.ceil(tris.length / 3)), used: tris.length, open: Math.ceil(tris.length / 3) };
  });
  for (let pass = 0; pass < 12 && parts.some((part) => part.open > 0); pass++) {
    parts = parts.map((part) => halve(part, long, mid));
  }
  names.forEach((n, i) => {
    const size = sizes[i] as number;
    geometry.setAttribute(n, new BufferAttribute(new Float32Array((data[i] as Float64Array).subarray(0, vertices * size)), size));
  });
  const hadGroups = geometry.groups.length > 0;
  const materialIndices = groups.map((g) => g.materialIndex ?? 0);
  geometry.clearGroups();
  const index = new Uint32Array(parts.reduce((sum, part) => sum + part.used, 0));
  let at = 0;
  parts.forEach(({ tris, used }, i) => {
    if (hadGroups) geometry.addGroup(at, used, materialIndices[i]);
    index.set(tris.subarray(0, used), at);
    at += used;
  });
  geometry.setIndex(indexAttribute(index));
}

/** 一组材质的三角形。三条边都够短的(`short`)以后不会再变,后面几遍照抄。 */
interface Batch {
  readonly tris: Int32Array;
  readonly short: Uint8Array;
  readonly used: number;
  /** 还没确认够短的有几个。 */
  readonly open: number;
}

/** 所有三角形过一遍,长边对半切。新三角形留在原来的位置上。 */
function halve({ tris, short, used, open }: Batch, long: (a: number, b: number) => boolean, mid: (a: number, b: number) => number): Batch {
  const count = Math.ceil(used / 3);
  const next = new Int32Array((count + open * 3) * 3);
  const done = new Uint8Array(count + open * 3);
  let o = 0;
  let left = 0;
  const push = (a: number, b: number, c: number): void => {
    next[o] = a;
    next[o + 1] = b;
    next[o + 2] = c;
    o += 3;
  };
  for (let t = 0; t < count; t++) {
    let a = tris[t * 3] as number;
    let b = tris[t * 3 + 1] as number;
    let c = tris[t * 3 + 2] as number;
    const ab = short[t] === 0 && long(a, b);
    const bc = short[t] === 0 && long(b, c);
    const ca = short[t] === 0 && long(c, a);
    const cuts = Number(ab) + Number(bc) + Number(ca);
    if (cuts === 0) {
      done[o / 3] = 1;
      push(a, b, c);
      continue;
    }
    left += cuts + 1;
    if (cuts === 3) {
      const p0 = mid(a, b);
      const p1 = mid(b, c);
      const p2 = mid(c, a);
      push(a, p0, p2);
      push(p0, b, p1);
      push(p2, p1, c);
      push(p0, p1, p2);
      continue;
    }
    // 轮换顶点顺序(绕序不变),让要切的边落在固定位置。
    if (cuts === 1 ? bc : !ab) [a, b, c] = [b, c, a];
    else if (cuts === 1 ? ca : !bc) [a, b, c] = [c, a, b];
    const p0 = mid(a, b);
    if (cuts === 1) {
      push(a, p0, c);
      push(p0, b, c);
    } else {
      const p1 = mid(b, c);
      push(p0, b, p1);
      push(a, p0, p1);
      push(a, p1, c);
    }
  }
  return { tris: next, short: done, used: o, open: left };
}

/**
 * 切好的网格,按「车型 + 零件序号」存。同一种车型的车壳几何完全一样,只有颜色
 * 不同;切一次要几十毫秒,每辆车(含幽灵)各切一遍,开局就多等将近半秒。
 */
const refined = new WeakMap<object, BufferGeometry[]>();

/**
 * 把 `geometry` 换成切细的版本。
 *
 * 数据每辆车拷一份,不共用同一个 `BufferAttribute`:three 在一个几何 dispose 时会删掉
 * 它名下的 GPU 缓冲,别的车还在用的话画出来就是乱的。拷贝本身不到一毫秒。
 */
function refineShared(model: object, geometry: BufferGeometry, slot: number, maxEdge: number, toCar: Matrix4): void {
  const parts = refined.get(model) ?? [];
  refined.set(model, parts);
  let master = parts[slot];
  if (master === undefined) {
    master = geometry.clone();
    refineGeometry(master, maxEdge);
    const position = master.getAttribute('position');
    const rest = new Float32Array(position.count * 3);
    for (let i = 0; i < position.count; i++) {
      p.fromBufferAttribute(position, i).applyMatrix4(toCar).toArray(rest, i * 3);
    }
    master.setAttribute('aRest', new BufferAttribute(rest, 3));
    parts[slot] = master;
  }
  for (const name of Object.keys(master.attributes)) {
    geometry.setAttribute(name, (master.getAttribute(name) as BufferAttribute).clone());
  }
  geometry.setAttribute(
    'aDamage',
    new BufferAttribute(new Float32Array(master.getAttribute('position').count), 1),
  );
  geometry.setIndex(master.getIndex()?.clone() ?? null);
  geometry.clearGroups();
  for (const group of master.groups) {
    geometry.addGroup(group.start, group.count, group.materialIndex);
  }
}

/** 这一次钣金重算到哪儿了:没有要算的、还没算完、刚换上新的样子。 */
export type Denting = 'idle' | 'working' | 'done';

interface SoftPart {
  readonly geometry: BufferGeometry;
  /** 这一轮动过的顶点范围,含头不含尾;`to` 是 0 就是没动过。 */
  from: number;
  to: number;
  readonly position: Float32Array;
  readonly normal: Float32Array;
  /** 未变形时的车身局部坐标。 */
  readonly rest: Float32Array;
  /** 网格局部 → 车身局部,及其逆。零件的父节点(`group` 或零件节点)平时都是单位阵。 */
  readonly toCar: Matrix4;
  readonly fromCar: Matrix4;
  readonly lift: number;
}

interface RigidPart {
  readonly mesh: Mesh;
  readonly position: Vector3;
  readonly quaternion: Quaternion;
  readonly lift: number;
}

export interface DamageTarget {
  readonly mesh: Mesh;
  /** 贴在车身表面的薄件。 */
  readonly decal: boolean;
}

const centre = new Float64Array(4);
const probe = new Float64Array(4);
const jacobian = new Float64Array(9);
const p = new Vector3();
const n = new Vector3();
const disp = new Vector3();
const col0 = new Vector3();
const col1 = new Vector3();
const col2 = new Vector3();
const cofactorN = new Vector3();
const cross = new Vector3();
const linear = new Matrix3();
const inverseLinear = new Matrix3();
const basis = new Matrix4();
const turn = new Quaternion();

/** 车头/车尾那一区够不够得着这一点。界限比位移场本身宽一点。 */
function endReach(z: number): boolean {
  return Math.abs(z) > 1.29;
}

function sideReach(x: number, y: number, z: number): boolean {
  return Math.abs(x) > 0.41 && y < 0.65 && Math.abs(z) < 1.37;
}

function roofReach(y: number, z: number): boolean {
  return y > 0.39 && Math.abs(z) < 1.63;
}

/** 写 `centre`(位移与漆损)和三列 I + ∂d/∂p。返回这一点是否受影响。 */
function sample(at: Vector3, zones: DamageZones, spots: DamageZones): boolean {
  // 大部分顶点哪个区都够不着,省下四次位移场(重算耗时的大头)。
  const end = at.z > 0 ? zones.front : zones.rear;
  const side = at.x > 0 ? zones.left : zones.right;
  const roof = zones.roof ?? 0;
  if (!(end > 0 && endReach(at.z)) && !(side > 0 && sideReach(at.x, at.y, at.z)) && !(roof > 0 && roofReach(at.y, at.z))) {
    centre.fill(0);
    return false;
  }
  damageField(at.x, at.y, at.z, zones, centre, spots);
  let moved = centre[0] !== 0 || centre[1] !== 0 || centre[2] !== 0 || centre[3] !== 0;
  for (let axis = 0; axis < 3; axis++) {
    damageField(
      at.x + (axis === 0 ? EPS : 0),
      at.y + (axis === 1 ? EPS : 0),
      at.z + (axis === 2 ? EPS : 0),
      zones,
      probe,
      spots,
    );
    for (let c = 0; c < 3; c++) {
      const d = ((probe[c] as number) - (centre[c] as number)) / EPS;
      if (d !== 0) moved = true;
      jacobian[axis * 3 + c] = d + (axis === c ? 1 : 0);
    }
  }
  col0.fromArray(jacobian, 0);
  col1.fromArray(jacobian, 3);
  col2.fromArray(jacobian, 6);
  return moved;
}

/** 表面件抬起的方向:超椭球法线,连续、朝外,不依赖零件自己(细带的法线是零)。 */
function outward(at: Vector3, out: Vector3): Vector3 {
  return out
    .set((at.x / 0.9) ** 3 / 0.9, ((at.y - 0.02) / 0.4) ** 3 / 0.4, (at.z / HALF_LENGTH) ** 7 / HALF_LENGTH)
    .normalize();
}

/**
 * 车身坐标里的一个点:位置和法线就地弯成撞过的样子,返回漆面破损程度。
 * 倒影里的替身(`rayMirror.ts`)和真车身用的是同一个位移场,形状才对得上。
 */
export function bend(at: Vector3, normal: Vector3, zones: DamageZones, spots: DamageZones): number {
  if (!sample(at, zones, spots)) return 0;
  cofactorN.set(0, 0, 0);
  cofactorN.addScaledVector(cross.crossVectors(col1, col2), normal.x);
  cofactorN.addScaledVector(cross.crossVectors(col2, col0), normal.y);
  cofactorN.addScaledVector(cross.crossVectors(col0, col1), normal.z);
  normal.copy(cofactorN).normalize();
  at.x += centre[0] as number;
  at.y += centre[1] as number;
  at.z += centre[2] as number;
  return centre[3] as number;
}

/** 把算好的那一段传上显卡。 */
function show(part: SoftPart): void {
  if (part.to === 0) return;
  for (const name of ['position', 'normal', 'aDamage'] as const) {
    const attribute = part.geometry.getAttribute(name) as BufferAttribute;
    attribute.addUpdateRange(part.from * attribute.itemSize, (part.to - part.from) * attribute.itemSize);
    attribute.needsUpdate = true;
  }
  part.to = 0;
}

const stepped = (now: number, was: number): boolean => Math.abs(now - was) > DAMAGE_LOOK.updateStep || (now === 0 && was !== 0);

export class CarDamageRig {
  private readonly soft: SoftPart[] = [];
  private readonly rigid: RigidPart[] = [];
  /** [车尾, 车头] / [右, 左] 这一次有没有变。 */
  private readonly dirtyEnd = [false, false];
  private readonly dirtySide = [false, false];
  private dirtyRoof = false;
  /** 正在算的这一轮:算到第几个零件、它的第几个顶点。 */
  private working = false;
  private part = 0;
  private vertex = 0;
  private readonly applied = { front: 0, rear: 0, left: 0, right: 0, roof: 0 };
  private readonly spots = { front: 0, rear: 0, left: 0, right: 0, roof: 0 };

  /** `model` 相同的车共用切好的网格,所以零件清单也必须完全相同。 */
  constructor(model: object, targets: readonly DamageTarget[]) {
    for (let slot = 0; slot < targets.length; slot++) {
      const { mesh, decal } = targets[slot] as DamageTarget;
      const geometry = mesh.geometry;
      geometry.computeBoundingBox();
      const box = geometry.boundingBox;
      if (box === null) continue;
      box.getSize(p);
      const lift = decal ? DECAL_LIFT : 0;
      if (Math.max(p.x, p.y, p.z) <= RIGID_SIZE) {
        this.rigid.push({ mesh, position: mesh.position.clone(), quaternion: mesh.quaternion.clone(), lift });
        continue;
      }
      mesh.updateMatrix();
      const toCar = mesh.matrix.clone();
      refineShared(model, geometry, slot, decal ? MAX_EDGE_DECAL : MAX_EDGE, toCar);
      const position = geometry.getAttribute('position') as BufferAttribute;
      const normal = geometry.getAttribute('normal') as BufferAttribute;
      // 包围球一次放够,撞瘪、鼓包都出不去,以后不用再扫一遍顶点。
      geometry.computeBoundingSphere();
      if (geometry.boundingSphere !== null) geometry.boundingSphere.radius += SWELL;
      this.soft.push({
        geometry,
        from: 0,
        to: 0,
        position: (position.array as Float32Array).slice(),
        normal: (normal.array as Float32Array).slice(),
        rest: geometry.getAttribute('aRest').array as Float32Array,
        toCar,
        fromCar: toCar.clone().invert(),
        lift,
      });
    }
  }

  /**
   * 损伤变化够大才重算。`slice` 是这一次最多算多少个顶点:整车一口气算完要几十毫秒,正好卡在撞上的
   * 那一帧。摊开算的时候画面上还是旧样子,全算完才一起换上;不给就当场算完。
   */
  update(zones: DamageZones, spots: DamageZones = CENTRED, slice = Infinity): Denting {
    if (!this.working && !this.begin(zones, spots)) return 'idle';
    if (!this.advance(slice)) return 'working';
    // 要当场算完的:刚收尾的可能是上一轮的旧数,再对一遍。
    if (slice === Infinity && this.begin(zones, spots)) this.advance(slice);
    return 'done';
  }

  private begin(zones: DamageZones, spots: DamageZones): boolean {
    const a = this.applied;
    const s = this.spots;
    if (
      !stepped(zones.front, a.front) &&
      !stepped(zones.rear, a.rear) &&
      !stepped(zones.left, a.left) &&
      !stepped(zones.right, a.right) &&
      !stepped(zones.roof ?? 0, a.roof)
    ) {
      return false;
    }
    // 只重算够得着「变了的那一区」的顶点:车已经四面全损时再挨一下,不该重算整车。
    this.dirtyEnd[0] = zones.rear !== a.rear || spots.rear !== s.rear;
    this.dirtyEnd[1] = zones.front !== a.front || spots.front !== s.front;
    this.dirtySide[0] = zones.right !== a.right || spots.right !== s.right;
    this.dirtySide[1] = zones.left !== a.left || spots.left !== s.left;
    this.dirtyRoof = (zones.roof ?? 0) !== a.roof || (spots.roof ?? 0) !== s.roof;
    a.roof = zones.roof ?? 0;
    s.roof = spots.roof ?? 0;
    a.front = zones.front;
    a.rear = zones.rear;
    a.left = zones.left;
    a.right = zones.right;
    s.front = spots.front;
    s.rear = spots.rear;
    s.left = spots.left;
    s.right = spots.right;
    this.working = true;
    this.part = 0;
    this.vertex = 0;
    return true;
  }

  /** 接着算。全部算完、换上新样子才返回 true。 */
  private advance(slice: number): boolean {
    let left = slice;
    while (this.part < this.soft.length) {
      left = this.deform(this.soft[this.part] as SoftPart, this.applied, left);
      if (left <= 0) return false;
      this.part++;
      this.vertex = 0;
    }
    for (const part of this.soft) show(part);
    for (const part of this.rigid) this.move(part, this.applied);
    this.working = false;
    return true;
  }

  /** 从 `this.vertex` 接着算,最多重算 `slice` 个顶点。返回还剩几个名额,0 就是没算完。 */
  private deform(part: SoftPart, zones: DamageZones, slice: number): number {
    const position = part.geometry.getAttribute('position') as BufferAttribute;
    const normal = part.geometry.getAttribute('normal') as BufferAttribute;
    const damage = part.geometry.getAttribute('aDamage') as BufferAttribute;
    const out = position.array as Float32Array;
    const outN = normal.array as Float32Array;
    linear.setFromMatrix4(part.toCar);
    inverseLinear.setFromMatrix4(part.fromCar);
    let left = slice;
    for (let i = this.vertex; i < position.count; i++) {
      const o = i * 3;
      p.fromArray(part.rest, o);
      const stale =
        (this.dirtyEnd[p.z > 0 ? 1 : 0] === true && endReach(p.z)) ||
        (this.dirtySide[p.x > 0 ? 1 : 0] === true && sideReach(p.x, p.y, p.z)) ||
        (this.dirtyRoof && roofReach(p.y, p.z));
      if (!stale) {
        continue;
      }
      if (left <= 0) {
        this.vertex = i;
        return 0;
      }
      left--;
      if (part.to === 0) part.from = i;
      part.to = i + 1;
      if (!sample(p, zones, this.spots)) {
        // 原样拷回,归零才能逐位还原。
        for (let c = 0; c < 3; c++) {
          out[o + c] = part.position[o + c] as number;
          outN[o + c] = part.normal[o + c] as number;
        }
        damage.setX(i, 0);
        continue;
      }
      disp.set(centre[0] as number, centre[1] as number, centre[2] as number);
      const amount = centre[3] as number;
      if (part.lift > 0) disp.addScaledVector(outward(p, cross), part.lift * Math.min(1, amount * 2));
      disp.applyMatrix3(inverseLinear);
      out[o] = (part.position[o] as number) + disp.x;
      out[o + 1] = (part.position[o + 1] as number) + disp.y;
      out[o + 2] = (part.position[o + 2] as number) + disp.z;

      // 法线用余子式矩阵变换(和逆转置同方向,免一次求逆)。
      n.fromArray(part.normal, o).applyMatrix3(linear);
      cofactorN.set(0, 0, 0);
      cofactorN.addScaledVector(cross.crossVectors(col1, col2), n.x);
      cofactorN.addScaledVector(cross.crossVectors(col2, col0), n.y);
      cofactorN.addScaledVector(cross.crossVectors(col0, col1), n.z);
      cofactorN.applyMatrix3(inverseLinear).normalize();
      cofactorN.toArray(outN, o);
      damage.setX(i, amount);
    }
    // 名额刚好用完也算算完了这一件。
    return Math.max(1, left);
  }

  private move(part: RigidPart, zones: DamageZones): void {
    p.copy(part.position);
    if (!sample(p, zones, this.spots)) {
      part.mesh.position.copy(part.position);
      part.mesh.quaternion.copy(part.quaternion);
      return;
    }
    part.mesh.position.set(
      p.x + (centre[0] as number),
      p.y + (centre[1] as number),
      p.z + (centre[2] as number),
    );
    if (part.lift > 0) {
      part.mesh.position.addScaledVector(outward(p, cross), part.lift * Math.min(1, (centre[3] as number) * 2));
    }
    // 零件跟着所在的那块钣金歪过去:雅可比正交化后取旋转部分。
    col2.normalize();
    col1.addScaledVector(col2, -col1.dot(col2)).normalize();
    col0.crossVectors(col1, col2);
    basis.makeBasis(col0, col1, col2);
    turn.setFromRotationMatrix(basis);
    part.mesh.quaternion.copy(turn).multiply(part.quaternion);
  }
}
