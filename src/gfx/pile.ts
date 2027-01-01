import { BufferAttribute, BufferGeometry, Matrix3, Matrix4, Quaternion, Vector3 } from 'three';

/** 颜色,线性反照率。 */
export type Tint = readonly [number, number, number];

/** 盒子要画哪几面。看不见的面不画:一栋楼几千个盒子,大半的面贴着别的东西。 */
export const FACE = { left: 1, right: 2, bottom: 4, top: 8, front: 16, back: 32 } as const;
export const ALL_FACES = 63;

const point = new Vector3();
const facing = new Vector3();

/**
 * 同一种材质的零碎往一堆里扔,最后合成一个网格。
 *
 * 坐标是局部的:x 沿赛道、y 向上、z 往外(离开赛道),`frame` 定这一块摆在哪。
 * 贴图坐标按米算,由材质的贴图自己决定一格几米。
 */
export class Pile {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly uvs: number[] = [];
  private readonly colors: number[] = [];
  private readonly glows: number[] = [];
  private readonly turn = new Matrix3();
  private frame: Matrix4 | null = null;

  /** `glow` 给了就每个顶点多带一对数:[灯照到多少,看得见多少天]。 */
  constructor(private readonly glow: ((x: number, y: number, z: number, nx: number, ny: number, nz: number) => readonly [number, number]) | null = null) {}

  get empty(): boolean {
    return this.positions.length === 0;
  }

  at(frame: Matrix4): this {
    this.frame = frame;
    this.turn.getNormalMatrix(frame);
    return this;
  }

  private vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, tint: Tint): void {
    point.set(x, y, z);
    facing.set(nx, ny, nz);
    if (this.frame !== null) {
      point.applyMatrix4(this.frame);
      facing.applyMatrix3(this.turn).normalize();
    }
    this.positions.push(point.x, point.y, point.z);
    this.normals.push(facing.x, facing.y, facing.z);
    this.uvs.push(u, v);
    this.colors.push(tint[0], tint[1], tint[2]);
    if (this.glow !== null) this.glows.push(...this.glow(x, y, z, nx, ny, nz));
  }

  /**
   * 一块平面:从 `o` 出发,沿 `a`、`b` 两条边(a × b 朝外)。`uv` 是四角的贴图范围 [u0, v0, u1, v1],
   * 不给就按米铺。`cells` 是沿两条边各切几格,烘灯光要切细。
   */
  panel(o: Tint, a: Tint, b: Tint, tint: Tint, uv: readonly [number, number, number, number] | null = null, cells: readonly [number, number] = [1, 1]): void {
    const nx = a[1] * b[2] - a[2] * b[1];
    const ny = a[2] * b[0] - a[0] * b[2];
    const nz = a[0] * b[1] - a[1] * b[0];
    const n = Math.hypot(nx, ny, nz) || 1;
    const range = uv ?? [0, 0, Math.hypot(...a), Math.hypot(...b)];
    const put = (s: number, t: number): void =>
      this.vertex(
        o[0] + a[0] * s + b[0] * t,
        o[1] + a[1] * s + b[1] * t,
        o[2] + a[2] * s + b[2] * t,
        nx / n, ny / n, nz / n,
        range[0] + (range[2] - range[0]) * s,
        range[1] + (range[3] - range[1]) * t,
        tint,
      );
    for (let i = 0; i < cells[0]; i++) {
      for (let j = 0; j < cells[1]; j++) {
        const s0 = i / cells[0];
        const s1 = (i + 1) / cells[0];
        const t0 = j / cells[1];
        const t1 = (j + 1) / cells[1];
        put(s0, t0);
        put(s1, t0);
        put(s1, t1);
        put(s0, t0);
        put(s1, t1);
        put(s0, t1);
      }
    }
  }

  /** 四角随便给的一块,按 a→b→c→d 绕一圈。`uv` 是 a、c 两角的贴图坐标。 */
  quad(corners: readonly [Tint, Tint, Tint, Tint], tint: Tint, uv: readonly [number, number, number, number]): void {
    const [a, b, c, d] = corners;
    const ux = c[0] - a[0];
    const uy = c[1] - a[1];
    const uz = c[2] - a[2];
    const vx = d[0] - b[0];
    const vy = d[1] - b[1];
    const vz = d[2] - b[2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const n = Math.hypot(nx, ny, nz) || 1;
    const put = (p: Tint, u: number, v: number): void => this.vertex(p[0], p[1], p[2], nx / n, ny / n, nz / n, u, v, tint);
    put(a, uv[0], uv[1]);
    put(b, uv[2], uv[1]);
    put(c, uv[2], uv[3]);
    put(a, uv[0], uv[1]);
    put(c, uv[2], uv[3]);
    put(d, uv[0], uv[3]);
  }

  /** 一个三角形,逆时针朝外;贴图坐标直接给。 */
  tri(a: Tint, b: Tint, c: Tint, tint: Tint, uv: readonly [number, number, number, number, number, number]): void {
    const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const [vx, vy, vz] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const n = Math.hypot(nx, ny, nz) || 1;
    [a, b, c].forEach((p, i) => this.vertex(p[0], p[1], p[2], nx / n, ny / n, nz / n, uv[i * 2] as number, uv[i * 2 + 1] as number, tint));
  }

  /** 一个盒子,给两个对角。z 小的那一面是正面(朝赛道)。 */
  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, tint: Tint, faces: number = ALL_FACES): void {
    const w = x1 - x0;
    const h = y1 - y0;
    const d = z1 - z0;
    // 贴图坐标接着局部坐标走,相邻两个盒子的接缝才对得上。
    if (faces & FACE.front) this.panel([x1, y0, z0], [-w, 0, 0], [0, h, 0], tint, [x1, y0, x0, y1]);
    if (faces & FACE.back) this.panel([x0, y0, z1], [w, 0, 0], [0, h, 0], tint, [x0, y0, x1, y1]);
    if (faces & FACE.left) this.panel([x0, y0, z0], [0, 0, d], [0, h, 0], tint, [z0, y0, z1, y1]);
    if (faces & FACE.right) this.panel([x1, y0, z1], [0, 0, -d], [0, h, 0], tint, [z1, y0, z0, y1]);
    if (faces & FACE.top) this.panel([x0, y1, z1], [w, 0, 0], [0, 0, -d], tint, [x0, z1, x1, z0]);
    if (faces & FACE.bottom) this.panel([x0, y0, z0], [w, 0, 0], [0, 0, d], tint, [x0, z0, x1, z1]);
  }

  /** 现成的几何体,`place` 把它摆进局部坐标。 */
  add(geometry: BufferGeometry, place: Matrix4, tint: Tint): void {
    const position = geometry.getAttribute('position');
    const normal = geometry.getAttribute('normal');
    const uv = geometry.getAttribute('uv');
    const index = geometry.getIndex();
    const turn = new Matrix3().getNormalMatrix(place);
    const p = new Vector3();
    const n = new Vector3();
    for (let i = 0; i < (index?.count ?? position.count); i++) {
      const k = index?.getX(i) ?? i;
      p.fromBufferAttribute(position, k).applyMatrix4(place);
      n.fromBufferAttribute(normal, k).applyMatrix3(turn).normalize();
      this.vertex(p.x, p.y, p.z, n.x, n.y, n.z, uv?.getX(k) ?? 0, uv?.getY(k) ?? 0, tint);
    }
  }

  geometry(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.positions), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.normals), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(this.uvs), 2));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.colors), 3));
    if (this.glow !== null) g.setAttribute('glow', new BufferAttribute(new Float32Array(this.glows), 2));
    return g;
  }
}

const up = new Vector3(0, 1, 0);

/** 两点之间一根圆管的摆法。配一根高 1、半径 1 的圆柱。 */
export function rod(a: Tint, b: Tint, radius: number): Matrix4 {
  const from = new Vector3(...a);
  const dir = new Vector3(...b).sub(from);
  const length = dir.length();
  const turn = new Quaternion().setFromUnitVectors(up, dir.normalize());
  return new Matrix4().compose(from.addScaledVector(dir, length / 2), turn, new Vector3(radius, length, radius));
}
