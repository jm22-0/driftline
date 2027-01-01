import { type BufferAttribute, BoxGeometry, type BufferGeometry, Color, DoubleSide, Group, type Material, Matrix4, Mesh, MeshStandardMaterial, PlaneGeometry, TorusGeometry } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { plantHash } from '../core/hash';
import { lerp, smoothstep } from '../core/mathx';
import type { Course } from '../game/course';
import { STAGE_GANTRY as G } from '../game/tuning';
import { SignCanvas, textWidth } from './signText';
import { trussGeometry } from './startFacilities';
import { tiledTexture } from './textures';

/*
 * 赛段起点的龙门:租来的 40 厘米方铝桁架(主管 48 毫米、斜撑 20 毫米),前后各绑一幅喷绘布,
 * 脚下一块钢板压着水泥块。原来是个光面充气拱门,没有接缝也没有褶,看着像塑料玩具。
 */

const ART = { width: 2048, height: 256 } as const;
const INK = [18, 21, 27] as const;
const PAPER = [214, 213, 206] as const;
const RED = [158, 30, 26] as const;

const wander = (x: number, y: number, k: number): number => {
  const [i, j] = [Math.floor(x), Math.floor(y)];
  const [u, v] = [smoothstep(0, 1, x - i), smoothstep(0, 1, y - j)];
  return lerp(lerp(plantHash(i, j, k), plantHash(i + 1, j, k), u), lerp(plantHash(i, j + 1, k), plantHash(i + 1, j + 1, k), u), v) - 0.5;
};

/** 布上印的。导出给单测。 */
export function gantryPixels(): Uint8Array {
  const { width: w, height: h } = ART;
  const data = new Uint8Array(w * h * 4);
  const c = new SignCanvas(data, w, 0, 0, w, h);
  c.fill([...INK], () => 1);
  // 左右两头斜切的红块和黑白格。
  c.fill([...RED], (x, y) => 330 + y * 0.45 - x);
  c.fill([...RED], (x, y) => x - (w - 445 + y * 0.45));
  c.fill([...PAPER], (x, y) => Math.min(x - (338 + y * 0.45), 352 + y * 0.45 - x));
  c.fill([...PAPER], (x, y) => Math.min(x - (w - 467 + y * 0.45), w - 453 + y * 0.45 - x));
  for (const x0 of [28, w - 28 - 200]) {
    for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) c.fill((i + j) % 2 === 0 ? [...PAPER] : [...INK], () => 1, { x0: x0 + i * 40, x1: x0 + (i + 1) * 40, y0: 28 + j * 40, y1: 28 + (j + 1) * 40 });
  }
  const text = 'DRIFTLINE RALLY';
  const size = 86;
  c.text(text, (w - textWidth(text, size)) / 2, 85, size, 0.19, [...PAPER]);
  // 挂过好几站:下半截溅着土,雨水往下冲出道子。
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const low = 1 - y / h;
      const dust = Math.max(0, 0.1 + 0.2 * low * low + 0.22 * wander(x / 90, y / 40, 491) + 0.16 * wander(x / 7, y / 120, 492));
      const weave = 0.95 + 0.08 * plantHash(x, y, 493);
      const soil = [122, 106, 84] as const;
      for (let k = 0; k < 3; k++) data[o + k] = Math.round(lerp(data[o + k] as number, soil[k] as number, dust) * weave);
    }
  }
  return data;
}

/** 绷在架子上的布:绑绳处拽紧,两绳之间松着,布面上有斜着拉出来的褶。 */
function cloth(width: number, height: number, k: number): BufferGeometry {
  const sheet = new PlaneGeometry(width, height, 160, 14);
  const at = sheet.attributes['position'] as BufferAttribute;
  for (let i = 0; i < at.count; i++) {
    const [x, y] = [at.getX(i), at.getY(i)];
    const edge = Math.abs((2 * y) / height);
    const slack = 0.5 - 0.5 * Math.cos((2 * Math.PI * (x + width / 2)) / G.tie);
    const fold = wander(x * 2.3 + y * 1.6, y * 0.7, k) + wander(x * 2.3 - y * 1.6, y * 0.7 + 9, k);
    at.setXYZ(i, x, y - Math.sign(y) * edge ** 4 * slack * 0.022, 0.05 * fold * (1 - 0.5 * edge) + 0.03 * slack * edge + 0.05 * wander(x * 0.5, y * 0.8, k + 1));
  }
  sheet.computeVertexNormals();
  return sheet;
}

export function createGantry(course: Course): Group {
  const group = new Group();
  group.name = 'rally-arch';
  const s = course.layout.samples[Math.round(G.arc / course.layout.spacing)];
  if (s === undefined) return group;
  const half = course.outerHalfWidth + G.out;
  const place = new Matrix4().makeRotationY(Math.atan2(-s.tangentX, -s.tangentZ)).setPosition(s.x, s.y, s.z);
  const put = (parts: BufferGeometry[], material: Material): void => {
    const geometry = mergeGeometries(parts);
    if (geometry === null) return;
    const mesh = new Mesh(geometry.applyMatrix4(place), material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  const truss = (length: number): BufferGeometry => trussGeometry(length, G.truss, 0.024, 0.01);
  const frame: BufferGeometry[] = [truss(half * 2 + G.truss).translate(-half - G.truss / 2, G.height, 0)];
  const plates: BufferGeometry[] = [];
  const blocks: BufferGeometry[] = [];
  const straps: BufferGeometry[] = [];
  for (const side of [-1, 1]) {
    const x = side * half;
    frame.push(truss(G.height - G.truss / 2).rotateZ(Math.PI / 2).translate(x, 0, 0));
    // 每两米一道法兰接头,和转角的方块。
    for (const y of [0.06, 2, 4]) plates.push(new BoxGeometry(G.truss + 0.07, 0.035, G.truss + 0.07).translate(x, y, 0));
    for (const y of [-1, 1]) for (const z of [-1, 1]) plates.push(new BoxGeometry(G.truss + 0.06, 0.06, 0.06).translate(x, G.height + (y * G.truss) / 2, (z * G.truss) / 2));
    plates.push(new BoxGeometry(1.1, 0.03, 1.3).translate(x + side * 0.15, 0.03, 0));
    // 水泥块压在外侧和前后,路这一边不放。
    for (const [bx, bz, turn] of [[0.52, 0, 0.03], [0.08, 0.5, -0.04], [0.06, -0.49, 0.05]] as const) {
      blocks.push(new BoxGeometry(bx > 0.3 ? 0.38 : 0.6, 0.42, bx > 0.3 ? 0.8 : 0.34, 1, 1, 1).rotateY(turn).translate(x + side * bx, 0.25, bz));
    }
  }
  const width = half * 2 - G.truss - 0.3;
  for (const z of [-1, 1]) {
    for (let x = -width / 2 + 0.02; x < width / 2; x += G.tie) {
      for (const y of [-1, 1]) straps.push(new TorusGeometry(0.05, 0.006, 4, 10).scale(0.5, 1, 1).translate(x, G.height + y * (G.cloth / 2 - 0.01), z * (G.truss / 2 + 0.05)));
    }
  }
  put(frame, new MeshStandardMaterial({ color: new Color(0.62, 0.63, 0.64), metalness: 0.9, roughness: 0.42 }));
  put(plates, new MeshStandardMaterial({ color: new Color(0.34, 0.35, 0.36), metalness: 0.8, roughness: 0.55 }));
  put(blocks, new MeshStandardMaterial({ color: new Color(0.15, 0.145, 0.135), roughness: 0.95 }));
  put(straps, new MeshStandardMaterial({ color: new Color(0.02, 0.02, 0.022), roughness: 0.8 }));
  const print = new MeshStandardMaterial({ map: tiledTexture(gantryPixels(), ART.width, ART.height), roughness: 0.72, side: DoubleSide });
  const off = G.truss / 2 + 0.07;
  put([cloth(width, G.cloth, 494).translate(0, G.height, off), cloth(width, G.cloth, 496).translate(0, 0, off).rotateY(Math.PI).translate(0, G.height, 0)], print);
  return group;
}
