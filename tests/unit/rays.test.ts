import { BufferAttribute, BufferGeometry, SphereGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import { RAYS } from '../../src/game/tuning';
import { PLAYER_STYLE } from '../../src/gfx/carStyles';
import { createCraft } from '../../src/gfx/craft';
import { createPalette } from '../../src/gfx/palette';
import { bendProxy, carProxy, copyForest, sharedCorners } from '../../src/gfx/rayProxy';
import { RayData, type Triangles, packNormal, simplify, unpackNormal } from '../../src/gfx/rayTree';
import { Rng } from '../../src/core/rng';

type V = readonly [number, number, number];

/** 和着色器里同一套走法,用来核对树本身。返回最近的距离和走了几步。 */
function walk(data: RayData, [root, end]: readonly [number, number], from: V, dir: V): { t: number; steps: number } {
  const at = (i: number, c: number): number => data.texels[i * 4 + c] as number;
  let node = root;
  let far = Infinity;
  let steps = 0;
  while (node < end) {
    steps++;
    let enter = 0;
    let leave = far;
    for (const c of [0, 1, 2] as const) {
      const a = (at(node, c) - from[c]) / dir[c];
      const b = (at(node + 1, c) - from[c]) / dir[c];
      enter = Math.max(enter, Math.min(a, b));
      leave = Math.min(leave, Math.max(a, b));
    }
    if (enter > leave) {
      node = at(node + 1, 3);
      continue;
    }
    const code = at(node, 3);
    node += 2;
    if (code < 0) continue;
    for (let k = 0; k < (code & 7); k++) {
      const v = (code >> 3) + k * 3;
      const t = hit([0, 1, 2].map((j) => [at(v + j, 0), at(v + j, 1), at(v + j, 2)] as V), from, dir);
      if (t < far) far = t;
    }
  }
  return { t: far, steps };
}

const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V, b: V): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

function hit(corner: readonly V[], from: V, dir: V): number {
  const [p, q, r] = corner as [V, V, V];
  const e = sub(q, p);
  const g = sub(r, p);
  const h = cross(dir, g);
  const det = dot(e, h);
  if (Math.abs(det) < 1e-9) return Infinity;
  const s = sub(from, p);
  const u = dot(s, h) / det;
  const w = cross(s, e);
  const v = dot(dir, w) / det;
  const t = dot(g, w) / det;
  return u < 0 || v < 0 || u + v > 1 || t < 1e-3 ? Infinity : t;
}

function nearest({ corners, kinds }: Triangles, from: V, dir: V): number {
  let best = Infinity;
  for (let t = 0; t < kinds.length; t++) {
    const tri = [0, 6, 12].map((k) => corners.slice(t * 18 + k, t * 18 + k + 3) as unknown as V);
    best = Math.min(best, hit(tri, from, dir));
  }
  return best;
}

const make = (): ReturnType<typeof createCraft> => createCraft(new Rng(1), createPalette(new Rng(1)), PLAYER_STYLE);
/** 整辆车并成一堆三角形。 */
function whole(): Triangles {
  const { trees } = carProxy(PLAYER_STYLE, make().parts);
  return { corners: trees.flatMap((t) => t.corners), kinds: trees.flatMap((t) => t.kinds) };
}

describe('反射光追的几何', () => {
  it('树找到的最近交点和逐个三角形试出来的一样,步数在着色器的上限以内', () => {
    const { trees } = carProxy(PLAYER_STYLE, make().parts);
    const car = whole();
    const data = new RayData();
    // 前面先垫一棵别的树:格子号必须是全局的。
    data.add({ corners: Array.from({ length: 18 }, (_, i) => i), kinds: [0] });
    const { roots } = data.plant(trees);
    const span = [roots[0] as number, roots.at(-1) as number] as const;
    const rng = new Rng(7);
    let hits = 0;
    let most = 0;
    for (let i = 0; i < 60; i++) {
      const from: V = [rng.range(-5, 5), rng.range(0, 2), rng.range(-6, 6)];
      const to: V = [rng.range(-0.8, 0.8), rng.range(0, 0.8), rng.range(-1.9, 1.9)];
      const d = sub(to, from);
      const length = Math.sqrt(dot(d, d));
      const dir: V = [d[0] / length, d[1] / length, d[2] / length];
      const found = walk(data, span, from, dir);
      const real = nearest(car, from, dir);
      if (real < Infinity) {
        hits++;
        // 贴图是单精度,节点盒子也放宽过一毫米,交点本身应当一致。
        expect(found.t).toBeCloseTo(real, 6);
      } else expect(found.t).toBe(Infinity);
      most = Math.max(most, found.steps);
    }
    expect(hits).toBeGreaterThan(30);
    expect(most).toBeLessThanOrEqual(RAYS.steps);
  });

  it('替身比车壳轻得多,尺寸和车一样', () => {
    const { corners, kinds } = whole();
    expect(kinds.length).toBeLessThan(15000);
    const z = corners.filter((_, i) => i % 6 === 2);
    const long = z.reduce((m, v) => Math.max(m, v), -9) - z.reduce((m, v) => Math.min(m, v), 9);
    expect(long).toBeGreaterThan(4);
    expect(long).toBeLessThan(4.6);
  });

  it('减面不留退化的三角形,合并后的法线还是朝外的', () => {
    const out: Triangles = { corners: [], kinds: [] };
    simplify(new SphereGeometry(1, 64, 48), 0.15, out);
    expect(out.kinds.length).toBeGreaterThan(200);
    for (let i = 0; i < out.corners.length; i += 6) {
      const [x, y, z, nx, ny, nz] = out.corners.slice(i, i + 6) as [number, number, number, number, number, number];
      expect(x * nx + y * ny + z * nz).toBeGreaterThan(0.9);
    }
    const flat = new BufferGeometry();
    flat.setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0, 0.01, 0, 0, 0, 0.01, 0]), 3));
    flat.setAttribute('normal', new BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
    const none: Triangles = { corners: [], kinds: [] };
    simplify(flat, 0.15, none);
    expect(none.kinds).toHaveLength(0);
  });

  it('法线压进一个数再取出来,方向差不到半度', () => {
    const rng = new Rng(3);
    const out = [0, 0, 0];
    for (let i = 0; i < 200; i++) {
      const v = [rng.range(-1, 1), rng.range(-1, 1), rng.range(-1, 1)] as const;
      const n = Math.hypot(...v);
      const code = packNormal(v[0] / n, v[1] / n, v[2] / n, 11);
      expect(Math.floor(code / 1048576)).toBe(11);
      unpackNormal(code, out);
      expect((dot(out as unknown as V, v)) / n).toBeGreaterThan(Math.cos(Math.PI / 360));
    }
  });

  it('撞过的车:倒影里车头跟着瘪、掉了的零件打不中;没撞的那份不变,修好了和原来一样', () => {
    const craft = make();
    const { trees, names } = carProxy(PLAYER_STYLE, craft.parts);
    const plan = new RayData();
    const rest = plan.plant(trees);
    const size = plan.texels.length;
    const data = new Float32Array(size * 2);
    data.set(plan.texels);
    const own = copyForest(data, rest, size / 4);
    const same = sharedCorners(data, rest);
    const shot = (forest: typeof rest, from: V, dir: V): { t: number; steps: number } =>
      walk({ texels: data } as unknown as RayData, [forest.roots[0] as number, forest.roots.at(-1) as number], from, dir);
    const head: V = [0.2, 0.1, 6];
    const back: V = [1e-5, 1e-5, -1];
    const mirror = craft.parts.find((p) => p.name === 'mirrorLeft');
    expect(names).toContain('mirrorLeft');
    const above: V = [mirror?.centre.x ?? 0, 3, mirror?.centre.z ?? 0];
    const down: V = [1e-5, -1, 1e-5];
    const nose = shot(rest, head, back).t;
    const top = shot(rest, above, down).t;
    expect(shot(own, head, back).t).toBeCloseTo(nose, 6);

    const zones = { front: 1, rear: 1, left: 1, right: 0 };
    const spots = { front: 0, rear: 0, left: 0, right: 0 };
    craft.setDamage(zones, spots);
    expect(mirror?.gone).toBe(true);
    bendProxy(data, rest, own, same, zones, spots, craft.parts);
    expect(shot(own, head, back).t).toBeGreaterThan(nose + 0.1);
    expect(shot(own, above, down).t).toBeGreaterThan(top + 0.1);
    expect(shot(rest, head, back).t).toBe(nose);
    let most = 0;
    const rng = new Rng(5);
    for (let i = 0; i < 100; i++) {
      const from: V = [rng.range(-5, 5), rng.range(0, 2), rng.range(-6, 6)];
      const d: V = [rng.range(-0.8, 0.8) - from[0], rng.range(0, 0.8) - from[1], rng.range(-1.9, 1.9) - from[2]];
      const n = Math.sqrt(dot(d, d));
      most = Math.max(most, shot(own, from, [d[0] / n, d[1] / n, d[2] / n]).steps);
    }
    expect(most).toBeLessThanOrEqual(RAYS.steps);

    const calm = { front: 0, rear: 0, left: 0, right: 0 };
    craft.setDamage(calm, spots);
    bendProxy(data, rest, own, same, calm, spots, craft.parts);
    expect(shot(own, head, back).t).toBeCloseTo(nose, 5);
    expect(shot(own, above, down).t).toBeCloseTo(top, 5);
  });
});
