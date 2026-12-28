import { type BufferAttribute, Group, Mesh, type Sphere } from 'three';
import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/core/rng';
import type { DamageZones } from '../../src/game/condition';
import { CAR } from '../../src/game/tuning';
import { WHEEL_Y } from '../../src/gfx/carBody';
import { damageField } from '../../src/gfx/carDamage';
import { bendWheels, createCraft } from '../../src/gfx/craft';
import { createPalette } from '../../src/gfx/palette';

const zones = (front = 0, rear = 0, left = 0, right = 0): DamageZones => ({ front, rear, left, right });

/** 车身直接子网格(轮子是 Group,不在内)的顶点、法线、零件位姿。 */
function snapshot(craft: ReturnType<typeof createCraft>): number[][] {
  return craft.group.children.flatMap((child) => {
    if (!(child instanceof Mesh)) return [];
    const position = child.geometry.getAttribute('position') as BufferAttribute;
    const normal = child.geometry.getAttribute('normal') as BufferAttribute | undefined;
    return [
      Array.from(position.array),
      Array.from(normal?.array ?? []),
      [...child.position.toArray(), ...child.quaternion.toArray()],
    ];
  });
}

/** 变形网格在车身局部坐标里的顶点:变形前 → 变形后。 */
function vertices(craft: ReturnType<typeof createCraft>): { rest: number[]; now: number[] }[] {
  const out: { rest: number[]; now: number[] }[] = [];
  for (const child of craft.group.children) {
    if (!(child instanceof Mesh)) continue;
    const rest = child.geometry.getAttribute('aRest') as BufferAttribute | undefined;
    if (rest === undefined) continue;
    const position = child.geometry.getAttribute('position') as BufferAttribute;
    child.updateMatrix();
    const moved = position.clone().applyMatrix4(child.matrix);
    for (let i = 0; i < position.count; i++) {
      out.push({
        rest: [rest.getX(i), rest.getY(i), rest.getZ(i)],
        now: [moved.getX(i), moved.getY(i), moved.getZ(i)],
      });
    }
  }
  return out;
}

const distance = (v: { rest: number[]; now: number[] }): number =>
  Math.hypot(...v.now.map((n, i) => n - (v.rest[i] as number)));

const make = (): ReturnType<typeof createCraft> => createCraft(new Rng(1), createPalette(new Rng(1)));

describe('车身变形', () => {
  it('归零时顶点、法线、零件位姿逐位还原', () => {
    const craft = make();
    const pristine = snapshot(craft);
    craft.setDamage(zones(1, 0.8, 0.6, 1));
    expect(snapshot(craft)).not.toEqual(pristine);
    craft.setDamage(zones());
    expect(snapshot(craft)).toEqual(pristine);
  });

  it('一下一下撞出来的,和一次撞成那样的逐位相同', () => {
    // 每次只重算「变了的那一区」够得着的顶点,漏算的话这里会对不上。
    const once = make();
    once.setDamage(zones(0.9, 0.5, 0.7, 0.4));
    const steps = make();
    steps.setDamage(zones(0.3));
    steps.setDamage(zones(0.3, 0.5));
    steps.setDamage(zones(0.3, 0.5, 0.7));
    steps.setDamage(zones(0.9, 0.5, 0.7));
    steps.setDamage(zones(0.9, 0.5, 0.7, 0.4));
    expect(snapshot(steps)).toEqual(snapshot(once));
  });

  it('摊到几帧里算,和一口气算完的逐位相同;没算完之前画面还是旧样子', () => {
    const once = make();
    once.setDamage(zones(0.9, 0.5));
    const sliced = make();
    const versions = (): number[] =>
      sliced.group.children.flatMap((child) => (child instanceof Mesh ? [(child.geometry.getAttribute('position') as BufferAttribute).version] : []));
    const before = versions();
    // 前半截按第一下算,后半截又挨一下:先把手上的算完,再从头算新的。
    expect(sliced.setDamage(zones(0.4), undefined, 20000)).toBe('working');
    expect(versions()).toEqual(before);
    let frames = 1;
    let finished = 0;
    for (; frames < 200; frames++) {
      const dent = sliced.setDamage(zones(0.9, 0.5), undefined, 20000);
      if (dent === 'done') finished++;
      if (dent === 'idle') break;
    }
    expect(finished).toBe(2);
    expect(frames).toBeGreaterThan(6);
    expect(versions()).not.toEqual(before);
    expect(snapshot(sliced)).toEqual(snapshot(once));
  });

  it('变形不会伸出包围球:球只在造车时算一次,小了会被当成在镜头外面', () => {
    const craft = make();
    craft.setDamage(zones(1, 1, 1, 1));
    for (const child of craft.group.children) {
      if (!(child instanceof Mesh) || child.geometry.getAttribute('aRest') === undefined) continue;
      const { center, radius } = child.geometry.boundingSphere as Sphere;
      const position = child.geometry.getAttribute('position') as BufferAttribute;
      let far = 0;
      for (let i = 0; i < position.count; i++) far = Math.max(far, Math.hypot(position.getX(i) - center.x, position.getY(i) - center.y, position.getZ(i) - center.z));
      expect(far).toBeLessThanOrEqual(radius);
    }
  });

  it('一辆车撞坏不影响别的车', () => {
    const other = make();
    const pristine = snapshot(other);
    make().setDamage(zones(1, 1, 1, 1));
    expect(snapshot(other)).toEqual(pristine);
  });

  it('重合的顶点位移相同,接缝不裂', () => {
    const craft = make();
    craft.setDamage(zones(1, 1, 1, 1));
    const seen = new Map<string, number[]>();
    let shared = 0;
    for (const v of vertices(craft)) {
      // 贴片按损伤多抬几毫米,只比车身和座舱这类同一位置的点。
      const key = v.rest.map((n) => n.toFixed(5)).join();
      const other = seen.get(key);
      if (other === undefined) seen.set(key, v.now);
      else {
        shared++;
        expect(Math.hypot(...v.now.map((n, i) => n - (other[i] as number)))).toBeLessThan(0.0101);
      }
    }
    expect(shared).toBeGreaterThan(100);
  });

  it('满损伤:位移有上限、没有 NaN、轮心周围不动', () => {
    const craft = make();
    craft.setDamage(zones(1, 1, 1, 1));
    let worst = 0;
    for (const v of vertices(craft)) {
      expect(v.now.every(Number.isFinite)).toBe(true);
      worst = Math.max(worst, distance(v));
      const [x, y, z] = v.rest as [number, number, number];
      const toWheel = Math.hypot(y - WHEEL_Y, Math.abs(z) - CAR.wheelBase / 2);
      if (Math.abs(x) > 0.62 && toWheel < 0.36) expect(distance(v)).toBeLessThan(0.012);
    }
    expect(worst).toBeGreaterThan(0.2);
    expect(worst).toBeLessThan(0.42);
  });

  it('位移场是连续的', () => {
    const all = zones(1, 1, 1, 1);
    const a = new Float64Array(4);
    const b = new Float64Array(4);
    const rng = new Rng(7);
    for (let i = 0; i < 20000; i++) {
      const x = rng.range(-1, 1);
      const y = rng.range(-0.35, 0.8);
      const z = rng.range(-2.15, 2.15);
      damageField(x, y, z, all, a);
      damageField(x + 1e-6, y + 1e-6, z + 1e-6, all, b);
      for (let c = 0; c < 3; c++) expect(Math.abs((a[c] as number) - (b[c] as number))).toBeLessThan(1e-3);
    }
  });

  it('left 动 +X 侧、right 动 −X 侧,都往里凹;front/rear 往中间缩', () => {
    const out = new Float64Array(4);
    damageField(0.83, 0.1, 0, zones(0, 0, 1, 0), out);
    expect(out[0]).toBeLessThan(-0.03);
    damageField(-0.83, 0.1, 0, zones(0, 0, 1, 0), out);
    expect(Array.from(out)).toEqual([0, 0, 0, 0]);
    damageField(-0.83, 0.1, 0, zones(0, 0, 0, 1), out);
    expect(out[0]).toBeGreaterThan(0.03);
    damageField(0, 0, 2.1, zones(1), out);
    expect(out[2]).toBeLessThan(-0.15);
    damageField(0, 0, -2.1, zones(0, 1), out);
    expect(out[2]).toBeGreaterThan(0.15);
  });

  it('座舱玻璃和车顶不变形', () => {
    const out = new Float64Array(4);
    for (const y of [0.66, 0.75, 0.81]) {
      damageField(0.55, y, -0.3, zones(1, 1, 1, 1), out);
      expect(Array.from(out)).toEqual([0, 0, 0, 0]);
    }
  });
});

describe('撞歪的车轮', () => {
  // 左前、右前、左后、右后(局部 +X 是左)。
  const nodes = [[1, 1], [-1, 1], [1, -1], [-1, -1]].map(([x = 0, z = 0]) => {
    const steer = new Group();
    steer.position.set(x, 0, z);
    return { steer, home: z };
  });
  const bend = (zones: Partial<DamageZones>, spots: Partial<DamageZones>): number[] => {
    const none = { front: 0, rear: 0, left: 0, right: 0 };
    const out = new Float32Array(4);
    bendWheels(out, nodes, { ...none, ...zones }, { ...none, ...spots });
    return [...out];
  };

  it('完好、轻伤不歪;撞左前角只歪左前轮;撞右侧后半段只歪右后轮', () => {
    expect(bend({}, {})).toEqual([0, 0, 0, 0]);
    expect(bend({ front: 0.35, left: 0.35 }, { front: 1, left: 1 })).toEqual([0, 0, 0, 0]);
    const corner = bend({ front: 0.9 }, { front: 1 });
    expect(corner[0]).toBeGreaterThan(0.5);
    expect(corner.slice(1)).toEqual([0, 0, 0]);
    const flank = bend({ right: 0.9 }, { right: -1 });
    expect(flank[3]).toBeGreaterThan(0.5);
    expect(flank.slice(0, 3)).toEqual([0, 0, 0]);
  });
});

describe('车顶', () => {
  it('塌的是座舱,车头车尾和车门不动;着地的那一边塌得多', () => {
    const out = new Float64Array(4);
    const crushed: DamageZones = { front: 0, rear: 0, left: 0, right: 0, roof: 1 };
    const spots: DamageZones = { front: 0, rear: 0, left: 0, right: 0, roof: 1 };
    damageField(0.4, 0.72, -0.2, crushed, out, spots);
    const near = out[1] as number;
    expect(near).toBeLessThan(-0.05);
    damageField(-0.4, 0.72, -0.2, crushed, out, spots);
    expect(out[1]).toBeGreaterThan(near);
    for (const [x, y, z] of [[0.8, 0.1, 0], [0.3, 0.2, 1.8], [0.4, 0.75, -1.9]] as const) {
      damageField(x, y, z, crushed, out, spots);
      expect(Array.from(out).every((v) => v === 0 || Object.is(v, -0))).toBe(true);
    }
  });
});
