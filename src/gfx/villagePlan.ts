import { Matrix4, Vector3 } from 'three';
import { plantHash } from '../core/hash';
import type { Course } from '../game/course';
import { VILLAGE } from '../game/tuning';
import { villageSpans } from '../game/villages';
import type { Obstacle } from '../game/wildGround';

/*
 * 赛段村子的布局:哪儿摆房子、石墙、路灯、电线杆,人站哪儿,哪儿撞得上。纯数据,画在 `village.ts`。
 * 位置全用整数哈希定,不消耗随机数。
 */

export type HouseKind = 'home' | 'barn' | 'church';

export interface House {
  readonly kind: HouseKind;
  readonly seed: number;
  /** 正面墙脚的中点,和摆法:x 沿路、z 往外。 */
  readonly frame: Matrix4;
  /** 沿路多宽、往外多深(米)。 */
  readonly w: number;
  readonly d: number;
  /** 墙脚埋到正面地面以下多少(米):四角的地不一样高。 */
  readonly sunk: number;
  readonly front: boolean;
}

/** 石墙的一小段。 */
export interface WallBit {
  readonly frame: Matrix4;
  readonly length: number;
  readonly arc: number;
  /** 两头接不接着另一段。 */
  readonly ends: readonly [boolean, boolean];
}

export interface Post {
  readonly frame: Matrix4;
}

export interface VillagePlan {
  readonly houses: readonly House[];
  readonly walls: readonly WallBit[];
  readonly lamps: readonly Post[];
  /** 一处村子一条线,杆子按顺序。 */
  readonly poles: readonly (readonly Post[])[];
  readonly people: readonly { readonly x: number; readonly z: number; readonly yaw: number; readonly seed: number }[];
  readonly zones: readonly { readonly x: number; readonly z: number; readonly r: number }[];
  readonly solid: readonly Omit<Obstacle, 'top'>[];
  /** 和 `solid` 一一对应:多高(米)。 */
  readonly heights: readonly number[];
}

interface Spot {
  readonly x: number;
  readonly z: number;
  /** 往外的方向。 */
  readonly ox: number;
  readonly oz: number;
}

export const WALL = { thick: 0.44, high: 0.92, bit: 1.5 } as const;

export function planVillage(course: Course, theme: string): VillagePlan {
  const { layout } = course;
  const { samples, spacing } = layout;
  const n = samples.length;
  const V = VILLAGE;
  const houses: House[] = [];
  const walls: WallBit[] = [];
  const lamps: Post[] = [];
  const poles: Post[][] = [];
  const people: { x: number; z: number; yaw: number; seed: number }[] = [];
  const zones: { x: number; z: number; r: number }[] = [];
  const solid: Omit<Obstacle, 'top'>[] = [];
  const heights: number[] = [];
  const block = (x: number, z: number, r: number, tall: number): void => {
    solid.push({ x, z, r });
    heights.push(tall);
  };
  const spot = (arc: number, side: number, out: number): Spot => {
    const at = arc / spacing;
    const row = Math.floor(at);
    const a = samples[((row % n) + n) % n] as (typeof samples)[number];
    const b = samples[(((row + 1) % n) + n) % n] as (typeof samples)[number];
    const t = at - row;
    const tx = a.tangentX + (b.tangentX - a.tangentX) * t;
    const tz = a.tangentZ + (b.tangentZ - a.tangentZ) * t;
    const d = course.outerHalfWidth + out;
    return { x: a.x + (b.x - a.x) * t - side * tz * d, z: a.z + (b.z - a.z) * t + side * tx * d, ox: -side * tz, oz: side * tx };
  };
  const frameAt = (p: Spot, y: number): Matrix4 =>
    new Matrix4().makeBasis(new Vector3(p.oz, 0, -p.ox), new Vector3(0, 1, 0), new Vector3(p.ox, 0, p.oz)).setPosition(p.x, y, p.z);
  const ground = (x: number, z: number): number => course.groundHeightAt(x, z);

  villageSpans(layout).forEach((span, which) => {
    const from = span.from * spacing;
    const to = span.to * spacing;
    const line: Post[] = [];
    for (const side of [-1, 1]) {
      const key = which * 40 + side * 7 + 11;
      const taken: [number, number][] = [];
      const gates: number[] = [];
      const place = (arc: number, out: number, kind: HouseKind, w: number, d: number, seed: number, front: boolean): boolean => {
        const p = spot(arc, side, out);
        const corner = (i: number, k: number): [number, number] => [p.x + p.oz * (w / 2) * i + p.ox * d * k, p.z - p.ox * (w / 2) * i + p.oz * d * k];
        let low = Infinity;
        let high = -Infinity;
        for (const i of [-1, 0, 1]) {
          for (const k of [0, 0.5, 1]) {
            const [x, z] = corner(i, k);
            if (course.surfaceEdgeDistance(x, z) < V.front - 0.4) return false;
            const y = ground(x, z);
            low = Math.min(low, y);
            high = Math.max(high, y);
          }
        }
        // 地不平的地方不盖。
        if (high - low > 2.4) return false;
        const floor = low + (high - low) * 0.75 + 0.12;
        houses.push({ kind, seed, frame: frameAt(p, floor), w, d, sunk: floor - low + 0.5, front });
        const [cx, cz] = corner(0, 0.5);
        zones.push({ x: cx, z: cz, r: Math.hypot(w, d) / 2 + 0.6 });
        // 一排大圆柱贴着墙面里侧:间隔一米,墙面起伏不到一分米。
        const r = 1.5;
        const tall = kind === 'church' ? 12 : 6;
        const put = (i: number, k: number): void => {
          const [x, z] = [p.x + p.oz * i + p.ox * k, p.z - p.ox * i + p.oz * k];
          block(x, z, r, tall);
        };
        for (let i = -(w / 2 - r); i <= w / 2 - r + 0.01; i += Math.min(1, w - 2 * r)) {
          put(i, r);
          put(i, d - r);
        }
        for (let k = r + 1; k < d - r; k += 1) {
          put(-(w / 2 - r), k);
          put(w / 2 - r, k);
        }
        return true;
      };
      // 临街一排。教堂只有一座,在第一处村子的右边。
      const church = side > 0 ? from + (to - from) * (0.38 + 0.24 * plantHash(which, 3, 611)) : -1e9;
      let arc = from + 4 + 8 * plantHash(key, 1, 611);
      for (let k = 0; arc < to - 8 && k < 40; k++) {
        const seed = key * 100 + k;
        const roll = (i: number): number => plantHash(seed, i, 612);
        const due = Math.abs(arc + 6 - church) < 9;
        const kind: HouseKind = due ? 'church' : roll(1) < (theme === '荒漠' ? 0.08 : 0.2) ? 'barn' : 'home';
        const w = kind === 'church' ? 7.6 : kind === 'barn' ? 9 + 4 * roll(2) : 7.4 + 4.6 * roll(2);
        const d = kind === 'church' ? 15 : kind === 'barn' ? 8 + 2 * roll(3) : 7.2 + 2.2 * roll(3);
        const out = kind === 'church' ? V.front + 5 : V.front + V.setback * roll(4) ** 1.6;
        const mid = arc + w / 2;
        if (place(mid, out, kind, w, d, seed, true)) {
          taken.push([arc, arc + w]);
          gates.push(mid + (roll(5) - 0.5) * w * 0.4);
        }
        arc += w + 3.5 + 9 * roll(6) ** 1.5;
      }
      // 后面一排,从豁口里看得见。
      for (let k = 0, back = from - 6 + 14 * plantHash(key, 2, 611); back < to + 6; k++) {
        const seed = key * 100 + 50 + k;
        const roll = (i: number): number => plantHash(seed, i, 612);
        const kind: HouseKind = roll(1) < 0.35 ? 'barn' : 'home';
        const w = 7.5 + 5 * roll(2);
        if (roll(3) < 0.72) place(back + w / 2, V.back + 9 * roll(4), kind, w, 7.4 + 2 * roll(5), seed, false);
        back += w + 5 + 12 * roll(6);
      }
      // 石墙:门口和村口留豁口,偶尔塌一段。
      const open = (at: number): boolean =>
        gates.some((g) => Math.abs(g - at) < 1.7) || plantHash(Math.floor(at / 11), key, 613) < 0.24;
      for (let at = from; at < to; at += WALL.bit) {
        if (open(at)) continue;
        const p = spot(at, side, V.wall + WALL.thick / 2);
        if (course.surfaceEdgeDistance(p.x, p.z) < V.wall - 0.2) continue;
        walls.push({ frame: frameAt(p, ground(p.x, p.z)), length: WALL.bit + 0.05, arc: at, ends: [open(at - WALL.bit), open(at + WALL.bit)] });
        for (const s of [-0.5, 0, 0.5]) block(p.x + p.oz * s, p.z - p.ox * s, WALL.thick / 2 + 0.03, WALL.high);
      }
      for (let at = from + 6 + (side > 0 ? V.lampEvery / 2 : 0); at < to; at += V.lampEvery) {
        const p = spot(at, side, V.lampOut);
        if (course.surfaceEdgeDistance(p.x, p.z) < V.lampOut - 0.1) continue;
        lamps.push({ frame: frameAt(p, ground(p.x, p.z)) });
        block(p.x, p.z, 0.1, V.lampHeight);
      }
      if (side < 0) {
        for (let at = from - 30; at <= to + 30; at += V.poleEvery) {
          let p = spot(at, side, V.poleOut);
          // 正好在房子里就挪到房子跟前。
          if (taken.some(([a, b]) => at > a - 1 && at < b + 1)) p = spot(at, side, V.front - 0.75);
          line.push({ frame: frameAt(p, ground(p.x, p.z)) });
          block(p.x, p.z, 0.14, 8);
        }
      }
      // 村里的人站在墙后、房子之间的空当里。
      for (let i = 0; i < 46; i++) {
        const seed = key * 1000 + i;
        // 三五成群,不是均匀撒。
        const group = Math.floor(i / 5);
        const at = from + 8 + (to - from - 16) * plantHash(key, group, 614) + (plantHash(seed, 2, 614) - 0.5) * 6;
        if (taken.some(([a, b]) => at > a - 0.7 && at < b + 0.7)) continue;
        const p = spot(at, side, V.wall + WALL.thick + 0.5 + 1.6 * plantHash(seed, 3, 614));
        if (course.surfaceEdgeDistance(p.x, p.z) < V.wall) continue;
        people.push({ x: p.x, z: p.z, yaw: Math.atan2(-p.ox, -p.oz) + (plantHash(seed, 4, 614) - 0.5) * 1.2, seed });
      }
      for (let at = from; at <= to; at += 9) {
        const p = spot(at, side, 7);
        zones.push({ x: p.x, z: p.z, r: 9 });
      }
    }
    poles.push(line);
  });
  return { houses, walls, lamps, poles, people, zones, solid, heights };
}
