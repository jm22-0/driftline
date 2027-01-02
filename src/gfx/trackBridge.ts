import {
  BoxGeometry,
  type BufferGeometry,
  DataTexture,
  Group,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Course } from '../game/course';
import { type PitLane, pitRowIndex } from '../game/pitLane';
import { cornerRowMask } from './corners';
import { SignCanvas, textWidth } from './signText';
import { planTrackside } from './trackside';

/*
 * 长直道上的人行天桥:观众过赛道用的,两侧挂满广告。真实赛车场的长直道几乎都有一座,
 * 没有它,直道中段除了路灯就没有能当参照物的东西。腿立在护墙外面,不影响车。
 */

/** 桥底离路面多高(米),桥面多宽,两侧护板多高。 */
const CLEARANCE = 6.4;
const DECK = { depth: 3.2, thick: 0.45, board: 1.75 } as const;
/** 桥塔离护墙外缘多远、多宽。 */
const TOWER = { out: 1.2, width: 2.6 } as const;
/** 短于这么长的直道不架桥。 */
const MIN_STRAIGHT = 320;
const KEEP_FROM_START = 260;

/** 架在哪一行;没有合适的直道就是 null。导出给单测。 */
export function bridgeRow(course: Course, pit: PitLane | null): number | null {
  const mask = cornerRowMask(course);
  const n = mask.length;
  const { spacing } = course.layout;
  const plan = planTrackside(course, pit);
  const clear = (row: number): boolean => {
    const fromStart = Math.min(row, n - row) * spacing;
    // 桥塔两边对称:护墙退开的那几行不架。
    if (course.edgeAt(row, -1) + course.edgeAt(row, 1) > course.outerHalfWidth * 2) return false;
    if (fromStart < KEEP_FROM_START || (pit !== null && pitRowIndex(pit, row) >= 0)) return false;
    return !plan.stands.some((run) => row >= run.from - 2 && row <= run.to + 2);
  };
  let best: number | null = null;
  let longest = MIN_STRAIGHT / spacing;
  for (let from = 0; from < n; from++) {
    if (mask[from] !== 0 || (from > 0 && mask[from - 1] === 0)) continue;
    let to = from;
    while (to + 1 < n && mask[to + 1] === 0) to++;
    if (to - from <= longest) continue;
    // 从中段往两头找第一处空地。
    const middle = Math.round(from + (to - from) * 0.55);
    for (let step = 0; step < (to - from) * 0.3; step++) {
      const row = [middle + step, middle - step].find(clear);
      if (row === undefined) continue;
      best = row;
      longest = to - from;
      break;
    }
  }
  return best;
}

const BANNER = { width: 2048, height: 112 } as const;
const NAMES = ['APEX', 'DRIFTLINE', 'GRIP'] as const;

/** 护板上的喷绘:一条深色长幅,三个名字隔着斜条排开。导出给单测。 */
export function bridgeBannerPixels(): Uint8Array {
  const { width: w, height: h } = BANNER;
  const data = new Uint8Array(w * h * 4);
  const canvas = new SignCanvas(data, w, 0, 0, w, h);
  canvas.fill([20, 24, 32], () => 1);
  canvas.fill([176, 32, 28], (_, y) => 9 - y);
  const size = 56;
  NAMES.forEach((name, i) => {
    const centre = (w * (i + 0.5)) / NAMES.length;
    canvas.text(name, centre - textWidth(name, size) / 2, (h - size) / 2 + 4, size, 0.2, [222, 222, 214]);
  });
  for (let i = 1; i < NAMES.length; i++) {
    const at = (w * i) / NAMES.length;
    for (let k = -1; k <= 1; k++) canvas.fill([176, 32, 28], (x, y) => Math.min(8 - Math.abs(x - at - k * 30 - (y - h / 2) * 0.45), 26 - Math.abs(y - h / 2 - 4)), { x0: at - 70, x1: at + 70 });
  }
  return data;
}

export function createTrackBridge(course: Course, pit: PitLane | null): Group {
  const group = new Group();
  group.name = 'track-bridge';
  const row = bridgeRow(course, pit);
  const s = row === null ? undefined : course.layout.samples[row];
  if (s === undefined) return group;

  // 局部 +X 横过赛道,+Z 朝来车。
  const at = new Matrix4().makeRotationY(Math.atan2(-s.tangentX, -s.tangentZ)).setPosition(s.x, 0, s.z);
  const reach = course.outerHalfWidth + TOWER.out;
  const span = (reach + TOWER.width) * 2;
  const ground = (x: number): number => course.groundHeightAt(s.x + s.tangentZ * x, s.z - s.tangentX * x);
  const under = Math.max(ground(0), ground(-reach), ground(reach)) + CLEARANCE;
  const top = under + DECK.thick;

  const concrete: BufferGeometry[] = [];
  const steel: BufferGeometry[] = [];
  const box = (into: BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number): void => {
    into.push(new BoxGeometry(w, h, d).translate(x, y, z));
  };
  box(concrete, span, DECK.thick, DECK.depth, 0, under + DECK.thick / 2, 0);
  for (const side of [-1, 1]) {
    const x = side * (reach + TOWER.width / 2);
    const low = ground(x) - 1;
    for (const z of [-1, 1]) for (const e of [-1, 1]) box(concrete, 0.42, under - low, 0.42, x + (e * (TOWER.width - 0.42)) / 2, (under + low) / 2, z * (DECK.depth / 2 - 0.21));
    // 折返的楼梯:一段段踏板斜着叠上去,外面看是一格一格的。
    const flights = 3;
    const rise = (top - low - 1) / flights;
    for (let f = 0; f < flights; f++) {
      const steps = 11;
      for (let k = 0; k < steps; k++) {
        const t = (k + 0.5) / steps;
        const along = (f % 2 === 0 ? t - 0.5 : 0.5 - t) * (DECK.depth - 0.9);
        box(steel, TOWER.width / 2 - 0.3, 0.05, 0.3, x + (f % 2 === 0 ? -0.5 : 0.5), low + 1 + (f + t) * rise, along);
      }
      box(steel, TOWER.width - 0.5, 0.08, 0.55, x, low + 1 + (f + 1) * rise - 0.06, (f % 2 === 0 ? 1 : -1) * (DECK.depth / 2 - 0.5));
    }
    // 塔顶的棚子。
    box(steel, TOWER.width + 0.3, 0.12, DECK.depth + 0.5, x, top + 2.75, 0);
    for (const z of [-1, 1]) for (const e of [-1, 1]) box(steel, 0.1, 2.7, 0.1, x + e * (TOWER.width / 2 - 0.1), top + 1.35, z * (DECK.depth / 2 - 0.1));
  }
  // 护板背后的立柱和顶上的扶手。
  const posts = Math.round((reach * 2) / 2.5);
  for (const z of [-1, 1]) {
    for (let k = 0; k <= posts; k++) box(steel, 0.08, DECK.board + 0.35, 0.08, -reach + (reach * 2 * k) / posts, top + (DECK.board - 0.35) / 2, z * (DECK.depth / 2 - 0.08));
    box(steel, reach * 2, 0.07, 0.09, 0, top + DECK.board - 0.02, z * (DECK.depth / 2 - 0.08));
  }

  const add = (parts: BufferGeometry[], material: MeshStandardMaterial, name: string): void => {
    const mesh = new Mesh(mergeGeometries(parts), material);
    mesh.name = name;
    mesh.applyMatrix4(at);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  add(concrete, new MeshStandardMaterial({ color: 0x8f8d86, roughness: 0.85 }), 'track-bridge-deck');
  add(steel, new MeshStandardMaterial({ color: 0x4a4e54, roughness: 0.5, metalness: 0.7 }), 'track-bridge-steel');

  const texture = new DataTexture(bridgeBannerPixels() as Uint8Array<ArrayBuffer>, BANNER.width, BANNER.height, RGBAFormat, UnsignedByteType);
  texture.colorSpace = SRGBColorSpace;
  texture.magFilter = LinearFilter;
  texture.generateMipmaps = true;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  const y = top + DECK.board / 2 - DECK.thick;
  const face = (turn: number): BufferGeometry => new PlaneGeometry(reach * 2, DECK.board).translate(0, y, DECK.depth / 2 + 0.03).rotateY(turn);
  add([face(0), face(Math.PI)], new MeshStandardMaterial({ map: texture, roughness: 0.6 }), 'track-bridge-banner');
  return group;
}
