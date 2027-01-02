import { lerp } from '../core/mathx';
import type { Course } from '../game/course';
import { createGroundHit } from '../game/groundQuery';
import { kerbProfile, kerbShare } from '../game/kerb';
import { KERB, TRACK } from '../game/tuning';

/** 截面上的点:离白线外沿多远(米)。头尾各往路面里埋一点,不然贴着的两层会抢深度。 */
const ACROSS = [-0.03, 0, KERB.top, KERB.back, KERB.foot, KERB.foot + 0.03] as const;
const SUNK = -0.012;

export interface RaisedKerbs {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly uvs: Float32Array;
  readonly kerb: Float32Array;
  /** 每个顶点在哪一行,查橡胶痕迹用。 */
  readonly rows: Uint32Array;
}

/**
 * 抬起来的路缘:搭在条带上面的一层,和条带共用材质 —— 红白条、胶痕、缝隙都在着色器里
 * 按横向和弧长画,坐标给对了就自动落在上面。条带自己一格两米多宽,抬不出一米宽的坡。
 */
export function raisedKerbs(course: Course): RaisedKerbs {
  const { samples, spacing } = course.layout;
  const count = samples.length;
  const at: number[] = [];
  const normal: number[] = [];
  const uv: number[] = [];
  const kerb: number[] = [];
  const rows: number[] = [];
  const hit = createGroundHit();

  const ring = (row: number, t: number, side: -1 | 1, share: number): number[][] => {
    const a = samples[row % count];
    const b = samples[(row + 1) % count];
    if (a === undefined || b === undefined) return [];
    return ACROSS.map((beyond) => {
      const lateral = side * (course.halfWidth + beyond);
      const x = lerp(a.x - a.tangentZ * lateral, b.x - b.tangentZ * lateral, t);
      const z = lerp(a.z + a.tangentX * lateral, b.z + b.tangentX * lateral, t);
      course.sample(x, z, hit);
      const ends = beyond < 0 || beyond > KERB.foot;
      return [x, hit.height + (ends || share <= 0 ? SUNK : kerbProfile(beyond) * kerbShare(share)), z, lateral / TRACK.textureScale, ((row + t) * spacing) / TRACK.textureScale, share];
    });
  };
  const put = (p: readonly number[], n: readonly number[], row: number): void => {
    at.push(p[0] as number, p[1] as number, p[2] as number);
    normal.push(n[0] as number, n[1] as number, n[2] as number);
    uv.push(p[3] as number, p[4] as number);
    kerb.push(p[5] as number);
    rows.push(row % count);
  };

  for (let row = 0; row < count; row++) {
    for (const side of [-1, 1] as const) {
      const from = course.kerbAt(row, side);
      const to = course.kerbAt((row + 1) % count, side);
      if (from + to <= 0) continue;
      // 一行分两半:收尾那一行,坡要正好落在红白条停下的地方。
      for (const half of [0, 0.5]) {
        const near = ring(row, half, side, lerp(from, to, half));
        const far = ring(row, half + 0.5, side, lerp(from, to, half + 0.5));
        for (let i = 0; i + 1 < ACROSS.length; i++) {
          const [a, b, c, d] = [near[i], near[i + 1], far[i], far[i + 1]];
          if (a === undefined || b === undefined || c === undefined || d === undefined) continue;
          const u = [0, 1, 2].map((k) => (b[k] as number) - (a[k] as number));
          const v = [0, 1, 2].map((k) => (c[k] as number) - (a[k] as number));
          const n = [0, 1, 2].map((k) => (u[(k + 1) % 3] as number) * (v[(k + 2) % 3] as number) - (u[(k + 2) % 3] as number) * (v[(k + 1) % 3] as number));
          const up = (n[1] as number) < 0 ? -1 : 1;
          const inv = up / (Math.hypot(...n) || 1);
          const face = n.map((value) => value * inv);
          for (const p of up > 0 ? [a, b, c, d, c, b] : [a, c, b, d, b, c]) put(p, face, row);
        }
      }
    }
  }
  return { positions: Float32Array.from(at), normals: Float32Array.from(normal), uvs: Float32Array.from(uv), kerb: Float32Array.from(kerb), rows: Uint32Array.from(rows) };
}
