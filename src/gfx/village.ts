import {
  CanvasTexture,
  CylinderGeometry,
  Group,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  type Object3D,
  Vector3,
  RepeatWrapping,
  SRGBColorSpace,
  type Texture,
  TextureLoader,
} from 'three';
import { plantHash } from '../core/hash';
import { lerp } from '../core/mathx';
import { NIGHT, VILLAGE } from '../game/tuning';
import type { Lamp } from './nightLight';
import { ALL_FACES, FACE, Pile, rod, type Tint } from './pile';
import { type House, type VillagePlan, WALL } from './villagePlan';
import { WEAR_GLSL } from './wearGlsl';

/*
 * 赛段穿过的村子。照三种地方的老房子来:林道是抹灰墙、陡瓦顶、木百叶;峡谷是厚土墙、平顶、露出来的木梁头;
 * 熔岩地是铁皮房,白窗框。窗洞有深度,窗框、窗台、檐沟、落水管都是实打实的几何体 —— 贴一张带窗户的照片,
 * 车从跟前过就穿帮。一处村子每种材质一个网格,整个村子七八次绘制。
 *
 * 顶点色就是这块地方的反照率(线性);实拍贴图加载上之后除掉自己的平均色再乘上去。
 */

interface Style {
  readonly walls: readonly Tint[];
  readonly roofs: readonly Tint[];
  readonly planks: readonly Tint[];
  readonly shutters: readonly Tint[] | null;
  readonly trim: Tint;
  readonly stone: Tint;
  /** 墙高(一层)、屋檐、屋顶有多陡(每米升多少)。 */
  readonly storey: number;
  readonly eave: number;
  readonly pitch: number;
  readonly flat: boolean;
  readonly floors: number;
  readonly window: readonly [number, number];
  readonly wallPhoto: Photo;
  readonly roofPhoto: Photo;
  readonly stonePhoto: Photo;
}

/** 贴图文件、一格几米、平均反照率(`tools/stage/village.mjs` 量的)、颜色留几成(0 = 只留深浅)。 */
interface Photo {
  readonly file: string;
  readonly tile: number;
  readonly mean: Tint;
  readonly keep: number;
}
const STUCCO: Photo = { file: 'white_stucco_02', tile: 2.6, mean: [0.425, 0.419, 0.401], keep: 0.3 };
const ADOBE: Photo = { file: 'clay_plaster', tile: 3, mean: [0.169, 0.102, 0.045], keep: 0.5 };
const TILES: Photo = { file: 'roof_3', tile: 2.6, mean: [0.322, 0.196, 0.077], keep: 0.8 };
const PLANKS: Photo = { file: 'old_planks_02', tile: 1.6, mean: [0.123, 0.091, 0.064], keep: 0.8 };
const IRON: Photo = { file: 'corrugated_iron_03', tile: 3, mean: [0.152, 0.182, 0.181], keep: 0.1 };
const RUBBLE: Photo = { file: 'castle_wall_slates', tile: 2, mean: [0.275, 0.227, 0.149], keep: 0.8 };
const BOULDERS: Photo = { file: 'rock_wall_10', tile: 1.7, mean: [0.082, 0.045, 0.02], keep: 0.45 };

const STYLES: Record<string, Style> = {
  高原岩地: {
    walls: [[0.56, 0.54, 0.48], [0.54, 0.48, 0.37], [0.47, 0.37, 0.23], [0.5, 0.5, 0.48], [0.47, 0.37, 0.3], [0.4, 0.41, 0.36]],
    roofs: [[0.2, 0.085, 0.05], [0.16, 0.075, 0.05], [0.12, 0.08, 0.065], [0.085, 0.083, 0.085]],
    planks: [[0.13, 0.085, 0.05], [0.1, 0.075, 0.055], [0.16, 0.12, 0.085]],
    shutters: [[0.03, 0.09, 0.05], [0.16, 0.04, 0.03], [0.1, 0.06, 0.035], [0.05, 0.1, 0.16]],
    trim: [0.58, 0.57, 0.53], stone: [0.24, 0.22, 0.19],
    storey: 2.7, eave: 0.65, pitch: 0.92, flat: false, floors: 2, window: [0.95, 1.2],
    wallPhoto: STUCCO, roofPhoto: TILES, stonePhoto: RUBBLE,
  },
  荒漠: {
    walls: [[0.4, 0.255, 0.15], [0.47, 0.32, 0.2], [0.53, 0.41, 0.28], [0.36, 0.2, 0.115], [0.56, 0.5, 0.4]],
    roofs: [[0.33, 0.225, 0.145]],
    planks: [[0.14, 0.09, 0.055], [0.19, 0.14, 0.095]],
    shutters: null,
    trim: [0.1, 0.2, 0.24], stone: [0.3, 0.18, 0.11],
    storey: 3, eave: 0, pitch: 0, flat: true, floors: 1, window: [0.85, 1],
    wallPhoto: ADOBE, roofPhoto: ADOBE, stonePhoto: BOULDERS,
  },
  火山: {
    walls: [[0.5, 0.51, 0.5], [0.27, 0.035, 0.028], [0.46, 0.27, 0.07], [0.05, 0.12, 0.21], [0.05, 0.13, 0.09], [0.48, 0.47, 0.42]],
    roofs: [[0.22, 0.032, 0.026], [0.2, 0.21, 0.215], [0.045, 0.047, 0.05], [0.045, 0.1, 0.17]],
    planks: [[0.11, 0.09, 0.075], [0.06, 0.055, 0.05]],
    shutters: null,
    trim: [0.62, 0.62, 0.6], stone: [0.105, 0.098, 0.092],
    storey: 2.75, eave: 0.28, pitch: 0.82, flat: false, floors: 1, window: [1.05, 1.2],
    wallPhoto: IRON, roofPhoto: IRON, stonePhoto: BOULDERS,
  },
};
const styleOf = (theme: string): Style => STYLES[theme] ?? (STYLES['高原岩地'] as Style);

const NAMES = ['wall', 'roof', 'plank', 'stone', 'paint', 'glass', 'lit'] as const;
type Name = (typeof NAMES)[number];
type Piles = Record<Name, Pile>;

interface Opening {
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
  readonly kind: 'window' | 'door' | 'gate' | 'louvre';
}

const shade = (t: Tint, k: number): Tint => [t[0] * k, t[1] * k, t[2] * k];
const pick = <T>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))] as T;
const GLASS: Tint = [0.02, 0.024, 0.028];
const WARM: Tint = [1, 0.62, 0.28];

class Builder {
  readonly piles: Piles = { wall: new Pile(), roof: new Pile(), plank: new Pile(), stone: new Pile(), paint: new Pile(), glass: new Pile(), lit: new Pile() };
  private shutter: Tint = [0, 0, 0];
  private readonly pipe = new CylinderGeometry(1, 1, 1, 7, 1, true);

  constructor(private readonly style: Style) {}

  stand(frame: Matrix4): void {
    for (const name of NAMES) this.piles[name].at(frame);
  }

  rod(pile: Name, a: Tint, b: Tint, r: number, tint: Tint): void {
    this.piles[pile].add(this.pipe, rod(a, b, r), tint);
  }

  /** 一面墙,左下角在原点,往 +x 长 `w`、往上 `h`,朝 −z。洞按各自的边切开,不叠面。 */
  private facade(pile: Name, w: number, y0: number, h: number, holes: readonly Opening[], tint: Tint, seed: number): void {
    const wall = this.piles[pile];
    const xs = [...new Set([0, w, ...holes.flatMap((o) => [o.x0, o.x1])])].sort((a, b) => a - b);
    const ys = [...new Set([y0, h, ...holes.flatMap((o) => [o.y0, o.y1])])].sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i++) {
      for (let j = 0; j + 1 < ys.length; j++) {
        const [xa, xb, ya, yb] = [xs[i], xs[i + 1], ys[j], ys[j + 1]] as [number, number, number, number];
        const [mx, my] = [(xa + xb) / 2, (ya + yb) / 2];
        if (holes.some((o) => mx > o.x0 && mx < o.x1 && my > o.y0 && my < o.y1)) continue;
        wall.box(xa, xb, ya, yb, 0, 0.1, tint, FACE.front);
      }
    }
    holes.forEach((o, k) => this.opening(pile, o, tint, seed * 13 + k));
  }

  private opening(pile: Name, o: Opening, wallTint: Tint, seed: number): void {
    const { piles, style } = this;
    const { x0, x1, y0, y1 } = o;
    const deep = style.flat ? 0.3 : 0.17;
    const side = shade(wallTint, 0.92);
    const wall = piles[pile];
    // 洞口四壁。
    wall.panel([x0, y0, 0], [0, 0, deep], [0, y1 - y0, 0], side, [0, y0, deep, y1]);
    wall.panel([x1, y0, deep], [0, 0, -deep], [0, y1 - y0, 0], side, [0, y0, deep, y1]);
    wall.panel([x0, y1, 0], [0, 0, deep], [x1 - x0, 0, 0], side);
    wall.panel([x0, y0, deep], [0, 0, -deep], [x1 - x0, 0, 0], side);
    const { trim } = style;
    const roll = (i: number): number => plantHash(seed, i, 621);
    if (o.kind === 'louvre') {
      piles.paint.box(x0, x1, y0, y1, deep, deep + 0.05, [0.012, 0.011, 0.01], FACE.front);
      for (let y = y0 + 0.1; y < y1; y += 0.16) piles.plank.box(x0, x1, y, y + 0.03, 0.06, deep, shade(style.planks[0] as Tint, 0.9));
      return;
    }
    if (o.kind !== 'window') {
      const tint = pick(style.shutters ?? style.planks, roll(1));
      const face = deep - 0.06;
      piles.plank.box(x0 + 0.07, x1 - 0.07, y0, y1 - 0.07, face, deep, o.kind === 'gate' ? pick(style.planks, roll(1)) : tint, FACE.front);
      for (const [a, b] of [[x0, x0 + 0.08], [x1 - 0.08, x1]] as const) piles.paint.box(a, b, y0, y1, face - 0.04, deep, trim);
      piles.paint.box(x0, x1, y1 - 0.08, y1, face - 0.04, deep, trim);
      if (o.kind === 'gate') {
        const mid = (x0 + x1) / 2;
        piles.paint.box(mid - 0.012, mid + 0.012, y0, y1 - 0.08, face - 0.01, face, [0.02, 0.018, 0.015], FACE.front);
        for (const y of [y0 + 0.35, y1 - 0.5]) piles.plank.box(x0 + 0.1, x1 - 0.1, y, y + 0.16, face - 0.035, face, shade(pick(style.planks, roll(1)), 0.85));
      } else {
        piles.paint.box(x1 - 0.24, x1 - 0.2, y0 + 1, y0 + 1.14, face - 0.06, face, [0.3, 0.27, 0.2]);
        piles.stone.box(x0 - 0.15, x1 + 0.15, y0 - 0.16, y0, -0.34, deep, style.stone);
      }
      return;
    }
    // 玻璃后面一半挂着帘子,夜里亮着灯的不到一半。
    const lit = roll(2) < 0.42;
    (lit ? piles.lit : piles.glass).box(x0, x1, y0, y1, deep - 0.02, deep, lit ? shade(WARM, 0.55 + 0.45 * roll(3)) : GLASS, FACE.front);
    const bar = 0.065;
    const out = deep - 0.07;
    for (const [a, b] of [[x0, x0 + bar], [x1 - bar, x1], [(x0 + x1) / 2 - bar * 0.45, (x0 + x1) / 2 + bar * 0.45]] as const) piles.paint.box(a, b, y0, y1, out, deep, trim, ALL_FACES ^ FACE.back);
    for (const y of [y0, y1 - bar, lerp(y0, y1, 0.66)]) piles.paint.box(x0 + bar, x1 - bar, y, y + (y > y0 && y < y1 - bar ? bar * 0.7 : bar), out + 0.005, deep, trim, FACE.front | FACE.top | FACE.bottom);
    if (style.flat) {
      // 土墙上的木过梁。
      piles.plank.box(x0 - 0.22, x1 + 0.22, y1, y1 + 0.17, -0.03, 0.06, style.planks[0] as Tint);
      return;
    }
    piles.stone.box(x0 - 0.06, x1 + 0.06, y0 - 0.07, y0, -0.08, deep, shade(style.trim, 0.62));
    if (style.shutters !== null) {
      const tint = this.shutter;
      const wide = (x1 - x0) * 0.5;
      for (const [a, b] of [[x0 - wide - 0.04, x0 - 0.04], [x1 + 0.04, x1 + wide + 0.04]] as const) {
        piles.plank.box(a, b, y0 - 0.02, y1 + 0.02, -0.05, 0, tint, ALL_FACES ^ FACE.back);
        for (const y of [y0 + 0.14, y1 - 0.24]) piles.plank.box(a, b, y, y + 0.09, -0.075, -0.05, shade(tint, 0.9), ALL_FACES ^ FACE.back);
      }
    } else {
      // 铁皮房窗口一圈白边板。
      for (const [a, b] of [[x0 - 0.11, x0], [x1, x1 + 0.11]] as const) piles.paint.box(a, b, y0 - 0.07, y1 + 0.11, -0.03, 0, trim, ALL_FACES ^ FACE.back);
      piles.paint.box(x0 - 0.11, x1 + 0.11, y1, y1 + 0.11, -0.032, 0, trim, ALL_FACES ^ FACE.back);
    }
  }

  /** 沿墙均匀摆窗,`door` 给了就在那一格开门。 */
  private openings(w: number, floors: number, storey: number, seed: number, door: 'door' | 'gate' | null, fill: number): Opening[] {
    const [ww, wh] = this.style.window;
    const pitch = this.style.shutters !== null ? ww * 2 + 0.55 : 2.3;
    const count = Math.max(1, Math.floor((w - 0.7) / pitch));
    const gap = w / count;
    const at = Math.min(count - 1, Math.floor(plantHash(seed, 31, 622) * count));
    const out: Opening[] = [];
    for (let f = 0; f < floors; f++) {
      for (let i = 0; i < count; i++) {
        const mid = gap * (i + 0.5);
        if (f === 0 && i === at && door !== null) {
          const half = door === 'gate' ? Math.min(1.6, w / 2 - 0.5) : 0.52;
          const x = door === 'gate' ? Math.min(Math.max(mid, half + 0.4), w - half - 0.4) : mid;
          out.push({ x0: x - half, x1: x + half, y0: 0.02, y1: door === 'gate' ? 2.85 : 2.12, kind: door });
          continue;
        }
        if (plantHash(seed, f * 16 + i, 623) > fill) continue;
        const y0 = f * storey + 0.95;
        // 大门旁边的窗让开。
        if (out.some((o) => o.kind === 'gate' && y0 < o.y1 + 0.1 && Math.abs(mid - (o.x0 + o.x1) / 2) < (o.x1 - o.x0 + ww) / 2 + 0.3)) continue;
        out.push({ x0: mid - ww / 2, x1: mid + ww / 2, y0, y1: y0 + wh, kind: 'window' });
      }
    }
    return out;
  }

  house(one: House): void {
    const { style, piles } = this;
    const roll = (i: number): number => plantHash(one.seed, i, 624);
    if (one.kind === 'church') {
      this.church(one);
      return;
    }
    this.shutter = pick(style.shutters ?? style.planks, roll(12));
    const barn = one.kind === 'barn';
    const floors = barn ? 1 : style.floors === 2 && roll(1) < 0.72 ? 2 : roll(1) > 0.86 && style.floors === 1 && !style.flat ? 2 : 1;
    const storey = barn ? 3.5 : style.storey;
    const h = floors * storey + (style.flat ? 0.25 * roll(2) : 0.15);
    const pile: Name = barn && !style.flat && style.wallPhoto !== IRON ? 'plank' : 'wall';
    const tint = pile === 'plank' ? pick(style.planks, roll(3)) : pick(style.walls, roll(3));
    // 山墙朝街还是屋檐朝街。
    const gable = !style.flat && roll(4) < 0.45;
    const long = gable ? one.d : one.w;
    const deep = gable ? one.w : one.d;
    const street = gable ? 1 : 0;
    const body = gable ? one.frame.clone().multiply(new Matrix4().makeRotationY(-Math.PI / 2).setPosition(one.w / 2, 0, one.d / 2)) : one.frame;
    this.walls(body, long, deep, one.sunk, h, pile, tint, one.seed, (k, width) => {
      if (k === street) return this.openings(width, floors, storey, one.seed, barn ? 'gate' : 'door', barn ? 0.25 : 1);
      if (!one.front || k === (street + 2) % 4) return [];
      return this.openings(width, floors, storey, one.seed + 7 * k, null, barn ? 0.1 : 0.62);
    });
    if (style.flat) {
      this.flatRoof(one.w, one.d, h, tint, one.seed);
      if (roll(5) < 0.4 && one.w > 8.5) {
        // 后半截高出一层。
        const w = one.w * (0.42 + 0.16 * roll(6));
        const dx = (roll(7) < 0.5 ? -1 : 1) * (one.w - w) / 2;
        const upper = one.frame.clone().multiply(new Matrix4().makeTranslation(dx, h, 1.4));
        this.walls(upper, w, one.d - 1.4, 0.1, 2.5, 'wall', tint, one.seed + 3, (k, width) => (k === 0 ? this.openings(width, 1, 2.4, one.seed + 5, null, 0.8).map((o) => ({ ...o, y0: o.y0 - 0.1, y1: o.y1 - 0.1 })) : []));
        this.flatRoof(w, one.d - 1.4, 2.5, tint, one.seed + 3);
      }
      return;
    }
    const roof = barn ? shade(pick(style.roofs, roll(8)), 0.85) : pick(style.roofs, roll(8));
    this.gableRoof(long, deep, h, style.pitch * (0.9 + 0.2 * roll(9)), style.eave, roof, tint, pile);
    const rise = (deep / 2) * style.pitch * (0.9 + 0.2 * roll(9));
    if (!barn) {
      const x = (roll(10) - 0.5) * long * 0.6;
      const z = deep / 2 + (roll(11) < 0.5 ? -0.6 : 0.6);
      const top = h + rise + 0.75;
      const brick: Tint = style.wallPhoto === IRON ? [0.4, 0.4, 0.38] : [0.3, 0.2, 0.15];
      piles.stone.box(x - 0.3, x + 0.3, h + rise * 0.4, top, z - 0.3, z + 0.3, brick);
      piles.stone.box(x - 0.37, x + 0.37, top, top + 0.09, z - 0.37, z + 0.37, shade(brick, 0.8));
      this.rod('paint', [x, top, z], [x, top + 0.42, z], 0.11, [0.12, 0.06, 0.04]);
    }
  }

  /** 四面墙加墙脚。`holes(k)`:0 正面、1 左、2 背、3 右。摆完之后坐标系停在 `frame` 上。 */
  private walls(frame: Matrix4, w: number, d: number, sunk: number, h: number, pile: Name, tint: Tint, seed: number, holes: (k: number, width: number) => readonly Opening[]): void {
    const corner = [[-w / 2, 0], [-w / 2, d], [w / 2, d], [w / 2, 0]] as const;
    const base = sunk > 0.3 ? 0.42 : 0;
    for (let k = 0; k < 4; k++) {
      const [x, z] = corner[k] as readonly [number, number];
      const width = k % 2 === 0 ? w : d;
      this.stand(frame.clone().multiply(new Matrix4().makeRotationY((k * Math.PI) / 2).setPosition(x, 0, z)));
      const list = holes(k, width);
      this.facade(pile, width, 0, h, list, tint, seed + k);
      if (base > 0) {
        // 石头墙脚凸出来一点,门口断开。
        let from = -0.05;
        const doors = list.filter((o) => o.y0 < 0.1).sort((a, b) => a.x0 - b.x0);
        for (const o of [...doors, { x0: width + 0.05, x1: 0 }]) {
          this.piles.stone.box(from, o.x0, -sunk, base, -0.05, 0.1, this.style.stone, FACE.front | FACE.top | FACE.left | FACE.right);
          from = o.x1;
        }
        for (const o of doors) this.piles.stone.box(o.x0, o.x1, -sunk, 0.02, 0, 0.3, this.style.stone, FACE.front | FACE.top);
      }
    }
    this.stand(frame);
  }

  private gableRoof(w: number, d: number, h: number, pitch: number, eave: number, tint: Tint, wallTint: Tint, pile: Name): void {
    const { piles, style } = this;
    const rise = (d / 2) * pitch;
    const over = Math.max(0.2, eave * 0.75);
    const thick = 0.16;
    const W = w + over * 2;
    const low = h - eave * pitch;
    const run = d / 2 + eave;
    const up = rise + eave * pitch;
    const edge = shade(style.planks[0] as Tint, style.wallPhoto === IRON ? 1 : 0.9);
    const board = style.wallPhoto === IRON ? style.trim : edge;
    // 山墙的三角和上面的阁楼窗。
    for (const [x, sign] of [[-w / 2, -1], [w / 2, 1]] as const) {
      const a: Tint = [x, h, sign < 0 ? 0 : d];
      const b: Tint = [x, h, sign < 0 ? d : 0];
      piles[pile].tri(a, b, [x, h + rise, d / 2], wallTint, [0, h, d, h, d / 2, h + rise]);
      if (rise > 2) {
        const s = sign * 0.05;
        const y = h + rise * 0.22;
        const x0 = Math.min(x, x + s);
        const x1 = Math.max(x, x + s);
        piles.paint.box(x0, x1, y - 0.08, y + 0.93, d / 2 - 0.45, d / 2 + 0.45, style.trim);
        piles.glass.box(Math.min(x + s, x + s * 1.1), Math.max(x + s, x + s * 1.1), y, y + 0.85, d / 2 - 0.37, d / 2 + 0.37, GLASS);
        piles.paint.box(Math.min(x + s, x + s * 1.3), Math.max(x + s, x + s * 1.3), y, y + 0.85, d / 2 - 0.03, d / 2 + 0.03, style.trim);
      }
    }
    for (const back of [false, true]) {
      const z = (v: number): number => (back ? d - v : v);
      const dir = back ? 1 : -1;
      const x0 = (-dir * W) / 2;
      const a: Tint = [dir * W, 0, 0];
      const b: Tint = [0, up, back ? -run : run];
      piles.roof.panel([x0, low + thick, z(-eave)], a, b, tint);
      // 底面是望板。
      piles.plank.panel([-x0, low, z(-eave)], [-dir * W, 0, 0], b, edge);
      // 檐口封板、檐沟、落水管。
      piles.paint.box(-W / 2, W / 2, low - 0.02, low + thick, Math.min(z(-eave), z(-eave + 0.03)), Math.max(z(-eave), z(-eave + 0.03)), board);
      const gutter: Tint = [0.2, 0.19, 0.18];
      this.rod('paint', [-W / 2, low + 0.03, z(-eave - 0.06)], [W / 2, low + 0.03, z(-eave - 0.06)], 0.065, gutter);
      const px = w / 2 - 0.12;
      this.rod('paint', [px, low + 0.02, z(-eave - 0.05)], [px, h - 0.45 - eave * 0.4, z(-0.07)], 0.04, gutter);
      this.rod('paint', [px, h - 0.45 - eave * 0.4, z(-0.07)], [px, 0.15, z(-0.07)], 0.04, gutter);
      // 山墙两侧的封檐板。
      for (const x of [-W / 2, W / 2]) {
        const s = Math.sign(x);
        const c: [Tint, Tint, Tint, Tint] = [
          [x, low - 0.06, z(-eave)], [x, low + up - 0.06, d / 2], [x, low + up + thick, d / 2], [x, low + thick, z(-eave)],
        ];
        piles.paint.quad(s > 0 === back ? [c[1], c[0], c[3], c[2]] : c, board, [0, 0, 1, 1]);
      }
    }
    this.rod('roof', [-W / 2, low + up + thick - 0.03, d / 2], [W / 2, low + up + thick - 0.03, d / 2], 0.11, shade(tint, 0.9));
  }

  private flatRoof(w: number, d: number, h: number, tint: Tint, seed: number): void {
    const { piles, style } = this;
    const lip = 0.5;
    const t = 0.34;
    for (const [x0, x1, z0, z1] of [[-w / 2, w / 2, 0, t], [-w / 2, w / 2, d - t, d], [-w / 2, -w / 2 + t, t, d - t], [w / 2 - t, w / 2, t, d - t]] as const) {
      piles.wall.box(x0, x1, h, h + lip, z0, z1, tint, ALL_FACES ^ FACE.bottom);
    }
    piles.roof.panel([-w / 2, h + 0.05, d], [w, 0, 0], [0, 0, -d], style.roofs[0] as Tint);
    // 一排露在墙外的梁头。
    for (let x = -w / 2 + 0.6; x < w / 2 - 0.3; x += 0.86) {
      const out = 0.3 + 0.18 * plantHash(seed, Math.round(x * 10) + 99, 625);
      this.rod('plank', [x, h - 0.12, 0.05], [x, h - 0.12, -out], 0.085, style.planks[0] as Tint);
      piles.plank.panel([x + 0.07, h - 0.19, -out], [-0.14, 0, 0], [0, 0.14, 0], shade(style.planks[1] as Tint, 1.2));
    }
  }

  private church(one: House): void {
    const { style, piles } = this;
    const white: Tint = style.flat ? (style.walls[4] as Tint) : style.wallPhoto === IRON ? (style.walls[0] as Tint) : [0.58, 0.56, 0.51];
    const roof = style.wallPhoto === IRON ? (style.roofs[0] as Tint) : style.flat ? white : ([0.085, 0.083, 0.085] as Tint);
    const tower = 3.7;
    const nave = one.d - 2.4;
    const h = 5;
    const tall = (w: number, count: number): Opening[] =>
      Array.from({ length: count }, (_, i) => ({ x0: (w * (i + 0.5)) / count - 0.4, x1: (w * (i + 0.5)) / count + 0.4, y0: 1.5, y1: 3.9, kind: 'window' as const }));
    // 中殿在后面,山墙朝街,塔立在前面正中。
    const body = one.frame.clone().multiply(new Matrix4().makeRotationY(-Math.PI / 2).setPosition(one.w / 2, 0, 2.4 + nave / 2));
    if (style.flat) {
      const plain = one.frame.clone().multiply(new Matrix4().makeTranslation(0, 0, 2.4));
      this.walls(plain, one.w, nave, one.sunk, h + 0.6, 'wall', white, one.seed, (k, w) => (k % 2 === 1 ? tall(w, 3) : []));
      this.flatRoof(one.w, nave, h + 0.6, white, one.seed);
    } else {
      this.walls(body, nave, one.w, one.sunk, h, 'wall', white, one.seed, (k, w) => (k % 2 === 0 ? tall(w, 4) : []));
      this.gableRoof(nave, one.w, h, style.pitch * 1.15, 0.35, roof, white, 'wall');
    }
    const top = style.flat ? 9.2 : 11.5;
    const shaft = one.frame.clone().multiply(new Matrix4().makeTranslation(0, 0, 0.2));
    this.walls(shaft, tower, tower, one.sunk, top, 'wall', white, one.seed + 9, (k) => [
      ...(k === 0 ? [{ x0: tower / 2 - 0.65, x1: tower / 2 + 0.65, y0: 0.02, y1: 2.5, kind: 'door' as const }] : []),
      { x0: tower / 2 - 0.55, x1: tower / 2 + 0.55, y0: top - 2.6, y1: top - 0.8, kind: 'louvre' as const },
    ]);
    // 腰线。
    for (const y of [top - 3.2, top - 0.25]) piles.paint.box(-tower / 2 - 0.12, tower / 2 + 0.12, y, y + 0.16, -0.12, tower + 0.12, shade(style.trim, 0.85));
    const wide = tower / 2 + 0.3;
    const peak = style.flat ? 1.5 : 5.4;
    const mid = tower / 2;
    const spire = style.flat ? white : roof;
    const ring: Tint[] = [[-wide, top, mid - wide], [-wide, top, mid + wide], [wide, top, mid + wide], [wide, top, mid - wide]];
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % 4] as Tint;
      piles.roof.tri(a, b, [0, top + peak, mid], spire, [0, 0, wide * 2, 0, wide, peak]);
    });
    piles.plank.panel([-wide, top, mid - wide], [wide * 2, 0, 0], [0, 0, wide * 2], style.planks[0] as Tint);
    const iron: Tint = [0.05, 0.045, 0.04];
    this.rod('paint', [0, top + peak - 0.1, mid], [0, top + peak + 1.3, mid], 0.03, iron);
    this.rod('paint', [-0.32, top + peak + 0.9, mid], [0.32, top + peak + 0.9, mid], 0.03, iron);
  }

  walling(plan: VillagePlan): void {
    const { stone } = this.style;
    for (const { frame, length, arc, ends } of plan.walls) {
      this.stand(frame);
      const k = Math.round(arc / WALL.bit);
      const half = length / 2;
      const pile = this.piles.stone;
      // 顶面高高低低,相邻两段在接缝处一样高。
      const topAt = (i: number): number => WALL.high + 0.16 * (plantHash(k + i, 3, 626) - 0.5);
      const dark = 0.86 + 0.28 * plantHash(k, 5, 626);
      const tone = shade(stone, dark);
      const t = WALL.thick / 2;
      // x 朝哪边是沿路正向,左右两侧相反,贴图坐标只求连续。
      const [h0, h1] = [topAt(0), topAt(1)];
      const u = arc % 64;
      pile.quad([[half, -0.5, -t], [-half, -0.5, -t], [-half, h0, -t + 0.05], [half, h1, -t + 0.05]], tone, [u + length, -0.5, u, h0]);
      pile.quad([[-half, -0.5, t], [half, -0.5, t], [half, h1, t - 0.05], [-half, h0, t - 0.05]], tone, [u, -0.5, u + length, h0]);
      pile.quad([[-half, h0, t - 0.05], [half, h1, t - 0.05], [half, h1, -t + 0.05], [-half, h0, -t + 0.05]], shade(tone, 1.1), [u, 0, u + length, 0.35]);
      // 压顶的石头,大小不一。
      for (let i = 0; i < 3; i++) {
        if (plantHash(k, 10 + i, 626) < 0.25) continue;
        const x = -half + (length * (i + 0.5)) / 3;
        const w = 0.2 + 0.07 * plantHash(k, 20 + i, 626);
        const y = lerp(h0, h1, (i + 0.5) / 3);
        pile.box(x - w, x + w, y - 0.06, y + 0.07 + 0.07 * plantHash(k, 30 + i, 626), -t - 0.03, t + 0.03, shade(stone, 0.75 + 0.5 * plantHash(k, 40 + i, 626)), ALL_FACES ^ FACE.bottom);
      }
      if (ends[0] || ends[1]) pile.box(-half, half, -0.5, Math.min(h0, h1), -t + 0.02, t - 0.02, tone, FACE.left | FACE.right);
    }
  }

  posts(plan: VillagePlan): void {
    const metal: Tint = [0.06, 0.065, 0.065];
    const h = VILLAGE.lampHeight;
    for (const { frame } of plan.lamps) {
      this.stand(frame);
      this.rod('paint', [0, -0.3, 0], [0, 0.9, 0], 0.075, metal);
      this.rod('paint', [0, 0.9, 0], [0, h, 0], 0.045, metal);
      this.rod('paint', [0, h - 0.05, 0], [0, h + 0.22, -0.5], 0.03, metal);
      this.rod('paint', [0, h + 0.22, -0.5], [0, h + 0.16, -1.05], 0.03, metal);
      this.piles.paint.box(-0.13, 0.13, h + 0.06, h + 0.17, -1.55, -0.95, metal);
      this.piles.lit.box(-0.1, 0.1, h + 0.045, h + 0.06, -1.5, -1, WARM, FACE.bottom);
    }
    const wood: Tint = [0.12, 0.09, 0.065];
    const at = new Matrix4();
    for (const line of plan.poles) {
      const tops: Tint[][] = [];
      for (const { frame } of line) {
        this.stand(frame);
        this.rod('plank', [0, -0.5, 0], [0, 7.8, 0], 0.115, wood);
        this.piles.plank.box(-0.05, 0.05, 7.2, 7.31, -0.75, 0.75, wood);
        for (const z of [-0.66, 0.66]) this.rod('paint', [0, 7.31, z], [0, 7.45, z], 0.035, [0.3, 0.3, 0.28]);
        const e = frame.elements as unknown as number[];
        tops.push([-0.66, 0.66].map((z) => [(e[12] as number) + (e[8] as number) * z, (e[13] as number) + 7.42, (e[14] as number) + (e[10] as number) * z]));
      }
      this.stand(at.identity());
      for (let i = 0; i + 1 < tops.length; i++) {
        for (const w of [0, 1]) {
          const a = tops[i]?.[w] as Tint;
          const b = tops[i + 1]?.[w] as Tint;
          const on = (t: number): Tint => [lerp(a[0], b[0], t), lerp(a[1], b[1], t) - 3.2 * t * (1 - t), lerp(a[2], b[2], t)];
          for (let k = 0; k < 6; k++) this.rod('paint', on(k / 6), on((k + 1) / 6), 0.014, [0.015, 0.015, 0.015]);
        }
      }
    }
  }

  dispose(): void {
    this.pipe.dispose();
  }
}

/** 墙脚溅上的泥、窗台下面淌的水印。`vYard` 是贴图坐标,单位米,y 从墙脚量起。 */
const GRIME = /* glsl */ `
{
  float low = max( vYard.y, 0.0 );
  float splash = exp( - low / 0.32 ) * ( 0.35 + 0.65 * wearNoise( vec2( vYard.x * 2.3, low * 3.0 ) ) );
  float streak = smoothstep( 0.55, 0.85, wearNoise( vec2( vYard.x * 3.1, low * 0.22 + 7.0 ) ) ) * 0.16;
  float broad = ( wearNoise( vYard * 0.42 ) - 0.5 ) * 0.2;
  diffuseColor.rgb *= ( 1.0 - 0.5 * splash ) * ( 1.0 - streak ) * ( 1.0 + broad );
}`;

function surface(name: Name, photo: Photo | null, roughness: number, grime: boolean): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ vertexColors: true, roughness, metalness: 0 });
  material.name = `village-${name}`;
  material.userData['photo'] = photo;
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vYard;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvYard = uv;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec2 vYard;\n${WEAR_GLSL}`)
      .replace('#include <map_fragment>', `#include <map_fragment>
#ifdef USE_MAP
  diffuseColor.rgb = mix( vec3( dot( diffuseColor.rgb, vec3( 0.333 ) ) ), diffuseColor.rgb, ${(photo?.keep ?? 1).toFixed(2)} );
#endif${grime ? GRIME : ''}`);
  };
  material.customProgramCacheKey = () => `driftline-village-${grime}-${photo?.keep ?? 1}`;
  return material;
}

/** 玻璃:白天黑,反光;夜里亮灯的那几扇和路灯一起亮。 */
function panes(): { glass: MeshStandardMaterial; lit: MeshStandardMaterial } {
  const glass = new MeshStandardMaterial({ vertexColors: true, roughness: 0.08, metalness: 0, envMapIntensity: 1.3 });
  const lit = glass.clone();
  lit.name = 'village-lit';
  lit.vertexColors = false;
  lit.color.setRGB(GLASS[0], GLASS[1], GLASS[2]);
  return { glass, lit };
}

export function createVillage(plan: VillagePlan, theme: string): Group {
  const style = styleOf(theme);
  const group = new Group();
  group.name = 'village';
  const looks: Record<Name, MeshStandardMaterial> = {
    wall: surface('wall', style.wallPhoto, style.wallPhoto === IRON ? 0.55 : 0.92, true),
    roof: surface('roof', style.roofPhoto, style.wallPhoto === IRON ? 0.5 : 0.85, false),
    plank: surface('plank', PLANKS, 0.85, true),
    stone: surface('stone', style.stonePhoto, 0.92, true),
    paint: new MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0 }),
    ...panes(),
  };
  // 两处村子离得远,分开才剔得掉。
  const spots = plan.poles.length;
  const middle = plan.poles.map((line) => line[Math.floor(line.length / 2)]?.frame.elements ?? []);
  const nearest = (m: Matrix4): number => {
    let best = 0;
    let least = Infinity;
    middle.forEach((e, i) => {
      const d = Math.hypot((m.elements[12] ?? 0) - (e[12] ?? 0), (m.elements[14] ?? 0) - (e[14] ?? 0));
      if (d < least) [best, least] = [i, d];
    });
    return best;
  };
  for (let i = 0; i < spots; i++) {
    const builder = new Builder(style);
    const mine = <T extends { readonly frame: Matrix4 }>(list: readonly T[]): T[] => list.filter((one) => nearest(one.frame) === i);
    for (const house of mine(plan.houses)) builder.house(house);
    const part: VillagePlan = { ...plan, walls: mine(plan.walls), lamps: mine(plan.lamps), poles: [plan.poles[i] ?? []] };
    builder.walling(part);
    builder.posts(part);
    builder.dispose();
    for (const name of NAMES) {
      const pile = builder.piles[name];
      if (pile.empty) continue;
      const mesh = new Mesh(pile.geometry(), looks[name]);
      mesh.name = `village-${name}`;
      mesh.castShadow = name !== 'glass' && name !== 'lit';
      mesh.receiveShadow = true;
      group.add(mesh);
    }
  }
  return group;
}

const loaded = new Map<string, Promise<Texture>>();

function texture(url: string, colour: boolean): Promise<Texture> {
  let one = loaded.get(url);
  if (one === undefined) {
    one = new TextureLoader().loadAsync(url).then((t: Texture | CanvasTexture) => {
      if (colour) t.colorSpace = SRGBColorSpace;
      t.wrapS = t.wrapT = RepeatWrapping;
      t.anisotropy = 8;
      return t;
    });
    loaded.set(url, one);
  }
  return one;
}

/** 换上实拍的墙面和屋顶。没加载上就留着纯色的那一版。 */
export async function dressVillage(scene: Object3D, baseUrl: string): Promise<void> {
  const group = scene.getObjectByName('village');
  if (group === undefined) return;
  const looks = new Set<MeshStandardMaterial>();
  group.traverse((o) => {
    if (o instanceof Mesh && o.material instanceof MeshStandardMaterial && o.material.userData['photo'] !== undefined) looks.add(o.material);
  });
  await Promise.all([...looks].map(async (look) => {
    const photo = look.userData['photo'] as Photo | null;
    if (photo === null) return;
    try {
      const [map, normal] = await Promise.all([texture(`${baseUrl}textures/village/${photo.file}-color.webp`, true), texture(`${baseUrl}textures/village/${photo.file}-normal.webp`, false)]);
      // 同一张图在两种材质里一格的大小不一样。
      const [m, k] = [map.clone(), normal.clone()];
      m.repeat.setScalar(1 / photo.tile);
      k.repeat.copy(m.repeat);
      look.map = m;
      look.normalMap = k;
      if (look.name === 'village-wall') look.normalScale.setScalar(0.55);
      look.color.setRGB(1 / photo.mean[0], 1 / photo.mean[1], 1 / photo.mean[2]);
      look.needsUpdate = true;
    } catch (error) {
      console.warn('村子的实拍贴图没加载上:', error);
    }
  }));
}

/** 路灯的灯头在哪儿,给夜里的灯光图。 */
export function villageLamps(plan: VillagePlan): Lamp[] {
  return plan.lamps.map(({ frame }) => {
    const { x, y, z } = new Vector3(0, VILLAGE.lampHeight + 0.05, -1.25).applyMatrix4(frame);
    return { x, y, z, power: VILLAGE.lampPower };
  });
}

/** 天黑了:亮灯的窗户和灯头自己发光。要在第一次画之前调。 */
export function lightVillage(scene: Object3D): void {
  const glow = new MeshBasicMaterial({ vertexColors: true });
  glow.color.setScalar(NIGHT.windowGlow * 1.5);
  scene.getObjectByName('village')?.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    if (o.name === 'village-lit') o.material = glow;
    // 灯光图不分高低,不标的话朝天的屋顶也被路灯照亮。
    else if (o.name !== 'village-glass' && o.material instanceof MeshStandardMaterial) o.material.defines = { ...o.material.defines, NIGHT_ROOFED: '' };
  });
}
