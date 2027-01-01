import {
  BoxGeometry,
  BufferGeometry,
  Color,
  DataTexture,
  ExtrudeGeometry,
  Float32BufferAttribute,
  Group,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  RGBAFormat,
  Shape,
  SRGBColorSpace,
  UnsignedByteType,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Course } from '../game/course';
import type { PitLane } from '../game/pitLane';
import { PIT } from '../game/tuning';
import { SignCanvas, textWidth } from './signText';

/*
 * 维修区入口:离岔口一段距离的指路牌、限速牌、隔离墙墙头的防撞垫。
 *
 * 隔离墙的端头正对着全速驶来的车,真实赛道没有让它光着的:外面一定套着缓冲块。
 * 缓冲块只是画面 —— 墙的碰撞还在原处,所以它只比墙头多伸出不到一米。
 */

/** 指路牌立在岔口前多少米。 */
const SIGN_AHEAD = 70;
const SIGN = { width: 3.4, height: 1.9, centre: 3.1 } as const;
const LIMIT = { size: 1.25, centre: 2.5 } as const;
/** 防撞垫:半宽、长、伸出墙头多少、每层多高、几层。 */
const CUSHION = { half: 0.56, length: 4.2, ahead: 0.9, layer: 0.27, layers: 4 } as const;
/** 隔离墙的厚度中线离路面外缘多远。 */
const WALL_MIDDLE = 0.27;

type Rgb = readonly [number, number, number];
const BLUE: Rgb = [20, 62, 128];
const WHITE: Rgb = [222, 222, 214];
const INK: Rgb = [20, 20, 22];
const RED: Rgb = [178, 24, 26];

export const PIT_SIGN_PIXELS = { width: 512, height: 286 } as const;

/** 蓝底白字,右边一支斜着往右上的箭头:维修道在右边。导出给单测。 */
export function pitSignPixels(): Uint8Array {
  const { width: w, height: h } = PIT_SIGN_PIXELS;
  const data = new Uint8Array(w * h * 4);
  const canvas = new SignCanvas(data, w, 0, 0, w, h);
  const border = (x: number, y: number): number => Math.min(x, y, w - x, h - y);
  canvas.fill(WHITE, () => 1);
  canvas.fill(BLUE, (x, y) => border(x, y) - 10);
  canvas.text('PIT', 44, h - 150, 104, 0.2, WHITE, 0);
  canvas.text('ENTRY', 46, 42, 54, 0.17, WHITE, 0);
  // 箭头:一根斜杆加两翼,都按到线段的距离画。
  const strokes: readonly Rgb4[] = [[348, 58, 452, 214], [452, 214, 380, 196], [452, 214, 458, 138]];
  canvas.fill(WHITE, (x, y) => 13 - Math.min(...strokes.map((s) => toSegment(x, y, s))));
  return data;
}

type Rgb4 = readonly [number, number, number, number];

function toSegment(x: number, y: number, [ax, ay, bx, by]: Rgb4): number {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - ax - dx * t, y - ay - dy * t);
}

/** 限速牌:白底红圈黑字,数字就是限速器真用的那个。 */
export const PIT_LIMIT_TEXT = String(Math.round(PIT.speedLimit * 3.6));

export function limitSignPixels(size = 192): Uint8Array {
  const data = new Uint8Array(size * size * 4);
  const canvas = new SignCanvas(data, size, 0, 0, size, size);
  const c = size / 2;
  canvas.fill([60, 62, 66], () => 1);
  canvas.fill(RED, (x, y) => c - 4 - Math.hypot(x - c, y - c));
  canvas.fill(WHITE, (x, y) => c * 0.76 - Math.hypot(x - c, y - c));
  const letter = size * 0.4;
  canvas.text(PIT_LIMIT_TEXT, (size - textWidth(PIT_LIMIT_TEXT, letter, 0)) / 2, (size - letter) / 2, letter, 0.2, INK, 0);
  return data;
}

function signTexture(data: Uint8Array, width: number, height: number): DataTexture {
  const texture = new DataTexture(data as Uint8Array<ArrayBuffer>, width, height, RGBAFormat, UnsignedByteType);
  texture.colorSpace = SRGBColorSpace;
  texture.magFilter = LinearFilter;
  texture.generateMipmaps = true;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

/** 防撞垫:俯视是一颗子弹头,一层红一层白,层与层之间有倒角的缝。局部 +Z 朝来车,原点在墙头。 */
export function cushionGeometry(): BufferGeometry {
  const { half, length, ahead, layer, layers } = CUSHION;
  const bevel = 0.025;
  const plan = new Shape();
  const r = half - bevel;
  const nose = ahead - half;
  plan.moveTo(-r, ahead - length);
  plan.lineTo(r, ahead - length);
  plan.lineTo(r, nose);
  plan.absarc(0, nose, r, 0, Math.PI, false);
  plan.closePath();
  const parts: BufferGeometry[] = [];
  for (let k = 0; k < layers; k++) {
    const ring = new ExtrudeGeometry(plan, { depth: layer - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 20 });
    // 平面图画在 XY 里、往 +Z 挤;转成俯视图在 XZ、往上挤,再把前后翻正。
    ring.rotateX(-Math.PI / 2).rotateY(Math.PI).translate(0, k * layer + bevel, 0);
    const tint = new Color().setRGB(...((k % 2 === 0 ? [0.56, 0.035, 0.035] : [0.62, 0.62, 0.6]) as [number, number, number]));
    const colours: number[] = [];
    for (let i = 0; i < ring.getAttribute('position').count; i++) colours.push(tint.r, tint.g, tint.b);
    ring.setAttribute('color', new Float32BufferAttribute(colours, 3));
    parts.push(ring);
  }
  return mergeGeometries(parts);
}

/** 赛道上一点的摆放:局部 +Z 朝来车,X 横着。 */
function facing(course: Course, row: number, lateral: number): Matrix4 {
  const { samples } = course.layout;
  const s = samples[((row % samples.length) + samples.length) % samples.length] as (typeof samples)[number];
  const x = s.x - s.tangentZ * lateral;
  const z = s.z + s.tangentX * lateral;
  return new Matrix4().makeRotationY(Math.atan2(-s.tangentX, -s.tangentZ)).setPosition(x, course.groundHeightAt(x, z), z);
}

export function createPitEntry(course: Course, pit: PitLane): Group {
  const group = new Group();
  group.name = 'pit-entry';
  const posts: BufferGeometry[] = [];
  const steel = new MeshStandardMaterial({ color: 0x55585c, roughness: 0.5, metalness: 0.7 });
  const spacing = course.layout.spacing;
  const edge = course.outerHalfWidth;

  const board = (row: number, lateral: number, w: number, h: number, centre: number, texture: DataTexture, legs: readonly number[], name: string): void => {
    const at = facing(course, row, lateral);
    const material = new MeshStandardMaterial({ map: texture, roughness: 0.5 });
    const panel = new Mesh(new BoxGeometry(w, h, 0.06), [steel, steel, steel, steel, material, steel]);
    panel.name = name;
    panel.applyMatrix4(new Matrix4().multiplyMatrices(at, new Matrix4().makeTranslation(0, centre, 0.1)));
    panel.castShadow = true;
    group.add(panel);
    const top = centre + h / 2;
    for (const x of legs) posts.push(new BoxGeometry(0.12, top + 0.4, 0.12).translate(x, top / 2 - 0.2, 0).applyMatrix4(at));
  };

  const { width, height } = PIT_SIGN_PIXELS;
  board(pit.entryRow - Math.round(SIGN_AHEAD / spacing), edge + 2, SIGN.width, SIGN.height, SIGN.centre, signTexture(pitSignPixels(), width, height), [-1.2, 1.2], 'pit-entry-sign');
  board(pit.wallStartRow - 1, pit.lateralMax + 1.2, LIMIT.size, LIMIT.size, LIMIT.centre, signTexture(limitSignPixels(), 192, 192), [0], 'pit-limit-sign');

  const legs = new Mesh(mergeGeometries(posts), steel);
  legs.name = 'pit-entry-posts';
  legs.castShadow = true;
  group.add(legs);

  const cushion = new Mesh(cushionGeometry(), new MeshStandardMaterial({ vertexColors: true, roughness: 0.55 }));
  cushion.name = 'pit-wall-cushion';
  cushion.applyMatrix4(facing(course, pit.wallStartRow, edge + WALL_MIDDLE));
  cushion.castShadow = true;
  cushion.receiveShadow = true;
  group.add(cushion);
  return group;
}
