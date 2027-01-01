import {
  BoxGeometry,
  type BufferGeometry,
  type DataTexture,
  ExtrudeGeometry,
  type Group,
  type Material,
  Mesh,
  MeshPhysicalMaterial,
  Shape,
  Vector2,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CAR } from '../game/tuning';
import { type BodyShape, GROUND_Y } from './carBody';
import { carbonTexture, prism, solid, span } from './carRear';
import type { CarStyle } from './carStyles';
import { skinAt } from './carWheels';

/*
 * 前唇、侧裙,和改装的赛道套件:加宽的分流板、拉杆、保险杠角上的翼片、带翻边的侧裙。
 *
 * 各件的位置要落在 `carParts.ts` 的 `nameOf()` 认得的框里,撞了才会各掉各的。
 */

/** 沿车头弧面走的一片水平板:前唇。 */
function lipGeometry(edge: (x: number) => number, half: number, depth: number, thickness: number): BufferGeometry {
  const outline: Vector2[] = [];
  const n = 24;
  for (let i = 0; i <= n; i++) {
    const x = -half + (2 * half * i) / n;
    outline.push(new Vector2(x, edge(x)));
  }
  for (let i = n; i >= 0; i--) {
    const x = -half + (2 * half * i) / n;
    outline.push(new Vector2(x, edge(x) - depth));
  }
  const g = new ExtrudeGeometry(new Shape(outline), { depth: thickness, bevelEnabled: false, curveSegments: 1 });
  // 轮廓画在 (x, z) 平面上,挤出方向转成向下。
  g.rotateX(Math.PI / 2);
  return g;
}

/** 保险杠角上的一片翼片:贴着车壳往后往上走,越往后越宽。 */
function canard(shape: BodyShape, side: number, height: number): BufferGeometry {
  return solid(
    span(0, 1, 8).map((t) => {
      const z = 1.97 - 0.31 * t;
      const y = GROUND_Y + height + 0.075 * t ** 1.4;
      const inner = skinAt(shape, z, y) - 0.012;
      const outer = inner + 0.022 + 0.075 * Math.sin(Math.min(1, t * 1.25) * Math.PI * 0.5);
      const x = (v: number): number => side * v;
      return [new Vector3(x(inner), y, z), new Vector3(x(outer), y + 0.006, z), new Vector3(x(outer), y + 0.0115, z), new Vector3(x(inner), y + 0.006, z)];
    }),
  );
}

function racePieces(shape: BodyShape): BufferGeometry[] {
  const out: BufferGeometry[] = [];
  const y = GROUND_Y + 0.1;
  const edge = (x: number): number => shape.frontAt(x, y + 0.1) + 0.095;
  const lip = lipGeometry(edge, 0.86, 0.3, 0.014);
  lip.translate(0, y, 0);
  out.push(lip.toNonIndexed());
  lip.dispose();
  for (const s of [-1, 1]) {
    const tip = edge(0.86);
    // 分流板两头的立板。
    out.push(prism([[tip - 0.02, y - 0.012], [tip - 0.05, y + 0.07], [tip - 0.24, y + 0.095], [tip - 0.26, y - 0.012]], s * 0.86 - 0.006, s * 0.86 + 0.006, 0.002));
    // 拉杆:从板的前沿斜拉回保险杠。
    const foot = edge(0.34) - 0.03;
    const top = shape.frontAt(0.34, GROUND_Y + 0.21) - 0.01;
    out.push(prism([[foot, y - 0.002], [top, y + 0.112], [top - 0.012, y + 0.104], [foot - 0.012, y - 0.01]], s * 0.34 - 0.005, s * 0.34 + 0.005, 0.0015));
    out.push(canard(shape, s, 0.36), canard(shape, s, 0.455));
    const [front, back] = [CAR.wheelBase / 2 - 0.42, -CAR.wheelBase / 2 + 0.43];
    const x = s * (shape.style.waist - 0.02);
    out.push(prism([[front, y - 0.004], [front, y + 0.012], [back, y + 0.012], [back, y - 0.004]], x - 0.075, x + 0.075, 0.003));
    // 后轮前面往上翻的一小片。
    out.push(prism([[back, y], [back, y + 0.115], [back + 0.05, y + 0.115], [back + 0.24, y + 0.008], [back + 0.24, y]], x + s * 0.066 - 0.004, x + s * 0.066 + 0.004, 0.0015));
  }
  return out;
}

const raceMasters = new WeakMap<CarStyle, BufferGeometry>();

function addRaceKit(parent: Group, shape: BodyShape): void {
  let master = raceMasters.get(shape.style);
  if (master === undefined) {
    const flat = racePieces(shape).map((g) => (g.index === null ? g : g.toNonIndexed()));
    master = mergeGeometries(flat) ?? undefined;
    for (const g of flat) g.dispose();
    if (master === undefined) throw new Error('赛道套件合并失败');
    raceMasters.set(shape.style, master);
  }
  const map: DataTexture = carbonTexture();
  const mesh = new Mesh(master.clone(), new MeshPhysicalMaterial({ map, roughness: 0.75, metalness: 0, specularIntensity: 0.45, clearcoat: 0.12, clearcoatRoughness: 0.3, envMapIntensity: 0.5 }));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
}

/** 前唇和侧裙;`race` 是整套赛道件。 */
export function addAeroKit(parent: Group, shape: BodyShape, trim: Material): void {
  if (shape.style.splitter === false) return;
  if (shape.style.splitter === 'race') {
    addRaceKit(parent, shape);
    return;
  }
  const y = GROUND_Y + 0.135;
  const lip = new Mesh(lipGeometry((x) => shape.frontAt(x, y + 0.08) + 0.035, 0.8, 0.22, 0.016), trim);
  lip.position.y = y;
  parent.add(lip);
  for (const sign of [-1, 1]) {
    const skirt = new Mesh(new BoxGeometry(0.1, 0.02, CAR.wheelBase - 0.86), trim);
    skirt.position.set(sign * (shape.style.waist - 0.05), y + 0.012, 0);
    parent.add(skirt);
  }
}
