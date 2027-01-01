import { type BufferGeometry, CatmullRomCurve3, CylinderGeometry, Float32BufferAttribute, Group, Mesh, MeshPhysicalMaterial, TubeGeometry, Vector3 } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { type BodyShape, cabinFloorY, roofEdge } from './carBody';
import { prism } from './carRear';

type Point = readonly [number, number, number];
type Rgb = readonly [number, number, number];

const TUBE = 0.019;
const CAGE: Rgb = [0.075, 0.078, 0.084];
const DARK: Rgb = [0.022, 0.023, 0.026];
const METAL: Rgb = [0.4, 0.41, 0.42];
const RED: Rgb = [0.5, 0.02, 0.015];
const PAPER: Rgb = [0.62, 0.61, 0.56];

/** 车厢里侧在 z、离地 `y` 处的半宽,再往里让出一根管子的地方。 */
function inner(shape: BodyShape, z: number, y: number): number {
  const sill = Math.min(shape.crown(z), shape.shoulder(z));
  const wall = shape.cabinWidth(z) - shape.style.tumblehome * Math.max(0, y - sill) - 0.045;
  // 车顶到两边是往下弯的,贴着顶走的管子要再往里,不然会从车顶棱上穿出去。
  return y > shape.roof(z) - 0.16 ? Math.min(wall, roofEdge(shape, z) - 0.085) : wall;
}

/** 防滚架:前环贴着 A 柱和风挡上沿,主环在座椅后面,车门一道 X。车顶那道斜撑不做:游戏里眼睛离车顶近,它会横在路面上方。车外和第一人称共用。 */
export function rallyCage(shape: BodyShape): BufferGeometry[] {
  const { style } = shape;
  const out: BufferGeometry[] = [];
  const tube = (points: readonly Point[], r = TUBE): void => {
    const path = new CatmullRomCurve3(points.map((p) => new Vector3(...p)), false, 'catmullrom', 0.12);
    out.push(new TubeGeometry(path, points.length * 8, r, 10));
  };
  const main = style.seat - 0.62;
  const head = style.glass.screen - 0.09;
  const foot = style.glass.screen + 0.56;
  const floor = cabinFloorY(shape, -0.3);
  const under = (z: number): number => shape.roof(z) - 0.07;
  const side = (z: number, y: number, s: number): Point => [s * inner(shape, z, y), y, z];
  const sill = Math.min(shape.crown(0), shape.shoulder(0));
  for (const s of [-1, 1]) {
    // 前环:从仪表台两头沿 A 柱上去,到车顶往后接主环。
    const mid = (head + foot) / 2;
    tube([side(foot, sill - 0.05, s), side(mid, under(mid) - 0.02, s), side(head, under(head), s), side((head + main) / 2, under((head + main) / 2), s), side(main, under(main), s)]);
    tube([side(foot, floor + 0.32, s), side(foot, sill - 0.05, s)]);
    // 车门的 X。
    tube([side(foot - 0.06, sill - 0.2, s), side(main + 0.02, floor + 0.14, s)]);
    tube([side(foot - 0.06, floor + 0.16, s), side(main + 0.02, sill - 0.2, s)]);
    tube([side(main, floor, s), side(main, sill, s), side(main, under(main), s)]);
    tube([side(main, under(main) - 0.03, s), [s * (inner(shape, main - 0.62, sill) - 0.05), sill - 0.06, main - 0.66]]);
  }
  const across = (z: number, y: number): void => tube([side(z, y, -1), [0, y + 0.006, z + 0.01], side(z, y, 1)]);
  // 风挡上沿这根两头低、中间贴着顶:拉平的话横在驾驶员的视线里。
  const arch = (x: number): Point => [x * inner(shape, head, under(head)), shape.roof(head) - 0.036 - 0.034 * x ** 4, head];
  tube([-1, -0.75, -0.4, 0, 0.4, 0.75, 1].map(arch));
  across(main, under(main));
  across(main, sill - 0.12);
  tube([side(main, under(main) - 0.02, 1), [-inner(shape, main, floor) * 0.9, floor + 0.1, main]]);
  return out;
}

function tint(g: BufferGeometry, [r, gr, b]: Rgb): BufferGeometry {
  const plain = g.index === null ? g : g.toNonIndexed();
  for (const name of Object.keys(plain.attributes)) if (name !== 'position' && name !== 'normal') plain.deleteAttribute(name);
  const n = plain.getAttribute('position').count;
  plain.setAttribute('color', new Float32BufferAttribute(Array.from({ length: n * 3 }, (_, i) => [r, gr, b][i % 3] as number), 3));
  return plain;
}

/** 领航员手里那本路书:线圈本,摊开在膝上。 */
export function paceBook(at: Vector3): BufferGeometry[] {
  const page = prism([[-0.11, 0], [0.11, 0], [0.11, 0.012], [-0.11, 0.012]], -0.15, 0.15, 0.004);
  page.rotateX(-0.55);
  page.translate(at.x, at.y, at.z);
  return [page];
}

/**
 * 第一人称里拉力车多出来的东西,车体坐标:防滚架、中央那块素板上立着的排挡杆和液压手刹、
 * 总开关、灭火器、副驾的人和路书。民用那套皮革座舱留着当底子。
 */
export function createRallyCabin(shape: BodyShape, mate: readonly { geometry: BufferGeometry; tone: Rgb }[]): Group {
  const parts: BufferGeometry[] = rallyCage(shape).map((g) => tint(g, CAGE));
  const put = (g: BufferGeometry, tone: Rgb): void => void parts.push(tint(g, tone));
  const rod = (x: number, z: number, from: number, to: number, r: number, tone: Rgb, lean = 0): void => {
    const g = new CylinderGeometry(r, r * 1.15, to - from, 14);
    g.translate(0, (to - from) / 2, 0);
    g.rotateX(lean);
    g.translate(x, from, z);
    put(g, tone);
  };
  const floor = cabinFloorY(shape, -0.3);
  const top = floor + 0.72;
  const z = shape.style.seat + 0.46;
  // 底座:一块铝板罩着中央通道。
  put(prism([[z - 0.34, floor + 0.3], [z + 0.06, floor + 0.34], [z + 0.06, floor + 0.37], [z - 0.34, floor + 0.33]], -0.085, 0.085, 0.006), DARK);
  // 序列式排挡:细杆、滚花铝球。
  rod(0.052, z - 0.02, floor + 0.34, top - 0.05, 0.0085, METAL, -0.1);
  rod(0.052, z - 0.056, top - 0.07, top, 0.019, METAL, -0.1);
  // 液压手刹:更高的一根,外面包黑套。
  rod(-0.03, z + 0.02, floor + 0.34, top - 0.1, 0.0095, METAL, -0.16);
  rod(-0.03, z - 0.022, top - 0.12, top + 0.035, 0.0165, DARK, -0.16);
  rod(-0.03, z - 0.048, top + 0.03, top + 0.044, 0.0172, RED, -0.16);
  // 灭火器横在副驾脚边。
  const bottle = new CylinderGeometry(0.055, 0.055, 0.34, 20);
  bottle.rotateZ(Math.PI / 2);
  bottle.translate(-0.34, floor + 0.08, z + 0.18);
  put(bottle, RED);
  for (const { geometry, tone } of mate) put(geometry, tone);
  for (const g of paceBook(new Vector3(-0.3, floor + 0.43, z - 0.1))) put(g, PAPER);
  const merged = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  if (merged === null) throw new Error('拉力座舱合并失败');
  const group = new Group();
  group.name = 'rally-cabin';
  const mesh = new Mesh(merged, new MeshPhysicalMaterial({ vertexColors: true, roughness: 0.48, metalness: 0.1 }));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return group;
}
